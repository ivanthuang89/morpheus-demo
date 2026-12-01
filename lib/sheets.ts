import { google } from 'googleapis';
import { getGoogleAuth } from './google-auth';

export interface SheetMetrics {
  spend: number;
  traffic: number;
  starts: number;
  tofu: number;
  tofuDollars: number;
  funded: number;
  fundedDollars: number;
  pixelFundedDollars: number;
  pixelFunded: number;         // pixel funded count (total_funded_count_px)
}

export interface SheetRow {
  date: string;
  actuals: SheetMetrics;
  forecast: SheetMetrics; // % delta vs snapshot — not dollar forecast
  snapshot: SheetMetrics;
  channels: Record<string, SheetMetrics>; // keyed by raw channel name from row 1
}

export interface GeoRow {
  state: string;
  abbr: string;
  tofu: number;
  funded: number;
  fundedDollars: number;
  fundedPct: number;         // conversion rate %
  fundedPctOfTotal: number;  // % of all funded investors
  vsDmAvg: number;           // vs DealMaker average %
}

export interface AgeRow {
  age: string;
  tofu: number;
  funded: number;
  fundedDollars: number;
  fundedPct: number;         // conversion rate %
  avgFundedDollars: number;  // average investment size
}

interface CacheEntry {
  data: { daily: SheetRow[]; forecast: SheetRow[]; geo: GeoRow[]; age: AgeRow[] };
  ts: number;
}

const caches = new Map<string, CacheEntry>();
const CACHE_TTL = 30 * 60 * 1000; // 30 minutes

// Append year to M/D dates so agents never have to guess — "3/5" → "3/5/26"
function normalizeDate(raw: string): string {
  const s = raw.trim();
  return /^\d{1,2}\/\d{1,2}$/.test(s) ? `${s}/26` : s;
}

function parseNum(v: string | undefined): number {
  if (!v || v.trim() === '' || v.trim() === '-') return 0;
  return parseFloat(v.replace(/[$,%]/g, '').replace(/,/g, '')) || 0;
}

function emptyMetrics(): SheetMetrics {
  return { spend: 0, traffic: 0, starts: 0, tofu: 0, tofuDollars: 0, funded: 0, fundedDollars: 0, pixelFundedDollars: 0, pixelFunded: 0 };
}

function metricField(raw: string): keyof SheetMetrics | null {
  const s = raw.trim().toLowerCase().replace(/\s+/g, '');
  if (s === 'spend') return 'spend';
  if (s === 'traffic') return 'traffic';
  if (s === 'starts') return 'starts';
  if (s === 'tofu') return 'tofu';
  if (s === 'tofu$') return 'tofuDollars';
  if (s === 'funded') return 'funded';
  if (s === 'funded$') return 'fundedDollars';
  // Match any variation: "Funded $ (Pixel)", "Funded $(Pixel)", "Funded $ Pixel",
  // "Pixel Funded $", "Funded$ Pixel", etc. — normalize parens/spaces away then check.
  const sp = s.replace(/[()]/g, '');  // also strip parentheses
  if (/^funded\$.*pixel/.test(sp) || /^pixel.*funded\$/.test(sp)) return 'pixelFundedDollars';
  // Pixel funded count: "Funded (Pixel)", "Pixel Funded", "Funded Pixel", etc. (no $ sign)
  if (!/\$/.test(sp) && (/^funded.*pixel/.test(sp) || /^pixel.*funded/.test(sp))) return 'pixelFunded';
  return null;
}

// Confirmed sheet structure for ALL accounts (Miso, EnergyX, etc.):
//   row 1 (rawRows[0]): channel group names  — Totals, Prospecting, Retargeting, Partnerships,
//                        Facebook Prospecting, Facebook Retargeting, Google NonBranded Search, …
//   row 2 (rawRows[1]): metadata             — Platform, Tag, Campaign values  ← skip entirely
//   row 3 (rawRows[2]): metric sub-headers   — Spend, Traffic, Starts, TOFU, TOFU$, Funded, Funded$…
//   row 4 (rawRows[3]): all-time totals row  ← skip
//   row 5+ (rawRows[4+]): daily data rows

// Channel taxonomy for downstream consumers:
//   Subtotals  (read directly from their column, never sum child channels):
//     Totals, Prospecting, Retargeting
//   Standalone (display as own card, never roll into subtotals):
//     Partnerships, Email Campaigns, Flows, SMS, Referral, Homepage, KB (IR TAG), Direct Mail, TV
//   Individual paid: everything else (Facebook Prospecting, Google NBSearch, TikTok, etc.)

