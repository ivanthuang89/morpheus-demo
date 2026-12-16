import { NextRequest, NextResponse } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';
import { google } from 'googleapis';
import { fetchDISRows, getDisAuth } from '@/lib/dis';
import type { DisRow } from '@/lib/dis';
import type { ContentAnalysisRow } from '@/app/api/content-analysis/route';
import { isDemoMode } from '@/lib/demo';

export const runtime = 'nodejs';

// ── Date helpers ──────────────────────────────────────────────────────────────

function parseDate(s: string): Date | null {
  if (!s) return null;
  const mdy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (mdy) return new Date(parseInt(mdy[3]), parseInt(mdy[1]) - 1, parseInt(mdy[2]));
  const ymd = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (ymd) return new Date(parseInt(ymd[1]), parseInt(ymd[2]) - 1, parseInt(ymd[3]));
  return null;
}

function inRange(dateStr: string, start: Date, end: Date): boolean {
  const d = parseDate(dateStr);
  if (!d) return false;
  return d >= start && d <= end;
}

function fmtDate(d: Date): string {
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function fmtCurrency(n: number): string {
  return '$' + Math.round(n).toLocaleString('en-US');
}

function fmtRoas(n: number): string {
  return Math.round(n) + '%';
}

// ── Content Analysis fetch ────────────────────────────────────────────────────

async function fetchContentAnalysisRows(): Promise<ContentAnalysisRow[]> {
  const sheetId = process.env.CONTENT_ANALYSIS_SHEET_ID;
  if (!sheetId) return [];
  const auth = getDisAuth(['https://www.googleapis.com/auth/spreadsheets.readonly']);
  const sheets = google.sheets({ version: 'v4', auth });
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: sheetId,
    range: 'Content Analysis!A:M',
  });
  const SKIP = new Set(['unavailable', 'analysis_failed', '']);
  return (res.data.values ?? []).slice(1)
    .filter(r => {
      const angle = r[6]?.toString().trim() ?? '';
      const pdfUrl = r[10]?.toString().trim() ?? '';
      return !SKIP.has(angle) && pdfUrl;
    })
    .map(r => ({
      date: r[0]?.toString().trim() ?? '',
      publisher: r[1]?.toString().trim() ?? '',
      issuer: r[2]?.toString().trim() ?? '',
      placement: r[3]?.toString().trim() ?? '',
      roas: parseFloat(r[4]?.toString() ?? '0') || 0,
      roasConfirmed: false,
      converted: r[5]?.toString().trim() ?? '',
      angle: r[6]?.toString().trim() ?? '',
      proofPoints: r[7]?.toString().trim() ?? '',
      ctaFraming: r[8]?.toString().trim() ?? '',
      tone: r[9]?.toString().trim() ?? '',
      pdfUrl: r[10]?.toString().trim() ?? '',
      placementText: r[11]?.toString().trim() ?? '',
      headline: r[12]?.toString().trim() ?? '',
      sendCategory: '', // this digest path doesn't cross-reference Looker (no ROAS matching either)
      isSplit: false,
      variantLabel: '',
      variantCount: 0,
      groupKey: '',
      groupPlacement: '',
      spend: 0,
      fundedDollars: 0,
      tofuDollars: 0,
      funded: 0,
    }));
}

// ── Per-issuer aggregation ────────────────────────────────────────────────────

interface PlacementStat {
  placement: string;
  publisher: string;
  date: string;
  spend: number;
  funded: number;
  fundedDollars: number;
  roas: number;
  pdfUrl?: string;
}

interface PublisherStat {
  publisher: string;
  sends: number;
  spend: number;
  funded: number;
  fundedDollars: number;
  roas: number;
}

interface AngleStat {
  angle: string;
  sends: number;
  avgRoas: number;
}

interface AngleIntelItem {
  angle: string;
  sends: number;
  totalSpend: number;
  avgRoas: number;
  topHeadlines: { placement: string; publisher: string; roas: number }[];
  bottomHeadlines: { placement: string; publisher: string; roas: number }[];
}

interface IssuerDigest {
  issuer: string;
  sends: number;
  spend: number;
  fundedDollars: number;
  funded: number;
  roas: number;
  topPlacements: PlacementStat[];
  publishers: PublisherStat[];
  angles: AngleStat[];
  aiInsight: string;
  aiRecommendations: string[];
}

function groupByIssuer(
  disRows: DisRow[],
  caRows: ContentAnalysisRow[],
): Map<string, { dis: DisRow[]; ca: ContentAnalysisRow[] }> {
  const map = new Map<string, { dis: DisRow[]; ca: ContentAnalysisRow[] }>();
  for (const r of disRows) {
    if (!r.client) continue;
    if (!map.has(r.client)) map.set(r.client, { dis: [], ca: [] });
    map.get(r.client)!.dis.push(r);
  }
  for (const r of caRows) {
    if (!r.issuer) continue;
    if (!map.has(r.issuer)) map.set(r.issuer, { dis: [], ca: [] });
    map.get(r.issuer)!.ca.push(r);
  }
  return map;
}

