import { google } from 'googleapis';

export interface SheetMetrics {
  spend: number;
  traffic: number;
  starts: number;
  tofu: number;
  tofuDollars: number;
  funded: number;
  fundedDollars: number;
}

export interface SheetRow {
  date: string;
  actuals: SheetMetrics;
  forecast: SheetMetrics; // % delta vs snapshot — not dollar forecast
  snapshot: SheetMetrics;
  channels: Record<string, SheetMetrics>; // keyed by raw channel name from row 1
}

interface CacheEntry {
  data: { daily: SheetRow[]; forecast: SheetRow[] };
  ts: number;
}

let cache: CacheEntry | null = null;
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
  return { spend: 0, traffic: 0, starts: 0, tofu: 0, tofuDollars: 0, funded: 0, fundedDollars: 0 };
}

function metricField(raw: string): keyof SheetMetrics | null {
  const s = raw.trim().toLowerCase().replace(/\s+/g, '');
  if (s === 'spend') return 'spend';
  if (s === 'traffic') return 'traffic';
  if (s === 'starts') return 'starts';
  if (s === 'tofu') return 'tofu';
  if (s === 'tofu$' || s === 'tofu$s') return 'tofuDollars';
  // funded count: "Funded", "#Funded", "# Funded", "Funded #", "Funded Investors", "# Investors"
  if (s === 'funded' || s === '#funded' || s === 'funded#' || s === 'fundedinvestors' || s === '#investors' || s === 'investors') return 'funded';
  // funded dollars: "Funded$", "Funded $", "$Funded", "$ Funded", "FundedDollars", "FundedAmt"
  if (s === 'funded$' || s === '$funded' || s === 'fundeddollars' || s === 'fundedamt' || s === 'funded$$') return 'fundedDollars';
  return null;
}