// Column headers that are metadata, not real channel names — skip any column whose
// row-1 name resolves (via fill-forward) to one of these.
const METADATA_CHANNEL_NAMES = new Set([
  'Platform', 'Tag', 'Campaign', 'Type', 'Label', 'Notes',
]);

// Build column → {channel, metric} map from row 1 (channel names) and row 3 (metric names).
// Row 1 uses merged cells — fill-forward so every column knows its parent channel.
// For each channel, take only the FIRST occurrence of each metric (= actuals columns;
// duplicate metrics further right are forecast/delta columns — ignored here).
function buildColMap(
  channelRow: string[],
  metricRow: string[],
): Record<number, { channel: string; metric: keyof SheetMetrics }> {
  const map: Record<number, { channel: string; metric: keyof SheetMetrics }> = {};
  const len = Math.max(channelRow.length, metricRow.length);

  // Fill-forward channel names from row 1
  const channels: string[] = [];
  let current = '';
  for (let i = 0; i < len; i++) {
    const ch = channelRow[i]?.trim() ?? '';
    if (ch) current = ch;
    channels[i] = current;
  }

  // Map columns — first occurrence of each metric per channel only
  const seen: Record<string, Set<keyof SheetMetrics>> = {};
  for (let i = 1; i < len; i++) { // col 0 is always date
    const ch = channels[i];
    const mf = metricField(metricRow[i] ?? '');
    if (!ch || !mf) continue;
    if (METADATA_CHANNEL_NAMES.has(ch)) continue; // skip metadata columns

    if (!seen[ch]) seen[ch] = new Set();
    if (!seen[ch].has(mf)) {
      seen[ch].add(mf);
      map[i] = { channel: ch, metric: mf };
    }
  }

  return map;
}

function isSkippableDate(date: string): boolean {
  return /total/i.test(date) || (/^[a-z]/i.test(date.charAt(0)) && !/^\d/.test(date));
}

// Daily tab parser — see row/channel taxonomy comment above buildColMap.
// Fetches A1:UV200 so all header rows are available.
function parseFullSheet(rawRows: string[][]): SheetRow[] {
  if (rawRows.length < 5) return [];

  const channelRow = rawRows[0]; // row 1: real channel names (fill-forward for merged cells)
  // rawRows[1] = row 2: metadata (Platform/Tag/Campaign) — intentionally skipped
  const metricRow  = rawRows[2]; // row 3: metric names within each channel group
  // rawRows[3] = row 4: all-time totals — skipped by slice(4)
  const dataRows   = rawRows.slice(4); // row 5+: daily data

  // colMap derived purely from row 1 + row 3; row 2 metadata is never read.
  // Subtotal channels (Totals, Prospecting, Retargeting) are mapped to their own
  // dedicated column — never calculated by summing child channels.
  const colMap = buildColMap(channelRow, metricRow);

  const results: SheetRow[] = [];
  for (const r of dataRows) {
    const date = normalizeDate(r[0]?.trim() ?? '');
    if (!date || isSkippableDate(date)) continue;

    // Per-channel metrics read directly from sheet columns via colMap.
    // Each channel (subtotal or individual) gets its value from its own column.
    const channels: Record<string, SheetMetrics> = {};
    for (const [colStr, { channel, metric }] of Object.entries(colMap)) {
      const col = Number(colStr);
      if (!channels[channel]) channels[channel] = emptyMetrics();
      channels[channel][metric] = parseNum(r[col]);
    }

    // Backward-compat fixed columns for Totals (A–W)
    // actuals B–H (1–7), forecast/delta I–O (8–14), snapshot Q–W (16–22)
    results.push({
      date,
      actuals: {
        spend:               parseNum(r[1]),
        traffic:             parseNum(r[2]),
        starts:              parseNum(r[3]),
        tofu:                parseNum(r[4]),
        tofuDollars:         parseNum(r[5]),
        funded:              parseNum(r[6]),
        fundedDollars:       parseNum(r[7]),
        pixelFundedDollars:  0,
        pixelFunded:         0,
      },
      forecast: {
        spend:               parseNum(r[8]),
        traffic:             parseNum(r[9]),
        starts:              parseNum(r[10]),
        tofu:                parseNum(r[11]),
        tofuDollars:         parseNum(r[12]),
        funded:              parseNum(r[13]),
        fundedDollars:       parseNum(r[14]),
        pixelFundedDollars:  0,
        pixelFunded:         0,
      },
      snapshot: {
        spend:               parseNum(r[16]),
        traffic:             parseNum(r[17]),
        starts:              parseNum(r[18]),
        tofu:                parseNum(r[19]),
        tofuDollars:         parseNum(r[20]),
        funded:              parseNum(r[21]),
        fundedDollars:       parseNum(r[22]),
        pixelFundedDollars:  0,
        pixelFunded:         0,
      },
      channels,
    });
  }
  return results;
}

