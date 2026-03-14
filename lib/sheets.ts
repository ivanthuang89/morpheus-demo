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
  forecast: SheetMetrics;
  snapshot: SheetMetrics;
}

interface CacheEntry {
  data: { daily: SheetRow[]; forecast: SheetRow[] };
  ts: number;
}

let cache: CacheEntry | null = null;
const CACHE_TTL = 30 * 60 * 1000; // 30 minutes

function parseNum(v: string | undefined): number {
  if (!v || v.trim() === '' || v.trim() === '-') return 0;
  return parseFloat(v.replace(/[$,%]/g, '').replace(/,/g, '')) || 0;
}

function parseRows(rawRows: string[][]): SheetRow[] {
  const results: SheetRow[] = [];
  for (let i = 0; i < rawRows.length; i++) {
    const r = rawRows[i];
    const date = r[0]?.trim() ?? '';
    if (!date) continue;
    // Skip if this looks like a totals/header row (row 4 in the sheet is row index 1 in the range)
    // We detect it by checking if the date cell contains "Total" or is non-date-like
    if (/total/i.test(date) || /^[a-z]/i.test(date.charAt(0)) && !/^\d/.test(date)) continue;

    results.push({
      date,
      actuals: {
        spend:        parseNum(r[1]),
        traffic:      parseNum(r[2]),
        starts:       parseNum(r[3]),
        tofu:         parseNum(r[4]),
        tofuDollars:  parseNum(r[5]),
        funded:       parseNum(r[6]),
        fundedDollars: parseNum(r[7]),
      },
      forecast: {
        spend:        parseNum(r[8]),
        traffic:      parseNum(r[9]),
        starts:       parseNum(r[10]),
        tofu:         parseNum(r[11]),
        tofuDollars:  parseNum(r[12]),
        funded:       parseNum(r[13]),
        fundedDollars: parseNum(r[14]),
      },
      snapshot: {
        spend:        parseNum(r[16]),
        traffic:      parseNum(r[17]),
        starts:       parseNum(r[18]),
        tofu:         parseNum(r[19]),
        tofuDollars:  parseNum(r[20]),
        funded:       parseNum(r[21]),
        fundedDollars: parseNum(r[22]),
      },
    });
  }
  return results;
}

export async function fetchSheetsData(): Promise<{ daily: SheetRow[]; forecast: SheetRow[] }> {
  // Return cached if fresh
  if (cache && Date.now() - cache.ts < CACHE_TTL) return cache.data;

  const credentials = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '{}');
  const sheetId = process.env.GOOGLE_SHEET_ID;

  if (!credentials.client_email || !credentials.private_key || !sheetId) {
    throw new Error('Google Sheets env vars not configured');
  }

  const auth = new google.auth.JWT({
    email: credentials.client_email,
    key: credentials.private_key,
    scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'],
  });

  const sheets = google.sheets({ version: 'v4', auth });

  const res = await sheets.spreadsheets.values.batchGet({
    spreadsheetId: sheetId,
    ranges: ['Daily!A3:W', 'Forecast (Daily)!A3:W'],
  });

  const [dailyRange, forecastRange] = res.data.valueRanges ?? [];

  const daily   = parseRows((dailyRange?.values   ?? []) as string[][]);
  const forecast = parseRows((forecastRange?.values ?? []) as string[][]);

  const data = { daily, forecast };
  cache = { data, ts: Date.now() };
  return data;
}

export function buildSheetsContext(daily: SheetRow[]): string {
  if (daily.length === 0) return '';

  // Last 30 rows with actual spend > 0
  const rows = daily
    .filter(r => r.actuals.spend > 0 || r.forecast.spend > 0)
    .slice(-30);

  if (rows.length === 0) return '';

  const fmt = (n: number) => n > 0 ? `$${Math.round(n).toLocaleString('en-US')}` : '—';
  const pct = (a: number, b: number) => {
    if (b === 0) return '—';
    const d = ((a - b) / b) * 100;
    return (d >= 0 ? '+' : '') + d.toFixed(1) + '%';
  };

  const lines = rows.map(r => {
    const cpTofu = r.actuals.tofu > 0 ? `$${Math.round(r.actuals.tofuDollars / r.actuals.tofu).toLocaleString()}` : '—';
    const cpFunded = r.actuals.funded > 0 ? `$${Math.round(r.actuals.fundedDollars / r.actuals.funded).toLocaleString()}` : '—';
    return `  ${r.date}: actual spend ${fmt(r.actuals.spend)} vs forecast ${fmt(r.forecast.spend)} (${pct(r.actuals.spend, r.forecast.spend)}) | actual funded$ ${fmt(r.actuals.fundedDollars)} vs forecast ${fmt(r.forecast.fundedDollars)} (${pct(r.actuals.fundedDollars, r.forecast.fundedDollars)}) | CP TOFU ${cpTofu} | CP Funded ${cpFunded}`;
  });

  return `\n\nCROSS-CHANNEL PERFORMANCE (last ${rows.length} days — total program, not Meta-only):
Note: these are full-funnel cross-channel totals. Meta spend is a subset of actual spend shown here.
${lines.join('\n')}`;
}