function buildIssuerDigest(
  issuer: string,
  dis: DisRow[],
  ca: ContentAnalysisRow[],
): Omit<IssuerDigest, 'aiInsight' | 'aiRecommendations'> {
  const totalSpend = dis.reduce((s, r) => s + r.spend, 0);
  const totalFundedDollars = dis.reduce((s, r) => s + r.fundedDollars, 0);
  const totalFunded = dis.reduce((s, r) => s + r.funded, 0);
  const roas = totalSpend > 0 ? (totalFundedDollars / totalSpend) * 100 : 0;

  const placementMap = new Map<string, { publisher: string; date: string; spend: number; funded: number; fundedDollars: number; pdfUrl?: string }>();
  for (const r of dis) {
    const key = `${r.placement}||${r.publisher}||${r.date}`;
    if (!placementMap.has(key)) placementMap.set(key, { publisher: r.publisher, date: r.date, spend: 0, funded: 0, fundedDollars: 0, pdfUrl: r.pdfUrl });
    const p = placementMap.get(key)!;
    p.spend += r.spend; p.funded += r.funded; p.fundedDollars += r.fundedDollars;
    if (!p.pdfUrl && r.pdfUrl) p.pdfUrl = r.pdfUrl;
  }
  const topPlacements = Array.from(placementMap.entries())
    .map(([key, d]) => ({
      placement: key.split('||')[0], publisher: d.publisher, date: d.date,
      spend: d.spend, funded: d.funded, fundedDollars: d.fundedDollars,
      roas: d.spend > 0 ? (d.fundedDollars / d.spend) * 100 : 0,
      pdfUrl: d.pdfUrl,
    }))
    .filter(p => p.roas > 0)
    .sort((a, b) => b.roas - a.roas)
    .slice(0, 3);

  const pubMap = new Map<string, { sends: number; spend: number; funded: number; fundedDollars: number }>();
  for (const r of dis) {
    if (!r.publisher) continue;
    if (!pubMap.has(r.publisher)) pubMap.set(r.publisher, { sends: 0, spend: 0, funded: 0, fundedDollars: 0 });
    const p = pubMap.get(r.publisher)!;
    p.sends++; p.spend += r.spend; p.funded += r.funded; p.fundedDollars += r.fundedDollars;
  }
  const publishers = Array.from(pubMap.entries())
    .map(([publisher, d]) => ({
      publisher, sends: d.sends, spend: d.spend, funded: d.funded, fundedDollars: d.fundedDollars,
      roas: d.spend > 0 ? (d.fundedDollars / d.spend) * 100 : 0,
    }))
    .sort((a, b) => b.roas - a.roas);

  const angleMap = new Map<string, { roasSum: number; sends: number }>();
  for (const r of ca) {
    if (!r.angle) continue;
    if (!angleMap.has(r.angle)) angleMap.set(r.angle, { roasSum: 0, sends: 0 });
    const a = angleMap.get(r.angle)!;
    a.roasSum += r.roas; a.sends++;
  }
  const angles = Array.from(angleMap.entries())
    .map(([angle, d]) => ({ angle, sends: d.sends, avgRoas: d.sends > 0 ? d.roasSum / d.sends : 0 }))
    .sort((a, b) => b.avgRoas - a.avgRoas);

  return { issuer, sends: dis.length, spend: totalSpend, fundedDollars: totalFundedDollars, funded: totalFunded, roas, topPlacements, publishers, angles };
}

// ── Angle intelligence aggregation ───────────────────────────────────────────

function buildAngleIntel(caRows: ContentAnalysisRow[], disRows: DisRow[]): AngleIntelItem[] {
  // Build spend lookup from DIS rows keyed by publisher+placement
  const spendLookup = new Map<string, number>();
  for (const r of disRows) {
    if (!r.publisher || !r.placement) continue;
    const key = `${r.publisher}||${r.placement}`;
    spendLookup.set(key, (spendLookup.get(key) ?? 0) + r.spend);
  }

  const byAngle = new Map<string, ContentAnalysisRow[]>();
  for (const r of caRows) {
    if (!r.angle) continue;
    if (!byAngle.has(r.angle)) byAngle.set(r.angle, []);
    byAngle.get(r.angle)!.push(r);
  }

  return Array.from(byAngle.entries()).map(([angle, rows]) => {
    const roasRows = rows.filter(r => r.roas > 0);
    const avgRoas = roasRows.length > 0 ? roasRows.reduce((s, r) => s + r.roas, 0) / roasRows.length : 0;
    const totalSpend = rows.reduce((s, r) => s + (spendLookup.get(`${r.publisher}||${r.placement}`) ?? 0), 0);
    const sortedDesc = [...roasRows].sort((a, b) => b.roas - a.roas);
    const topHeadlines = sortedDesc.slice(0, 3).map(r => ({ placement: r.placement, publisher: r.publisher, roas: r.roas }));
    const bottomHeadlines = roasRows
      .filter(r => r.roas < 100)
      .sort((a, b) => a.roas - b.roas)
      .slice(0, 2)
      .map(r => ({ placement: r.placement, publisher: r.publisher, roas: r.roas }));
    return { angle, sends: rows.length, totalSpend, avgRoas, topHeadlines, bottomHeadlines };
  }).sort((a, b) => b.avgRoas - a.avgRoas);
}

// ── Anthropic AI enrichment ───────────────────────────────────────────────────