// Build column → {channel, metric} map from the two header rows.
// Fill-forward channel names (merged cells appear once, then blank).
// For each channel, take only the first occurrence of each metric (= actuals cols).
function buildColMap(
  channelRow: string[],
  metricRow: string[],
): Record<number, { channel: string; metric: keyof SheetMetrics }> {
  const map: Record<number, { channel: string; metric: keyof SheetMetrics }> = {};
  const len = Math.max(channelRow.length, metricRow.length);

  // Fill-forward channel names
  const channels: string[] = [];
  let current = '';
  for (let i = 0; i < len; i++) {
    const ch = channelRow[i]?.trim() ?? '';
    if (ch) current = ch;
    channels[i] = current;
  }

  // Diagnostic: log the first 100 entries of metricRow so funded column names are visible in server logs
  console.log('[sheets] metricRow (first 100 cols):', metricRow.slice(0, 100).map((v, i) => `${i}:${v}`).filter(s => s.split(':')[1]).join(', '));

  // Map columns, taking only the first occurrence of each metric per channel
  const seen: Record<string, Set<keyof SheetMetrics>> = {};
  for (let i = 1; i < len; i++) { // col 0 is always date
    const ch = channels[i];
    const mf = metricField(metricRow[i] ?? '');
    if (!ch || !mf) continue;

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

// Full Daily tab parser — expects the raw sheet starting from row 1 (A1:UV200).
// Row 1 (index 0) = channel headers, Row 3 (index 2) = metric headers,
// Row 4 (index 3) = all-time totals (skip), Row 5+ (index 4+) = daily data.
function parseFullSheet(rawRows: string[][]): SheetRow[] {
  if (rawRows.length < 5) return [];

  const channelRow = rawRows[0]; // row 1: channel group headers
  const metricRow  = rawRows[2]; // row 3: metric headers (Spend, Traffic, etc.)
  // rawRows[3] = row 4 = all-time totals row — skip
  const dataRows   = rawRows.slice(4); // row 5+

  const colMap = buildColMap(channelRow, metricRow);

  // DIAGNOSTIC
  console.log(`[sheets] total raw rows returned: ${rawRows.length}`);
  console.log(`[sheets] data rows (after slice(4)): ${dataRows.length}`);
  console.log('[sheets] col A values for raw rows 5–30 (indices 4–29):');
  for (let i = 4; i < Math.min(30, rawRows.length); i++) {
    const raw = rawRows[i]?.[0] ?? '(empty)';
    const normalized = normalizeDate(raw.trim());
    const skipped = !normalized || isSkippableDate(normalized);
    console.log(`  rawRows[${i}] (sheet row ${i + 1}): raw="${raw}" → "${normalized}" skipped=${skipped}`);
  }
  // END DIAGNOSTIC

  const results: SheetRow[] = [];
  for (const r of dataRows) {
    const date = normalizeDate(r[0]?.trim() ?? '');
    if (!date || isSkippableDate(date)) continue;

    // Dynamic channel breakdown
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
        spend:         parseNum(r[1]),
        traffic:       parseNum(r[2]),
        starts:        parseNum(r[3]),
        tofu:          parseNum(r[4]),
        tofuDollars:   parseNum(r[5]),
        funded:        parseNum(r[6]),
        fundedDollars: parseNum(r[7]),
      },
      forecast: {
        spend:         parseNum(r[8]),
        traffic:       parseNum(r[9]),
        starts:        parseNum(r[10]),
        tofu:          parseNum(r[11]),
        tofuDollars:   parseNum(r[12]),
        funded:        parseNum(r[13]),
        fundedDollars: parseNum(r[14]),
      },
      snapshot: {
        spend:         parseNum(r[16]),
        traffic:       parseNum(r[17]),
        starts:        parseNum(r[18]),
        tofu:          parseNum(r[19]),
        tofuDollars:   parseNum(r[20]),
        funded:        parseNum(r[21]),
        fundedDollars: parseNum(r[22]),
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
        spend:         parseNum(r[1]),
        traffic:       parseNum(r[2]),
        starts:        parseNum(r[3]),
        tofu:          parseNum(r[4]),
        tofuDollars:   parseNum(r[5]),
        funded:        parseNum(r[6]),
        fundedDollars: parseNum(r[7]),
      },
      forecast: {
        spend:         parseNum(r[8]),
        traffic:       parseNum(r[9]),
        starts:        parseNum(r[10]),
        tofu:          parseNum(r[11]),
        tofuDollars:   parseNum(r[12]),
        funded:        parseNum(r[13]),
        fundedDollars: parseNum(r[14]),
      },
      snapshot: {
        spend:         parseNum(r[16]),
        traffic:       parseNum(r[17]),
        starts:        parseNum(r[18]),
        tofu:          parseNum(r[19]),
        tofuDollars:   parseNum(r[20]),
        funded:        parseNum(r[21]),
        fundedDollars: parseNum(r[22]),
      },
      channels: {},
    });
  }
  return results;
}

