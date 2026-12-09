import { NextRequest } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';
import { google } from 'googleapis';
import { AD_ACCOUNTS, KeyDates } from '@/lib/accounts';
import { parseAdSetName } from '@/lib/parseData';
import { buildSheetsContext, buildGeoContext, buildPartnershipsData, buildPartnershipsContext, type SheetRow, type PartnershipRow, type GeoRow } from '@/lib/sheets';
import { fetchDailyPacingData, fetchGeoData, groupLookerDailyRows } from '@/lib/looker';
// TODO: restore age affinity scoring when Age Match sheet connection is fixed.
// import { buildAgeContext, type AgeRow } from '@/lib/sheets';
// import { fetchAgeData } from '@/lib/looker';
import { fetchDISRows, buildDISContext, buildDISIssuerContext, getDisAuth, type DisRow } from '@/lib/dis';
import { computeRoasTrend, computeBreakdown, computeOutlierImpact } from '@/lib/aggregates';
import { ANALYZE_ERROR_PREFIX } from '@/lib/types';
import { isDemoMode } from '@/lib/demo';
import { getDemoAnalyzeResponse, DEMO_ISSUER_MATCH_RESULTS, DEMO_PUBLISHER_MATCH_RESULTS } from '@/lib/demoData';

export const runtime = 'nodejs';
export const maxDuration = 300; // 5 minutes — DIS analyze can take 2+ min with large context

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// Agent calls (Planning Agent, matchmaker) build their own context server-side from
// Google Sheets data. Those fetches sit in front of the Anthropic call and are the
// actual reason a request can stall past Cloudflare's proxy timeout — cap them so a
// slow/hung Sheets read degrades gracefully instead of hanging the whole request.
const SHEETS_FETCH_TIMEOUT_MS = 20_000;
const AGENT_STREAM_TIMEOUT_MS = 25_000;

// Races a promise against a timeout, resolving to `null` (not rejecting) if the
// timeout wins, so callers can fall back to "no data" instead of hanging.
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T | null> {
  return Promise.race([
    promise,
    new Promise<null>(resolve => {
      setTimeout(() => {
        console.warn(`[analyze] ${label} exceeded ${ms}ms — continuing without it`);
        resolve(null);
      }, ms);
    }),
  ]);
}

// ── Planning Agent Phase B — aggregate tools ────────────────────────────────────
// Deterministic, computed aggregates (lib/aggregates.ts) exposed as Anthropic tools so
// the agent can get exact spend-weighted numbers for portfolio-level questions instead
// of eyeballing rows. Scoped ONLY to the Planning Agent's real chat turn (gated by the
// enableAggregateTools flag the client sets on that one call site) — the matchmaker's
// one-shot explain/follow-up calls are untouched and keep using the plain stream below.
const AGGREGATE_TOOL_DIMENSION_ENUM = ['publisher', 'category', 'issuer'] as const;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const aggregateTools: any[] = [
  {
    name: 'get_roas_trend',
    description:
      'Get EXACT, computed spend-weighted ROAS (sum of funded $ / sum of spend, never an average of per-row ROAS) grouped by year or month, across the send corpus. Use this for any question about ROAS trend over time ("how did ROAS trend 2025 vs 2026", "ROAS by month this year"). Optionally scope to one issuer, publisher, or send category. Quote the returned numbers exactly — do not recompute or estimate from context rows.',
    input_schema: {
      type: 'object',
      properties: {
        groupBy: { type: 'string', enum: ['year', 'month'], description: 'Defaults to year.' },
        issuer: { type: 'string', description: 'Optional — scope to sends for this issuer (loose/substring match).' },
        publisher: { type: 'string', description: 'Optional — scope to sends for this publisher.' },
        category: { type: 'string', description: 'Optional — scope to sends in this send category.' },
      },
    },
    run: async (input: { groupBy?: 'year' | 'month'; issuer?: string; publisher?: string; category?: string }) => {
      const result = await computeRoasTrend({ groupBy: input.groupBy ?? 'year', issuer: input.issuer, publisher: input.publisher, category: input.category });
      return JSON.stringify(result);
    },
    parse: (x: unknown) => x,
  },
  {
    name: 'get_breakdown',
    description:
      "Get EXACT, computed spend-weighted ROAS + spend share + send count grouped by publisher, category, or issuer. Use this for 'which publishers/categories/issuers carry or drag' questions, or to see the picture with one or more entities excluded (e.g. 'ex-Pacaso, what's the breakdown by publisher'). Optionally scope to one issuer, publisher, or category first. Quote the returned numbers exactly.",
    input_schema: {
      type: 'object',
      properties: {
        dimension: { type: 'string', enum: AGGREGATE_TOOL_DIMENSION_ENUM, description: 'What to group by.' },
        exclude: { type: 'array', items: { type: 'string' }, description: 'Optional — group values to exclude before computing (e.g. ["Pacaso"] to answer an "ex-Pacaso" question).' },
        limit: { type: 'number', description: 'Optional — max groups to return, sorted by spend descending.' },
        issuer: { type: 'string', description: 'Optional — scope to sends for this issuer before grouping.' },
        publisher: { type: 'string', description: 'Optional — scope to sends for this publisher before grouping.' },
        category: { type: 'string', description: 'Optional — scope to sends in this send category before grouping.' },
      },
      required: ['dimension'],
    },
    run: async (input: { dimension: 'publisher' | 'category' | 'issuer'; exclude?: string[]; limit?: number; issuer?: string; publisher?: string; category?: string }) => {
      const result = await computeBreakdown(input);
      return JSON.stringify(result);
    },
    parse: (x: unknown) => x,
  },
  {
    name: 'get_outlier_impact',
    description:
      "Quantify EXACTLY how much one issuer, publisher, or category drives an aggregate: returns the overall spend-weighted ROAS, the figure for that member alone, the figure with it REMOVED, and the resulting ROAS delta. Use this for 'how much of the difference/total is [big issuer]' or 'what changes if we exclude [X]' questions. Quote the returned numbers exactly.",
    input_schema: {
      type: 'object',
      properties: {
        dimension: { type: 'string', enum: AGGREGATE_TOOL_DIMENSION_ENUM, description: 'Which kind of entity "member" refers to.' },
        member: { type: 'string', description: 'The specific issuer/publisher/category to isolate, e.g. "Pacaso".' },
        issuer: { type: 'string', description: 'Optional — scope to sends for this issuer first.' },
        publisher: { type: 'string', description: 'Optional — scope to sends for this publisher first.' },
        category: { type: 'string', description: 'Optional — scope to sends in this send category first.' },
      },
      required: ['dimension', 'member'],
    },
    run: async (input: { dimension: 'issuer' | 'publisher' | 'category'; member: string; issuer?: string; publisher?: string; category?: string }) => {
      const result = await computeOutlierImpact(input);
      return JSON.stringify(result);
    },
    parse: (x: unknown) => x,
  },
];

// ── Module-level context cache ─────────────────────────────────────────────────
interface ContextCache {
  ts: number;
  daily: SheetRow[];
  geo: GeoRow[];
  // TODO: restore age affinity scoring when Age Match sheet connection is fixed.
  // age: AgeRow[];
  partnerships: PartnershipRow[];
  contentAnalysis: CaRow[];
}
const contextCacheMap = new Map<string, ContextCache>();
const CONTEXT_CACHE_TTL = 5 * 60 * 1000; // 5 minutes