// Simple parser for the Forecast (Daily) tab — reads A3:W, no channel breakdown needed.
function parseRows(rawRows: string[][]): SheetRow[] {
  const results: SheetRow[] = [];
  for (const r of rawRows) {
    const date = normalizeDate(r[0]?.trim() ?? '');
    if (!date || isSkippableDate(date)) continue;
    results.push({
      date,
      actuals: {
        spend:               parseNum(r[1]),
        traffic:             parseNum(r[2]),
        starts:              parseNum(r[3]),
        tofu:                parseNum(r[4]),
        tofuDollars:         parseNum(r[5]),
        funded:              parseNum(r[6]),
        fundedDollars:       parseNum(r[7]),
        pixelFundedDollars:  0,
        pixelFunded:         0,
      },
      forecast: {
        spend:               parseNum(r[8]),
        traffic:             parseNum(r[9]),
        starts:              parseNum(r[10]),
        tofu:                parseNum(r[11]),
        tofuDollars:         parseNum(r[12]),
        funded:              parseNum(r[13]),
        fundedDollars:       parseNum(r[14]),
        pixelFundedDollars:  0,
        pixelFunded:         0,
      },
      snapshot: {
        spend:               parseNum(r[16]),
        traffic:             parseNum(r[17]),
        starts:              parseNum(r[18]),
        tofu:                parseNum(r[19]),
        tofuDollars:         parseNum(r[20]),
        funded:              parseNum(r[21]),
        fundedDollars:       parseNum(r[22]),
        pixelFundedDollars:  0,
        pixelFunded:         0,
      },
      channels: {},
    });
  }
  return results;
}

// One row per variant_record_id for a split-tested (A/B) send. Metrics are apportioned
// from int_partnership_metrics — variant rows sum to the parent PartnershipRow's totals.
export interface PartnershipVariant {
  variantRecordId: string;
  variantLabel: string;
  headline: string;
  spend: number;
  traffic: number;
  starts: number;
  tofuAmount: number;
  tofuCount: number;
  funded: number;
  fundedDollars: number;
  roas: number;
}

export interface PartnershipRow {
  date: string;
  dateEnd?: string;
  publisher: string;
  placement: string;
  // int_partnership_metrics.send_category — Looker-native buy-type classification (e.g.
  // "Committed", "Remnant", "Ongoing", "Sponsored Content"). '' when Looker has no category
  // for the row (~19% of rows) — never rendered raw, the UI shows "Uncategorized" instead.
  sendCategory?: string;
  previewUrl: string;
  headline: string;
  spend: number;
  fundedDollars: number;
  roas: number;
  // Looker-sourced funnel metrics (optional — absent when data comes from Sheets fallback)
  traffic?: number;
  starts?: number;
  tofuAmount?: number;
  tofuCount?: number;
  funded?: number; // count of funded investments (int_partnership_metrics.total_funded_count)
  // Set when funded_count > 0 but ROAS cannot be reliably computed — never show as 0%
  roasDataIncomplete?: boolean;
  // Present only when this send was split-tested (>1 distinct variant_record_id).
  // Additive metadata only — never used to compute this row's own totals above.
  variants?: PartnershipVariant[];
  // Looker-native ratios for the Send Log's extended metric columns — mapped directly from
  // int_partnership_metrics instead of re-derived client-side, so values match Looker's own
  // definitions exactly (verified against live data: each equals spend/funded, funded/tofu,
  // fundedDollars/tofuAmount, and tofuAmount/spend respectively). Looker returns these as raw
  // 0-1-ish ratios except costPerFunded, which is already a dollar amount — the other three are
  // pre-multiplied by 100 at the mapping site to match roas's percentage convention.
  costPerFunded?: number;     // int_partnership_metrics.cost_per_funded_investor — "Cost/Funded"
  tofuToFundedPct?: number;   // int_partnership_metrics.tofu_to_funded_percentage * 100 — "Funded %"
  fundedDollarPct?: number;   // int_partnership_metrics.funded_amount_percentage * 100 — "Funded $ %"
  tofuRoas?: number;          // int_partnership_metrics.tofu_to_spend_ratio * 100 — "TOFU ROAS"
}

