import { NextRequest, NextResponse } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';
import { google } from 'googleapis';
import { fetchDISRows, getDisAuth } from '@/lib/dis';
import type { DisRow } from '@/lib/dis';
import type { ContentAnalysisRow } from '@/app/api/content-analysis/route';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const PDFDocument = require('pdfkit');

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

// ── Content Analysis fetch (fresh, no UI cache) ───────────────────────────────

async function fetchContentAnalysisRows(): Promise<ContentAnalysisRow[]> {
  const sheetId = process.env.CONTENT_ANALYSIS_SHEET_ID;
  if (!sheetId) return [];
  const auth = getDisAuth(['https://www.googleapis.com/auth/spreadsheets.readonly']);
  const sheets = google.sheets({ version: 'v4', auth });
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: sheetId,
    range: 'Content Analysis!A:L',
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
      converted: r[5]?.toString().trim() ?? '',
      angle: r[6]?.toString().trim() ?? '',
      proofPoints: r[7]?.toString().trim() ?? '',
      ctaFraming: r[8]?.toString().trim() ?? '',
      tone: r[9]?.toString().trim() ?? '',
      pdfUrl: r[10]?.toString().trim() ?? '',
      placementText: r[11]?.toString().trim() ?? '',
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

  // Top 3 placements by ROAS
  const placementMap = new Map<string, { publisher: string; date: string; spend: number; funded: number; fundedDollars: number }>();
  for (const r of dis) {
    const key = `${r.placement}||${r.publisher}||${r.date}`;
    if (!placementMap.has(key)) placementMap.set(key, { publisher: r.publisher, date: r.date, spend: 0, funded: 0, fundedDollars: 0 });
    const p = placementMap.get(key)!;
    p.spend += r.spend; p.funded += r.funded; p.fundedDollars += r.fundedDollars;
  }
  const topPlacements = Array.from(placementMap.entries())
    .map(([key, d]) => ({
      placement: key.split('||')[0],
      publisher: d.publisher,
      date: d.date,
      spend: d.spend,
      funded: d.funded,
      fundedDollars: d.fundedDollars,
      roas: d.spend > 0 ? (d.fundedDollars / d.spend) * 100 : 0,
    }))
    .filter(p => p.roas > 0)
    .sort((a, b) => b.roas - a.roas)
    .slice(0, 3);

  // Publisher performance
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

  // Angle performance (from Content Analysis)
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
    model: 'claude-sonnet-4-5',
    max_tokens: 2048,
    messages: [{ role: 'user', content: prompt }],
  });

  const text = response.content[0].type === 'text' ? response.content[0].text.trim() : '[]';
  let aiResults: { issuer: string; insight: string; recommendations: string[] }[] = [];
  try {
    const clean = text.replace(/```json\n?/gi, '').replace(/```\n?/gi, '').trim();
    const start = clean.indexOf('[');
    const end = clean.lastIndexOf(']');
    if (start !== -1 && end > start) aiResults = JSON.parse(clean.substring(start, end + 1));
  } catch { /* fall through — empty insights */ }

  const aiMap = new Map(aiResults.map(r => [r.issuer, r]));
  return issuers.map(iss => ({
    ...iss,
    aiInsight: aiMap.get(iss.issuer)?.insight ?? '',
    aiRecommendations: aiMap.get(iss.issuer)?.recommendations ?? [],
  }));
}

// ── PDF builder ───────────────────────────────────────────────────────────────

const BRAND_AMBER = '#F59E0B';
const DARK_BG = '#18181B';
const CARD_BG = '#27272A';
const TEXT_WHITE = '#F4F4F5';
const TEXT_MUTED = '#A1A1AA';
const TEXT_DIM = '#71717A';
const BORDER = '#3F3F46';
const GREEN = '#34D399';
const RED = '#F87171';

