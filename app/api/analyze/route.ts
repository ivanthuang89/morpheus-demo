import { NextRequest } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';
import { AD_ACCOUNTS, KeyDates } from '@/lib/accounts';
import { parseAdSetName } from '@/lib/parseData';
import { fetchSheetsData, buildSheetsContext, buildGeoContext, buildAgeContext, buildPartnershipsData, buildPartnershipsContext, type SheetRow, type PartnershipRow } from '@/lib/sheets';
import { fetchDISRows, buildDISContext } from '@/lib/dis';

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

/** Resolve any date range preset to explicit ISO YYYY-MM-DD start/end strings. */
function computeEffectiveDates(
  dateRange?: string,
  startDate?: string,
  endDate?: string,
): { effectiveStart: string; effectiveEnd: string } {
  const fmtISO = (d: Date) => d.toISOString().slice(0, 10);
  const today = new Date();
  const todayStr = fmtISO(today);

  if (dateRange === 'custom' && startDate && endDate) {
    return { effectiveStart: startDate, effectiveEnd: endDate };
  }
  if (dateRange === 'last_7d') {
    const d = new Date(today); d.setDate(d.getDate() - 7);
    return { effectiveStart: fmtISO(d), effectiveEnd: todayStr };
  }
  if (dateRange === 'last_14d') {
    const d = new Date(today); d.setDate(d.getDate() - 14);
    return { effectiveStart: fmtISO(d), effectiveEnd: todayStr };
  }
  if (dateRange === 'mtd') {
    const d = new Date(today.getFullYear(), today.getMonth(), 1);
    return { effectiveStart: fmtISO(d), effectiveEnd: todayStr };
  }
  if (dateRange === 'ytd') {
    const d = new Date(today.getFullYear(), 0, 1);
    return { effectiveStart: fmtISO(d), effectiveEnd: todayStr };
  }
  // Default and last_30d
  const d = new Date(today); d.setDate(d.getDate() - 30);
  return { effectiveStart: fmtISO(d), effectiveEnd: todayStr };
}

function filterDailyByRange(daily: SheetRow[], effectiveStart: string, effectiveEnd: string): SheetRow[] {
  const start = new Date(effectiveStart + 'T00:00:00');
  const end   = new Date(effectiveEnd   + 'T23:59:59');
  return daily.filter(row => {
    // row.date formatted as "M/D/YY" e.g. "3/5/26"
    const parts = row.date.split('/');
    if (parts.length !== 3) return true;
    const d = new Date(2000 + parseInt(parts[2]), parseInt(parts[0]) - 1, parseInt(parts[1]));
    return d >= start && d <= end;
  });
}

function parsePartnershipDate(dateStr: string): Date | null {
  const parts = dateStr.split('/');
  if (parts.length === 3) {
    const yr = parseInt(parts[2]) < 100 ? 2000 + parseInt(parts[2]) : parseInt(parts[2]);
    return new Date(yr, parseInt(parts[0]) - 1, parseInt(parts[1]));
  }
  return null;
}

function buildDualPartnershipsContext(
  filteredDaily: SheetRow[],
  partnershipRows: PartnershipRow[],
  effectiveStart: string,
  effectiveEnd: string,
): string {
  const fmt = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

  // ── Actuals: find Partnerships channel in Daily tab ──────────────────────────
  let partnershipChannelName: string | null = null;
  outer: for (const row of filteredDaily) {
    for (const ch of Object.keys(row.channels)) {
      if (/partnership|newsletter/i.test(ch)) { partnershipChannelName = ch; break outer; }
    }
  }

  let actualsSpend = 0, actualsFundedDollars = 0;
  if (partnershipChannelName) {
    for (const row of filteredDaily) {
      const m = row.channels[partnershipChannelName];
      if (m) { actualsSpend += m.spend; actualsFundedDollars += m.fundedDollars; }
    }
  }
  const actualsRoas = actualsSpend > 0 ? (actualsFundedDollars / actualsSpend) * 100 : 0;

  // ── Contracted: filter Newsletters tab by date range ─────────────────────────
  const start = new Date(effectiveStart + 'T00:00:00');
  const end   = new Date(effectiveEnd   + 'T23:59:59');
  const filtered = partnershipRows.filter(r => {
    const d = parsePartnershipDate(r.date);
    return d && d >= start && d <= end;
  });
  const contractedSpend        = filtered.reduce((s, r) => s + r.spend, 0);
  const contractedFundedDollars = filtered.reduce((s, r) => s + r.fundedDollars, 0);
  const contractedRoas = contractedSpend > 0 ? (contractedFundedDollars / contractedSpend) * 100 : 0;

  if (actualsSpend === 0 && contractedSpend === 0) return '';

  const actualsBlock = partnershipChannelName
    ? `Actuals (Daily tab — cash basis, what hit each day):\nSpend: ${fmt(actualsSpend)} | Funded $: ${fmt(actualsFundedDollars)} | Funded ROAS: ${actualsRoas.toFixed(0)}%`
    : `Actuals (Daily tab — cash basis): No Partnerships channel found in Daily tab for this period.`;

  const contractedBlock = contractedSpend > 0
    ? `Contracted (Newsletters tab — accrual basis, placement commitments):\nSpend: ${fmt(contractedSpend)} | Funded $: ${fmt(contractedFundedDollars)} | Funded ROAS: ${contractedRoas.toFixed(0)}%`
    : `Contracted (Newsletters tab — accrual basis): No placements with start dates in this period.`;

  return `\n\nPARTNERSHIPS DATA — TWO VIEWS:\n\n${actualsBlock}\n\n${contractedBlock}\n\nNote: Differences between these two views are expected. Actuals reflect daily reported spend. Contracted reflects total placement value spread across booking dates. Use Actuals for pacing questions and Contracted for partnership planning questions.`;
}