const partnershipsCaches = new Map<string, { data: PartnershipRow[]; ts: number }>();
const PARTNERSHIPS_CACHE_TTL = 30 * 60 * 1000;

export async function buildPartnershipsData(sheetId: string): Promise<PartnershipRow[]> {
  if (!sheetId) return [];
  const cached = partnershipsCaches.get(sheetId);
  if (cached && Date.now() - cached.ts < PARTNERSHIPS_CACHE_TTL) {
    return cached.data;
  }

  const auth = getGoogleAuth(['https://www.googleapis.com/auth/spreadsheets.readonly']);

  const sheets = google.sheets({ version: 'v4', auth });

  // Use spreadsheets.get with includeGridData to capture hyperlinks from col E
  const res = await sheets.spreadsheets.get({
    spreadsheetId: sheetId,
    ranges: ['Newsletters!A:W'],
    includeGridData: true,
  });

  const gridData = res.data.sheets?.[0]?.data?.[0]?.rowData ?? [];
  const results: PartnershipRow[] = [];

  // Skip header rows — find first row where col B looks like a date (M/D or M/D/YY)
  let dataStart = 0;
  for (let i = 0; i < gridData.length; i++) {
    const bVal = gridData[i]?.values?.[1]?.formattedValue ?? '';
    if (/^\d{1,2}\/\d{1,2}/.test(bVal)) { dataStart = i; break; }
  }

  for (let i = dataStart; i < gridData.length; i++) {
    const cols = gridData[i]?.values ?? [];
    const getVal = (idx: number) => cols[idx]?.formattedValue?.trim() ?? '';

    const dateRaw   = getVal(1);  // col B
    const publisher = getVal(3);  // col D
    const placement = getVal(4);  // col E
    const headline  = getVal(5);  // col F
    const spendRaw  = getVal(6);  // col G
    const fundedRaw = getVal(12); // col M
    const roasRaw   = getVal(22); // col W

    if (!publisher || !dateRaw) continue;

    // Extract hyperlink from col E
    const previewUrl = cols[4]?.hyperlink ?? '';

    const spend         = parseNum(spendRaw);
    const fundedDollars = parseNum(fundedRaw);
    // Compute ROAS client-side — do not trust col W which may be formatted incorrectly
    const roas          = spend > 0 ? (fundedDollars / spend) * 100 : 0;

    // Skip rows where spend and funded are both zero — future placeholders with no actuals yet
    if (spend === 0 && fundedDollars === 0) continue;
    // Skip totals rows
    if (/total/i.test(publisher) || /total/i.test(dateRaw)) continue;

    results.push({
      date: normalizeDate(dateRaw),
      publisher,
      placement,
      previewUrl,
      headline,
      spend,
      fundedDollars,
      roas,
    });
  }

  partnershipsCaches.set(sheetId, { data: results, ts: Date.now() });
  return results;
}