async function enrichWithAI(
  issuers: Omit<IssuerDigest, 'aiInsight' | 'aiRecommendations'>[],
  dateLabel: string,
): Promise<IssuerDigest[]> {
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

  const issuerSummaries = issuers.map(iss => {
    const topAngle = iss.angles[0]?.angle ?? 'n/a';
    const worstAngle = iss.angles[iss.angles.length - 1]?.angle ?? 'n/a';
    const topPub = iss.publishers[0]?.publisher ?? 'n/a';
    return `Issuer: ${iss.issuer}
  Sends: ${iss.sends} | Spend: ${fmtCurrency(iss.spend)} | Funded $: ${fmtCurrency(iss.fundedDollars)} | Funded investors: ${iss.funded} | Funded ROAS: ${fmtRoas(iss.roas)}
  Top publisher by ROAS: ${topPub} (${fmtRoas(iss.publishers[0]?.roas ?? 0)})
  Best angle: ${topAngle} (${fmtRoas(iss.angles[0]?.avgRoas ?? 0)} avg ROAS, ${iss.angles[0]?.sends ?? 0} sends)
  Worst angle: ${worstAngle} (${fmtRoas(iss.angles[iss.angles.length - 1]?.avgRoas ?? 0)} avg ROAS)
  Top placements: ${iss.topPlacements.map(p => `${p.placement} @ ${p.publisher} — ${fmtRoas(p.roas)}`).join('; ')}`;
  }).join('\n\n');

  const prompt = `You are a creative intelligence analyst for DealMaker Reach's newsletter partnerships team.

Below is ${dateLabel} performance data for ${issuers.length} issuers. For each issuer, return a JSON array with exactly these fields:
- issuer: string (exact name as given)
- insight: string (one sharp sentence about the most notable pattern — reference a specific number)
- recommendations: string[] (exactly 3 short, specific, actionable recommendations)

Return ONLY a valid JSON array. No markdown, no explanation.

DATA:
${issuerSummaries}`;

  const response = await client.messages.create({
    model: 'claude-sonnet-5-5',
    max_tokens: 2048,
    // 'between_tools' is a real, API-accepted value for this model (confirmed live) that the
    // installed @anthropic-ai/sdk's ThinkingConfigParam type (0.78.0) doesn't know about yet —
    // only 'enabled' | 'disabled' | 'adaptive' are typed. Cast until the SDK catches up.
    thinking: { type: 'between_tools' } as any,
    messages: [{ role: 'user', content: prompt }],
  });

  // Find the text block by type, not position — a thinking block (when the model emits one)
  // comes first, so content[0] is not reliably the text block.
  const textBlock = response.content.find(b => b.type === 'text');
  const text = textBlock ? textBlock.text.trim() : '[]';
  let aiResults: { issuer: string; insight: string; recommendations: string[] }[] = [];
  try {
    const clean = text.replace(/```json\n?/gi, '').replace(/```\n?/gi, '').trim();
    const start = clean.indexOf('[');
    const end = clean.lastIndexOf(']');
    if (start !== -1 && end > start) aiResults = JSON.parse(clean.substring(start, end + 1));
  } catch { /* fall through */ }

  const aiMap = new Map(aiResults.map(r => [r.issuer, r]));
  return issuers.map(iss => ({
    ...iss,
    aiInsight: aiMap.get(iss.issuer)?.insight ?? '',
    aiRecommendations: aiMap.get(iss.issuer)?.recommendations ?? [],
  }));
}

// ── Narrative generation ──────────────────────────────────────────────────────

interface IssuerNarrative {
  performance_narrative: string;
  angle_breakdown: string;
  publisher_intelligence: string;
  what_worked: string;
  what_didnt: string;
  creative_brief_for_next_week: string;
}

interface Narratives {
  week_in_review: string;
  issuers: Record<string, IssuerNarrative>;
}