function buildPDF(
  issuers: IssuerDigest[],
  dateLabel: string,
  generatedDate: string,
): Buffer {
  const doc = new PDFDocument({ size: 'A4', margin: 0, autoFirstPage: false });
  const buffers: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => buffers.push(chunk));

  const W = 595.28;
  const H = 841.89;
  const PAD = 36;
  const COL = W - PAD * 2;

  function addPage() {
    doc.addPage();
    // Dark background
    doc.rect(0, 0, W, H).fill(DARK_BG);
    return { y: PAD };
  }

  function drawHeader(ctx: { y: number }, title: string, subtitle?: string) {
    doc.fontSize(18).fillColor(TEXT_WHITE).font('Helvetica-Bold').text(title, PAD, ctx.y, { width: COL });
    ctx.y += 26;
    if (subtitle) {
      doc.fontSize(10).fillColor(TEXT_MUTED).font('Helvetica').text(subtitle, PAD, ctx.y, { width: COL });
      ctx.y += 16;
    }
    // Amber divider line
    doc.rect(PAD, ctx.y, COL, 1.5).fill(BRAND_AMBER);
    ctx.y += 10;
  }

  function drawLabel(ctx: { y: number }, label: string, value: string, x: number, colW: number, valueColor?: string) {
    doc.fontSize(8).fillColor(TEXT_MUTED).font('Helvetica').text(label, x, ctx.y, { width: colW });
    doc.fontSize(13).fillColor(valueColor ?? TEXT_WHITE).font('Helvetica-Bold').text(value, x, ctx.y + 11, { width: colW });
    return ctx.y + 32;
  }

  function drawSectionTitle(ctx: { y: number }, title: string) {
    doc.fontSize(9).fillColor(BRAND_AMBER).font('Helvetica-Bold').text(title.toUpperCase(), PAD, ctx.y, { width: COL, characterSpacing: 0.8 });
    ctx.y += 14;
    doc.rect(PAD, ctx.y, COL, 0.5).fill(BORDER);
    ctx.y += 8;
  }

  function roasColor(r: number) { return r >= 150 ? GREEN : r >= 100 ? BRAND_AMBER : RED; }

  // ── Cover page ──────────────────────────────────────────────────────────────
  const cv = addPage();

  // Amber accent stripe at top
  doc.rect(0, 0, W, 6).fill(BRAND_AMBER);

  cv.y = 160;
  doc.fontSize(10).fillColor(BRAND_AMBER).font('Helvetica-Bold')
    .text('DEALMAKER REACH', PAD, cv.y, { width: COL, align: 'center', characterSpacing: 2 });
  cv.y += 20;
  doc.fontSize(28).fillColor(TEXT_WHITE).font('Helvetica-Bold')
    .text('Creative Intelligence Digest', PAD, cv.y, { width: COL, align: 'center' });
  cv.y += 40;
  doc.fontSize(14).fillColor(TEXT_MUTED).font('Helvetica')
    .text(dateLabel, PAD, cv.y, { width: COL, align: 'center' });
  cv.y += 60;

  // Stats row
  const totalSpend = issuers.reduce((s, i) => s + i.spend, 0);
  const totalFundedDollars = issuers.reduce((s, i) => s + i.fundedDollars, 0);
  const totalFunded = issuers.reduce((s, i) => s + i.funded, 0);
  const totalSends = issuers.reduce((s, i) => s + i.sends, 0);
  const overallRoas = totalSpend > 0 ? (totalFundedDollars / totalSpend) * 100 : 0;

  const statsW = (COL - 12) / 4;
  const statLabels = [
    { label: 'Issuers', value: issuers.length.toString() },
    { label: 'Total Sends', value: totalSends.toString() },
    { label: 'Total Spend', value: fmtCurrency(totalSpend) },
    { label: 'Overall ROAS', value: fmtRoas(overallRoas) },
  ];
  statLabels.forEach((s, i) => {
    const x = PAD + i * (statsW + 4);
    doc.rect(x, cv.y, statsW, 56).fill(CARD_BG);
    doc.fontSize(8).fillColor(TEXT_MUTED).font('Helvetica').text(s.label, x + 8, cv.y + 10, { width: statsW - 16 });
    doc.fontSize(16).fillColor(TEXT_WHITE).font('Helvetica-Bold').text(s.value, x + 8, cv.y + 24, { width: statsW - 16 });
  });
  cv.y += 72;

  doc.fontSize(9).fillColor(TEXT_DIM).font('Helvetica')
    .text(`Generated ${generatedDate}`, PAD, cv.y, { width: COL, align: 'center' });

  // ── Portfolio overview page ─────────────────────────────────────────────────
  const ov = addPage();
  drawHeader(ov, 'Portfolio Overview', `${issuers.length} issuers · ${dateLabel}`);

  // Table header
  const cols = [
    { label: 'Issuer', x: PAD, w: 140 },
    { label: 'Sends', x: PAD + 140, w: 45 },
    { label: 'Spend', x: PAD + 185, w: 70 },
    { label: 'Funded $', x: PAD + 255, w: 70 },
    { label: 'Funded Inv.', x: PAD + 325, w: 60 },
    { label: 'ROAS', x: PAD + 385, w: 55 },
    { label: 'Top Publisher', x: PAD + 440, w: 83 },
  ];

  doc.rect(PAD, ov.y, COL, 18).fill(CARD_BG);
  cols.forEach(c => {
    doc.fontSize(8).fillColor(TEXT_MUTED).font('Helvetica-Bold').text(c.label, c.x + 4, ov.y + 5, { width: c.w - 4 });
  });
  ov.y += 18;

  const sorted = [...issuers].sort((a, b) => b.roas - a.roas);
  sorted.forEach((iss, idx) => {
    if (ov.y > H - 60) { Object.assign(ov, addPage()); }
    const rowH = 20;
    if (idx % 2 === 0) doc.rect(PAD, ov.y, COL, rowH).fill('#1F1F22');
    doc.rect(PAD, ov.y + rowH - 0.5, COL, 0.5).fill(BORDER);

    const topPub = iss.publishers[0]?.publisher ?? '—';
    const rowData = [
      { x: PAD, w: 140, val: iss.issuer, color: TEXT_WHITE },
      { x: PAD + 140, w: 45, val: iss.sends.toString(), color: TEXT_MUTED },
      { x: PAD + 185, w: 70, val: fmtCurrency(iss.spend), color: TEXT_MUTED },
      { x: PAD + 255, w: 70, val: fmtCurrency(iss.fundedDollars), color: TEXT_WHITE },
      { x: PAD + 325, w: 60, val: iss.funded.toString(), color: TEXT_WHITE },
      { x: PAD + 385, w: 55, val: fmtRoas(iss.roas), color: roasColor(iss.roas) },
      { x: PAD + 440, w: 83, val: topPub, color: TEXT_MUTED },
    ];
    rowData.forEach(d => {
      doc.fontSize(8).fillColor(d.color).font('Helvetica').text(d.val, d.x + 4, ov.y + 6, { width: d.w - 4, lineBreak: false });
    });
    ov.y += rowH;
  });

  // ── One page per issuer ─────────────────────────────────────────────────────
  for (const iss of sorted) {
    const pg = addPage();

    // Issuer name header
    doc.rect(0, 0, W, 6).fill(BRAND_AMBER);
    drawHeader(pg, iss.issuer, `${iss.sends} sends · ${dateLabel}`);

    // Scorecard
    const scW = (COL - 12) / 4;
    const scorecards = [
      { label: 'Total Spend', value: fmtCurrency(iss.spend) },
      { label: 'Funded $', value: fmtCurrency(iss.fundedDollars) },
      { label: 'Funded Investors', value: iss.funded.toString() },
      { label: 'Funded ROAS', value: fmtRoas(iss.roas), color: roasColor(iss.roas) },
    ];
    scorecards.forEach((s, i) => {
      const x = PAD + i * (scW + 4);
      doc.rect(x, pg.y, scW, 52).fill(CARD_BG);
      doc.fontSize(8).fillColor(TEXT_MUTED).font('Helvetica').text(s.label, x + 8, pg.y + 8, { width: scW - 16 });
      doc.fontSize(15).fillColor(s.color ?? TEXT_WHITE).font('Helvetica-Bold').text(s.value, x + 8, pg.y + 22, { width: scW - 16 });
    });
    pg.y += 62;

    // AI Insight
    if (iss.aiInsight) {
      doc.rect(PAD, pg.y, COL, 36).fill('#1C1917');
      doc.rect(PAD, pg.y, 3, 36).fill(BRAND_AMBER);
      doc.fontSize(8).fillColor(BRAND_AMBER).font('Helvetica-Bold').text('AI INSIGHT', PAD + 10, pg.y + 6, { width: COL - 20 });
      doc.fontSize(9).fillColor(TEXT_WHITE).font('Helvetica').text(iss.aiInsight, PAD + 10, pg.y + 18, { width: COL - 20, lineBreak: false });
      pg.y += 44;
    }

    // Top placements
    if (iss.topPlacements.length > 0) {
      drawSectionTitle(pg, 'Top Placements by ROAS');
      iss.topPlacements.forEach((p, i) => {
        doc.rect(PAD, pg.y, COL, 22).fill(i % 2 === 0 ? CARD_BG : '#1F1F22');
        doc.fontSize(8).fillColor(TEXT_WHITE).font('Helvetica-Bold').text(p.placement, PAD + 6, pg.y + 4, { width: 220, lineBreak: false });
        doc.fontSize(8).fillColor(TEXT_MUTED).font('Helvetica').text(p.publisher, PAD + 6, pg.y + 13, { width: 220, lineBreak: false });
        doc.fontSize(8).fillColor(TEXT_MUTED).font('Helvetica').text(fmtCurrency(p.spend), PAD + 230, pg.y + 4, { width: 70, lineBreak: false });
        doc.fontSize(8).fillColor(TEXT_WHITE).font('Helvetica').text(`${p.funded} funded`, PAD + 310, pg.y + 4, { width: 70, lineBreak: false });
        doc.fontSize(10).fillColor(roasColor(p.roas)).font('Helvetica-Bold').text(fmtRoas(p.roas), PAD + 390, pg.y + 6, { width: 80, lineBreak: false });
        pg.y += 22;
      });
      pg.y += 8;
    }

    // Angle performance (top 4)
    if (iss.angles.length > 0) {
      drawSectionTitle(pg, 'Angle Performance');
      const top4 = iss.angles.slice(0, 4);
      const colW2 = COL / top4.length - 4;
      top4.forEach((a, i) => {
        const x = PAD + i * (colW2 + 4);
        doc.rect(x, pg.y, colW2, 44).fill(CARD_BG);
        const label = a.angle.length > 22 ? a.angle.slice(0, 20) + '…' : a.angle;
        doc.fontSize(7).fillColor(TEXT_MUTED).font('Helvetica').text(label, x + 6, pg.y + 6, { width: colW2 - 12 });
        doc.fontSize(13).fillColor(roasColor(a.avgRoas)).font('Helvetica-Bold').text(fmtRoas(a.avgRoas), x + 6, pg.y + 18, { width: colW2 - 12 });
        doc.fontSize(7).fillColor(TEXT_DIM).font('Helvetica').text(`${a.sends} send${a.sends !== 1 ? 's' : ''}`, x + 6, pg.y + 34, { width: colW2 - 12 });
      });
      pg.y += 54;
    }

    // Publisher table (top 5)
    if (iss.publishers.length > 0) {
      drawSectionTitle(pg, 'Publisher Performance');
      const pubCols = [
        { label: 'Publisher', x: PAD, w: 180 },
        { label: 'Sends', x: PAD + 180, w: 50 },
        { label: 'Spend', x: PAD + 230, w: 80 },
        { label: 'Funded $', x: PAD + 310, w: 80 },
        { label: 'ROAS', x: PAD + 390, w: 133 },
      ];
      doc.rect(PAD, pg.y, COL, 16).fill(CARD_BG);
      pubCols.forEach(c => {
        doc.fontSize(7).fillColor(TEXT_MUTED).font('Helvetica-Bold').text(c.label, c.x + 4, pg.y + 5, { width: c.w - 4, lineBreak: false });
      });
      pg.y += 16;
      iss.publishers.slice(0, 5).forEach((p, i) => {
        if (i % 2 !== 0) doc.rect(PAD, pg.y, COL, 18).fill('#1F1F22');
        pubCols.forEach(c => {
          let val = '—'; let color = TEXT_MUTED;
          if (c.label === 'Publisher') { val = p.publisher; color = TEXT_WHITE; }
          else if (c.label === 'Sends') val = p.sends.toString();
          else if (c.label === 'Spend') val = fmtCurrency(p.spend);
          else if (c.label === 'Funded $') { val = fmtCurrency(p.fundedDollars); color = TEXT_WHITE; }
          else if (c.label === 'ROAS') { val = fmtRoas(p.roas); color = roasColor(p.roas); }
          doc.fontSize(8).fillColor(color).font('Helvetica').text(val, c.x + 4, pg.y + 5, { width: c.w - 4, lineBreak: false });
        });
        pg.y += 18;
      });
      pg.y += 8;
    }

    // AI Recommendations
    if (iss.aiRecommendations.length > 0) {
      if (pg.y > H - 120) { Object.assign(pg, addPage()); }
      drawSectionTitle(pg, 'Recommendations');
      iss.aiRecommendations.forEach((rec, i) => {
        doc.rect(PAD, pg.y, 3, 28).fill(BRAND_AMBER);
        doc.fontSize(8).fillColor(BRAND_AMBER).font('Helvetica-Bold').text(`${i + 1}.`, PAD + 10, pg.y + 2);
        doc.fontSize(8).fillColor(TEXT_WHITE).font('Helvetica').text(rec, PAD + 24, pg.y + 2, { width: COL - 28 });
        pg.y += doc.heightOfString(rec, { width: COL - 28 }) + 12;
      });
    }
  }

  doc.end();

  const buf = Buffer.concat(buffers);
  return buf;
}