export function buildPartnershipsContext(rows: PartnershipRow[]): string {
  if (rows.length === 0) return '';

  const byPublisher: Record<string, PartnershipRow[]> = {};
  for (const r of rows) {
    if (!byPublisher[r.publisher]) byPublisher[r.publisher] = [];
    byPublisher[r.publisher].push(r);
  }

  const publisherLines = Object.entries(byPublisher)
    .map(([pub, sends]) => {
      const completeSends = sends.filter(r => !r.roasDataIncomplete);
      const incompleteCount = sends.length - completeSends.length;
      const avgRoas = completeSends.length > 0
        ? completeSends.reduce((s, r) => s + r.roas, 0) / completeSends.length
        : 0;
      const best = [...completeSends].sort((a, b) => b.roas - a.roas)[0];
      const roasStr = completeSends.length > 0
        ? `avg ROAS ${avgRoas.toFixed(0)}%${incompleteCount > 0 ? ` (${incompleteCount} send${incompleteCount > 1 ? 's' : ''} have incomplete ROAS data)` : ''}`
        : `ROAS data incomplete for all ${incompleteCount} send${incompleteCount > 1 ? 's' : ''}`;
      const bestStr = best ? `, best headline: "${best.headline}" (${best.roas.toFixed(0)}% ROAS)` : '';
      return `  ${pub}: ${sends.length} sends, ${roasStr}${bestStr}`;
    })
    .sort((a, b) => {
      const roasA = parseFloat(a.match(/avg ROAS (\d+)/)?.[1] ?? '0');
      const roasB = parseFloat(b.match(/avg ROAS (\d+)/)?.[1] ?? '0');
      return roasB - roasA;
    });

  const strongHeadlines = rows.filter(r => r.roas > 100).map(r => `"${r.headline}" (${r.publisher}, ${r.roas.toFixed(0)}% ROAS)`).slice(0, 5);
  const weakHeadlines   = rows.filter(r => r.roas < 50 && r.spend > 200).map(r => `"${r.headline}" (${r.publisher}, ${r.roas.toFixed(0)}% ROAS)`).slice(0, 5);

  return `\n\nPARTNERSHIPS / NEWSLETTER DATA (${rows.length} sends):
Publisher performance (by avg ROAS):
${publisherLines.join('\n')}
${strongHeadlines.length > 0 ? `\nTop-performing headlines (ROAS > 100%):\n${strongHeadlines.map(h => `  - ${h}`).join('\n')}` : ''}
${weakHeadlines.length > 0 ? `\nUnderperforming headlines (ROAS < 50%, spend > $200):\n${weakHeadlines.map(h => `  - ${h}`).join('\n')}` : ''}`;
}

// ── Geo tab parser ─────────────────────────────────────────────────────────────
// Finds the header row containing "State name", then reads one row per state.
function parseGeoSheet(rawRows: string[][]): GeoRow[] {
  // Locate header row
  let headerIdx = -1;
  for (let i = 0; i < rawRows.length; i++) {
    if (rawRows[i].some(c => /state\s*name/i.test(c?.trim() ?? ''))) { headerIdx = i; break; }
  }
  if (headerIdx < 0) return [];

  const hdrs = rawRows[headerIdx].map(c => c?.trim().toLowerCase() ?? '');
  const col = (test: RegExp) => hdrs.findIndex(h => test.test(h));

  const stateCol   = col(/state\s*name/i);
  const abbrCol    = col(/^(state\s*)?abbr(eviation)?$|^abbr$/i);
  const tofuCol    = col(/^tofu$/i);
  // "funded" count only — exclude "funded $" and "funded %" columns
  const fundedCol       = hdrs.findIndex(h => /^funded$/.test(h));
  const fundedDollarsCol = col(/^funded\s*\$$|^funded\$$|^funded\s*dollars$/i);
  const fundedPctCol    = hdrs.findIndex(h => /funded\s*%/.test(h) && !/total|avg|average/i.test(h));
  const fundedPctOfTotalCol = col(/funded.*%.*total|%.*total/i);
  const vsDmAvgCol      = col(/vs.*dm|vs.*avg|dm.*avg/i);

  const results: GeoRow[] = [];
  for (let i = headerIdx + 1; i < rawRows.length; i++) {
    const r = rawRows[i];
    const state = stateCol >= 0 ? r[stateCol]?.trim() ?? '' : '';
    if (!state || /^(total|average|avg|grand)/i.test(state)) continue;
    results.push({
      state,
      abbr:             abbrCol >= 0 ? r[abbrCol]?.trim() ?? '' : '',
      tofu:             tofuCol >= 0 ? parseNum(r[tofuCol]) : 0,
      funded:           fundedCol >= 0 ? parseNum(r[fundedCol]) : 0,
      fundedDollars:    fundedDollarsCol >= 0 ? parseNum(r[fundedDollarsCol]) : 0,
      fundedPct:        fundedPctCol >= 0 ? parseNum(r[fundedPctCol]) : 0,
      fundedPctOfTotal: fundedPctOfTotalCol >= 0 ? parseNum(r[fundedPctOfTotalCol]) : 0,
      vsDmAvg:          vsDmAvgCol >= 0 ? parseNum(r[vsDmAvgCol]) : 0,
    });
  }
  return results;
}