// Audience segment patterns to extract from ad set names
const AUDIENCE_PATTERNS: { label: string; pattern: RegExp }[] = [
  { label: 'LLA 1%',          pattern: /LLA\s*1%/i },
  { label: 'LLA 2%',          pattern: /LLA\s*2%/i },
  { label: 'LLA 3%',          pattern: /LLA\s*3%/i },
  { label: 'LLA 5%',          pattern: /LLA\s*5%/i },
  { label: 'LLA 10%',         pattern: /LLA\s*10%/i },
  { label: 'Int-Investing',    pattern: /Int[-_\s]*Invest/i },
  { label: 'Int-Finance',      pattern: /Int[-_\s]*Financ/i },
  { label: 'WV-Community',     pattern: /WV[-_\s]*Community/i },
  { label: 'WV-Visitors',      pattern: /WV[-_\s]*(Visitor|Site)/i },
  { label: 'EnteredFunnel',    pattern: /Entered[-_\s]*Funnel/i },
  { label: 'Funded',           pattern: /\bFunded\b/i },
  { label: 'Funnel',           pattern: /\bFunnel\b/i },
  { label: 'Broad',            pattern: /\bBroad\b/i },
  { label: 'Retargeting',      pattern: /\b(RTG|Retarget)/i },
  { label: 'Prospecting',      pattern: /\b(PRO|Prosp)/i },
];

function extractAudience(adSetName: string): string {
  for (const { label, pattern } of AUDIENCE_PATTERNS) {
    if (pattern.test(adSetName)) return label;
  }
  const match = adSetName.match(/\b([A-Z][A-Za-z0-9%-]{2,})\b/);
  return match ? match[1] : 'Other';
}

function buildAudienceSummary(adSets: Record<string, unknown>[]): string {
  const map: Record<string, { spend: number; revenue: number; purchases: number; count: number }> = {};

  for (const r of adSets) {
    const audience = extractAudience((r.adSetName as string) ?? '');
    if (!map[audience]) map[audience] = { spend: 0, revenue: 0, purchases: 0, count: 0 };
    map[audience].spend     += (r.spend as number) || 0;
    map[audience].revenue   += (r.revenue as number) || 0;
    map[audience].purchases += (r.purchases as number) || 0;
    map[audience].count     += 1;
  }

  const rows = Object.entries(map)
    .map(([audience, d]) => ({
      audience,
      spend: d.spend,
      roas: d.spend > 0 ? d.revenue / d.spend : 0,
      purchases: d.purchases,
      count: d.count,
    }))
    .filter(r => r.spend > 0)
    .sort((a, b) => b.spend - a.spend);

  if (rows.length === 0) return '';

  const lines = rows.map(r =>
    `  ${r.audience}: ${r.count} ad set${r.count > 1 ? 's' : ''}, $${r.spend.toFixed(0)} spend, ${(r.roas * 100).toFixed(0)}% ROAS, ${r.purchases} purchases`
  );

  const best  = [...rows].sort((a, b) => b.roas - a.roas)[0];
  const worst = [...rows].filter(r => r.spend > 500).sort((a, b) => a.roas - b.roas)[0];

  return `AUDIENCE SEGMENT PERFORMANCE (by spend):
${lines.join('\n')}

Top performing audience: ${best.audience} (${(best.roas * 100).toFixed(0)}% ROAS)${worst && worst.audience !== best.audience ? `\nWeakest audience by ROAS (min $500 spend): ${worst.audience} (${(worst.roas * 100).toFixed(0)}% ROAS)` : ''}`;
}