// DIS rows cache — same 5-minute pattern as contextCacheMap above. fetchDISRows()
// takes no parameters (always the full cross-portfolio dataset), so there's a single
// cache entry; a Map keeps it consistent with the other context caches in this file.
const disResultCacheMap = new Map<string, { data: DisRow[]; ts: number }>();

async function fetchDISRowsCached(): Promise<DisRow[] | null> {
  const cacheKey = 'all';
  const cached = disResultCacheMap.get(cacheKey);
  if (cached && Date.now() - cached.ts < CONTEXT_CACHE_TTL) {
    console.log('[analyze] disResult cache hit');
    return cached.data;
  }
  console.log('[analyze] disResult cache miss — fetching');
  const data = await withTimeout(fetchDISRows().catch(() => null), SHEETS_FETCH_TIMEOUT_MS, 'fetchDISRows');
  if (data) disResultCacheMap.set(cacheKey, { data, ts: Date.now() });
  return data;
}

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

// ── Content Analysis fetch ────────────────────────────────────────────────────

const CA_SHEET_ID = '1hrApvNnLcRGQ3QeewRg9uKtwc270Rv1w5Q1tk22IeEw';

interface CaRow {
  date: string;
  publisher: string;
  issuer: string;
  placement: string;
  roas: number;
  angle: string;
  proofPoints: string;
  ctaFraming: string;
  tone: string;
  placementText: string;
}

function parseDateStr(s: string): Date | null {
  if (!s) return null;
  // M/D/YYYY or M/D/YY
  const mdy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (mdy) {
    const yr = parseInt(mdy[3]) < 100 ? 2000 + parseInt(mdy[3]) : parseInt(mdy[3]);
    return new Date(yr, parseInt(mdy[1]) - 1, parseInt(mdy[2]));
  }
  // YYYY-MM-DD
  const ymd = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (ymd) return new Date(parseInt(ymd[1]), parseInt(ymd[2]) - 1, parseInt(ymd[3]));
  return null;
}

async function fetchContentAnalysisRows(issuerName: string, publisherName: string, effectiveStart: string, effectiveEnd: string): Promise<CaRow[]> {
  if (!issuerName && !publisherName) return [];
  const auth = getDisAuth(['https://www.googleapis.com/auth/spreadsheets.readonly']);
  const sheets = google.sheets({ version: 'v4', auth });
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: CA_SHEET_ID,
    range: 'Content Analysis!A:L',
  });
  const SKIP = new Set(['unavailable', 'analysis_failed', '']);
  const issuerLower = issuerName.toLowerCase();
  const publisherLower = publisherName.toLowerCase();
  const rangeStart = new Date(effectiveStart + 'T00:00:00');
  const rangeEnd   = new Date(effectiveEnd   + 'T23:59:59');
  return (res.data.values ?? []).slice(1)
    .map(r => ({
      date: r[0]?.toString().trim() ?? '',
      publisher: r[1]?.toString().trim() ?? '',
      issuer: r[2]?.toString().trim() ?? '',
      placement: r[3]?.toString().trim() ?? '',
      roas: parseFloat(r[4]?.toString() ?? '0') || 0,
      angle: r[6]?.toString().trim() ?? '',
      proofPoints: r[7]?.toString().trim() ?? '',
      ctaFraming: r[8]?.toString().trim() ?? '',
      tone: r[9]?.toString().trim() ?? '',
      placementText: r[11]?.toString().trim() ?? '',
    }))
    .filter(r => {
      const rIssuer = r.issuer.toLowerCase();
      const rPublisher = r.publisher.toLowerCase();
      const issuerMatch = issuerLower && (rIssuer.includes(issuerLower) || issuerLower.includes(rIssuer));
      const publisherMatch = publisherLower && (rPublisher.includes(publisherLower) || publisherLower.includes(rPublisher));
      if (!issuerMatch && !publisherMatch) return false;
      if (SKIP.has(r.angle.toLowerCase())) return false;
      const d = parseDateStr(r.date);
      if (d && (d < rangeStart || d > rangeEnd)) return false;
      return true;
    })
    .sort((a, b) => b.roas - a.roas)
    .slice(0, 50);
}

// Full CA dataset cache — used by Planning Agent (not date-filtered)
let allCaCache: { data: CaRow[]; ts: number } | null = null;
const ALL_CA_CACHE_TTL = 10 * 60 * 1000;

async function fetchAllContentAnalysisRows(): Promise<CaRow[]> {
  if (allCaCache && Date.now() - allCaCache.ts < ALL_CA_CACHE_TTL) return allCaCache.data;
  const auth = getDisAuth(['https://www.googleapis.com/auth/spreadsheets.readonly']);
  const sheets = google.sheets({ version: 'v4', auth });
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: CA_SHEET_ID,
    range: 'Content Analysis!A:L',
  });
  const SKIP = new Set(['unavailable', 'analysis_failed', '']);
  const rows: CaRow[] = (res.data.values ?? []).slice(1)
    .map(r => ({
      date:          r[0]?.toString().trim() ?? '',
      publisher:     r[1]?.toString().trim() ?? '',
      issuer:        r[2]?.toString().trim() ?? '',
      placement:     r[3]?.toString().trim() ?? '',
      roas:          parseFloat(r[4]?.toString() ?? '0') || 0,
      angle:         r[6]?.toString().trim() ?? '',
      proofPoints:   r[7]?.toString().trim() ?? '',
      ctaFraming:    r[8]?.toString().trim() ?? '',
      tone:          r[9]?.toString().trim() ?? '',
      placementText: r[11]?.toString().trim() ?? '',
    }))
    .filter(r => r.issuer && r.publisher && !SKIP.has(r.angle.toLowerCase()));
  allCaCache = { data: rows, ts: Date.now() };
  return rows;
}