async function generateNarratives(
  digests: Omit<IssuerDigest, 'aiInsight' | 'aiRecommendations'>[],
  dateLabel: string,
): Promise<Narratives | null> {
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

  const digestData = digests.map(iss => ({
    issuer: iss.issuer,
    sends: iss.sends,
    spend: Math.round(iss.spend),
    fundedDollars: Math.round(iss.fundedDollars),
    funded: iss.funded,
    roas: Math.round(iss.roas),
    topPlacements: iss.topPlacements.map(p => ({
      placement: p.placement,
      publisher: p.publisher,
      roas: Math.round(p.roas),
      funded: p.funded,
    })),
    angles: iss.angles.map(a => ({ angle: a.angle, avgRoas: Math.round(a.avgRoas), sends: a.sends })),
    publishers: iss.publishers.slice(0, 5).map(p => ({
      publisher: p.publisher,
      sends: p.sends,
      roas: Math.round(p.roas),
      funded: p.funded,
    })),
  }));

  const userContent = `Here is this week's partnerships performance data: ${JSON.stringify(digestData)}

Write the following sections. Return as JSON only — no markdown, no preamble.

{
  "week_in_review": "2-3 sentences. What was the single most important creative or performance insight this week across the entire portfolio? Lead with the finding, not the context.",

  "issuers": {
    "[issuer name]": {
      "performance_narrative": "3-4 sentences. What do the numbers mean — not what they are. Explain the funnel story: where did the audience engage, where did they drop off, and what does that tell us about creative fit or audience alignment?",

      "angle_breakdown": "For each active angle this week, write: the angle name, its ROAS, then 2-3 sentences on WHY it performed that way — what psychological mechanism it activated or failed to activate, what audience behavior it produced, and what the creative components did or didn't do. Be specific about the angle's structure: what the hook was doing, what came after, what the call to action implied.",

      "publisher_intelligence": "For each publisher used this week, write one substantive paragraph: what the audience profile is, what kind of creative they respond to and why, how this week's performance compared to what we know about them, and any specific insight about angle-audience fit that the team should carry into future briefs.",

      "what_worked": "Specific headline or angle. Explain the components: what the hook was, what psychological trigger it hit, why this audience responded. Use the format from the pod decks: 'Why it works: [explanation]'",

      "what_didnt": "Specific headline or angle that underperformed. Same format: explain why it failed mechanically — was it too abstract, did it delay the payoff, did it mismatch the audience's frame of reference?",

      "creative_brief_for_next_week": "3 specific creative direction items, written as briefs a content writer could execute. Not general advice. Specific hooks, specific angles, specific placement + publisher pairings. Include the psychological rationale for each direction."
    }
  }
}`;

  const response = await client.messages.create({
    model: 'claude-sonnet-4-20250514',
    max_tokens: 4000,
    system: `You are the senior partnerships strategist at DealMaker Reach. You write the weekly Partnerships Creative Digest — an internal document read by partnerships managers, creative strategists, and content writers. Your job is not to summarize data. Your job is to tell the team what the data means for creative strategy, and give them specific, actionable direction for the coming week.

Your writing style:
- Direct and specific. Never vague. Always reference real numbers, publisher names, angle names, and headline text.
- You explain WHY things worked or failed — the psychology behind it, the audience fit, the funnel behavior.
- You write like the best slide decks in the pod meetings: "Why it works: no tech knowledge needed — pure return + urgency." Not: "This angle performed well."
- You dissect creative angles into their components: what the hook is doing, what psychological trigger it activates, why the audience responded or didn't.
- You give publisher-specific audience intelligence: 1440 readers are analytical investors who need valuation logic. Flyover readers need story, national relevance, and emotional momentum before they accept numbers. Morning Signal needs editorial-native framing. These are not interchangeable.
- You flag funnel behavior patterns: high Start% with low Funded% means curiosity without conviction. High TOFU with low Funded means engaged but not ready to act. Call these out explicitly.
- Your recommendations are specific creative briefs, not general advice. "Test proof-first storytelling" is bad. "Brief the next Morning Signal send with a unit economics hook — lead with '18-month payback' in the first sentence, not the market size" is good.

EPISTEMIC STANDARDS — CRITICAL:
- Only explain WHY something worked if there are 3+ sends with that angle showing consistent ROAS above 100%. With fewer sends, report the number only and say "insufficient sends to draw conclusions on causation."
- If ROAS variance is high across sends with the same angle, do not claim the angle works. Flag it as inconsistent and note the variance explicitly.
- Never manufacture a psychological explanation to fill space. If the data does not clearly support a pattern, say so directly.
- Distinguish between correlation and causation. Say "correlated with" not "drove" unless there are multiple consistent data points.
- It is more valuable to say we don't have enough data yet than to invent a narrative that sounds convincing but isn't supported.`,
    messages: [{ role: 'user', content: userContent }],
  });

  const textBlock = response.content.find(b => b.type === 'text');
  const text = textBlock ? textBlock.text.trim() : '';
  const clean = text.replace(/```json\n?/gi, '').replace(/```\n?/gi, '').trim();
  const start = clean.indexOf('{');
  const end = clean.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  return JSON.parse(clean.substring(start, end + 1)) as Narratives;
}

// ── HTML builder ──────────────────────────────────────────────────────────────

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function roasColor(r: number): string {
  return r >= 150 ? '#16a34a' : r >= 100 ? '#d97706' : '#dc2626';
}