// ── Age tab parser ──────────────────────────────────────────────────────────────
// Finds the header row containing "Age", then reads one row per age bracket.
function parseAgeSheet(rawRows: string[][]): AgeRow[] {
  let headerIdx = -1;
  for (let i = 0; i < rawRows.length; i++) {
    if (rawRows[i].some(c => /^age$/i.test(c?.trim() ?? ''))) { headerIdx = i; break; }
  }
  if (headerIdx < 0) return [];

  const hdrs = rawRows[headerIdx].map(c => c?.trim().toLowerCase() ?? '');
  const col = (test: RegExp) => hdrs.findIndex(h => test.test(h));

  const ageCol             = col(/^age$/i);
  const tofuCol            = col(/^tofu$/i);
  const fundedCol          = hdrs.findIndex(h => /^funded$/.test(h));
  const fundedDollarsCol   = col(/^funded\s*\$$|^funded\$$|^funded\s*dollars$/i);
  const fundedPctCol       = hdrs.findIndex(h => /funded\s*%/.test(h) && !/avg|average/i.test(h));
  const avgFundedCol       = col(/avg.*funded|average.*funded/i);

  const results: AgeRow[] = [];
  for (let i = headerIdx + 1; i < rawRows.length; i++) {
    const r = rawRows[i];
    const age = ageCol >= 0 ? r[ageCol]?.trim() ?? '' : '';
    if (!age || /^(total|average|avg|grand)/i.test(age)) continue;
    results.push({
      age,
      tofu:             tofuCol >= 0 ? parseNum(r[tofuCol]) : 0,
      funded:           fundedCol >= 0 ? parseNum(r[fundedCol]) : 0,
      fundedDollars:    fundedDollarsCol >= 0 ? parseNum(r[fundedDollarsCol]) : 0,
      fundedPct:        fundedPctCol >= 0 ? parseNum(r[fundedPctCol]) : 0,
      avgFundedDollars: avgFundedCol >= 0 ? parseNum(r[avgFundedCol]) : 0,
    });
  }
  return results;
}

export function buildGeoContext(geo: GeoRow[]): string {
  if (geo.length === 0) return '';
  const fmt = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
  const sign = (n: number) => (n >= 0 ? '+' : '') + n.toFixed(1) + '%';

  const byFunded = [...geo].filter(r => r.funded > 0).sort((a, b) => b.fundedDollars - a.fundedDollars);
  const top5 = byFunded.slice(0, 5).map(r =>
    `${r.abbr || r.state}: ${r.funded} funded (${fmt(r.fundedDollars)}, ${r.fundedPctOfTotal.toFixed(1)}% of total, ${sign(r.vsDmAvg)} vs DM avg)`
  );
  const bottom3 = [...geo]
    .filter(r => r.funded >= 3 && !byFunded.slice(0, 5).includes(r))
    .sort((a, b) => a.vsDmAvg - b.vsDmAvg)
    .slice(0, 3)
    .map(r => `${r.abbr || r.state}: ${r.funded} funded (${sign(r.vsDmAvg)} vs DM avg)`);

  return `\n\nGEO PERFORMANCE (${geo.length} states):
Top 5 by Funded $: ${top5.join(' | ')}${bottom3.length > 0 ? `\nUnderperforming vs DM avg: ${bottom3.join(' | ')}` : ''}`;
}

export function buildAgeContext(age: AgeRow[]): string {
  if (age.length === 0) return '';
  const fmt = (n: number) => `$${Math.round(n / 1000)}K`;

  const sorted = [...age].filter(r => r.funded > 0).sort((a, b) => b.funded - a.funded);
  const lines = sorted.map(r =>
    `${r.age}: ${r.funded} funded (${fmt(r.fundedDollars)}, ${r.fundedPct.toFixed(0)}% conv rate${r.avgFundedDollars > 0 ? `, avg ${fmt(r.avgFundedDollars)}` : ''})`
  );
  return `\n\nAUDIENCE AGE BREAKDOWN: ${lines.join(' | ')}`;
}