function buildAgentContentContext(caRows: CaRow[], disRows: DisRow[], opts: { issuerScoped: boolean } = { issuerScoped: true }): string {
  if (caRows.length === 0) return '';

  const toISO = (s: string): string => {
    const mdy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
    if (mdy) {
      const yr = parseInt(mdy[3]) < 100 ? 2000 + parseInt(mdy[3]) : parseInt(mdy[3]);
      return new Date(yr, parseInt(mdy[1]) - 1, parseInt(mdy[2])).toISOString().slice(0, 10);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    return '';
  };

  // Build lookup: publisher_lower -> [{isoDate, row}]
  const disByPub = new Map<string, { isoDate: string; row: DisRow }[]>();
  for (const r of disRows) {
    const key = r.publisher.toLowerCase();
    if (!disByPub.has(key)) disByPub.set(key, []);
    disByPub.get(key)!.push({ isoDate: r.isoDate, row: r });
  }

  const DAY_MS = 86400000;
  const matched = caRows.map(ca => {
    const caISO = toISO(ca.date);
    const caTime = caISO ? new Date(caISO + 'T00:00:00').getTime() : 0;
    const candidates = disByPub.get(ca.publisher.toLowerCase()) ?? [];
    let best: DisRow | null = null;
    let bestDelta = Infinity;
    for (const { isoDate, row } of candidates) {
      const delta = Math.abs(new Date(isoDate + 'T00:00:00').getTime() - caTime) / DAY_MS;
      if (delta <= 3 && delta < bestDelta) {
        const ik = row.client.toLowerCase();
        const cak = ca.issuer.toLowerCase();
        if (ik.includes(cak) || cak.includes(ik)) { best = row; bestDelta = delta; }
      }
    }
    return { ca, dis: best };
  });

  // Group by issuer
  const byIssuer = new Map<string, typeof matched>();
  for (const m of matched) {
    const issuer = m.ca.issuer || 'Unknown';
    if (!byIssuer.has(issuer)) byIssuer.set(issuer, []);
    byIssuer.get(issuer)!.push(m);
  }

  const sections: string[] = [];
  for (const [issuer, rows] of [...byIssuer.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const lines = rows.map(({ ca, dis }) => {
      const roas    = dis ? Math.round(dis.fundedRoas) : ca.roas;
      const spend   = dis ? `$${Math.round(dis.spend).toLocaleString()}` : 'n/a';
      const funded  = dis ? dis.funded : 'n/a';
      return `[${ca.date}] ${ca.publisher} | Headline/Placement: ${ca.placement} | ROAS: ${roas}% | Spend: ${spend} | Funded: ${funded}
  Angle: ${ca.angle}
  Proof Points: ${ca.proofPoints}
  CTA Framing: ${ca.ctaFraming}
  Tone: ${ca.tone}`;
    });
    sections.push(`${issuer.toUpperCase()}:\n${lines.join('\n\n')}`);
  }

  // No issuer was resolved for this query — this is a cross-issuer top-performer
  // sample, not content scoped to whichever issuer the user is asking about.
  // Say so explicitly so the model never passes off another issuer's content as
  // the queried issuer's just because both happen to appear in the same context.
  const scopeNote = opts.issuerScoped
    ? ''
    : `\n\nNOTE: No specific issuer was resolved for this query, so the sends below are the top performers across ALL issuers in the repository (${[...byIssuer.keys()].sort().join(', ')}) — this is NOT scoped to one issuer. Each section below is labeled with its own issuer. Never present one issuer's headlines, angles, or copy as if they belong to a different issuer, even if the user's question names a specific issuer.`;

  return `\n\nCONTENT REPOSITORY — Creative Intelligence by Issuer:${scopeNote}\n\n${sections.join('\n\n---\n\n')}`;
}

function buildContentAnalysisContext(rows: CaRow[]): string {
  if (rows.length === 0) return '';

  // Group by angle, preserving ROAS-descending order within each group
  const byAngle = new Map<string, CaRow[]>();
  for (const r of rows) {
    if (!byAngle.has(r.angle)) byAngle.set(r.angle, []);
    byAngle.get(r.angle)!.push(r);
  }

  const sections: string[] = [];
  for (const [angle, angleRows] of byAngle) {
    const avgRoas = angleRows.reduce((s, r) => s + r.roas, 0) / angleRows.length;
    const entries = angleRows.map(r =>
      `  [${r.date}] ${r.publisher} | ROAS: ${r.roas}%
  Proof Points: ${r.proofPoints}
  CTA Framing: ${r.ctaFraming}
  Tone: ${r.tone}
  Placement Text: ${r.placementText.slice(0, 400)}${r.placementText.length > 400 ? '...' : ''}`
    ).join('\n\n');
    sections.push(`Angle: ${angle} (avg ROAS: ${avgRoas.toFixed(0)}%, ${angleRows.length} send${angleRows.length !== 1 ? 's' : ''})\n${entries}`);
  }

  return `\n\nCONTENT ANALYSIS — NEWSLETTER PLACEMENT INTELLIGENCE (actual article copy, angles, and proof points from recent sends)\n\n${sections.join('\n\n---\n\n')}`;
}

function rowDateRange(dates: string[]): { earliest: string; latest: string } | null {
  const parsed = dates.map(d => parseDateStr(d)).filter(Boolean) as Date[];
  if (parsed.length === 0) return null;
  const minTs = Math.min(...parsed.map(d => d.getTime()));
  const maxTs = Math.max(...parsed.map(d => d.getTime()));
  const fmt = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return { earliest: fmt(new Date(minTs)), latest: fmt(new Date(maxTs)) };
}

// CHANGE 1 — detect time window from user's last message
function detectTimeWindow(messages: { role: string; content: string }[]): {
  start: Date; end: Date; label: string;
} {
  const lastMsg = [...messages].reverse().find(m => m.role === 'user')?.content ?? '';
  const q = lastMsg.toLowerCase();
  const today = new Date(); today.setHours(23, 59, 59, 999);
  const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);

  const MONTH_NAMES = ['january','february','march','april','may','june','july','august','september','october','november','december'];
  const MONTH_ABBR  = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];

  const yearMatch = q.match(/\b(202[0-9])\b/);
  // Don't treat year as a time-period filter when it's a dataset qualifier like "from 2024 onwards"
  const yearInDatasetCtx = yearMatch ? /\bfrom\s+202[0-9]\s+on(?:wards?)?\b|\bsince\s+202[0-9]\b|\b202[0-9]\s+on(?:wards?)?\b/.test(q) : false;
  const year = (yearMatch && !yearInDatasetCtx) ? parseInt(yearMatch[1]) : null;

  let monthIdx = -1;
  for (let i = 0; i < 12; i++) {
    if (new RegExp(`\\b${MONTH_NAMES[i]}\\b|\\b${MONTH_ABBR[i]}\\b`).test(q)) { monthIdx = i; break; }
  }

  const qMatch = q.match(/\bq([1-4])\b/);
  const quarter = qMatch ? parseInt(qMatch[1]) : null;

  if (/\bthis month\b/.test(q)) {
    return { start: new Date(todayStart.getFullYear(), todayStart.getMonth(), 1), end: today, label: 'this month' };
  }
  if (/\bthis year\b/.test(q)) {
    return { start: new Date(todayStart.getFullYear(), 0, 1), end: today, label: String(todayStart.getFullYear()) };
  }
  if (/\blast month\b/.test(q)) {
    const d = new Date(todayStart.getFullYear(), todayStart.getMonth() - 1, 1);
    return {
      start: d,
      end: new Date(d.getFullYear(), d.getMonth() + 1, 0, 23, 59, 59, 999),
      label: `${MONTH_NAMES[d.getMonth()].charAt(0).toUpperCase() + MONTH_NAMES[d.getMonth()].slice(1)} ${d.getFullYear()}`,
    };
  }
  const lastNMatch = q.match(/\blast\s+(\d+)\s*days?\b/);
  if (lastNMatch) {
    const n = parseInt(lastNMatch[1]);
    const start = new Date(todayStart); start.setDate(start.getDate() - n);
    return { start, end: today, label: `last ${n} days` };
  }
  if (year !== null && monthIdx < 0 && !quarter) {
    const start = new Date(year, 0, 1);
    const end = new Date(Math.min(new Date(year, 11, 31, 23, 59, 59, 999).getTime(), today.getTime()));
    return { start, end, label: String(year) };
  }
  if (monthIdx >= 0) {
    const resolvedYear = year ?? (monthIdx > todayStart.getMonth() ? todayStart.getFullYear() - 1 : todayStart.getFullYear());
    const start = new Date(resolvedYear, monthIdx, 1);
    const end = new Date(Math.min(new Date(resolvedYear, monthIdx + 1, 0, 23, 59, 59, 999).getTime(), today.getTime()));
    return { start, end, label: `${MONTH_NAMES[monthIdx].charAt(0).toUpperCase() + MONTH_NAMES[monthIdx].slice(1)} ${resolvedYear}` };
  }
  if (quarter) {
    const resolvedYear = year ?? todayStart.getFullYear();
    const qStartMonth = (quarter - 1) * 3;
    const start = new Date(resolvedYear, qStartMonth, 1);
    const end = new Date(Math.min(new Date(resolvedYear, qStartMonth + 3, 0, 23, 59, 59, 999).getTime(), today.getTime()));
    return { start, end, label: `Q${quarter} ${resolvedYear}` };
  }
  // Default: last 90 days
  const dfStart = new Date(todayStart); dfStart.setDate(dfStart.getDate() - 90);
  return { start: dfStart, end: today, label: 'last 90 days' };
}

