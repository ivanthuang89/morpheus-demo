import { AdSetRow, ThresholdSettings, DEFAULT_THRESHOLDS } from './types';
import { detectFunnel, detectFormat, computeOutcome, computeNextStep } from './utils';

// ── Naming parsers ─────────────────────────────────────────────────────────────
// These parse the internal naming convention used in ad and ad set names.
// Raw names are kept in the data for filtering and matching; parsers are applied
// at display and prompt-generation time only.

const FORMAT_KEYWORDS = new Set(['static', 'video', 'ugc', 'image', 'carousel']);
const ADSET_STOP_WORDS = new Set(['all', 'manual', 'auto', 'higvol', 'lowvol', 'x']);

function splitCamelCase(s: string): string {
  return s.replace(/([a-z])([A-Z])/g, '$1 $2');
}

/**
 * Extracts a human-readable ad name.
 * Splits by '_', skips the leading date segment (index 0), collects
 * subsequent segments until a format keyword (Static, Video, UGC, etc.),
 * then replaces hyphens with spaces.
 *
 * "021826_200k-Hours"          → "200k Hours"
 * "021826_200k-Hours_V31-M42"  → "200k Hours"  (stops before format/end)
 */
/**
 * Extracts the concept/creative name — the segment at index 1 after the date.
 * "031126_First-Mover_Static_US_..."  → "First Mover"
 */
export function parseConceptName(adSetName: string): string {
  if (!adSetName) return adSetName;
  const parts = adSetName.split('_');
  if (parts.length < 2) return adSetName;
  return parts[1].replace(/-/g, ' ');
}

export function parseAdName(rawName: string): string {
  if (!rawName) return rawName;
  const parts = rawName.split('_');
  if (parts.length < 2) return rawName;
  const taken: string[] = [];
  for (let i = 1; i < parts.length; i++) {
    if (FORMAT_KEYWORDS.has(parts[i].toLowerCase())) break;
    taken.push(parts[i]);
  }
  if (taken.length === 0) return rawName;
  return taken.join(' ').replace(/-/g, ' ');
}

/**
 * Extracts the audience/targeting label from an ad set name.
 * Finds the 'US' segment, takes everything after it until a stop word
 * (All, Manual, Auto, HigVol, LowVol, x), splits camelCase, and
 * replaces hyphens with spaces.
 *
 * "031126_First-Mover_Static_US_EnteredFunnel_18+_All_Manual_..."  → "Entered Funnel 18+"
 * "031126_Problem-Solution_Static_US_Funded_18+_All_..."           → "Funded 18+"
 *
 * Falls back to the raw name if 'US' is not found.
 */
export function parseAdSetName(rawName: string): string {
  if (!rawName) return rawName;
  const parts = rawName.split('_');
  const usIdx = parts.findIndex(p => p === 'US');
  if (usIdx === -1) return rawName;
  const taken: string[] = [];
  for (let i = usIdx + 1; i < parts.length; i++) {
    if (ADSET_STOP_WORDS.has(parts[i].toLowerCase())) break;
    taken.push(parts[i]);
  }
  if (taken.length === 0) return rawName;
  return splitCamelCase(taken.join(' ').replace(/-/g, ' '));
}

function parseNumber(val: string | undefined): number {
  if (!val) return 0;
  const cleaned = val.replace(/[$,%]/g, '').trim();
  return parseFloat(cleaned) || 0;
}

function findColumn(headers: string[], candidates: string[]): number {
  for (const c of candidates) {
    const idx = headers.findIndex(h => h.toLowerCase().includes(c.toLowerCase()));
    if (idx !== -1) return idx;
  }
  return -1;
}