export async function fetchSheetsData(): Promise<{ daily: SheetRow[]; forecast: SheetRow[] }> {
  if (cache && Date.now() - cache.ts < CACHE_TTL) return cache.data;

  const credentials = {
    client_email: 'morpheus-sheets@morpheus-490203.iam.gserviceaccount.com',
    private_key: '-----BEGIN PRIVATE KEY-----\nMIIEvAIBADANBgkqhkiG9w0BAQEFAASCBKYwggSiAgEAAoIBAQCfPAIWcRStNZJt\nutORbVaRXFWezrVkw5/l3ltSIu0j27pVFsBkznaFUi92djjwvdD6yP+P3eXn7EjS\nidgEgNHLnaOmZ/EY3nErJSUemGcDDpZondbRxcGUyNtucILsRc4k05wzLXB6hi3r\nhTvnvvFXs2YdZr7XPUDMvW3uvepTndz1NpMWgNIW/O6V/akyt8ZNsK/i81xsmrEN\n0X+NMVlCL8rD5ll5TVejayHwi9tHKzVYu9LWEGG2bPg1SCauaNFGwraMMfM8J/hg\nXcXZZsxpIOjO39tlj6ON7mm6wm7JK/oRBsuxn6jZ1RAL+TSNjCqw/UO7rHlaD++A\ndQWYzDN/AgMBAAECggEACj26yKS3NrimVUZZyxWkJq8wlokm43ctdoRJjUvPwqmk\nH0raTuF0f/icMttBqEIdCbQZs7AK1FK/EENrUEbUt2rJFq/Cst3Dm4nFDGWy4mBy\nzgGwykcUvzP34O99jCKlMnslpaj7ffXZSDeGdc4zCXfxTlzIU2GOJFzekCdIxd3c\nWa9AYSGggvf7+s66Nd3JCTOzh1RBT1NisfEPyzT91N+zIdRm9KRup9vIr41gydm2\nZKat7zkOmq83v1OVMIKNDCcoi1ehR1kjz4mgvJQRy6tpq0cZ9HKPVrfJ5MxPr0Qf\npbsfDmW/S+Pe9ETQGHBFOFGBDYLRiYW9YoCLocxsuQKBgQDNWituJ2W4zMrYMPjS\nKouD0ic+gd2tIaXXVSoiO4mxxdnOr1gOKhXPEm4hfrBt5miV0etjkDy38ShrN/MV\nQhr6GYTK8G4Bw1cVYi7PymVgyj3EobLqfdFuNLpyEmawZ7Ewfs2zWTBVHTkPc78A\nMuJm+1JnXzSKyDoACzD8xWS8ZQKBgQDGgfvlUhqyANuacjde6/3sqgP2cuSxcanX\nRaK0NxDYgeQqgsIdVHoz8baThpBl9FEnjU74yKbKR53tV/2EVDU1dMaX8f/Ka5xm\nzvcg7OJNFii5PXdzByw2m2Wco+mIG+NwmkEQeqQQZzSEvxy5xlMtK+AabpNSGCps\njvYKv5nYEwKBgDWXFYRutaYvk7Qtu5GlVrl1C5bNb1tyT4RNjmxWm02Qc5HzwogX\nxY8/oQwOst5LZfnLSaG3D5F1VvX8KOzgTof8RuJrMlo1bzF+aPcDO8exn8MD69w0\nL4aSLiH82V2qAdzFCsuGOA3OTYjRzQOxQ9JaPhwKBX0+WZyPTx54KRzdAoGAAg26\nM2ckC49itjhURlEesWIY5GXP494PKcD4q/Cd5f+CAsaTh4YmNX9cqi4MNGHQrR4T\nIRPCVfljst7kKohMfJ8Wpt/EC64NUir194s71BxUk4YFRFVgqbf11ycC9XuEYNfX\nsHn0VI8cxfrMK0fX+HGpwdw+/exuE+1usjHFP60CgYBTNtWyt4qIXtolBnJSLyj5\nC/fm5kQiuOxWcNcUW0eK6ohtP2FUVaw+CDIulN/MiZci/3K50f494NF1MJFmn4EU\n+V11jO7vylx5LeW+MMaa0jQnsi0UtlGGNLZumS8yO0BlqX52HaGkSD8dzoVJUScg\nfvRHnPYx5KAoeq9pVAr1Yw==\n-----END PRIVATE KEY-----\n',
  };
  const SHEET_ID = '16ODUD7ZuXzVjZW4cFGBbNZVnuxUs-lTtYEz-0mNd_nM';

  const auth = new google.auth.JWT({
    email: credentials.client_email,
    key: credentials.private_key,
    scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'],
  });

  const sheets = google.sheets({ version: 'v4', auth });

  const res = await sheets.spreadsheets.values.batchGet({
    spreadsheetId: SHEET_ID,
    // Daily: full range from row 1 so we can read header rows dynamically
    // Forecast (Daily): only needs A3:W (forward-looking projections, no channel breakdown)
    ranges: ['Daily!A1:UV200', 'Forecast (Daily)!A3:W'],
  });

  const [dailyRange, forecastRange] = res.data.valueRanges ?? [];

  const daily    = parseFullSheet((dailyRange?.values   ?? []) as string[][]);
  const forecast = parseRows((forecastRange?.values ?? []) as string[][]);

  const data = { daily, forecast };
  cache = { data, ts: Date.now() };
  return data;
}