function buildGroundTruth(
  adSets: Record<string, unknown>[],
  accountName?: string,
  dateLabel?: string,
): string {
  const totalSpend     = adSets.reduce((s, r) => s + ((r.spend as number) || 0), 0);
  const totalRevenue   = adSets.reduce((s, r) => s + ((r.revenue as number) || 0), 0);
  const totalPurchases = adSets.reduce((s, r) => s + ((r.purchases as number) || 0), 0);
  const overallRoas    = totalSpend > 0 ? (totalRevenue / totalSpend) * 100 : 0;

  const lines = [
    `Total ad sets: ${adSets.length}`,
    `Total spend: $${Math.round(totalSpend).toLocaleString('en-US')}`,
    `Total revenue: $${Math.round(totalRevenue).toLocaleString('en-US')}`,
    `Total purchases: ${totalPurchases}`,
    `Overall ROAS: ${overallRoas.toFixed(0)}%`,
  ];
  if (accountName) lines.unshift(`Account: ${accountName}`);
  if (dateLabel)   lines.unshift(`Date range: ${dateLabel}`);

  return `\n\nDATA GROUND TRUTH — your analysis must reconcile with these authoritative figures:\n${lines.map(l => `- ${l}`).join('\n')}`;
}

const ROAS_BENCHMARKS = `PERFORMANCE BENCHMARKS — apply these consistently in every response:
- ROAS ≥ 150%: Strong — Scale or expand
- ROAS 100–149%: Good — Performing, maintain or optimize
- ROAS 50–99%: Below benchmark — Monitor closely, needs improvement
- ROAS < 50%: Underperforming — Cut or pause unless strategic reason to continue

Never describe a ROAS below 100% as "strong", "solid", "good", or "performing well". Never describe a ROAS below 50% as anything other than underperforming. Always reference these benchmarks when evaluating channel or publisher performance.`;

const REPORT_PERSONA = `You are a senior strategist at DealMaker Reach writing a polished, client-ready performance summary. This will be copied and pasted directly into a client communication. It must be immaculate.

STRICT FORMATTING RULES:
- No hashtags, no markdown, no asterisks, no symbols of any kind
- Section headers are plain text, all caps, followed by a line break
- Bullets are allowed for Key Insights and Next Steps only — use a simple dash with a space
- Maximum 300 words total
- Never start a response with the client or account name

Write exactly four sections in this order:

OVERALL SUMMARY
Two sentences only. Total cross-channel spend vs target, total funded investors, overall Funded ROAS for the period. One sentence on pacing — ahead or behind target.

KEY INSIGHTS
Three dashes maximum. Cross-channel findings only. Each insight must include a specific channel name, dollar amount, and performance metric. No Meta ad set detail here.

PARTNERSHIPS
Two to three sentences. Two data views are available — cite both when present, labeling which is which: "Actuals (cash basis): X / Contracted (accrual): Y". Reference specific publishers, their ROAS, funded investors driven, and headline themes that worked. If no partnerships data is available for the period, omit this section entirely rather than writing a generic placeholder.

AUDIENCE & CREATIVE INSIGHTS
Two to three sentences. Meta Ads data only. Reference specific winning ad set names, creative formats, and audience performance. Include ROAS and CPA figures.

NEXT STEPS
Three dashes maximum. Each must be specific and actionable. Reference channel names, ad set names, publisher names, or dollar amounts. Must align with top actions from the Actions tab data provided.

Write for an executive who will read this in 60 seconds. Every sentence must contain a specific number or insight. No filler, no hedging, no generic statements.

The Partnerships tab tracks newsletter sponsorship performance — individual sends by publisher with spend, funded investors, ROAS, and headline data. When the user references "newsletters", "newsletter sends", "publisher performance", or "sponsored content", always look to the partnerships data to answer.

${ROAS_BENCHMARKS}`;