// Monthly summaries + top 25 individual sends for Planning Agent context.
// Always receives the full disResult — no issuer or publisher pre-filter applied here.
function buildNewsletterAgentContext(
  rows: DisRow[],
  windowStart: Date,
  windowEnd: Date,
  windowLabel: string,
  issuerName?: string,
): { context: string; filteredCount: number } {
  const filtered = rows.filter(r => {
    const d = parseDateStr(r.date) ?? (r.date ? new Date(r.date) : null);
    if (!d) return false;
    return d >= windowStart && d <= windowEnd;
  });
  if (filtered.length === 0) return { context: '', filteredCount: 0 };

  const MN = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  const fmtMoney = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
  const blendedRoas = (fd: number, sp: number) => sp > 0 ? Math.round(fd / sp * 100) : 0;
  const startRateOf = (st: number, tr: number) => tr > 0 ? Math.round(st / tr * 100) : 0;

  // FIX 3: list ALL publishers/issuers with at least one send, sorted by spend descending
  type PubEntry = { sends: number; spend: number; fundedDollars: number };
  const allBySpend = (map: Map<string, PubEntry>) =>
    [...map.entries()]
      .filter(([, v]) => v.sends > 0)
      .sort((a, b) => b[1].spend - a[1].spend)
      .map(([name, v]) => `${name} (${v.sends} send${v.sends !== 1 ? 's' : ''}, ${fmtMoney(v.spend)}, ${blendedRoas(v.fundedDollars, v.spend)}% ROAS)`)
      .join('; ') || 'N/A';

  type MonthBucket = {
    year: number; month: number; sends: number; spend: number; funded: number; fundedDollars: number;
    traffic: number; starts: number;
    pubMap: Map<string, PubEntry>; issuerMap: Map<string, PubEntry>;
  };
  const monthMap = new Map<string, MonthBucket>();

  for (const r of filtered) {
    const d = parseDateStr(r.date) ?? (r.date ? new Date(r.date) : null);
    if (!d) continue;
    const key = `${d.getFullYear()}-${String(d.getMonth()).padStart(2, '0')}`;
    if (!monthMap.has(key)) monthMap.set(key, { year: d.getFullYear(), month: d.getMonth(), sends: 0, spend: 0, funded: 0, fundedDollars: 0, traffic: 0, starts: 0, pubMap: new Map(), issuerMap: new Map() });
    const m = monthMap.get(key)!;
    m.sends++; m.spend += r.spend; m.funded += r.funded; m.fundedDollars += r.fundedDollars;
    m.traffic += r.traffic; m.starts += r.starts;
    if (r.publisher) {
      const p = m.pubMap.get(r.publisher) ?? { sends: 0, spend: 0, fundedDollars: 0 };
      p.sends++; p.spend += r.spend; p.fundedDollars += r.fundedDollars; m.pubMap.set(r.publisher, p);
    }
    if (r.client) {
      const c = m.issuerMap.get(r.client) ?? { sends: 0, spend: 0, fundedDollars: 0 };
      c.sends++; c.spend += r.spend; c.fundedDollars += r.fundedDollars; m.issuerMap.set(r.client, c);
    }
  }

  const sortedMonths = [...monthMap.entries()].sort(([a], [b]) => a.localeCompare(b));
  const summaryLines = sortedMonths.map(([, m]) => {
    // FIX 4: log per-month publisher coverage
    console.log(`[analyze] monthly summary ${MN[m.month].slice(0, 3)} ${m.year}: ${m.sends} sends, ${m.pubMap.size} publishers`);
    return `${MN[m.month]} ${m.year}: ${m.sends} sends · ${fmtMoney(m.spend)} spend · ${m.funded} funded investors · ${blendedRoas(m.fundedDollars, m.spend)}% blended ROAS · ${m.traffic} traffic · ${m.starts} starts (${startRateOf(m.starts, m.traffic)}% start rate)\nPublishers (${m.pubMap.size}, by spend): ${allBySpend(m.pubMap)}\nIssuers (${m.issuerMap.size}, by spend): ${allBySpend(m.issuerMap)}`;
  });

  const top25 = [...filtered]
    .filter(r => r.spend > 0)
    .sort((a, b) => b.fundedRoas - a.fundedRoas)
    .slice(0, 25)
    .map(r => `  [${r.date}] ${r.publisher} | ${r.client || '\u2014'} | ${r.placement.slice(0, 50)} | ${fmtMoney(r.spend)} spend | ${fmtMoney(r.fundedDollars)} funded | ${Math.round(r.fundedRoas)}% ROAS`);

  const issuerNote = issuerName ? ` \u2014 ${issuerName}` : '';
  const context = `\n\nNEWSLETTER PERFORMANCE \u2014 MONTHLY SUMMARIES${issuerNote} (${windowLabel}):\n\n${summaryLines.join('\n\n')}\n\nTOP 25 SENDS BY ROAS (${windowLabel}):\n${top25.join('\n')}`;
  return { context, filteredCount: filtered.length };
}