export function parseCSVOrTSV(raw: string, thresholds: ThresholdSettings = DEFAULT_THRESHOLDS): AdSetRow[] {
  const lines = raw.trim().split('\n').filter(l => l.trim());
  if (lines.length < 2) return [];

  // Auto-detect delimiter
  const firstLine = lines[0];
  const tabCount = (firstLine.match(/\t/g) || []).length;
  const commaCount = (firstLine.match(/,/g) || []).length;
  const delimiter = tabCount >= commaCount ? '\t' : ',';

  const headers = parseLine(firstLine, delimiter).map(h => h.trim().replace(/^"|"$/g, ''));

  // Map column indices
  const colMap = {
    adName: findColumn(headers, ['ad name', 'ad_name']),
    adSet: findColumn(headers, ['ad set name', 'adset name', 'ad set', 'adset']),
    campaign: findColumn(headers, ['campaign name', 'campaign']),
    spend: findColumn(headers, ['amount spent', 'spend', 'cost']),
    revenue: findColumn(headers, ['purchase roas (return on ad spend)', 'website purchase roas', 'purchase value', 'revenue', 'conversion value', 'value']),
    purchases: findColumn(headers, ['purchases', 'website purchases', 'conversions', 'results']),
    impressions: findColumn(headers, ['impressions', 'impr']),
    clicks: findColumn(headers, ['link clicks', 'clicks']),
    ctr: findColumn(headers, ['ctr (link click-through rate)', 'ctr (all)', 'ctr', 'click-through rate']),
  };

  const rows: AdSetRow[] = [];

  for (let i = 1; i < lines.length; i++) {
    const cells = parseLine(lines[i], delimiter).map(c => c.trim().replace(/^"|"$/g, ''));
    if (cells.every(c => !c)) continue;

    const adName = colMap.adName >= 0 ? cells[colMap.adName] || '' : '';
    const adSetName = colMap.adSet >= 0 ? cells[colMap.adSet] || '' : '';
    const campaignName = colMap.campaign >= 0 ? cells[colMap.campaign] || '' : '';

    if (!adSetName) continue;

    const spend = parseNumber(cells[colMap.spend]);
    const impressions = parseNumber(cells[colMap.impressions]);
    const clicks = parseNumber(cells[colMap.clicks]);
    const purchases = Math.round(parseNumber(cells[colMap.purchases]));

    // Handle ROAS vs revenue: Meta exports "Purchase ROAS" as a ratio
    let revenue = 0;
    let roas = 0;
    const rawRevenue = colMap.revenue >= 0 ? cells[colMap.revenue] : '';
    const parsedRevenue = parseNumber(rawRevenue);

    // If the value looks like a ROAS ratio (< 100 for typical ad spend), treat as ROAS
    if (parsedRevenue > 0 && parsedRevenue < 100 && spend > 0) {
      roas = parsedRevenue;
      revenue = roas * spend;
    } else {
      revenue = parsedRevenue;
      roas = spend > 0 ? revenue / spend : 0;
    }

    const cpa = purchases > 0 ? spend / purchases : 0;

    let ctr = 0;
    if (colMap.ctr >= 0 && cells[colMap.ctr]) {
      ctr = parseNumber(cells[colMap.ctr]) / 100;
    } else if (impressions > 0) {
      ctr = clicks / impressions;
    }

    const funnel = detectFunnel(campaignName);
    const format = detectFormat(adSetName);
    const outcome = computeOutcome({ funnel, spend, revenue, purchases, roas, cpa }, thresholds);
    const nextStep = computeNextStep(outcome, format);

    rows.push({
      id: `${i}-${adSetName}`,
      adName: adName || undefined,
      adSetName,
      campaignName,
      funnel,
      format,
      spend,
      revenue,
      purchases,
      roas,
      cpa,
      ctr,
      impressions,
      clicks,
      outcome,
      nextStep,
    });
  }

  return rows;
}

function parseLine(line: string, delimiter: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === delimiter && !inQuotes) {
      result.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  result.push(current);
  return result;
}