export async function fetchSheetsData(sheetId: string): Promise<{ daily: SheetRow[]; forecast: SheetRow[]; geo: GeoRow[]; age: AgeRow[] }> {
  const cached = caches.get(sheetId);
  if (cached && Date.now() - cached.ts < CACHE_TTL) return cached.data;

  const SHEET_ID = sheetId;

  const auth = getGoogleAuth(['https://www.googleapis.com/auth/spreadsheets.readonly']);

  const sheets = google.sheets({ version: 'v4', auth });

  const doFetch = () => Promise.race([
    sheets.spreadsheets.values.batchGet({
      spreadsheetId: SHEET_ID,
      // Daily: full range from row 1 so we can read header rows dynamically
      // Forecast (Daily): only needs A3:W (forward-looking projections, no channel breakdown)
      ranges: ['Daily!A1:UV200', 'Forecast (Daily)!A3:W'],
    }),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('Primary sheets fetch timeout after 55s')), 55000)
    ),
  ]);

  const res = await doFetch().catch(async (firstErr) => {
    console.warn('[sheets] Primary fetch failed, retrying in 2s:', firstErr instanceof Error ? firstErr.message : firstErr);
    await new Promise(r => setTimeout(r, 2000));
    return doFetch(); // if this also fails, the error propagates to the caller
  });

  const [dailyRange, forecastRange] = res.data.valueRanges ?? [];

  const daily    = parseFullSheet((dailyRange?.values   ?? []) as string[][]);
  const forecast = parseRows((forecastRange?.values ?? []) as string[][]);

  // Geo and Age tabs are optional — not all accounts have them, so fetch separately
  // and fall back to empty arrays without affecting the primary daily/forecast data.
  let geo: GeoRow[] = [];
  let age: AgeRow[] = [];
  try {
    const geoAgeRes = await Promise.race([
      sheets.spreadsheets.values.batchGet({
        spreadsheetId: SHEET_ID,
        ranges: ['Geo!A:Z', 'Age!A:Z'],
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Geo/Age fetch timeout')), 10000)
      ),
    ]);
    const [geoRange, ageRange] = geoAgeRes.data.valueRanges ?? [];
    geo = parseGeoSheet((geoRange?.values  ?? []) as string[][]);
    age = parseAgeSheet((ageRange?.values ?? []) as string[][]);
  } catch {
    // Geo/Age tabs may not exist for this account — continue with empty arrays
  }

  const data = { daily, forecast, geo, age };
  caches.set(sheetId, { data, ts: Date.now() });
  return data;
}

