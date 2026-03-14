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

  const fmtDelta = (n: number) => n === 0 ? '—' : (n >= 0 ? '+' : '') + n.toFixed(1) + '%';

  const lines = rows.map(r => {
    const cpTofu = r.actuals.tofu > 0 ? `$${Math.round(r.actuals.tofuDollars / r.actuals.tofu).toLocaleString()}` : '—';
    const cpFunded = r.actuals.funded > 0 ? `$${Math.round(r.actuals.fundedDollars / r.actuals.funded).toLocaleString()}` : '—';
    return `  ${r.date}: spend ${fmt(r.actuals.spend)} (vs snapshot ${fmtDelta(r.forecast.spend)}) | funded$ ${fmt(r.actuals.fundedDollars)} (vs snapshot ${fmtDelta(r.forecast.fundedDollars)}) | CP TOFU ${cpTofu} | CP Funded ${cpFunded}`;
  });

  return `\n\nCross-channel actuals (Daily tab) — last ${rows.length} days, full-funnel totals, Meta spend is a subset:
Note: The Daily tab "forecast" columns show % variance between actuals and snapshot (Actuals vs Snapshot % delta — not dollar forecasts). The Forecast (Daily) tab contains forward-looking projections.
${lines.join('\n')}`;
}