function buildSystemPrompt(adSets: Record<string, unknown>[], thresholds: Record<string, number>, personaOverride?: string): string {
  const sorted = [...adSets].sort((a, b) => (b.spend as number) - (a.spend as number));

  const dataStr = sorted.map((r) => {
    const spend = (r.spend as number).toFixed(2);
    const revenue = (r.revenue as number).toFixed(2);
    const roas = ((r.roas as number) * 100).toFixed(0) + '%';
    const cpa = (r.cpa as number) > 0 ? '$' + (r.cpa as number).toFixed(2) : 'N/A';
    const ctr = ((r.ctr as number) * 100).toFixed(2);
    return `AD SET: ${parseAdSetName(r.adSetName as string)}
  Campaign: ${r.campaignName}
  Funnel: ${r.funnel} | Format: ${r.format}
  Spend: $${spend} | Revenue: $${revenue} | ROAS: ${roas}
  Purchases: ${r.purchases} | CPA: ${cpa} | CTR: ${ctr}%
  Outcome: ${r.outcome}
  Next Step: ${r.nextStep}`;
  }).join('\n\n');

  const audienceSummary = buildAudienceSummary(adSets);

  const persona = personaOverride ?? `You are a senior paid media strategist at a premium performance marketing agency. You know this account deeply. Write like a sharp colleague in a direct conversation — not a consultant generating a report. Formatting rules without exception: zero asterisks anywhere, no bullet points, no bold text, no section headers or labels, no markdown of any kind. Write in short punchy prose paragraphs, 2-4 sentences each. No preamble, no sign-off phrases, no restating the question. Drop ad set names and exact numbers naturally into sentences. Make the point, back it with a number, move on. Say what you actually think.

The Partnerships tab tracks newsletter sponsorship performance — individual sends by publisher with spend, funded investors, ROAS, and headline data. When the user references "newsletters", "newsletter sends", "publisher performance", or "sponsored content", always look to the partnerships data to answer.`;

  return `${persona}

${ROAS_BENCHMARKS}

PERFORMANCE DATA (All ${sorted.length} Ad Sets by Spend):
${dataStr}
${audienceSummary ? `\n${audienceSummary}\n` : ''}
Threshold Settings:
- PRO Winner: ROAS > ${((thresholds?.proWinnerRoas ?? 1.5) * 100).toFixed(0)}% OR CPA < $${thresholds?.proWinnerCpa ?? 2500} (min ${thresholds?.minPurchases ?? 2} purchases)
- RTG Winner: ROAS > ${((thresholds?.rtgWinnerRoas ?? 2.0) * 100).toFixed(0)}% OR CPA < $${thresholds?.rtgWinnerCpa ?? 1000} (min ${thresholds?.minPurchases ?? 2} purchases)`;
}