// Authoritative daily totals from the Forecast (Daily) tab — matches Pacing tab display.
// Agents should use these figures for total spend / funded dollar questions.
export function buildForecastContext(forecast: SheetRow[]): string {
  if (forecast.length === 0) return '';
  const rows = forecast.filter(r => r.actuals.spend > 0);
  if (rows.length === 0) return '';

  const fmt = (n: number) => n > 0 ? `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—';

  const totalSpend   = rows.reduce((s, r) => s + r.actuals.spend, 0);
  const totalFunded$ = rows.reduce((s, r) => s + r.actuals.fundedDollars, 0);
  const totalFunded  = rows.reduce((s, r) => s + r.actuals.funded, 0);

  // Pre-compute monthly totals so agents don't need to sum individual rows
  const MONTH_NAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const monthMap: Record<string, { spend: number; fundedDollars: number; funded: number; label: string }> = {};
  for (const r of rows) {
    const m = r.date.match(/^(\d{1,2})\/\d{1,2}\/(\d{2,4})$/);
    if (!m) continue;
    const mo = parseInt(m[1]);
    const yr = parseInt(m[2]);
    const fullYear = yr < 100 ? 2000 + yr : yr;
    const key = `${fullYear}-${mo.toString().padStart(2, '0')}`;
    if (!monthMap[key]) monthMap[key] = { spend: 0, fundedDollars: 0, funded: 0, label: `${MONTH_NAMES[mo - 1]} ${fullYear}` };
    monthMap[key].spend         += r.actuals.spend;
    monthMap[key].fundedDollars += r.actuals.fundedDollars;
    monthMap[key].funded        += r.actuals.funded;
  }
  const monthlySummary = Object.entries(monthMap)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, d]) => {
      const cpFunded = d.funded > 0 ? fmt(d.spend / d.funded) : '—';
      return `  ${d.label}: spend ${fmt(d.spend)} | funded$ ${fmt(d.fundedDollars)} | funded# ${d.funded} | cp_funded ${cpFunded}`;
    })
    .join('\n');

  // Last 14 days with pacing targets
  const parseDate = (d: string): number => {
    const m = d.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
    if (!m) return 0;
    const yr = parseInt(m[3]); const fy = yr < 100 ? 2000 + yr : yr;
    return fy * 10000 + parseInt(m[1]) * 100 + parseInt(m[2]);
  };
  const sortedRows = [...rows].sort((a, b) => parseDate(a.date) - parseDate(b.date));
  const recentRows = sortedRows.slice(-14);
  const recentLines = recentRows.map(r => {
    const cpFunded = r.actuals.funded > 0 ? fmt(r.actuals.spend / r.actuals.funded) : '—';
    return `  ${r.date}: spend ${fmt(r.actuals.spend)} | funded$ ${fmt(r.actuals.fundedDollars)} | funded# ${r.actuals.funded} | target_spend ${fmt(r.snapshot.spend)} | target_funded$ ${fmt(r.snapshot.fundedDollars)} | cp_funded ${cpFunded}`;
  });

  return `\n\nFORECAST (DAILY) TAB — authoritative daily totals (these match what the Pacing tab displays):
IMPORTANT: These are the ONLY correct totals. Do NOT reconstruct totals from channel breakdown data — channel data excludes some channels (e.g. Partnerships) and will produce incorrect sums.

PRE-COMPUTED MONTHLY TOTALS — use these directly for month-level questions:
${monthlySummary}

Dataset totals (all time): spend ${fmt(totalSpend)} | funded$ ${fmt(totalFunded$)} | funded# ${totalFunded}

Recent daily rows (last 14 days) — for recent/day-specific questions:
${recentLines.join('\n')}`;
}

