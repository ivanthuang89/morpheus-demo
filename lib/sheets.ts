import { google } from 'googleapis';

export interface SheetMetrics {
  spend: number;
  traffic: number;
  starts: number;
  tofu: number;
  tofuDollars: number;
  funded: number;
  fundedDollars: number;
  pixelFundedDollars: number;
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
  return { spend: 0, traffic: 0, starts: 0, tofu: 0, tofuDollars: 0, funded: 0, fundedDollars: 0, pixelFundedDollars: 0 };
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
  return null;
}

// Build column → {channel, metric} map from the header rows.
// Fill-forward channel names (merged cells appear once, then blank).
// Row 2 (secondaryRow) takes priority when it has an explicit value — it is the
// more specific sub-header and correctly names channels like "Partnerships" that
// sit inside a broader row-1 group ("Prospecting"). Without this, fill-forward
// from row 1 would absorb Partnerships columns into the Prospecting channel.
// For each channel, take only the first occurrence of each metric (= actuals cols).
function buildColMap(
  channelRow: string[],
  secondaryRow: string[],
  metricRow: string[],
): Record<number, { channel: string; metric: keyof SheetMetrics }> {
  const map: Record<number, { channel: string; metric: keyof SheetMetrics }> = {};
  const len = Math.max(channelRow.length, secondaryRow.length, metricRow.length);

  // Fill-forward, row 2 wins over row 1 when it has an explicit value.
  // Priority: row2 explicit > row1 explicit > fill-forward.
  const channels: string[] = [];
  let current = '';
  for (let i = 0; i < len; i++) {
    const ch1 = channelRow[i]?.trim() ?? '';
    const ch2 = secondaryRow[i]?.trim() ?? '';
    if (ch2) {
      current = ch2; // row 2 is more specific — always wins when present
    } else if (ch1) {
      current = ch1; // row 1 starts a new group
    }
    // else: fill-forward (keep current)
    channels[i] = current;
  }

  // Metadata column headers that are not real channel names — skip entirely
  const EXCLUDED_CHANNELS = new Set(['Platform', 'Tag', 'Campaign', 'Type', 'Label']);

  // Map columns, taking only the first occurrence of each metric per channel
  const seen: Record<string, Set<keyof SheetMetrics>> = {};
  for (let i = 1; i < len; i++) { // col 0 is always date
    const ch = channels[i];
    const mf = metricField(metricRow[i] ?? '');
    if (!ch || !mf) continue;
    if (EXCLUDED_CHANNELS.has(ch)) continue; // skip metadata columns

    if (!seen[ch]) seen[ch] = new Set();
    if (!seen[ch].has(mf)) {
      seen[ch].add(mf);
      map[i] = { channel: ch, metric: mf };
    }
  }

  return map;
}

function isSkippableDate(date: string): boolean {
  if (!date) return true;
  // Must contain "total", "sum", or start with a non-digit letter
  if (/\b(total|totals|sum)\b/i.test(date)) return true;
  if (/^[a-z]/i.test(date.charAt(0)) && !/^\d/.test(date)) return true;
  // Must be a valid date: M/D/YY or M/D/YYYY (after normalizeDate has run)
  if (!/^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(date)) return true;
  return false;
}