export function buildSheetsContext(daily: SheetRow[]): string {
  if (daily.length === 0) return '';

  // Input is pre-filtered to the caller's date range — include all rows with actuals
  const rows = daily.filter(r => r.actuals.spend > 0 || r.forecast.spend > 0);

  if (rows.length === 0) return '';

  const fmt      = (n: number) => n > 0 ? `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—';
  const fmtDelta = (n: number) => n === 0 ? '—' : (n >= 0 ? '+' : '') + n.toFixed(1) + '%';

  // Daily totals summary (existing format)
  const dailyLines = rows.map(r => {
    const cpTofu   = r.actuals.tofu   > 0 ? `$${(r.actuals.tofuDollars   / r.actuals.tofu).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—';
    const cpFunded = r.actuals.funded > 0 ? `$${(r.actuals.fundedDollars / r.actuals.funded).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—';
    return `  ${r.date}: spend ${fmt(r.actuals.spend)} (vs snapshot ${fmtDelta(r.forecast.spend)}) | funded$ ${fmt(r.actuals.fundedDollars)} (vs snapshot ${fmtDelta(r.forecast.fundedDollars)}) | CP TOFU ${cpTofu} | CP Funded ${cpFunded}`;
  });

  // Channel breakdown: daily rows per channel so agents can look up specific dates.
  // Collect all channel names that had spend in this period, ordered by total spend.
  const channelSpend: Record<string, number> = {};
  for (const r of rows) {
    for (const [ch, m] of Object.entries(r.channels)) {
      channelSpend[ch] = (channelSpend[ch] ?? 0) + m.spend;
    }
  }
  const activeChannels = Object.keys(channelSpend)
    .filter(ch => channelSpend[ch] > 0)
    .sort((a, b) => channelSpend[b] - channelSpend[a]);

  const channelSection = activeChannels.length > 0
    ? `\n\nCHANNEL BREAKDOWN — daily rows, ${rows.length} days:\n` +
      activeChannels.map(ch => {
        const dayLines = rows
          .filter(r => r.channels[ch]?.spend > 0)
          .map(r => {
            const m = r.channels[ch];
            return `    ${r.date}: spend ${fmt(m.spend)} | funded ${m.funded} investors | funded$ ${fmt(m.fundedDollars)}`;
          });
        return `  ${ch}:\n${dayLines.join('\n')}`;
      }).join('\n')
    : '';

  return `\n\nCross-channel actuals (Daily tab) — ${rows.length} days, full-funnel totals, Meta spend is a subset:
All dates are in 2026 unless otherwise noted. Dates are formatted M/D/26.
Note: The Daily tab "forecast" columns show % variance between actuals and snapshot (Actuals vs Snapshot % delta — not dollar forecasts). The Forecast (Daily) tab contains forward-looking projections.
${dailyLines.join('\n')}${channelSection}`;
}

// ── New Biz: generic header-row parser ────────────────────────────────────────
// New Biz sheets (Tracker, Stage Log, Publisher First Run, 2026 MoM Revenue) are plain
// header-row tables at a configurable row index, unlike Daily/Forecast's row-1/row-2/row-3
// channel×metric template above — kept entirely separate from parseFullSheet/parseRows so
// neither parser's assumptions leak into the other. Returns both the header labels (for
// callers that resolve columns by label, e.g. Publisher First Run) and the data rows (for
// callers with a known fixed column layout, e.g. Tracker/Stage Log) — see lib/newbiz.ts.

export interface HeaderRowSheet {
  headers: string[];
  rows: string[][];
}

export function parseNewBizHeaderRows(rawRows: string[][], headerRowIndex = 0): HeaderRowSheet {
  if (rawRows.length <= headerRowIndex) return { headers: [], rows: [] };
  const headers = (rawRows[headerRowIndex] ?? []).map(h => h?.trim() ?? '');
  const rows = rawRows.slice(headerRowIndex + 1).filter(r => r.some(c => c?.trim()));
  return { headers, rows };
}

// ── Master Accounts Sheet ──────────────────────────────────────────────────────

export interface AccountConfig {
  id: string;
  name: string;
  portalId?: string;
  sheetId?: string;
  partnershipsSheetId?: string;
  metaAid?: string;
  assetTrackerSheetId?: string;
  keyDates: { endDate: string; period1: string; period2: string; period3: string };
}

let accountsCache: { data: AccountConfig[]; ts: number } | null = null;
const ACCOUNTS_CACHE_TTL = 30 * 1000; // 30 seconds

export async function buildAccountsList(): Promise<AccountConfig[]> {
  const sheetId = process.env.ACCOUNTS_SHEET_ID;
  if (!sheetId) return [];

  if (accountsCache && Date.now() - accountsCache.ts < ACCOUNTS_CACHE_TTL) {
    return accountsCache.data;
  }

  try {
    const auth = getGoogleAuth(['https://www.googleapis.com/auth/spreadsheets.readonly']);
    const sheets = google.sheets({ version: 'v4', auth });
    const res = await sheets.spreadsheets.values.get({
      spreadsheetId: sheetId,
      range: 'Accounts!A:H',
    });

    const rows = (res.data.values ?? []).slice(1); // skip header row
    console.log(`[accounts] master sheet returned ${rows.length} rows`);
    const accounts: AccountConfig[] = rows
      .filter(r => {
        const name = r[0]?.toString().trim() ?? '';
        const id = r[1]?.toString().trim() ?? '';
        const nameLower = name.toLowerCase();
        // Log every row that mentions EnergyX regardless of outcome
        if (name.toLowerCase().includes('energyx') || name.toLowerCase().includes('energy x')) {
          console.log('[accounts] EnergyX row raw:', JSON.stringify({
            name: r[0], id: r[1], sheetId: r[2], partnershipsSheetId: r[3],
            endDate: r[4], period1: r[5], period2: r[6], period3: r[7],
          }));
        }
        if (!name || !id) { console.log('[accounts] skipping row (empty):', name); return false; }
        if (nameLower === 'account name') { console.log('[accounts] skipping row:', name); return false; }
        if (nameLower === 'account') { console.log('[accounts] skipping row:', name); return false; }
        if (!id.startsWith('act_')) { console.log('[accounts] skipping row (bad id):', name, id); return false; }
        return true;
      })
      .map(r => ({
        name: r[0].toString().trim(),
        id: r[1].toString().trim(),
        sheetId: r[2]?.toString().trim() || undefined,
        partnershipsSheetId: r[3]?.toString().trim() || undefined,
        keyDates: {
          endDate:  r[4]?.toString().trim() || '',
          period1:  r[5]?.toString().trim() || '',
          period2:  r[6]?.toString().trim() || '',
          period3:  r[7]?.toString().trim() || '',
        },
      }));

    accountsCache = { data: accounts, ts: Date.now() };
    return accounts;
  } catch {
    return [];
  }
}