export function buildSheetsContext(daily: SheetRow[]): string {
  if (daily.length === 0) return '';

  const rows = daily.filter(r => r.actuals.spend > 0);
  if (rows.length === 0) return '';

  const fmtD = (n: number) => n > 0 ? `$${Math.round(n).toLocaleString('en-US')}` : '—';
  const fmtN = (n: number) => n > 0 ? n.toLocaleString('en-US') : '—';

  const MONTH_NAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

  const parseDateNum = (d: string): number => {
    const m = d.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
    if (!m) return 0;
    const yr = parseInt(m[3]); const fy = yr < 100 ? 2000 + yr : yr;
    return fy * 10000 + parseInt(m[1]) * 100 + parseInt(m[2]);
  };

  const sorted = [...rows].sort((a, b) => parseDateNum(a.date) - parseDateNum(b.date));

  // Monthly aggregation — totals + per-channel breakdown
  interface MonthEntry {
    label: string;
    spend: number; traffic: number; starts: number;
    tofu: number; tofuDollars: number; funded: number; fundedDollars: number;
    channels: Record<string, { spend: number; funded: number; fundedDollars: number }>;
  }
  const monthMap: Record<string, MonthEntry> = {};

  for (const r of sorted) {
    const m = r.date.match(/^(\d{1,2})\/\d{1,2}\/(\d{2,4})$/);
    if (!m) continue;
    const mo = parseInt(m[1]); const yr = parseInt(m[2]);
    const fy = yr < 100 ? 2000 + yr : yr;
    const key = `${fy}-${mo.toString().padStart(2, '0')}`;
    if (!monthMap[key]) {
      monthMap[key] = {
        label: `${MONTH_NAMES[mo - 1]} ${fy}`,
        spend: 0, traffic: 0, starts: 0, tofu: 0,
        tofuDollars: 0, funded: 0, fundedDollars: 0,
        channels: {},
      };
    }
    const e = monthMap[key];
    e.spend         += r.actuals.spend;
    e.traffic       += r.actuals.traffic;
    e.starts        += r.actuals.starts;
    e.tofu          += r.actuals.tofu;
    e.tofuDollars   += r.actuals.tofuDollars;
    e.funded        += r.actuals.funded;
    e.fundedDollars += r.actuals.fundedDollars;
    for (const [ch, cm] of Object.entries(r.channels)) {
      if (!cm.spend && !cm.funded) continue;
      if (!e.channels[ch]) e.channels[ch] = { spend: 0, funded: 0, fundedDollars: 0 };
      e.channels[ch].spend         += cm.spend;
      e.channels[ch].funded        += cm.funded;
      e.channels[ch].fundedDollars += cm.fundedDollars;
    }
  }

  const monthLines = Object.entries(monthMap)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, e]) => {
      const cpF = e.funded > 0 ? fmtD(e.spend / e.funded) : '—';
      const header = `${e.label}: Spend ${fmtD(e.spend)} | Funded# ${fmtN(e.funded)} | Funded$ ${fmtD(e.fundedDollars)} | Traffic ${fmtN(e.traffic)} | Starts ${fmtN(e.starts)} | TOFU ${fmtN(e.tofu)} | CP Funded ${cpF}`;
      const chLines = Object.entries(e.channels)
        .filter(([, c]) => c.spend > 0)
        .sort(([, a], [, b]) => b.spend - a.spend)
        .map(([ch, c]) => `    ${ch}: Spend ${fmtD(c.spend)} | Funded# ${fmtN(c.funded)} | Funded$ ${fmtD(c.fundedDollars)}`);
      return chLines.length > 0 ? `${header}\n${chLines.join('\n')}` : header;
    })
    .join('\n');

  // Last 14 days of daily detail
  const recent = sorted.slice(-14);
  const recentLines = recent.map(r => {
    const t = r.actuals;
    const cpF = t.funded > 0 ? fmtD(t.spend / t.funded) : '—';
    const chSpend = Object.entries(r.channels)
      .filter(([, c]) => c.spend > 0)
      .sort(([, a], [, b]) => b.spend - a.spend)
      .map(([ch, c]) => `${ch} ${fmtD(c.spend)}`);
    return `  ${r.date}: Spend ${fmtD(t.spend)} | Funded# ${t.funded} | Funded$ ${fmtD(t.fundedDollars)} | Traffic ${fmtN(t.traffic)} | CP Funded ${cpF}${chSpend.length ? ` | ${chSpend.join(', ')}` : ''}`;
  });

  return `\n\nCROSS-CHANNEL MONTHLY SUMMARY (Daily tab — full-funnel, Meta is a subset):
NOTE: Use the monthly total row for spend/funded questions. Channel lines are a breakdown of that total.
${monthLines}

DAILY DETAIL — Last 14 days (for recent or day-specific questions):
${recentLines.join('\n')}`;
}