export function parseAPIResponse(data: unknown, thresholds: ThresholdSettings = DEFAULT_THRESHOLDS): AdSetRow[] {
  console.log('[parseAPIResponse] raw response:', JSON.stringify(data, null, 2));

  if (!data || typeof data !== 'object') {
    console.log('[parseAPIResponse] data is null/undefined/non-object, returning []');
    return [];
  }

  // Handle array of objects
  if (Array.isArray(data)) {
    console.log('[parseAPIResponse] top-level array, length:', data.length);
    console.log('[parseAPIResponse] first item:', JSON.stringify(data[0], null, 2));
    return data
      .map((item: Record<string, unknown>, i: number) => parseAPIItem(item, i, thresholds))
      .filter((r): r is AdSetRow => r !== null);
  }

  // Handle { data: [...] } wrapper
  const dataObj = data as Record<string, unknown>;
  if (dataObj.data && Array.isArray(dataObj.data)) {
    console.log('[parseAPIResponse] found data[] wrapper, length:', dataObj.data.length);
    console.log('[parseAPIResponse] first item:', JSON.stringify(dataObj.data[0], null, 2));
    return dataObj.data
      .map((item: Record<string, unknown>, i: number) => parseAPIItem(item, i, thresholds))
      .filter((r): r is AdSetRow => r !== null);
  }

  console.log('[parseAPIResponse] unrecognized shape, top-level keys:', Object.keys(dataObj));
  return [];
}

function parseAPIItem(item: Record<string, unknown>, index: number, thresholds: ThresholdSettings): AdSetRow | null {
  const getString = (keys: string[]) => {
    for (const k of keys) {
      if (typeof item[k] === 'string') return item[k] as string;
    }
    return '';
  };
  const getNum = (keys: string[]) => {
    for (const k of keys) {
      if (item[k] !== undefined && item[k] !== null) {
        const n = parseFloat(String(item[k]));
        if (!isNaN(n)) return n;
      }
    }
    return 0;
  };

  console.log(`[parseAPIItem #${index}] keys:`, Object.keys(item));

  // Support both the exact API field names and snake_case fallbacks
  const adName = getString(['Ad name', 'ad_name', 'adName']) || undefined;
  const adSetName = getString([
    'Ad set name',
    'adset_name', 'ad_set_name', 'name', 'adSetName',
  ]);
  const campaignName = getString([
    'Campaign name',
    'campaign_name', 'campaignName', 'campaign',
  ]);

  console.log(`[parseAPIItem #${index}] adSetName:`, JSON.stringify(adSetName));

  if (!adSetName.trim()) {
    console.log(`[parseAPIItem #${index}] filtered out — empty adSetName`);
    return null;
  }

  const spend = getNum(['Amount spent (USD)', 'spend', 'amount_spent']);
  const impressions = getNum(['Impressions', 'impressions']);
  const clicks = getNum(['Link clicks', 'clicks', 'link_clicks']);
  const purchases = Math.round(getNum(['Purchases', 'purchases', 'conversions', 'results']));
  const starts = Math.round(getNum(['Starts', 'starts']));
  const revenue = getNum([
    'Website purchases conversion value',
    'purchase_value', 'revenue', 'conversion_values', 'value',
  ]);
  const roas = spend > 0 ? revenue / spend : 0;
  const cpa = purchases > 0 ? spend / purchases : 0;

  // API returns CTR as a percentage (e.g. 5.49 means 5.49%), convert to decimal
  const ctrRaw = getNum(['Unique CTR (link click-through rate)', 'ctr', 'CTR']);
  const ctr = ctrRaw > 1 ? ctrRaw / 100 : (impressions > 0 ? clicks / impressions : 0);

  const funnel = detectFunnel(campaignName);
  const format = detectFormat(adSetName);
  const outcome = computeOutcome({ funnel, spend, revenue, purchases, roas, cpa }, thresholds);
  const nextStep = computeNextStep(outcome, format);

  return {
    id: `api-${index}-${adSetName}`,
    adName,
    adSetName,
    campaignName,
    funnel,
    format,
    spend,
    revenue,
    purchases,
    roas,
    cpa,
    ctr,
    impressions,
    clicks,
    starts: starts > 0 ? starts : undefined,
    outcome,
    nextStep,
    thumbnail_url: typeof item['thumbnail_url'] === 'string' ? item['thumbnail_url'] : undefined,
  };
}