function buildHTML(issuers: IssuerDigest[], dateLabel: string, generatedDate: string, narratives: Narratives | null, angleIntel: AngleIntelItem[]): string {
  const totalSpend = issuers.reduce((s, i) => s + i.spend, 0);
  const totalFundedDollars = issuers.reduce((s, i) => s + i.fundedDollars, 0);
  const totalFunded = issuers.reduce((s, i) => s + i.funded, 0);
  const totalSends = issuers.reduce((s, i) => s + i.sends, 0);
  const overallRoas = totalSpend > 0 ? (totalFundedDollars / totalSpend) * 100 : 0;

  const sorted = [...issuers].sort((a, b) => b.spend - a.spend);

  const overviewRows = sorted.map(iss => `
    <tr>
      <td>${esc(iss.issuer)}</td>
      <td class="num">${iss.sends}</td>
      <td class="num">${fmtCurrency(iss.spend)}</td>
      <td class="num">${fmtCurrency(iss.fundedDollars)}</td>
      <td class="num">${iss.funded}</td>
      <td class="num" style="color:${roasColor(iss.roas)};font-weight:700">${fmtRoas(iss.roas)}</td>
      <td>${esc(iss.publishers[0]?.publisher ?? '—')}</td>
    </tr>`).join('');

  const issuerPages = sorted.map(iss => {
    const n = narratives?.issuers?.[iss.issuer] ?? null;
    const placementRows = iss.topPlacements.map(p => `
      <tr>
        <td>${esc(p.placement)}${p.pdfUrl ? `<br><a href="${esc(p.pdfUrl)}" target="_blank" rel="noopener noreferrer" style="font-size:9px;color:#b45309;text-decoration:none;">View PDF →</a>` : ''}</td>
        <td>${esc(p.publisher)}</td>
        <td class="num">${fmtCurrency(p.spend)}</td>
        <td class="num">${p.funded}</td>
        <td class="num" style="color:${roasColor(p.roas)};font-weight:700">${fmtRoas(p.roas)}</td>
      </tr>`).join('');

    const angleCards = iss.angles.slice(0, 4).map(a => `
      <div class="angle-card">
        <div class="angle-label">${esc(a.angle)}</div>
        <div class="angle-roas" style="color:${roasColor(a.avgRoas)}">${fmtRoas(a.avgRoas)}</div>
        <div class="angle-sends">${a.sends} send${a.sends !== 1 ? 's' : ''}</div>
      </div>`).join('');

    const pubRows = iss.publishers.slice(0, 5).map(p => `
      <tr>
        <td>${esc(p.publisher)}</td>
        <td class="num">${p.sends}</td>
        <td class="num">${fmtCurrency(p.spend)}</td>
        <td class="num">${fmtCurrency(p.fundedDollars)}</td>
        <td class="num" style="color:${roasColor(p.roas)};font-weight:700">${fmtRoas(p.roas)}</td>
      </tr>`).join('');

    const recs = iss.aiRecommendations.map((r, i) => `
      <div class="rec-item">
        <span class="rec-num">${i + 1}</span>
        <span>${esc(r)}</span>
      </div>`).join('');

    return `
    <div class="issuer-page page-break">
      <div class="issuer-header">
        <div>
          <h2>${esc(iss.issuer)}</h2>
          <p class="sub">${iss.sends} sends · ${dateLabel}</p>
        </div>
      </div>

      <div class="scorecard">
        <div class="sc-card">
          <div class="sc-label">Total Spend</div>
          <div class="sc-value">${fmtCurrency(iss.spend)}</div>
        </div>
        <div class="sc-card">
          <div class="sc-label">Funded $</div>
          <div class="sc-value">${fmtCurrency(iss.fundedDollars)}</div>
        </div>
        <div class="sc-card">
          <div class="sc-label">Funded Investors</div>
          <div class="sc-value">${iss.funded}</div>
        </div>
        <div class="sc-card">
          <div class="sc-label">Funded ROAS</div>
          <div class="sc-value" style="color:${roasColor(iss.roas)}">${fmtRoas(iss.roas)}</div>
        </div>
      </div>

      ${n?.performance_narrative ? `<p class="narrative">${esc(n.performance_narrative)}</p>` : ''}

      ${iss.topPlacements.length > 0 ? `
      <div class="section">
        <h3>Top Placements by ROAS</h3>
        <table>
          <thead><tr><th>Placement</th><th>Publisher</th><th class="num">Spend</th><th class="num">Funded</th><th class="num">ROAS</th></tr></thead>
          <tbody>${placementRows}</tbody>
        </table>
      </div>` : ''}

      ${iss.angles.length > 0 ? `
      <div class="section">
        <h3>Angle Performance</h3>
        <div class="angle-grid">${angleCards}</div>
        ${n?.angle_breakdown ? `<div class="narrative-block" style="margin-top:14px">${esc(n.angle_breakdown)}</div>` : ''}
      </div>` : ''}

      ${(n?.what_worked || n?.what_didnt) ? `
      <div class="section worked-grid">
        ${n?.what_worked ? `
        <div class="worked-card worked">
          <div class="worked-label">What Worked</div>
          <p class="narrative">${esc(n.what_worked)}</p>
        </div>` : ''}
        ${n?.what_didnt ? `
        <div class="worked-card didnt">
          <div class="worked-label">What Didn't</div>
          <p class="narrative">${esc(n.what_didnt)}</p>
        </div>` : ''}
      </div>` : ''}

      ${iss.publishers.length > 0 ? `
      <div class="section">
        <h3>Publisher Performance</h3>
        <table>
          <thead><tr><th>Publisher</th><th class="num">Sends</th><th class="num">Spend</th><th class="num">Funded $</th><th class="num">ROAS</th></tr></thead>
          <tbody>${pubRows}</tbody>
        </table>
        ${n?.publisher_intelligence ? `<div class="narrative-block" style="margin-top:14px">${esc(n.publisher_intelligence)}</div>` : ''}
      </div>` : ''}

      ${n?.creative_brief_for_next_week ? `
      <div class="section">
        <h3>Creative Brief — Next Week</h3>
        <div class="briefs">${n.creative_brief_for_next_week.split(/\n?\d+\.\s+/).filter(Boolean).map((item, i) => `
          <div class="brief-item">
            <span class="brief-num">${i + 1}</span>
            <p class="narrative">${esc(item.trim())}</p>
          </div>`).join('')}
        </div>
      </div>` : iss.aiRecommendations.length > 0 ? `
      <div class="section">
        <h3>Recommendations</h3>
        <div class="recs">${recs}</div>
      </div>` : ''}
    </div>`;
  }).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Partnerships Creative Digest — ${esc(dateLabel)}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }

  body {
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
    font-size: 11px;
    background: #f4f7f9;
    color: #1a1a2e;
    line-height: 1.45;
  }

  /* ── Screen: centre pages with card look ─────────────────────── */
  @media screen {
    .page { max-width: 820px; margin: 24px auto; background: #ffffff; border-radius: 8px; box-shadow: 0 2px 16px rgba(30,58,79,.10); overflow: hidden; }
  }

  /* ── Print layout ─────────────────────────────────────────────── */
  @page { size: landscape; }
  @media print {
    body { background: #fff; font-size: 10px; }
    .page { margin: 0; box-shadow: none; border-radius: 0; }
    .page-break { page-break-before: always; }
    .no-print { display: none !important; }
    a { text-decoration: none; color: inherit; }
  }

  /* ── Shared page wrapper ─────────────────────────────────────── */
  .page { padding: 36px 40px; }

  /* ── Cover page ──────────────────────────────────────────────── */
  .cover { text-align: center; padding-top: 80px; padding-bottom: 80px; border-top: 4px solid #2d8fa5; background: #f4f7f9; }
  .cover .brand { font-size: 10px; font-weight: 700; letter-spacing: .18em; color: #2d8fa5; text-transform: uppercase; margin-bottom: 14px; }
  .cover h1 { font-size: 28px; font-weight: 300; color: #1e3a4f; margin-bottom: 10px; }
  .cover .date-label { font-size: 14px; color: #5a7a8a; margin-bottom: 40px; }
  .cover .stats-row { display: flex; gap: 16px; justify-content: center; margin-bottom: 40px; flex-wrap: wrap; }
  .cover .stat { background: #ffffff; border-radius: 8px; padding: 14px 20px; min-width: 110px; border: 1px solid #c8d8e4; }
  .cover .stat-label { font-size: 9px; color: #5a7a8a; text-transform: uppercase; letter-spacing: .08em; }
  .cover .stat-value { font-size: 20px; font-weight: 700; color: #1e3a4f; margin-top: 4px; }
  .cover .generated { font-size: 10px; color: #5a7a8a; }

  /* ── Section headers ─────────────────────────────────────────── */
  .section-header { border-bottom: 2px solid #2d8fa5; padding-bottom: 8px; margin-bottom: 16px; }
  .section-header h2 { font-size: 18px; font-weight: 600; color: #1e3a4f; }
  .section-header .sub { font-size: 11px; color: #5a7a8a; margin-top: 2px; }

  /* ── Overview table ──────────────────────────────────────────── */
  table { width: 100%; border-collapse: collapse; margin-bottom: 0; }
  thead tr { background: #1e3a4f; }
  th { padding: 6px 8px; text-align: left; font-size: 9px; font-weight: 600; text-transform: uppercase; letter-spacing: .06em; color: #ffffff; }
  td { padding: 6px 8px; border-bottom: 1px solid #c8d8e4; font-size: 10px; color: #1a1a2e; }
  tr:last-child td { border-bottom: none; }
  tr:nth-child(even) td { background: #f4f7f9; }
  td.num, th.num { text-align: right; }

  /* ── Issuer page ─────────────────────────────────────────────── */
  .issuer-header { display: flex; align-items: flex-start; justify-content: space-between; margin-bottom: 18px; border-top: 4px solid #2d8fa5; padding-top: 16px; }
  .issuer-header h2 { font-size: 22px; font-weight: 300; color: #1e3a4f; }
  .issuer-header .sub { font-size: 11px; color: #5a7a8a; margin-top: 3px; }

  /* ── Scorecard ───────────────────────────────────────────────── */
  .scorecard { display: flex; gap: 12px; margin-bottom: 18px; flex-wrap: wrap; }
  .sc-card { flex: 1; min-width: 100px; background: #f4f7f9; border-radius: 6px; padding: 12px 14px; border: 1px solid #c8d8e4; }
  .sc-label { font-size: 9px; color: #5a7a8a; text-transform: uppercase; letter-spacing: .06em; margin-bottom: 4px; }
  .sc-value { font-size: 16px; font-weight: 700; color: #1e3a4f; }

  /* ── AI insight bar ──────────────────────────────────────────── */
  .insight-bar { background: #eaf4f7; border-left: 3px solid #2d8fa5; padding: 10px 14px; margin-bottom: 18px; font-size: 10.5px; color: #1a1a2e; border-radius: 0 4px 4px 0; }
  .insight-label { font-weight: 700; color: #2d8fa5; font-size: 9px; text-transform: uppercase; letter-spacing: .08em; margin-right: 6px; }

  /* ── Section ─────────────────────────────────────────────────── */
  .section { margin-bottom: 20px; }
  .section h3 { font-size: 9px; font-weight: 600; text-transform: uppercase; letter-spacing: .1em; color: #2d8fa5; margin-bottom: 8px; padding-bottom: 4px; border-bottom: 1px solid #c8d8e4; }

  /* ── Angle grid ──────────────────────────────────────────────── */
  .angle-grid { display: flex; gap: 10px; flex-wrap: wrap; }
  .angle-card { flex: 1; min-width: 110px; background: #f4f7f9; border-radius: 6px; padding: 10px 12px; border: 1px solid #c8d8e4; }
  .angle-label { font-size: 9px; color: #5a7a8a; margin-bottom: 4px; line-height: 1.3; }
  .angle-roas { font-size: 18px; font-weight: 700; }
  .angle-sends { font-size: 9px; color: #5a7a8a; margin-top: 3px; }

  /* ── Narrative commentary ────────────────────────────────────── */
  .narrative { font-size: 11px; color: #1a1a2e; line-height: 1.75; margin: 0; }
  .narrative-block { font-size: 11px; color: #1a1a2e; line-height: 1.75; white-space: pre-line; }

  /* ── This Week summary block ─────────────────────────────────── */
  .this-week { margin-top: 22px; padding-top: 18px; border-top: 1px solid #c8d8e4; }
  .this-week-label { font-size: 9px; font-weight: 600; text-transform: uppercase; letter-spacing: .12em; color: #2d8fa5; margin-bottom: 8px; }

  /* ── What worked / what didn't ───────────────────────────────── */
  .worked-grid { display: flex; gap: 12px; }
  .worked-card { flex: 1; border-radius: 6px; padding: 12px 14px; border-left: 3px solid transparent; background: #f4f7f9; }
  .worked-card.worked { border-left-color: #16a34a; background: #f0fdf4; }
  .worked-card.didnt  { border-left-color: #dc2626; background: #fef2f2; }
  .worked-label { font-size: 8.5px; font-weight: 700; text-transform: uppercase; letter-spacing: .1em; margin-bottom: 6px; }
  .worked-card.worked .worked-label { color: #15803d; }
  .worked-card.didnt  .worked-label { color: #b91c1c; }

  /* ── Creative briefs ─────────────────────────────────────────── */
  .briefs { display: flex; flex-direction: column; gap: 10px; }
  .brief-item { display: flex; gap: 12px; align-items: flex-start; background: #f4f7f9; border-radius: 6px; padding: 10px 12px; border-left: 3px solid #2d8fa5; }
  .brief-num { font-size: 13px; font-weight: 700; color: #2d8fa5; min-width: 16px; line-height: 1.6; }

  /* ── Legacy recommendations (fallback) ───────────────────────── */
  .recs { display: flex; flex-direction: column; gap: 8px; }
  .rec-item { display: flex; gap: 10px; align-items: flex-start; background: #f4f7f9; border-radius: 4px; padding: 8px 10px; font-size: 10.5px; }
  .rec-num { font-weight: 700; color: #2d8fa5; min-width: 14px; }

  /* ── Angle Intel page ───────────────────────────────────────── */
  .angle-intel-block { margin-bottom: 16px; border: 1px solid #c8d8e4; border-radius: 6px; overflow: hidden; }
  .angle-intel-header { display: flex; align-items: center; justify-content: space-between; background: #f4f7f9; padding: 10px 14px; border-bottom: 1px solid #c8d8e4; }
  .angle-intel-name { font-size: 12px; font-weight: 600; color: #1e3a4f; }
  .angle-intel-stats { display: flex; align-items: center; gap: 10px; }
  .angle-intel-meta { font-size: 10px; color: #5a7a8a; }
  .angle-intel-headlines { padding: 8px 14px; }
  .angle-intel-section-label { font-size: 8.5px; font-weight: 700; text-transform: uppercase; letter-spacing: .08em; color: #2d8fa5; margin-bottom: 5px; }
  .angle-intel-row { display: flex; align-items: center; gap: 8px; padding: 3px 0; border-bottom: 1px solid #eef2f5; }
  .angle-intel-row:last-child { border-bottom: none; }
  .angle-intel-placement { flex: 1; font-size: 10px; color: #1a1a2e; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .angle-intel-pub { font-size: 9px; color: #5a7a8a; white-space: nowrap; }

  /* ── Print button (screen only) ──────────────────────────────── */
  .print-btn-bar { position: sticky; top: 0; z-index: 100; background: #1e3a4f; padding: 10px 20px; display: flex; align-items: center; justify-content: space-between; }
  @media print { .print-btn-bar { display: none; } }
  .print-btn { background: #2d8fa5; color: #ffffff; border: none; border-radius: 6px; padding: 7px 18px; font-size: 12px; font-weight: 600; cursor: pointer; }
  .print-btn:hover { background: #5ec8c8; }
  .dismiss-btn { background: none; border: none; color: #5ec8c8; font-size: 11px; cursor: pointer; padding: 4px 8px; }
  .dismiss-btn:hover { color: #ffffff; }
</style>
</head>
<body>

<div class="print-btn-bar no-print">
  <span style="color:#c8d8e4;font-size:12px;font-weight:600">Partnerships Creative Digest &nbsp;·&nbsp; ${esc(dateLabel)}</span>
  <div style="display:flex;gap:8px;align-items:center">
    <button class="print-btn" onclick="window.print()">Print / Save as PDF</button>
    <button class="dismiss-btn" onclick="window.close()">Close</button>
  </div>
</div>

<!-- Cover page -->
<div class="page cover">
  <div class="brand">DealMaker Reach</div>
  <h1>Partnerships Creative Digest</h1>
  <p class="date-label">${esc(dateLabel)}</p>
  <div class="stats-row">
    <div class="stat"><div class="stat-label">Issuers</div><div class="stat-value">${issuers.length}</div></div>
    <div class="stat"><div class="stat-label">Total Sends</div><div class="stat-value">${totalSends}</div></div>
    <div class="stat"><div class="stat-label">Total Spend</div><div class="stat-value">${fmtCurrency(totalSpend)}</div></div>
    <div class="stat"><div class="stat-label">Total Funded $</div><div class="stat-value">${fmtCurrency(totalFundedDollars)}</div></div>
    <div class="stat"><div class="stat-label">Overall ROAS</div><div class="stat-value" style="color:${roasColor(overallRoas)}">${fmtRoas(overallRoas)}</div></div>
  </div>
  <p class="generated">Generated ${esc(generatedDate)}</p>
</div>

<!-- Portfolio overview -->
<div class="page page-break">
  <div class="section-header">
    <h2>Portfolio Overview</h2>
    <p class="sub">${issuers.length} issuers · ${esc(dateLabel)}</p>
  </div>
  <table>
    <thead>
      <tr>
        <th>Issuer</th>
        <th class="num">Sends</th>
        <th class="num">Spend</th>
        <th class="num">Funded $</th>
        <th class="num">Funded Inv.</th>
        <th class="num">ROAS</th>
        <th>Top Publisher</th>
      </tr>
    </thead>
    <tbody>${overviewRows}</tbody>
  </table>
  ${narratives?.week_in_review ? `
  <div class="this-week">
    <div class="this-week-label">This Week</div>
    <p class="narrative">${esc(narratives.week_in_review)}</p>
  </div>` : ''}
</div>

<!-- Angle & Headline Intelligence -->
${angleIntel.length > 0 ? `
<div class="page page-break">
  <div class="section-header">
    <h2>Angle &amp; Headline Intelligence</h2>
    <p class="sub">Cross-portfolio · ${esc(dateLabel)}</p>
  </div>
  ${angleIntel.map(item => `
  <div class="angle-intel-block">
    <div class="angle-intel-header">
      <div class="angle-intel-name">${esc(item.angle)}</div>
      <div class="angle-intel-stats">
        <span style="color:${roasColor(item.avgRoas)};font-weight:700;font-size:14px">${fmtRoas(item.avgRoas)}</span>
        <span class="angle-intel-meta">${item.sends} send${item.sends !== 1 ? 's' : ''}${item.totalSpend > 0 ? ` · ${fmtCurrency(item.totalSpend)}` : ''}</span>
      </div>
    </div>
    ${item.topHeadlines.length > 0 ? `
    <div class="angle-intel-headlines">
      <div class="angle-intel-section-label">Top Headlines</div>
      ${item.topHeadlines.map(h => `
      <div class="angle-intel-row">
        <span class="angle-intel-placement">${esc(h.placement)}</span>
        <span class="angle-intel-pub">${esc(h.publisher)}</span>
        <span style="color:${roasColor(h.roas)};font-weight:700;font-size:10px;white-space:nowrap">${fmtRoas(h.roas)}</span>
      </div>`).join('')}
    </div>` : ''}
    ${item.bottomHeadlines.length > 0 ? `
    <div class="angle-intel-headlines" style="margin-top:4px">
      <div class="angle-intel-section-label" style="color:#b91c1c">Underperforming</div>
      ${item.bottomHeadlines.map(h => `
      <div class="angle-intel-row">
        <span class="angle-intel-placement">${esc(h.placement)}</span>
        <span class="angle-intel-pub">${esc(h.publisher)}</span>
        <span style="color:${roasColor(h.roas)};font-weight:700;font-size:10px;white-space:nowrap">${fmtRoas(h.roas)}</span>
      </div>`).join('')}
    </div>` : ''}
  </div>`).join('')}
</div>` : ''}

<!-- Per-issuer pages -->
${issuerPages}

</body>
</html>`;
}

// ── Route handler ─────────────────────────────────────────────────────────────

export async function GET(req: NextRequest) {
  if (isDemoMode) {
    return NextResponse.json({ error: 'Digest generation is disabled in demo mode.' }, { status: 404 });
  }

  try {
    const params = req.nextUrl.searchParams;
    const dateRange = params.get('dateRange') ?? '7d';
    const startParam = params.get('startDate') ?? '';
    const endParam = params.get('endDate') ?? '';

    const today = new Date();
    today.setHours(23, 59, 59, 999);
    let startDate: Date;
    let endDate: Date = today;
    let dateLabel: string;

    if (dateRange === '30d') {
      startDate = new Date(today); startDate.setDate(today.getDate() - 30); startDate.setHours(0, 0, 0, 0);
      dateLabel = `Last 30 Days (${fmtDate(startDate)} – ${fmtDate(today)})`;
    } else if (dateRange === 'custom' && startParam && endParam) {
      startDate = parseDate(startParam) ?? new Date(today); startDate.setHours(0, 0, 0, 0);
      endDate = parseDate(endParam) ?? today; endDate.setHours(23, 59, 59, 999);
      dateLabel = `${fmtDate(startDate)} – ${fmtDate(endDate)}`;
    } else {
      startDate = new Date(today); startDate.setDate(today.getDate() - 7); startDate.setHours(0, 0, 0, 0);
      dateLabel = `Last 7 Days (${fmtDate(startDate)} – ${fmtDate(today)})`;
    }

    const [allDisRows, allCaRows] = await Promise.all([
      fetchDISRows(),
      fetchContentAnalysisRows(),
    ]);

    const disRows = allDisRows.filter(r => inRange(r.date, startDate, endDate));
    const caRows = allCaRows.filter(r => inRange(r.date, startDate, endDate));

    if (disRows.length === 0 && caRows.length === 0) {
      return NextResponse.json({ error: 'No data found for the selected date range.' }, { status: 404 });
    }

    const groups = groupByIssuer(disRows, caRows);
    const baseDigests = Array.from(groups.entries())
      .map(([issuer, { dis, ca }]) => buildIssuerDigest(issuer, dis, ca))
      .filter(d => d.sends > 0)
      .sort((a, b) => b.spend - a.spend);

    let digests: IssuerDigest[];
    let narratives: Narratives | null = null;

    if (process.env.ANTHROPIC_API_KEY && baseDigests.length > 0) {
      const [enrichResult, narrativeResult] = await Promise.allSettled([
        enrichWithAI(baseDigests, dateLabel),
        generateNarratives(baseDigests, dateLabel),
      ]);
      digests = enrichResult.status === 'fulfilled'
        ? enrichResult.value
        : baseDigests.map(d => ({ ...d, aiInsight: '', aiRecommendations: [] }));
      if (enrichResult.status === 'rejected') console.error('[digest] enrichWithAI failed:', enrichResult.reason);
      if (narrativeResult.status === 'fulfilled') narratives = narrativeResult.value;
      else console.error('[digest] generateNarratives failed:', narrativeResult.reason);
    } else {
      digests = baseDigests.map(d => ({ ...d, aiInsight: '', aiRecommendations: [] }));
    }

    const angleIntel = buildAngleIntel(caRows, disRows);
    const generatedDate = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    const html = buildHTML(digests, dateLabel, generatedDate, narratives, angleIntel);

    return new Response(html, {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    console.error('[digest] error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to generate digest' },
      { status: 500 },
    );
  }
}