// ── Route handler ─────────────────────────────────────────────────────────────

export async function GET(req: NextRequest) {
  try {
    const params = req.nextUrl.searchParams;
    const dateRange = params.get('dateRange') ?? '7d';
    const startParam = params.get('startDate') ?? '';
    const endParam = params.get('endDate') ?? '';

    // Resolve date range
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
      // default: 7d
      startDate = new Date(today); startDate.setDate(today.getDate() - 7); startDate.setHours(0, 0, 0, 0);
      dateLabel = `Last 7 Days (${fmtDate(startDate)} – ${fmtDate(today)})`;
    }

    // Fetch data
    const [allDisRows, allCaRows] = await Promise.all([
      fetchDISRows(),
      fetchContentAnalysisRows(),
    ]);

    // Filter by date range
    const disRows = allDisRows.filter(r => inRange(r.date, startDate, endDate));
    const caRows = allCaRows.filter(r => inRange(r.date, startDate, endDate));

    if (disRows.length === 0 && caRows.length === 0) {
      return NextResponse.json({ error: 'No data found for the selected date range.' }, { status: 404 });
    }

    // Group + aggregate
    const groups = groupByIssuer(disRows, caRows);
    const baseDigests = Array.from(groups.entries())
      .map(([issuer, { dis, ca }]) => buildIssuerDigest(issuer, dis, ca))
      .filter(d => d.sends > 0)
      .sort((a, b) => b.spend - a.spend);

    // AI enrichment (only if key present)
    let digests: IssuerDigest[];
    if (process.env.ANTHROPIC_API_KEY && baseDigests.length > 0) {
      digests = await enrichWithAI(baseDigests, dateLabel);
    } else {
      digests = baseDigests.map(d => ({ ...d, aiInsight: '', aiRecommendations: [] }));
    }

    // Build PDF
    const generatedDate = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    const pdfBuffer = buildPDF(digests, dateLabel, generatedDate);

    const filename = `Creative_Intelligence_Digest_${new Date().toISOString().slice(0, 10)}.pdf`;
    return new Response(new Uint8Array(pdfBuffer), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Content-Length': pdfBuffer.length.toString(),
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