// Full Daily tab parser — expects the raw sheet starting from row 1 (A1:UV200).
// Row 1 (index 0) = channel headers, Row 3 (index 2) = metric headers,
// Row 4 (index 3) = all-time totals (skip), Row 5+ (index 4+) = daily data.
// Channel detection is fully dynamic: channel names and metric sub-columns are
// derived entirely from the header rows — no hardcoded channel names or column letters.
function parseFullSheet(rawRows: string[][], accountId = ''): SheetRow[] {
  if (rawRows.length < 5) return [];

  const channelRow    = rawRows[0]; // row 1: channel group headers (fill-forward for merged cells)
  const secondaryRow  = rawRows[1]; // row 2: secondary channel names (e.g. "Partnerships" only in row 2)
  const metricRow     = rawRows[2]; // row 3: metric sub-column headers (Spend, Traffic, …)
  // rawRows[3] = row 4 = all-time totals row — explicitly excluded by slice(4)
  const dataRows      = rawRows.slice(4); // row 5+: daily data

  // Build column → {channel, metric} map from header rows
  // secondaryRow is checked when row 1 is blank so channels like "Partnerships"
  // that only appear in row 2 don't get absorbed into the preceding group
  const colMap = buildColMap(channelRow, secondaryRow, metricRow);

  // Diagnostic: log the first 20 columns of each header row and the resulting colMap
  console.error(`[sheets:daily:headers] accountId="${accountId}" row1 cols 0-19: ${JSON.stringify(channelRow.slice(0, 20))}`);
  console.error(`[sheets:daily:headers] accountId="${accountId}" row2 cols 0-19: ${JSON.stringify(secondaryRow.slice(0, 20))}`);
  console.error(`[sheets:daily:headers] accountId="${accountId}" row3(metrics) cols 0-19: ${JSON.stringify(metricRow.slice(0, 20))}`);
  const colMapPreview = Object.entries(colMap).filter(([c]) => Number(c) < 20).map(([c, v]) => `col${c}=${v.channel}/${v.metric}`).join(', ');
  console.error(`[sheets:daily:headers] accountId="${accountId}" colMap cols 0-19: ${colMapPreview}`);

  const results: SheetRow[] = [];
  // Accumulate per-channel spend across all rows so we can log active channels once
  const channelSpendTotals: Record<string, number> = {};
  let skippedCount = 0;
  let firstRowLogged = false;

  for (const r of dataRows) {
    const date = normalizeDate(r[0]?.trim() ?? '');
    if (isSkippableDate(date)) { skippedCount++; continue; }

    // Diagnostic: log raw columns B–E (indices 1–4) for the first data row
    if (!firstRowLogged) {
      firstRowLogged = true;
      console.error(`[sheets:daily:firstrow] accountId="${accountId}" date="${date}" colB(1)="${r[1]}" colC(2)="${r[2]}" colD(3)="${r[3]}" colE(4)="${r[4]}" colF(5)="${r[5]}" colG(6)="${r[6]}" colH(7)="${r[7]}"`);
    }

    // Dynamic channel breakdown — derived purely from colMap (no hardcoded names)
    const channels: Record<string, SheetMetrics> = {};
    for (const [colStr, { channel, metric }] of Object.entries(colMap)) {
      const col = Number(colStr);
      if (!channels[channel]) channels[channel] = emptyMetrics();
      channels[channel][metric] = parseNum(r[col]);
      // Diagnostic: log every write to Prospecting spend so we can see which column(s) contribute
      if (channel === 'Prospecting' && metric === 'spend') {
        console.error(`[sheets:daily:prospecting] accountId="${accountId}" date="${date}" col=${col} raw="${r[col]}" parsed=${parseNum(r[col])} — colMap entry: channel="${channel}" metric="${metric}"`);
      }
    }

    // Track spend per channel for the summary log below
    for (const [ch, m] of Object.entries(channels)) {
      channelSpendTotals[ch] = (channelSpendTotals[ch] ?? 0) + m.spend;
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
      },
      channels,
    });
  }

  console.log(`[sheets:daily] accountId="${accountId}" skipped ${skippedCount} non-date rows (totals/headers)`);

  // Log every detected channel with its MTD spend so we can spot miscategorization
  const allChannelEntries = Object.entries(channelSpendTotals).sort(([, a], [, b]) => b - a);
  console.log(`[sheets:daily] accountId="${accountId}" — ${results.length} data rows parsed, ${allChannelEntries.length} channels detected:`);
  for (const [ch, spend] of allChannelEntries) {
    console.log(`  [sheets:daily]   channel="${ch}"  MTD spend=$${spend.toFixed(2)}`);
  }

  // Log how fixed-column actuals/totals row[1..7] map vs channel sums — helps catch double-counting
  const fixedTotalsSpend  = results.reduce((s, r) => s + r.actuals.spend, 0);
  const channelSumSpend   = results.reduce((s, r) => s + Object.values(r.channels).reduce((cs, m) => cs + m.spend, 0), 0);
  console.log(`[sheets:daily] accountId="${accountId}" — fixed-col actuals spend total=$${fixedTotalsSpend.toFixed(2)}, sum-of-channels spend total=$${channelSumSpend.toFixed(2)}, diff=$${(channelSumSpend - fixedTotalsSpend).toFixed(2)}`);

  return results;
}