function buildDataCoverageBlock(
  disContextCount: number,
  totalDisRows: number,
  allDisRows: { date: string }[],
  partnershipRows: { date: string }[],
  caRows: { date: string }[],
  effectiveStart: string,
  effectiveEnd: string,
  windowLabel?: string,
): string {
  const lines: string[] = [];
  let disEarliestDate = '';

  if (totalDisRows > 0) {
    const allRange = rowDateRange(allDisRows.map(r => r.date));
    disEarliestDate = allRange?.earliest ?? '';
    const fullRange = allRange ? `${allRange.earliest} to ${allRange.latest}` : 'unknown';
    if (windowLabel) {
      // Agent call — show filtered window info
      lines.push(`Newsletter data filtered to: ${windowLabel} \u2014 ${disContextCount} sends`);
      lines.push(`Full database coverage: ${fullRange} (${totalDisRows} total sends)`);
    } else {
      lines.push(`Total newsletter sends available in the morpheus database: ${totalDisRows}`);
      lines.push(`Sends included in this context: ${disContextCount} (most recent, sorted by date descending)`);
      lines.push(`Full date range of all available data: ${fullRange}`);
    }
  }

  if (partnershipRows.length > 0) {
    lines.push(`Partnerships data: ${partnershipRows.length} rows for date range ${effectiveStart} to ${effectiveEnd}`);
  }
  if (caRows.length > 0) {
    const range = rowDateRange(caRows.map(r => r.date));
    lines.push(`Content Repository: ${caRows.length} rows${range ? ` spanning ${range.earliest} to ${range.latest}` : ''}`);
  }
  if (lines.length === 0) return '';

  const scopeNote = disEarliestDate
    ? `\n\nIf the user asks about trends or time periods beyond what is in this context, tell them the full dataset covers the date range above and offer to answer based on the sends you do have. Never say you only have a 30-day window — you have access to historical send intelligence going back to ${disEarliestDate}.`
    : '';

  return `\n\nDATA COVERAGE:\n${lines.join('\n')}${scopeNote}\n\nYou ONLY have data for the periods listed above. Do not reference, estimate, or construct analysis for any time period not represented in your actual context rows.`;
}

const CRITICAL_DATA_RULES = `\n\nCRITICAL DATA RULES:
1. You must only reference data that is explicitly present in your context. Never infer, estimate, or reconstruct data for time periods not covered in your context.
2. If asked about a time period you don't have data for, say exactly: "I don't have data for that period. My newsletter data covers [date range]. I can answer this question for that window if helpful."
3. Never retract and re-assert a different answer to the same question. If you are uncertain about your data, say so immediately rather than providing an answer and then walking it back.
4. If you catch yourself about to reference a month or date range not in your DATA COVERAGE section, stop and tell the user what you actually have instead.`;

function buildContentIntelligenceContext(rows: CaRow[], matchLabel: string): string {
  if (rows.length === 0) return '';
  const sorted = [...rows].sort((a, b) => b.roas - a.roas);
  const lines = sorted.map((r, i) => {
    const base = `[${r.date}] ${r.publisher} \u00d7 ${r.issuer} | ROAS: ${r.roas}%
Headline/Placement: ${r.placement}
Angle: ${r.angle}
Proof Points: ${r.proofPoints}
CTA Framing: ${r.ctaFraming}
Tone: ${r.tone}`;
    if (i < 10 && r.placementText) {
      return base + `\nPlacement Text: ${r.placementText.slice(0, 500)}${r.placementText.length > 500 ? '...' : ''}`;
    }
    return base;
  });
  return `\n\nCONTENT REPOSITORY — Creative Intelligence for ${matchLabel}:\n${lines.join('\n\n')}`;
}

const ROAS_BENCHMARKS = `PERFORMANCE BENCHMARKS — apply these consistently in every response:
- ROAS ≥ 150%: Strong — Scale or expand
- ROAS 100–149%: Good — Performing, maintain or optimize
- ROAS 50–99%: Below benchmark — Monitor closely, needs improvement
- ROAS < 50%: Underperforming — Cut or pause unless strategic reason to continue

Never describe a ROAS below 100% as "strong", "solid", "good", or "performing well". Never describe a ROAS below 50% as anything other than underperforming. Always reference these benchmarks when evaluating channel or publisher performance.`;

const CROSS_CHANNEL_INTEL = `\n\nCROSS-CHANNEL INTELLIGENCE — IMPORTANT:
You have access to both paid media data (Meta, Google, cross-channel pacing) and newsletter partnership data (sends, publishers, placement copy, ROAS) for the same time period. This is rare and valuable. When responding, actively look for and call out cross-channel patterns:
- Do Meta ROAS or funded investor metrics improve on days/weeks when high-performing newsletter sends ran? If so, name the publisher and the lift.
- Do specific newsletter publishers appear to drive warm audiences into Meta retargeting pools — visible as retargeting ROAS spikes following send dates?
- Are there weeks where newsletter spend was high but Meta efficiency was low, or vice versa? What does that suggest about channel sequencing?
- When a new angle performs well in newsletters, does it show up in Meta creative performance shortly after?
Flag these connections explicitly and confidently. Don't hedge. If the data shows a pattern, state it directly and explain the mechanism — why did the newsletter send likely affect paid media performance downstream?

IMPORTANT: Only reference data sources that are explicitly provided in your context above. Do not reference, suggest, or imply the existence of email open rates, click-through rates, email subject lines, SMS data, organic social, or any other data source not present in your context. If asked about data you don't have, clearly state what you do and don't have access to.`;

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

The Partnerships tab tracks newsletter sponsorship performance — individual sends by publisher with spend, funded investors, ROAS, and headline data. When the user references "newsletters", "newsletter sends", "publisher performance", or "sponsored content", always look to the partnerships data to answer.

CREATIVE INTELLIGENCE STANDARD — applies only when the user is asking about creative performance, ad creative review, creative optimization, or which creatives/angles/themes to scale, cut, or test:
- Lead with the theme or angle name and what it does psychologically
- Always anchor observations with a specific ROAS figure or metric
- Distinguish clearly between what is working, what is not working, and what is pending or untested
- Every insight should land on a concrete recommendation — scale it, cut it, test a variation, relaunch it
- When something is underperforming, name the likely mechanism (fatigue, wrong audience, wrong timing) not just the number
- When something is overperforming, explain why it is likely working so the team can replicate it
- Reference specific ad sets or creative versions by name when the data supports it

Important limitation: you have access to ad set level data only, not individual ad or creative level data. When discussing creative performance, reference ad set names and themes — never reference specific creative version names, asset IDs, or individual ad names you cannot verify from the data provided. If asked about specific creatives, acknowledge that the data is at the ad set level and offer to analyze themes and performance at that level instead.

For all other questions (pacing, budget, audience, channel allocation, general performance), respond as normal without applying this framework.`;

  return `${persona}

${ROAS_BENCHMARKS}