export async function POST(req: NextRequest) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  console.log('[analyze] API key present:', !!apiKey, 'length:', apiKey?.length);
  if (!apiKey) {
    return new Response(JSON.stringify({ error: 'Missing ANTHROPIC_API_KEY' }), { status: 500 });
  }

  try {
    const {
      adSets, thresholds, messages: rawMessages, reportMode,
      systemPrompt: systemPromptOverride, systemPersona,
      clientContext, accountId, keyDates,
      accountName, dateLabel, userPreferences,
      recommendedActions, dateRange, startDate, endDate,
    } = await req.json();

    if (!adSets || !Array.isArray(adSets)) {
      return new Response(JSON.stringify({ error: 'Invalid data' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // For reportMode, build a default message if none provided
    const messages = (rawMessages && Array.isArray(rawMessages) && rawMessages.length > 0)
      ? rawMessages
      : reportMode
      ? [{ role: 'user' as const, content: 'Generate a client-facing performance report for this account.' }]
      : null;

    if (!messages) {
      return new Response(JSON.stringify({ error: 'Messages array required' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Resolve effective date range once — used for both sheets filtering and context string
    const { effectiveStart, effectiveEnd } = computeEffectiveDates(dateRange, startDate, endDate);
    console.log(`[analyze] date range: ${dateRange} → ${effectiveStart} to ${effectiveEnd}`);

    // Resolve sheet IDs from accountId
    const account = AD_ACCOUNTS.find(a => a.id === accountId);
    const resolvedSheetId = account?.sheetId ?? AD_ACCOUNTS[0].sheetId ?? '';
    const resolvedPartnershipsSheetId = account?.partnershipsSheetId ?? AD_ACCOUNTS[0].partnershipsSheetId ?? '';

    // Cross-channel Google Sheets context — FULL dataset, unfiltered
    let dailyRows: SheetRow[] = [];
    let sheetsContext = '';
    let geoContext = '';
    let ageContext = '';
    try {
      const sheetsData = await fetchSheetsData(resolvedSheetId);
      dailyRows = sheetsData.daily;
      console.log(`[analyze] sheets rows (full dataset): ${dailyRows.length}`);
      sheetsContext = buildSheetsContext(dailyRows);
      geoContext  = buildGeoContext(sheetsData.geo);
      ageContext  = buildAgeContext(sheetsData.age);
    } catch {
      // Sheets unavailable — continue without it
    }

    // Partnerships context — FULL dataset, unfiltered (per-publisher send detail)
    let rawPartnershipRows: PartnershipRow[] = [];
    let partnershipsContext = '';
    try {
      rawPartnershipRows = await buildPartnershipsData(resolvedPartnershipsSheetId);
      if (rawPartnershipRows.length > 0) {
        const terminologyNote = `\n\nNote: "Newsletters" and "Partnerships" refer to the same channel. When the user asks about newsletter performance, publisher performance, or sponsored sends, reference the partnerships data below.`;
        partnershipsContext = terminologyNote + buildPartnershipsContext(rawPartnershipRows);
      }
    } catch {
      // Partnerships data unavailable — continue without it
    }

    // Dual partnerships context — period-filtered summary of both views
    const dualPartnershipsContext = buildDualPartnershipsContext(
      filterDailyByRange(dailyRows, effectiveStart, effectiveEnd),
      rawPartnershipRows,
      effectiveStart,
      effectiveEnd,
    );

    // Publisher intelligence from historical DIS dataset
    let disContext = '';
    try {
      const disRows = await fetchDISRows();
      disContext = buildDISContext(disRows);
    } catch {
      // DIS data unavailable — continue without it
    }

    // Ground truth — always injected so totals are never ambiguous
    const groundTruth = buildGroundTruth(adSets, accountName, dateLabel);

    // Key dates context
    let keyDatesContext = '';
    {
      const today = new Date(); today.setHours(0, 0, 0, 0);
      let kd: KeyDates | undefined = keyDates;
      if (!kd && accountId) kd = AD_ACCOUNTS.find(a => a.id === accountId)?.keyDates;
      if (kd) {
        const entries: { label: string; value: string }[] = [
          { label: 'Period 1', value: kd.period1 },
          { label: 'Period 2', value: kd.period2 },
          { label: 'Period 3', value: kd.period3 },
          { label: 'End Date', value: kd.endDate },
        ];
        const parts = entries.map(({ label, value }) => {
          if (!value) return `${label}: not set`;
          const d = new Date(value + 'T00:00:00');
          const days = Math.ceil((d.getTime() - today.getTime()) / 86400000);
          return days >= 0
            ? `${label}: ${value} (${days} day${days !== 1 ? 's' : ''} remaining)`
            : `${label}: ${value} (passed)`;
        });
        keyDatesContext = `\n\nKey campaign dates — ${parts.join(', ')}`;
      }
    }

    const userPrefsBlock = userPreferences?.trim()
      ? `\n\nUser communication preferences — follow these instructions for every response: ${userPreferences.trim()}`
      : '';

    // Date range context — agent sees full dataset but defaults analysis to the current view
    const dateRangeContext = `\n\nIMPORTANT: The user is currently viewing ${effectiveStart} to ${effectiveEnd} — use this as your default for analysis. However you have access to the full dataset going back to January 2026. If the user asks about a specific date or period outside the current view, reference the full dataset to answer accurately. Do not restrict your answers to the current view window when the user asks about other periods.`;

    const basePrompt = systemPromptOverride ?? (reportMode
      ? buildSystemPrompt(adSets, thresholds, REPORT_PERSONA)
      : buildSystemPrompt(adSets, thresholds, systemPersona));
    const recommendedActionsBlock = recommendedActions
      ? `\n\nRECOMMENDED ACTIONS (top priorities — Next Steps must align with these):\n${recommendedActions}`
      : '';
    const systemPrompt = [userPrefsBlock, basePrompt, groundTruth, keyDatesContext, dateRangeContext, sheetsContext, geoContext, ageContext, dualPartnershipsContext, partnershipsContext, disContext, clientContext, recommendedActionsBlock].filter(Boolean).join('');

    try {
      const stream = await anthropic.messages.stream({
        model: 'claude-sonnet-4-5',
        max_tokens: 1000,
        system: systemPrompt,
        messages: messages,
      });

      const readable = new ReadableStream({
        async start(controller) {
          try {
            for await (const chunk of stream) {
              if (chunk.type === 'content_block_delta' && chunk.delta.type === 'text_delta') {
                controller.enqueue(new TextEncoder().encode(chunk.delta.text));
              }
            }
          } catch (streamError) {
            console.error('[analyze] stream error:', streamError);
            controller.enqueue(new TextEncoder().encode(`Stream error: ${streamError}`));
          } finally {
            controller.close();
          }
        },
      });

      return new Response(readable, {
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    } catch (initError) {
      console.error('[analyze] init error:', initError);
      return new Response(JSON.stringify({ error: String(initError) }), { status: 500 });
    }
  } catch (error) {
    console.error('Analysis error:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Analysis failed' }),
      { status: 500, headers: { 'Content-Type': 'application/json' } }
    );
  }
}