// Simple parser for the Forecast (Daily) tab — reads A3:W, no channel breakdown needed.
// Uses fixed column positions (template is standardised — no header detection required).
// Date = col A, Actuals = B–H, Forecast/delta = I–O, Snapshot/targets = Q–W.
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
      },
      channels: {},
    });
  }
  return results;
}

export interface PartnershipRow {
  date: string;
  dateEnd?: string;
  publisher: string;
  placement: string;
  previewUrl: string;
  headline: string;
  spend: number;
  fundedDollars: number;
  roas: number;
}

const partnershipsCaches = new Map<string, { data: PartnershipRow[]; ts: number }>();
const PARTNERSHIPS_CACHE_TTL = 30 * 60 * 1000;

export async function buildPartnershipsData(sheetId: string): Promise<PartnershipRow[]> {
  if (!sheetId) return [];
  const cached = partnershipsCaches.get(sheetId);
  if (cached && Date.now() - cached.ts < PARTNERSHIPS_CACHE_TTL) {
    return cached.data;
  }

  const credentials = {
    client_email: 'morpheus-sheets@morpheus-490203.iam.gserviceaccount.com',
    private_key: '-----BEGIN PRIVATE KEY-----\nMIIEvAIBADANBgkqhkiG9w0BAQEFAASCBKYwggSiAgEAAoIBAQCfPAIWcRStNZJt\nutORbVaRXFWezrVkw5/l3ltSIu0j27pVFsBkznaFUi92djjwvdD6yP+P3eXn7EjS\nidgEgNHLnaOmZ/EY3nErJSUemGcDDpZondbRxcGUyNtucILsRc4k05wzLXB6hi3r\nhTvnvvFXs2YdZr7XPUDMvW3uvepTndz1NpMWgNIW/O6V/akyt8ZNsK/i81xsmrEN\n0X+NMVlCL8rD5ll5TVejayHwi9tHKzVYu9LWEGG2bPg1SCauaNFGwraMMfM8J/hg\nXcXZZsxpIOjO39tlj6ON7mm6wm7JK/oRBsuxn6jZ1RAL+TSNjCqw/UO7rHlaD++A\ndQWYzDN/AgMBAAECggEACj26yKS3NrimVUZZyxWkJq8wlokm43ctdoRJjUvPwqmk\nH0raTuF0f/icMttBqEIdCbQZs7AK1FK/EENrUEbUt2rJFq/Cst3Dm4nFDGWy4mBy\nzgGwykcUvzP34O99jCKlMnslpaj7ffXZSDeGdc4zCXfxTlzIU2GOJFzekCdIxd3c\nWa9AYSGggvf7+s66Nd3JCTOzh1RBT1NisfEPyzT91N+zIdRm9KRup9vIr41gydm2\nZKat7zkOmq83v1OVMIKNDCcoi1ehR1kjz4mgvJQRy6tpq0cZ9HKPVrfJ5MxPr0Qf\npbsfDmW/S+Pe9ETQGHBFOFGBDYLRiYW9YoCLocxsuQKBgQDNWituJ2W4zMrYMPjS\nKouD0ic+gd2tIaXXVSoiO4mxxdnOr1gOKhXPEm4hfrBt5miV0etjkDy38ShrN/MV\nQhr6GYTK8G4Bw1cVYi7PymVgyj3EobLqfdFuNLpyEmawZ7Ewfs2zWTBVHTkPc78A\nMuJm+1JnXzSKyDoACzD8xWS8ZQKBgQDGgfvlUhqyANuacjde6/3sqgP2cuSxcanX\nRaK0NxDYgeQqgsIdVHoz8baThpBl9FEnjU74yKbKR53tV/2EVDU1dMaX8f/Ka5xm\nzvcg7OJNFii5PXdzByw2m2Wco+mIG+NwmkEQeqQQZzSEvxy5xlMtK+AabpNSGCps\njvYKv5nYEwKBgDWXFYRutaYvk7Qtu5GlVrl1C5bNb1tyT4RNjmxWm02Qc5HzwogX\nxY8/oQwOst5LZfnLSaG3D5F1VvX8KOzgTof8RuJrMlo1bzF+aPcDO8exn8MD69w0\nL4aSLiH82V2qAdzFCsuGOA3OTYjRzQOxQ9JaPhwKBX0+WZyPTx54KRzdAoGAAg26\nM2ckC49itjhURlEesWIY5GXP494PKcD4q/Cd5f+CAsaTh4YmNX9cqi4MNGHQrR4T\nIRPCVfljst7kKohMfJ8Wpt/EC64NUir194s71BxUk4YFRFVgqbf11ycC9XuEYNfX\nsHn0VI8cxfrMK0fX+HGpwdw+/exuE+1usjHFP60CgYBTNtWyt4qIXtolBnJSLyj5\nC/fm5kQiuOxWcNcUW0eK6ohtP2FUVaw+CDIulN/MiZci/3K50f494NF1MJFmn4EU\n+V11jO7vylx5LeW+MMaa0jQnsi0UtlGGNLZumS8yO0BlqX52HaGkSD8dzoVJUScg\nfvRHnPYx5KAoeq9pVAr1Yw==\n-----END PRIVATE KEY-----\n',
  };

  const auth = new google.auth.JWT({
    email: credentials.client_email,
    key: credentials.private_key,
    scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'],
  });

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
    const roas          = parseNum(roasRaw);

    // Skip rows where all spend/funded/roas are zero — future placeholders with no actuals yet
    if (spend === 0 && fundedDollars === 0 && roas === 0) continue;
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
      const avgRoas = sends.reduce((s, r) => s + r.roas, 0) / sends.length;
      const best = [...sends].sort((a, b) => b.roas - a.roas)[0];
      return `  ${pub}: ${sends.length} sends, avg ROAS ${avgRoas.toFixed(0)}%, best headline: "${best.headline}" (${best.roas.toFixed(0)}% ROAS)`;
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

export async function fetchSheetsData(sheetId: string): Promise<{ daily: SheetRow[]; forecast: SheetRow[] }> {
  console.log(`[sheets] fetchSheetsData called with sheetId="${sheetId}"`);
  const cached = caches.get(sheetId);
  if (cached && Date.now() - cached.ts < CACHE_TTL) {
    console.log(`[sheets] returning cached data for sheetId="${sheetId}"`);
    return cached.data;
  }

  const credentials = {
    client_email: 'morpheus-sheets@morpheus-490203.iam.gserviceaccount.com',
    private_key: '-----BEGIN PRIVATE KEY-----\nMIIEvAIBADANBgkqhkiG9w0BAQEFAASCBKYwggSiAgEAAoIBAQCfPAIWcRStNZJt\nutORbVaRXFWezrVkw5/l3ltSIu0j27pVFsBkznaFUi92djjwvdD6yP+P3eXn7EjS\nidgEgNHLnaOmZ/EY3nErJSUemGcDDpZondbRxcGUyNtucILsRc4k05wzLXB6hi3r\nhTvnvvFXs2YdZr7XPUDMvW3uvepTndz1NpMWgNIW/O6V/akyt8ZNsK/i81xsmrEN\n0X+NMVlCL8rD5ll5TVejayHwi9tHKzVYu9LWEGG2bPg1SCauaNFGwraMMfM8J/hg\nXcXZZsxpIOjO39tlj6ON7mm6wm7JK/oRBsuxn6jZ1RAL+TSNjCqw/UO7rHlaD++A\ndQWYzDN/AgMBAAECggEACj26yKS3NrimVUZZyxWkJq8wlokm43ctdoRJjUvPwqmk\nH0raTuF0f/icMttBqEIdCbQZs7AK1FK/EENrUEbUt2rJFq/Cst3Dm4nFDGWy4mBy\nzgGwykcUvzP34O99jCKlMnslpaj7ffXZSDeGdc4zCXfxTlzIU2GOJFzekCdIxd3c\nWa9AYSGggvf7+s66Nd3JCTOzh1RBT1NisfEPyzT91N+zIdRm9KRup9vIr41gydm2\nZKat7zkOmq83v1OVMIKNDCcoi1ehR1kjz4mgvJQRy6tpq0cZ9HKPVrfJ5MxPr0Qf\npbsfDmW/S+Pe9ETQGHBFOFGBDYLRiYW9YoCLocxsuQKBgQDNWituJ2W4zMrYMPjS\nKouD0ic+gd2tIaXXVSoiO4mxxdnOr1gOKhXPEm4hfrBt5miV0etjkDy38ShrN/MV\nQhr6GYTK8G4Bw1cVYi7PymVgyj3EobLqfdFuNLpyEmawZ7Ewfs2zWTBVHTkPc78A\nMuJm+1JnXzSKyDoACzD8xWS8ZQKBgQDGgfvlUhqyANuacjde6/3sqgP2cuSxcanX\nRaK0NxDYgeQqgsIdVHoz8baThpBl9FEnjU74yKbKR53tV/2EVDU1dMaX8f/Ka5xm\nzvcg7OJNFii5PXdzByw2m2Wco+mIG+NwmkEQeqQQZzSEvxy5xlMtK+AabpNSGCps\njvYKv5nYEwKBgDWXFYRutaYvk7Qtu5GlVrl1C5bNb1tyT4RNjmxWm02Qc5HzwogX\nxY8/oQwOst5LZfnLSaG3D5F1VvX8KOzgTof8RuJrMlo1bzF+aPcDO8exn8MD69w0\nL4aSLiH82V2qAdzFCsuGOA3OTYjRzQOxQ9JaPhwKBX0+WZyPTx54KRzdAoGAAg26\nM2ckC49itjhURlEesWIY5GXP494PKcD4q/Cd5f+CAsaTh4YmNX9cqi4MNGHQrR4T\nIRPCVfljst7kKohMfJ8Wpt/EC64NUir194s71BxUk4YFRFVgqbf11ycC9XuEYNfX\nsHn0VI8cxfrMK0fX+HGpwdw+/exuE+1usjHFP60CgYBTNtWyt4qIXtolBnJSLyj5\nC/fm5kQiuOxWcNcUW0eK6ohtP2FUVaw+CDIulN/MiZci/3K50f494NF1MJFmn4EU\n+V11jO7vylx5LeW+MMaa0jQnsi0UtlGGNLZumS8yO0BlqX52HaGkSD8dzoVJUScg\nfvRHnPYx5KAoeq9pVAr1Yw==\n-----END PRIVATE KEY-----\n',
  };
  const SHEET_ID = sheetId;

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

  const daily    = parseFullSheet((dailyRange?.values   ?? []) as string[][], sheetId);
  const forecast = parseRows((forecastRange?.values ?? []) as string[][]);

  const data = { daily, forecast };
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

// ── Master Accounts Sheet ──────────────────────────────────────────────────────

export interface AccountConfig {
  id: string;
  name: string;
  sheetId?: string;
  partnershipsSheetId?: string;
  keyDates: { endDate: string; period1: string; period2: string; period3: string };
}

const ACCOUNTS_SHEET_CREDENTIALS = {
  client_email: 'morpheus-sheets@morpheus-490203.iam.gserviceaccount.com',
  private_key: '-----BEGIN PRIVATE KEY-----\nMIIEvAIBADANBgkqhkiG9w0BAQEFAASCBKYwggSiAgEAAoIBAQCfPAIWcRStNZJt\nutORbVaRXFWezrVkw5/l3ltSIu0j27pVFsBkznaFUi92djjwvdD6yP+P3eXn7EjS\nidgEgNHLnaOmZ/EY3nErJSUemGcDDpZondbRxcGUyNtucILsRc4k05wzLXB6hi3r\nhTvnvvFXs2YdZr7XPUDMvW3uvepTndz1NpMWgNIW/O6V/akyt8ZNsK/i81xsmrEN\n0X+NMVlCL8rD5ll5TVejayHwi9tHKzVYu9LWEGG2bPg1SCauaNFGwraMMfM8J/hg\nXcXZZsxpIOjO39tlj6ON7mm6wm7JK/oRBsuxn6jZ1RAL+TSNjCqw/UO7rHlaD++A\ndQWYzDN/AgMBAAECggEACj26yKS3NrimVUZZyxWkJq8wlokm43ctdoRJjUvPwqmk\nH0raTuF0f/icMttBqEIdCbQZs7AK1FK/EENrUEbUt2rJFq/Cst3Dm4nFDGWy4mBy\nzgGwykcUvzP34O99jCKlMnslpaj7ffXZSDeGdc4zCXfxTlzIU2GOJFzekCdIxd3c\nWa9AYSGggvf7+s66Nd3JCTOzh1RBT1NisfEPyzT91N+zIdRm9KRup9vIr41gydm2\nZKat7zkOmq83v1OVMIKNDCcoi1ehR1kjz4mgvJQRy6tpq0cZ9HKPVrfJ5MxPr0Qf\npbsfDmW/S+Pe9ETQGHBFOFGBDYLRiYW9YoCLocxsuQKBgQDNWituJ2W4zMrYMPjS\nKouD0ic+gd2tIaXXVSoiO4mxxdnOr1gOKhXPEm4hfrBt5miV0etjkDy38ShrN/MV\nQhr6GYTK8G4Bw1cVYi7PymVgyj3EobLqfdFuNLpyEmawZ7Ewfs2zWTBVHTkPc78A\nMuJm+1JnXzSKyDoACzD8xWS8ZQKBgQDGgfvlUhqyANuacjde6/3sqgP2cuSxcanX\nRaK0NxDYgeQqgsIdVHoz8baThpBl9FEnjU74yKbKR53tV/2EVDU1dMaX8f/Ka5xm\nzvcg7OJNFii5PXdzByw2m2Wco+mIG+NwmkEQeqQQZzSEvxy5xlMtK+AabpNSGCps\njvYKv5nYEwKBgDWXFYRutaYvk7Qtu5GlVrl1C5bNb1tyT4RNjmxWm02Qc5HzwogX\nxY8/oQwOst5LZfnLSaG3D5F1VvX8KOzgTof8RuJrMlo1bzF+aPcDO8exn8MD69w0\nL4aSLiH82V2qAdzFCsuGOA3OTYjRzQOxQ9JaPhwKBX0+WZyPTx54KRzdAoGAAg26\nM2ckC49itjhURlEesWIY5GXP494PKcD4q/Cd5f+CAsaTh4YmNX9cqi4MNGHQrR4T\nIRPCVfljst7kKohMfJ8Wpt/EC64NUir194s71BxUk4YFRFVgqbf11ycC9XuEYNfX\nsHn0VI8cxfrMK0fX+HGpwdw+/exuE+1usjHFP60CgYBTNtWyt4qIXtolBnJSLyj5\nC/fm5kQiuOxWcNcUW0eK6ohtP2FUVaw+CDIulN/MiZci/3K50f494NF1MJFmn4EU\n+V11jO7vylx5LeW+MMaa0jQnsi0UtlGGNLZumS8yO0BlqX52HaGkSD8dzoVJUScg\nfvRHnPYx5KAoeq9pVAr1Yw==\n-----END PRIVATE KEY-----\n',
};

let accountsCache: { data: AccountConfig[]; ts: number } | null = null;
const ACCOUNTS_CACHE_TTL = 30 * 1000; // 30 seconds

export async function buildAccountsList(): Promise<AccountConfig[]> {
  const sheetId = process.env.ACCOUNTS_SHEET_ID;
  if (!sheetId) return [];

  if (accountsCache && Date.now() - accountsCache.ts < ACCOUNTS_CACHE_TTL) {
    return accountsCache.data;
  }

  try {
    const auth = new google.auth.JWT({
      email: ACCOUNTS_SHEET_CREDENTIALS.client_email,
      key: ACCOUNTS_SHEET_CREDENTIALS.private_key,
      scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'],
    });
    const sheets = google.sheets({ version: 'v4', auth });
    const res = await sheets.spreadsheets.values.get({
      spreadsheetId: sheetId,
      range: 'Accounts!A:H',
    });

    const rows = (res.data.values ?? []).slice(1); // skip header row
    const accounts: AccountConfig[] = rows
      .filter(r => {
        const name = r[0]?.toString().trim() ?? '';
        const id = r[1]?.toString().trim() ?? '';
        const nameLower = name.toLowerCase();
        if (!name || !id) { console.log('[accounts] skipping row (empty):', name); return false; }
        if (nameLower === 'account name') { console.log('[accounts] skipping row:', name); return false; }
        if (nameLower === 'account') { console.log('[accounts] skipping row:', name); return false; }
        if (!id.startsWith('act_')) { console.log('[accounts] skipping row:', name); return false; }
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