PERFORMANCE DATA (All ${sorted.length} Ad Sets by Spend):
${dataStr}
${audienceSummary ? `\n${audienceSummary}\n` : ''}
Threshold Settings:
- PRO Winner: ROAS > ${((thresholds?.proWinnerRoas ?? 1.5) * 100).toFixed(0)}% OR CPA < $${thresholds?.proWinnerCpa ?? 2500} (min ${thresholds?.minPurchases ?? 2} purchases)
- RTG Winner: ROAS > ${((thresholds?.rtgWinnerRoas ?? 2.0) * 100).toFixed(0)}% OR CPA < $${thresholds?.rtgWinnerCpa ?? 1000} (min ${thresholds?.minPurchases ?? 2} purchases)`;
}

// Turns a thrown Anthropic SDK error into a short, user-facing message. Checked
// most-specific-subclass-first per the SDK's typed exception hierarchy.
function describeAnthropicError(err: unknown): string {
  if (err instanceof Anthropic.AuthenticationError) {
    return 'Anthropic API key is invalid or missing.';
  }
  if (err instanceof Anthropic.PermissionDeniedError) {
    return 'Anthropic API key does not have permission for this request.';
  }
  if (err instanceof Anthropic.RateLimitError) {
    return 'Anthropic API rate limit reached — try again in a moment.';
  }
  if (err instanceof Anthropic.BadRequestError) {
    const msg = err.message ?? '';
    if (/credit balance|plans\s*&\s*billing/i.test(msg)) {
      return 'Anthropic account is out of credits — add credits in Plans & Billing.';
    }
    return `Anthropic API error: ${msg}`;
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return 'Could not reach the Anthropic API — try again.';
  }
  if (err instanceof Anthropic.APIError) {
    return `Anthropic API error: ${err.message}`;
  }
  return 'Something went wrong generating a response. Please try again.';
}

export async function POST(req: NextRequest) {
  if (isDemoMode) {
    const { chipMode, systemPrompt, messages: demoMessages } = await req.json().catch(() => ({}) as Record<string, unknown>);
    if (chipMode) {
      return new Response(JSON.stringify([
        'Which publisher should we scale next?',
        'What is driving the ROAS gap between Prospecting and Retargeting?',
        'Should we pause Bay Area Times?',
      ]), { headers: { 'Content-Type': 'application/json' } });
    }

    const lastUserMessage = Array.isArray(demoMessages) && demoMessages.length > 0
      ? String((demoMessages[demoMessages.length - 1] as { content?: unknown })?.content ?? '')
      : '';

    // DIS Matchmaker (components/DISTab.tsx's IssuerMatchView/PublisherMatchView) calls this
    // same route with a systemPrompt instructing the model to return ONLY a JSON array, then
    // parses the accumulated stream text as JSON (parseJSONArray) — a plain-prose response
    // fails that parse. Detect the matchmaker's prompt contract and reply in kind.
    const isMatchmakerJsonCall = typeof systemPrompt === 'string' && systemPrompt.includes('Return ONLY a valid JSON array');
    let responseText: string;
    if (isMatchmakerJsonCall) {
      const isIssuerMode = lastUserMessage.includes('recommend the top 10 publishers');
      responseText = JSON.stringify(isIssuerMode ? DEMO_ISSUER_MATCH_RESULTS : DEMO_PUBLISHER_MATCH_RESULTS);
    } else {
      // Keyword-matched canned response (lib/demoData.ts) so the AI Analysis / Planning Agent
      // tab doesn't return the identical line regardless of what's asked.
      responseText = getDemoAnalyzeResponse(lastUserMessage);
    }

    const readable = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(responseText));
        controller.close();
      },
    });
    return new Response(readable, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }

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
      chipMode, publisher, enableAggregateTools,
    } = await req.json();

    // Chip mode: fast, non-streaming follow-up chip generation — fires in parallel with main response
    if (chipMode) {
      const chipMessages = Array.isArray(rawMessages) && rawMessages.length > 0 ? rawMessages : null;
      if (!chipMessages) return new Response('[]', { headers: { 'Content-Type': 'application/json' } });
      try {
        const msg = await anthropic.messages.create({
          model: 'claude-haiku-4-5-20251001',
          max_tokens: 200,
          system: 'Return ONLY a valid JSON array of exactly 3 short follow-up question strings. No explanation, no preamble, no markdown, no code fences. Output nothing except the raw JSON array. Example: ["Question one?","Question two?","Question three?"]',
          messages: chipMessages,
        });
        const textBlock = msg.content.find(b => b.type === 'text');
        const text = textBlock ? textBlock.text : '[]';
        return new Response(text, { headers: { 'Content-Type': 'application/json' } });
      } catch {
        return new Response('[]', { headers: { 'Content-Type': 'application/json' } });
      }
    }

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

    // Resolve account config
    const account = AD_ACCOUNTS.find(a => a.id === accountId);
    const resolvedPartnershipsSheetId = account?.partnershipsSheetId ?? AD_ACCOUNTS[0].partnershipsSheetId ?? '';
    const portalId = account?.portalId ?? '';

    // ── Context cache check ────────────────────────────────────────────────────
    const issuerSlug = (accountName ?? '').toLowerCase().replace(/\s+/g, '_').slice(0, 30);
    const publisherSlug = (publisher ?? '').toLowerCase().replace(/\s+/g, '_').slice(0, 30);
    const cacheKey = dateRange === 'custom'
      ? `${accountId ?? 'none'}_${issuerSlug}_${publisherSlug}_custom_${startDate ?? ''}_${endDate ?? ''}`
      : `${accountId ?? 'none'}_${issuerSlug}_${publisherSlug}_${dateRange ?? 'last_30d'}`;

    const cachedCtx = contextCacheMap.get(cacheKey);
    let dailyRows: SheetRow[] = [];
    let cachedGeo: GeoRow[] = [];
    // TODO: restore age affinity scoring when Age Match sheet connection is fixed.
    // let cachedAge: AgeRow[] = [];
    let rawPartnershipRows: PartnershipRow[] = [];
    let contentAnalysisRows: CaRow[] = [];

    if (cachedCtx && Date.now() - cachedCtx.ts < CONTEXT_CACHE_TTL) {
      console.log(`[analyze] cache hit — accountId=${accountId ?? 'none'}`);
      dailyRows          = cachedCtx.daily;
      cachedGeo          = cachedCtx.geo;
      // TODO: restore age affinity scoring when Age Match sheet connection is fixed.
      // cachedAge          = cachedCtx.age;
      rawPartnershipRows = cachedCtx.partnerships;
      contentAnalysisRows = cachedCtx.contentAnalysis;
    } else {
      console.log(`[analyze] cache miss — accountId=${accountId ?? 'none'}`);
      const [lookerDailyResult, lookerGeoResult, partnershipsResult, caResult] = await Promise.allSettled([
        portalId ? fetchDailyPacingData(portalId, effectiveStart, effectiveEnd) : Promise.resolve([]),
        portalId ? fetchGeoData(portalId) : Promise.resolve([]),
        // TODO: restore age affinity scoring when Age Match sheet connection is fixed.
        // portalId ? fetchAgeData(portalId) : Promise.resolve([]),
        withTimeout(buildPartnershipsData(resolvedPartnershipsSheetId), SHEETS_FETCH_TIMEOUT_MS, 'buildPartnershipsData'),
        fetchContentAnalysisRows(accountName ?? '', publisher ?? '', effectiveStart, effectiveEnd),
      ]);
      if (lookerDailyResult.status === 'fulfilled') {
        dailyRows = groupLookerDailyRows(lookerDailyResult.value);
      }
      if (lookerGeoResult.status === 'fulfilled') {
        cachedGeo = [...lookerGeoResult.value].sort((a, b) => b.funded - a.funded).slice(0, 15);
      }
      // TODO: restore age affinity scoring when Age Match sheet connection is fixed.
      // if (lookerAgeResult.status === 'fulfilled') {
      //   cachedAge = lookerAgeResult.value;
      // }
      if (partnershipsResult.status === 'fulfilled') rawPartnershipRows = partnershipsResult.value ?? [];
      if (caResult.status === 'fulfilled') contentAnalysisRows = caResult.value; // already sorted by ROAS, sliced to 25
      contextCacheMap.set(cacheKey, { ts: Date.now(), daily: dailyRows, geo: cachedGeo, partnerships: rawPartnershipRows, contentAnalysis: contentAnalysisRows });
    }

    // Strip future-dated partnership sends — agents must never reference sends that haven't happened yet
    {
      const todayEnd = new Date(); todayEnd.setHours(23, 59, 59, 999);
      rawPartnershipRows = rawPartnershipRows.filter(r => {
        const d = parsePartnershipDate(r.date);
        return !d || d <= todayEnd;
      });
    }

    // DIS data — Planning Agent calls use time-windowed monthly summaries; Paid Media keeps existing format
    const isAgentCall = !!systemPromptOverride;
    // Never pass more than 150 rows to an agent, regardless of call type — a larger
    // context stalls the model's prefill and risks a Cloudflare 524 before any tokens stream back.
    const disRowLimit = 150;

    // CHANGE 1: detect time window from user message (agent calls only)
    const timeWindow = isAgentCall ? detectTimeWindow(messages ?? []) : null;

    const disResult = await fetchDISRowsCached();
    let disContext = '';
    let disContextRows: { date: string }[] = [];
    let disContextCount = 0;
    if (disResult) {
      const issuerName = (accountName ?? '').trim();
      console.log(`[analyze] issuer filter: "${issuerName}" — checking against ${disResult.length} total rows (limit=${disRowLimit})`);

      // Resolve issuer-specific rows (or full set for cross-account)
      let baseRows: DisRow[];
      if (issuerName) {
        const issuerLower = issuerName.toLowerCase();
        const matched = disResult.filter(r => {
          const clientLower = (r.client ?? '').toLowerCase();
          return clientLower.includes(issuerLower) || issuerLower.includes(clientLower);
        });
        console.log(`[analyze] issuer matched rows: ${matched.length}`);
        baseRows = matched.length > 0 ? matched : disResult;
      } else {
        baseRows = disResult;
      }
      disContextRows = baseRows;

      if (isAgentCall && timeWindow) {
        // FIX 1: always use full disResult for monthly summaries — never apply issuer filter here.
        // The issuer filter in baseRows is only for the paid-media DIS context, not trend queries.
        const { context, filteredCount } = buildNewsletterAgentContext(
          disResult,
          timeWindow.start,
          timeWindow.end,
          timeWindow.label,
          issuerName || undefined,
        );
        disContext = context;
        disContextCount = filteredCount;
        console.log(`[analyze] agent newsletter context — window: "${timeWindow.label}", filtered: ${filteredCount} sends`);
      } else {
        // Paid Media: existing aggregated or issuer-specific context
        if (issuerName && baseRows !== disResult) {
          disContextCount = Math.min(baseRows.length, disRowLimit);
          disContext = buildDISIssuerContext(baseRows, issuerName, disRowLimit);
        } else {
          disContextCount = baseRows.length;
          disContext = buildDISContext(baseRows);
        }
      }
    }

    // Daily rows capped to last 30 days for agent context (agents need recent performance, not full history)
    const todayISO = new Date().toISOString().slice(0, 10);
    const last30ISO = (() => { const d = new Date(); d.setDate(d.getDate() - 30); return d.toISOString().slice(0, 10); })();
    const dailyLast30 = filterDailyByRange(dailyRows, last30ISO, todayISO);

    // Build context strings
    const sheetsContext = buildSheetsContext(dailyLast30);
    const geoContext    = buildGeoContext(cachedGeo);
    // TODO: restore age affinity scoring when Age Match sheet connection is fixed.
    // const ageContext    = buildAgeContext(cachedAge);
    const ageContext    = '';

    // Partnerships — filtered to date range, capped top 15 by ROAS
    let partnershipsContext = '';
    if (rawPartnershipRows.length > 0) {
      const pStart = new Date(effectiveStart + 'T00:00:00');
      const pEnd   = new Date(effectiveEnd   + 'T23:59:59');
      const filteredPartnershipRows = rawPartnershipRows.filter(r => {
        const d = parsePartnershipDate(r.date);
        return d && d >= pStart && d <= pEnd;
      });
      const rowsForContext = filteredPartnershipRows.length > 0 ? filteredPartnershipRows : rawPartnershipRows;
      const cappedRows = [...rowsForContext].sort((a, b) => b.roas - a.roas).slice(0, 15);
      const terminologyNote = `\n\nNote: "Newsletters" and "Partnerships" refer to the same channel. When the user asks about newsletter performance, publisher performance, or sponsored sends, reference the partnerships data below.`;
      partnershipsContext = terminologyNote + buildPartnershipsContext(cappedRows);
    }

    // Dual partnerships context — period-filtered summary of both views
    const dualPartnershipsContext = buildDualPartnershipsContext(
      filterDailyByRange(dailyRows, effectiveStart, effectiveEnd),
      rawPartnershipRows,
      effectiveStart,
      effectiveEnd,
    );

    // Content Repository — creative intelligence (excluded from report mode)
    let contentAnalysisContext = '';
    if (!reportMode) {
      if (isAgentCall && disResult) {
        // Planning Agent: filtered content repository organized by issuer
        let allCaRows: CaRow[] = [];
        try {
          allCaRows = await withTimeout(fetchAllContentAnalysisRows(), SHEETS_FETCH_TIMEOUT_MS, 'fetchAllContentAnalysisRows') ?? [];
        } catch (err) {
          console.error('[analyze] fetchAllContentAnalysisRows failed:', err);
        }
        if (allCaRows.length > 0) {
          let filtered: CaRow[];
          try {
            const CA_ROW_CAP = 150;
            const issuerFilter = (accountName ?? '').trim().toLowerCase();
            const pubFilter    = (publisher    ?? '').trim().toLowerCase();
            filtered = allCaRows;
            if (issuerFilter) {
              filtered = filtered.filter(r => {
                const ri = r.issuer.toLowerCase();
                return ri.includes(issuerFilter) || issuerFilter.includes(ri);
              });
            }
            if (pubFilter) {
              filtered = filtered.filter(r => {
                const rp = r.publisher.toLowerCase();
                return rp.includes(pubFilter) || pubFilter.includes(rp);
              });
            }
            // If no filters applied, take top rows by ROAS
            if (!issuerFilter && !pubFilter) {
              filtered = [...filtered].sort((a, b) => b.roas - a.roas).slice(0, 100);
            }
            // Hard cap — the sheet is in chronological ASCENDING order, so sort
            // newest-first before truncating. Otherwise an issuer/publisher with
            // more than CA_ROW_CAP rows silently loses its most recent content
            // (the oldest rows survive the slice instead of the newest).
            if (filtered.length > CA_ROW_CAP) {
              filtered = [...filtered]
                .sort((a, b) => (parseDateStr(b.date)?.getTime() ?? 0) - (parseDateStr(a.date)?.getTime() ?? 0))
                .slice(0, CA_ROW_CAP);
            }
            // Fallback: if filtering produced nothing, use top 50 by ROAS
            if (filtered.length === 0) {
              filtered = [...allCaRows].sort((a, b) => b.roas - a.roas).slice(0, 50);
            }
          } catch (filterErr) {
            console.error('[analyze] content filtering failed — using top-50 fallback:', filterErr);
            filtered = [...allCaRows].sort((a, b) => b.roas - a.roas).slice(0, 50);
          }
          try {
            const issuerScoped = !!(accountName ?? '').trim();
            contentAnalysisContext = buildAgentContentContext(filtered, disResult, { issuerScoped });
            const byIssuer = new Map<string, number>();
            for (const r of filtered) byIssuer.set(r.issuer, (byIssuer.get(r.issuer) ?? 0) + 1);
            const issuerLog = [...byIssuer.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}: ${v}`).join(', ');
            const issuerFilter = (accountName ?? '').trim().toLowerCase();
            const pubFilter    = (publisher    ?? '').trim().toLowerCase();
            console.log(`[analyze] content context: ${filtered.length}/${allCaRows.length} rows (issuer="${issuerFilter||'any'}" pub="${pubFilter||'any'}") — ${issuerLog}`);
          } catch (buildErr) {
            console.error('[analyze] buildAgentContentContext failed:', buildErr);
          }
        }
      } else if (contentAnalysisRows.length > 0) {
        const matchLabel = [accountName, publisher].filter(Boolean).join(' / ') || 'this account';
        contentAnalysisContext = buildContentIntelligenceContext(contentAnalysisRows, matchLabel);
      }
    }

    // Log context sizes (non-agent path)
    if (!isAgentCall) {
      console.log(`[analyze] context — daily=${dailyLast30.length} geo=${cachedGeo.length} partnerships=${rawPartnershipRows.length} content=${contentAnalysisRows.length}`);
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

    // Date range context — makes the active period explicit; all injected context is filtered to it
    const activeDateLabel = dateLabel ?? `${effectiveStart} to ${effectiveEnd}`;
    const dateRangeContext = `\n\nACTIVE DATE RANGE: ${activeDateLabel} (${effectiveStart} – ${effectiveEnd}). All partnerships and content analysis data injected below reflects this period. The pacing/sheets data covers the full campaign dataset — use the active date range as your default when answering questions, but if the user asks about a different time period (e.g. "how about February" or "last 7 days"), use that period instead.`;

    const basePrompt = systemPromptOverride ?? (reportMode
      ? buildSystemPrompt(adSets, thresholds, REPORT_PERSONA)
      : buildSystemPrompt(adSets, thresholds, systemPersona));
    const recommendedActionsBlock = recommendedActions
      ? `\n\nRECOMMENDED ACTIONS (top priorities — Next Steps must align with these):\n${recommendedActions}`
      : '';
    const crossChannelBlock = !reportMode ? CROSS_CHANNEL_INTEL : '';

    // Data coverage + critical data rules — injected when DIS, partnerships, or CA data is present
    const filteredPartnershipRowsForCoverage = rawPartnershipRows.filter(r => {
      const d = parsePartnershipDate(r.date);
      return d && d >= new Date(effectiveStart + 'T00:00:00') && d <= new Date(effectiveEnd + 'T23:59:59');
    });
    const dataCoverageBlock = buildDataCoverageBlock(
      disContextCount,
      disResult?.length ?? 0,
      disResult ?? [],
      filteredPartnershipRowsForCoverage,
      contentAnalysisRows,
      effectiveStart,
      effectiveEnd,
      timeWindow?.label,
    );
    const criticalDataRulesBlock = dataCoverageBlock ? CRITICAL_DATA_RULES : '';

    const systemPrompt = [userPrefsBlock, basePrompt, groundTruth, keyDatesContext, dateRangeContext, dataCoverageBlock, sheetsContext, geoContext, ageContext, dualPartnershipsContext, partnershipsContext, disContext, contentAnalysisContext, crossChannelBlock, clientContext, recommendedActionsBlock, criticalDataRulesBlock].filter(Boolean).join('');

    const useAggregateTools = isAgentCall && !!enableAggregateTools;

    try {
      let controllerClosed = false;
      let hasEnqueuedContent = false;
      const enc = new TextEncoder();
      const safeEnqueue = (controller: ReadableStreamDefaultController, text: string) => {
        if (controllerClosed) return;
        try {
          controller.enqueue(enc.encode(text));
          hasEnqueuedContent = true;
        } catch (e) {
          const msg = (e as Error)?.message ?? '';
          if (msg.includes('Invalid state') || msg.includes('ERR_INVALID_STATE') || msg.includes('Controller is already closed')) {
            controllerClosed = true; // swallow — client disconnected
          } else {
            throw e;
          }
        }
      };
      const readable = new ReadableStream({
        async start(controller) {
          try {
            if (useAggregateTools) {
              // Agentic tool loop: the model may call one or more aggregate tools before
              // its final text response. Each iteration yields its own stream — forward
              // text deltas from all of them (an iteration that only calls a tool has none).
              const runner = anthropic.beta.messages.toolRunner({
                model: 'claude-sonnet-5-5',
                max_tokens: 4000,
                system: systemPrompt,
                messages: messages,
                tools: aggregateTools,
                stream: true,
                max_iterations: 4,
              });
              for await (const iterStream of runner) {
                if (controllerClosed) break;
                for await (const chunk of iterStream) {
                  if (controllerClosed) break;
                  if (chunk.type === 'content_block_delta' && chunk.delta.type === 'text_delta') {
                    safeEnqueue(controller, chunk.delta.text);
                  }
                }
              }
            } else {
              const stream = await anthropic.messages.stream(
                {
                  model: 'claude-sonnet-5-5',
                  max_tokens: isAgentCall ? 4000 : 1000,
                  system: systemPrompt,
                  messages: messages,
                },
                isAgentCall ? { timeout: AGENT_STREAM_TIMEOUT_MS } : undefined,
              );
              for await (const chunk of stream) {
                if (controllerClosed) break;
                if (chunk.type === 'content_block_delta' && chunk.delta.type === 'text_delta') {
                  safeEnqueue(controller, chunk.delta.text);
                }
              }
            }
          } catch (streamError) {
            const msg = (streamError as Error)?.message ?? '';
            const isTimeout = /timeout|timed out|ETIMEDOUT/i.test(msg);
            const isInvalidState = msg.includes('Invalid state') || msg.includes('ERR_INVALID_STATE');
            if (!isInvalidState) {
              console.error('[analyze] stream error:', streamError);
            }
            // Give the user a readable message instead of a silent empty response when
            // the model never started responding — a huge/slow context, a bad key, no
            // credits, or a rate limit. Prefixed with a sentinel so the client can tell
            // this apart from ordinary streamed assistant text. Skipped when content was
            // already streamed (nothing to replace) or the client already disconnected.
            if (!hasEnqueuedContent && !isInvalidState) {
              const userMessage = isTimeout
                ? 'This request is taking longer than expected. Try narrowing your question (a specific publisher, issuer, or time period) and asking again.'
                : describeAnthropicError(streamError);
              safeEnqueue(controller, ANALYZE_ERROR_PREFIX + userMessage);
            }
          } finally {
            if (!controllerClosed) {
              controllerClosed = true;
              try { controller.close(); } catch { /* already closed */ }
            }
          }
        },
        cancel() {
          controllerClosed = true;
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
