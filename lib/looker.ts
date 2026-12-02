import type { SheetRow, SheetMetrics, GeoRow, AgeRow, PartnershipRow, PartnershipVariant } from './sheets';

const LOOKER_BASE = 'https://internal.looker.dealmaker.tech';
const TOKEN_TTL = 55 * 60 * 1000; // 55 minutes

// Module-level token cache — shared across all requests on a warm instance
let cachedToken: string | null = null;
let tokenExpiry = 0;

export async function getLookerToken(): Promise<string> {
  if (cachedToken && Date.now() < tokenExpiry) {
    return cachedToken;
  }

  const clientId = process.env.LOOKER_CLIENT_ID;
  const clientSecret = process.env.LOOKER_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error('[looker] Missing LOOKER_CLIENT_ID or LOOKER_CLIENT_SECRET env vars');
  }

  const tokenUrl = `${LOOKER_BASE}/api/4.0/login`;
  console.log(`[looker] Fetching new access token — URL: ${tokenUrl}`);
  console.log(`[looker] Token request: client_id="${clientId}" client_secret length=${clientSecret.length}`);

  const res = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret }).toString(),
  });

  console.log(`[looker] Token response status: ${res.status} ${res.statusText}`);

  if (!res.ok) {
    const body = await res.text();
    console.error(`[looker] Token fetch failed — status=${res.status} body=${body.slice(0, 500)}`);
    throw new Error(`[looker] Token fetch failed: ${res.status} — ${body}`);
  }

  const json = await res.json();
  console.log(`[looker] Token response keys: ${Object.keys(json).join(', ')}`);
  cachedToken = json.access_token as string;
  tokenExpiry = Date.now() + TOKEN_TTL;
  console.log(`[looker] Token acquired (length=${cachedToken?.length ?? 0}), valid for 55 minutes`);
  return cachedToken;
}

export async function queryLookerExplore(
  model: string,
  explore: string,
  fields: string[],
  filters: Record<string, string>,
  limit = 5000,
  sorts?: string[],
): Promise<Record<string, unknown>[]> {
  const token = await getLookerToken();

  const body = {
    model,
    view: explore,
    fields,
    filters,
    limit: String(limit),
    ...(sorts ? { sorts } : {}),
  };

  const queryUrl = `${LOOKER_BASE}/api/4.0/queries/run/json`;
  const bodyJson = JSON.stringify(body);
  console.log(`[looker] Query URL: ${queryUrl}`);
  console.log(`[looker] Query body: ${bodyJson.slice(0, 1000)}`);

  const res = await fetch(queryUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: bodyJson,
  });

  console.log(`[looker] Query response status: ${res.status} ${res.statusText} for ${model}/${explore}`);

  if (!res.ok) {
    const text = await res.text();
    console.error(`[looker] Query failed — status=${res.status} body=${text.slice(0, 500)}`);
    throw new Error(`[looker] Query failed for ${model}/${explore}: ${res.status} — ${text}`);
  }

  const rawText = await res.text();
  console.log(`[looker] Query raw response (first 500 chars): ${rawText.slice(0, 500)}`);

  let data: unknown;
  try {
    data = JSON.parse(rawText);
  } catch (e) {
    throw new Error(`[looker] Failed to parse JSON response for ${model}/${explore}: ${e}`);
  }
  const rows = Array.isArray(data) ? data : [];
  console.log(`[looker] ${model}/${explore} returned ${rows.length} rows`);
  return rows;
}

// ── Paginated query helper ─────────────────────────────────────────────────────
// Fetches all rows by looping with offset until a page returns fewer than PAGE_SIZE.

const PAGINATED_PAGE_SIZE = 5000;

export async function queryLookerExplorePaginated(
  model: string,
  explore: string,
  fields: string[],
  filters: Record<string, string>,
): Promise<{ rows: Record<string, unknown>[]; pages: number }> {
  const queryUrl = `${LOOKER_BASE}/api/4.0/queries/run/json`;
  const allRows: Record<string, unknown>[] = [];
  let offset = 0;
  let page = 0;

  while (true) {
    page++;
    const token = await getLookerToken(); // cached; safe to call per page
    const body = {
      model,
      view: explore,
      fields,
      filters,
      limit: String(PAGINATED_PAGE_SIZE),
      offset: String(offset),
    };

    console.log(`[looker] ${model}/${explore} paginated page=${page} offset=${offset}`);

    const res = await fetch(queryUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`[looker] Paginated query failed for ${model}/${explore} page=${page}: ${res.status} — ${text.slice(0, 500)}`);
    }

    const rawText = await res.text();
    let data: unknown;
    try { data = JSON.parse(rawText); } catch (e) {
      throw new Error(`[looker] Failed to parse JSON for ${model}/${explore} page=${page}: ${e}`);
    }

    const pageRows = Array.isArray(data) ? data as Record<string, unknown>[] : [];
    allRows.push(...pageRows);
    console.log(`[looker] ${model}/${explore} page=${page} returned ${pageRows.length} rows (total so far: ${allRows.length})`);

    if (pageRows.length < PAGINATED_PAGE_SIZE) break; // last page
    offset += PAGINATED_PAGE_SIZE;
  }

  return { rows: allRows, pages: page };
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function n(v: unknown): number {
  if (typeof v === 'number') return v;
  return parseFloat(String(v ?? '0')) || 0;
}

function isoToAppDate(iso: string): string {
  // "2026-03-15" → "3/15/26"
  const match = (iso ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return iso ?? '';
  const y = parseInt(match[1]) % 100;
  return `${parseInt(match[2])}/${parseInt(match[3])}/${y.toString().padStart(2, '0')}`;
}

function emptyMetrics(): SheetMetrics {
  return { spend: 0, traffic: 0, starts: 0, tofu: 0, tofuDollars: 0, funded: 0, fundedDollars: 0, pixelFundedDollars: 0, pixelFunded: 0 };
}

// ── Model discovery ────────────────────────────────────────────────────────────

async function discoverLookerModels(): Promise<void> {
  const token = await getLookerToken();
  const url = `${LOOKER_BASE}/api/4.0/lookml_models`;
  console.log(`[looker] discoverLookerModels — GET ${url}`);
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  console.log(`[looker] discoverLookerModels response status: ${response.status}`);
  const models = await response.json();
  console.log('[looker] Available models:', JSON.stringify(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    Array.isArray(models) ? models.map((m: any) => ({
      name: m.name,
      explores: m.explores?.map((e: any) => e.name), // eslint-disable-line @typescript-eslint/no-explicit-any
    })) : models,
    null, 2,
  ));
}

// ── Portal discovery ───────────────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function fetchAllPortalIds(): Promise<any[]> {
  const rows = await queryLookerExplore(
    'marketing_performance',
    'paid_media_metrics',
    [
      'dim_deal_portal.company_id',
      'dim_deal_portal.portal_uid',
      'dim_deal_portal.deal_id',
      'dim_deal_portal.deal_id_with_name',
    ],
    {},
    500,
  );
  console.log(`[looker] fetchAllPortalIds: ${rows.length} portals returned`);
  console.log('[looker] fetchAllPortalIds full response:', JSON.stringify(rows, null, 2));
  return rows;
}

// ── Daily row grouping (shared by sheets route + analyze route) ────────────────

function addMetrics(a: SheetMetrics, b: SheetMetrics): SheetMetrics {
  return {
    spend:              a.spend + b.spend,
    traffic:            a.traffic + b.traffic,
    starts:             a.starts + b.starts,
    tofu:               a.tofu + b.tofu,
    tofuDollars:        a.tofuDollars + b.tofuDollars,
    funded:             a.funded + b.funded,
    fundedDollars:      a.fundedDollars + b.fundedDollars,
    pixelFundedDollars: a.pixelFundedDollars + b.pixelFundedDollars,
    pixelFunded:        a.pixelFunded + b.pixelFunded,
  };
}

function resolveChannelName(r: LookerDailyRow): string | null | '__skip__' {
  const mf = r.marketingFunnel.trim();
  const ch = r.channel.trim();
  if (!mf && !ch) return null;
  if (ch === 'Email')    return 'Email';
  if (ch === 'Direct')   return 'Direct';
  if (ch === 'Other')    return 'Other';
  if (ch === 'Referral') return 'Referral';
  if (ch === 'Organic')  return 'Organic';
  if (ch.startsWith('Partnership')) return 'Partnerships';
  if (ch && !mf) return '__skip__';
  if (!ch) {
    if (mf === 'Email')                return 'Email';
    if (mf === 'Direct')               return 'Direct';
    if (mf === 'Other')                return 'Other';
    if (['Referral', 'Referral Retargeting'].includes(mf))                         return 'Referral';
    if (['Organic', 'Organic Prospecting', 'Organic Retargeting'].includes(mf))    return 'Organic';
    if (mf.startsWith('Partnership'))  return 'Partnerships';
  }
  return `${ch} ${mf}`.trim();
}

/** Converts raw Looker daily rows into SheetRow[] grouped by date and channel. */
export function groupLookerDailyRows(rawRows: LookerDailyRow[]): SheetRow[] {
  const byDate = new Map<string, { actuals: SheetMetrics; channels: Record<string, SheetMetrics> }>();
  for (const r of rawRows) {
    if (!byDate.has(r.date)) byDate.set(r.date, { actuals: emptyMetrics(), channels: {} });
    const entry = byDate.get(r.date)!;
    const cardName = resolveChannelName(r);
    if (cardName === '__skip__') continue;
    const m: SheetMetrics = {
      spend: r.spend, traffic: r.traffic, starts: r.starts, tofu: r.tofu,
      tofuDollars: r.tofuDollars, funded: r.funded, fundedDollars: r.fundedDollars,
      pixelFundedDollars: r.pixelFundedDollars, pixelFunded: r.pixelFunded,
    };
    if (cardName === null) {
      entry.actuals = addMetrics(entry.actuals, m);
    } else {
      entry.channels[cardName] = addMetrics(entry.channels[cardName] ?? emptyMetrics(), m);
    }
  }
  const result: SheetRow[] = [];
  for (const [date, entry] of byDate) {
    let actuals = entry.actuals;
    if (actuals.spend === 0 && Object.keys(entry.channels).length > 0) {
      actuals = Object.values(entry.channels).reduce(addMetrics, emptyMetrics());
    }
    result.push({ date, actuals, forecast: emptyMetrics(), snapshot: emptyMetrics(), channels: entry.channels });
  }
  return result.sort((a, b) => a.date.localeCompare(b.date));
}

// ── Daily pacing actuals ────────────────────────────────────────────────────────

export interface LookerDailyRow {
  date: string;
  marketingFunnel: string; // marketing_funnel_semantic.marketing_funnel value
  channel: string;         // marketing_funnel_semantic.channel value
  spend: number;
  traffic: number;
  starts: number;
  tofu: number;
  tofuDollars: number;
  funded: number;
  fundedDollars: number;
  pixelFundedDollars: number;
  pixelFunded: number;         // total_pixel_funded_count
}

export async function fetchDailyPacingData(
  portalId: string,
  startDate: string,
  endDate: string,
): Promise<LookerDailyRow[]> {
  // paid_media_metrics' base view was renamed from fct_marketing_funnel_metrics to
  // marketing_funnel_semantic; date_date -> event_date, dynamic_traffic ->
  // total_dynamic_traffic, and portal_id -> deal. Confirmed field-for-field against
  // GET /lookml_models/marketing_performance/explores/paid_media_metrics.
  const fields = [
    'marketing_funnel_semantic.event_date',
    'marketing_funnel_semantic.marketing_funnel',
    'marketing_funnel_semantic.channel',
    'marketing_funnel_semantic.total_spend',
    'marketing_funnel_semantic.total_dynamic_traffic',
    'marketing_funnel_semantic.started_dynamic_measure',
    'marketing_funnel_semantic.total_tofu_count',
    'marketing_funnel_semantic.total_tofu_amount',
    'marketing_funnel_semantic.total_funded_count',
    'marketing_funnel_semantic.total_funded_amount',
    'marketing_funnel_semantic.total_pixel_funded_count',
    'marketing_funnel_semantic.total_pixel_funded_amount',
    'marketing_funnel_semantic.cost_per_funded',
    'marketing_funnel_semantic.cost_per_pixel_funded',
    'marketing_funnel_semantic.start_percentage',
    'marketing_funnel_semantic.tufo_percentage',
    'marketing_funnel_semantic.funded_count_percentage',
    'marketing_funnel_semantic.funded_amount_percentage',
    'marketing_funnel_semantic.cost_per_start',
    'marketing_funnel_semantic.cost_per_tofu',
    'marketing_funnel_semantic.cost_per_click',
    'marketing_funnel_semantic.deal',
  ];

  const rows = await queryLookerExplore(
    'marketing_performance',
    'paid_media_metrics',
    fields,
    {
      'marketing_funnel_semantic.deal': portalId,
      'marketing_funnel_semantic.event_date': `${startDate} to ${endDate}`,
    },
    5000,
  );

  console.log(`[looker] fetchDailyPacingData: ${rows.length} rows for portalId=${portalId}`);

  return rows
    .filter(r => r['marketing_funnel_semantic.event_date'])
    .map(r => ({
      date:               isoToAppDate(String(r['marketing_funnel_semantic.event_date'])),
      marketingFunnel:    String(r['marketing_funnel_semantic.marketing_funnel'] ?? ''),
      channel:            String(r['marketing_funnel_semantic.channel'] ?? ''),
      spend:              n(r['marketing_funnel_semantic.total_spend']),
      traffic:            n(r['marketing_funnel_semantic.total_dynamic_traffic']),
      starts:             n(r['marketing_funnel_semantic.started_dynamic_measure']),
      tofu:               n(r['marketing_funnel_semantic.total_tofu_count']),
      tofuDollars:        n(r['marketing_funnel_semantic.total_tofu_amount']),
      funded:             n(r['marketing_funnel_semantic.total_funded_count']),
      fundedDollars:      n(r['marketing_funnel_semantic.total_funded_amount']),
      pixelFundedDollars: n(r['marketing_funnel_semantic.total_pixel_funded_amount']),
      pixelFunded:        n(r['marketing_funnel_semantic.total_pixel_funded_count']),
    }));
}

// ── Forecast / target data ─────────────────────────────────────────────────────

export interface ForecastRow {
  date: string;
  snapshot: { spend: number; funded: number; fundedDollars: number };
}

export async function fetchForecastData(
  portalId: string,
  startDate: string,
  endDate: string,
): Promise<ForecastRow[]> {
  const fields = [
    'commit_campaign_forecast.performance_date_date',
    'commit_daily_forecast.total_spend_forecast',
    'commit_daily_forecast.total_traffic_forecast',
    'commit_daily_forecast.total_starts_forecast',
    'commit_daily_forecast.total_tofu_forecast',
    'commit_daily_forecast.total_tofu_usd_forecast',
    'commit_daily_forecast.total_funded_count_forecast',
    'commit_daily_forecast.total_raise_forecast',
  ];

  try {
    const rows = await queryLookerExplore(
      'marketing_performance',
      'commit_campaign_forecast',
      fields,
      {
        'fct_marketing_funnel_metrics.portal_id': portalId,
      },
    );

    console.log(`[looker] fetchForecastData: ${rows.length} rows for portalId=${portalId}`);

    return rows
      .filter(r => {
        const d = String(r['commit_campaign_forecast.performance_date_date'] ?? '');
        return d && d >= startDate && d <= endDate;  // client-side date range filter
      })
      .map(r => ({
        date: isoToAppDate(String(r['commit_campaign_forecast.performance_date_date'])),
        snapshot: {
          spend:         n(r['commit_daily_forecast.total_spend_forecast']),
          funded:        n(r['commit_daily_forecast.total_funded_count_forecast']),
          fundedDollars: n(r['commit_daily_forecast.total_raise_forecast']),
        },
      }));
  } catch (err) {
    console.error(`[looker] fetchForecastData failed (non-fatal) for portalId=${portalId}: ${err instanceof Error ? err.message : err}`);
    return [];
  }
}

// ── Geo demographics ───────────────────────────────────────────────────────────

export async function fetchGeoData(portalId: string): Promise<GeoRow[]> {
  const fields = [
    'dim_investor.structured_state',
    'fct_investment.started_investors_count',
    'fct_investment.total_started_investment_amount',
    'fct_investment.completed_investors_count',
    'fct_investment.total_completed_investment_amount',
    'fct_investment.tofu_to_funded_rate',
    'fct_investment.average_started_investment_amount',
    'fct_investment.average_completed_investment_amount',
    'fct_investment.funded_pct_of_total',
  ];

  const rows = await queryLookerExplore(
    'marketing_performance',
    'investment_demographics',
    fields,
    { 'fct_investment.portal_id': portalId },
  );

  console.log(`[looker] fetchGeoData: ${rows.length} rows for portalId=${portalId}`);

  return rows
    .filter(r => r['dim_investor.structured_state'])
    .map(r => ({
      state:            String(r['dim_investor.structured_state'] ?? ''),
      abbr:             '',
      tofu:             n(r['fct_investment.started_investors_count']),
      funded:           n(r['fct_investment.completed_investors_count']),
      fundedDollars:    n(r['fct_investment.total_completed_investment_amount']),
      fundedPct:        n(r['fct_investment.tofu_to_funded_rate']) * 100,
      fundedPctOfTotal: n(r['fct_investment.funded_pct_of_total']) * 100,
      vsDmAvg:          0,
    }));
}

// ── Newsletter / partnership sends ─────────────────────────────────────────────

export interface LookerNewsletterRow {
  isoDate:      string;  // raw ISO date ("2026-03-15") — use for deriving DOW/month/year
  date:         string;  // app format ("3/15/26")
  client:       string;  // portal_name
  publisher:    string;
  placement:    string;
  sendCategory: string;  // int_partnership_metrics.send_category — Committed | Sponsored Content | Ongoing | Remnant | ... | '' (uncategorized)
  spend:        number;
  fundedRoas:   number;  // funded_to_spend_ratio * 100 (as %)
  funded:       number;
  fundedDollars: number;
  traffic:      number;
  starts:       number;
  tofuCount:    number;
  tofuDollars:  number;
  portalId:     string;  // int_partnership_metrics.portal_id
  // Looker-native derived fields — same explore/grain as fetchPartnershipsData, added so the
  // Send Log's 19-column grid can render identically for Newsletter Library (see lib/sendMetrics.ts).
  // Per-row, trusted directly rather than re-derived (agrees with the source dashboard exactly).
  costPerFunded?:   number; // int_partnership_metrics.cost_per_funded_investor
  tofuToFundedPct?: number; // int_partnership_metrics.tofu_to_funded_percentage * 100
  fundedDollarPct?: number; // int_partnership_metrics.funded_amount_percentage * 100
  tofuRoas?:        number; // int_partnership_metrics.tofu_to_spend_ratio * 100
}

export async function fetchNewsletterData(portalId?: string): Promise<LookerNewsletterRow[]> {
  const fields = [
    'int_partnership_metrics.flight_date',
    'int_partnership_metrics.portal_name',
    'int_partnership_metrics.portal_id',
    'int_partnership_metrics.publisher',
    'int_partnership_metrics.placement',
    'int_partnership_metrics.send_category',
    'int_partnership_metrics.total_cost',
    'int_partnership_metrics.funded_to_spend_ratio',
    'int_partnership_metrics.total_funded_count',
    'int_partnership_metrics.total_funded_amount',
    'int_partnership_metrics.total_traffic_count',
    'int_partnership_metrics.total_started_count',
    'int_partnership_metrics.total_tofu_count',
    'int_partnership_metrics.total_tofu_amount',
    'int_partnership_metrics.cost_per_funded_investor',
    'int_partnership_metrics.tofu_to_funded_percentage',
    'int_partnership_metrics.funded_amount_percentage',
    'int_partnership_metrics.tofu_to_spend_ratio',
  ];

  const filters: Record<string, string> = {};
  if (portalId) filters['int_partnership_metrics.portal_id'] = portalId;

  const allRaw = await queryLookerExplore(
    'marketing_performance',
    'partnership_metrics',
    fields,
    filters,
    5000,
  );

  const scope = portalId ? ` for portalId=${portalId}` : ' (all portals)';
  console.log(`[looker] fetchNewsletterData: ${allRaw.length} rows${scope}`);

  const mapped = allRaw
    .filter(r => r['int_partnership_metrics.flight_date'])
    .map(r => {
      const iso = String(r['int_partnership_metrics.flight_date'] ?? '');
      return {
        isoDate:    iso,
        date:       isoToAppDate(iso),
        client:     String(r['int_partnership_metrics.portal_name'] ?? ''),
        portalId:   String(r['int_partnership_metrics.portal_id'] ?? ''),
        publisher:  String(r['int_partnership_metrics.publisher'] ?? ''),
        placement:  String(r['int_partnership_metrics.placement'] ?? ''),
        sendCategory: String(r['int_partnership_metrics.send_category'] ?? ''),
        spend:         n(r['int_partnership_metrics.total_cost']),
        fundedRoas:    n(r['int_partnership_metrics.funded_to_spend_ratio']) * 100,
        funded:        n(r['int_partnership_metrics.total_funded_count']),
        fundedDollars: n(r['int_partnership_metrics.total_funded_amount']),
        traffic:       n(r['int_partnership_metrics.total_traffic_count']),
        starts:        n(r['int_partnership_metrics.total_started_count']),
        tofuCount:     n(r['int_partnership_metrics.total_tofu_count']),
        tofuDollars:   n(r['int_partnership_metrics.total_tofu_amount']),
        costPerFunded:   n(r['int_partnership_metrics.cost_per_funded_investor']),
        tofuToFundedPct: n(r['int_partnership_metrics.tofu_to_funded_percentage']) * 100,
        fundedDollarPct: n(r['int_partnership_metrics.funded_amount_percentage']) * 100,
        tofuRoas:        n(r['int_partnership_metrics.tofu_to_spend_ratio']) * 100,
      };
    });

  if (mapped.length > 0) {
    const dates = mapped.map(r => r.isoDate).filter(Boolean).sort();
    console.log(`[looker] fetchNewsletterData: date range ${dates[0]} → ${dates[dates.length - 1]}`);
  }

  return mapped;
}

// Total spend per portal over a recent window — used to rank Placement Performance's
// "pick an issuer" quick-select suggestions by current top spend. Filters server-side on
// flight_date ("N days"
// is Looker's relative-date filter syntax) instead of pulling an unsorted, uncapped range
// and slicing client-side — fetchNewsletterData's 5000-row cap spans this explore's full
// history (years), so an unfiltered pull could miss recent rows entirely depending on
// whatever order Looker happens to return them in.
export async function fetchRecentSpendByPortal(days = 7): Promise<{ portalId: string; spend: number }[]> {
  const fields = [
    'int_partnership_metrics.flight_date',
    'int_partnership_metrics.portal_id',
    'int_partnership_metrics.total_cost',
  ];
  const filters: Record<string, string> = {
    'int_partnership_metrics.flight_date': `${days} days`,
  };

  const rows = await queryLookerExplore('marketing_performance', 'partnership_metrics', fields, filters, 5000);
  console.log(`[looker] fetchRecentSpendByPortal: ${rows.length} rows in the last ${days} days (all portals)`);

  const totals = new Map<string, number>();
  for (const r of rows) {
    const portalId = String(r['int_partnership_metrics.portal_id'] ?? '');
    if (!portalId) continue;
    totals.set(portalId, (totals.get(portalId) ?? 0) + n(r['int_partnership_metrics.total_cost']));
  }
  return [...totals.entries()].map(([portalId, spend]) => ({ portalId, spend }));
}

// Distinct issuers with any send/spend activity in the trailing window — drives the
// dynamic issuer list (default window: 6 months). Confirmed against a 190-portal
// all-time baseline: a 6-month window yields ~49 active issuers, and widening past
// that mostly re-admits dormant/closed raises rather than currently-relevant ones.
export async function fetchActiveIssuerPortals(days = 182): Promise<{ portalId: string; portalName: string }[]> {
  const fields = [
    'int_partnership_metrics.portal_id',
    'int_partnership_metrics.portal_name',
  ];
  const filters: Record<string, string> = {
    'int_partnership_metrics.flight_date': `${days} days`,
  };

  const rows = await queryLookerExplore('marketing_performance', 'partnership_metrics', fields, filters, 50000);
  console.log(`[looker] fetchActiveIssuerPortals: ${rows.length} rows in the last ${days} days (all portals)`);

  const seen = new Map<string, string>();
  for (const r of rows) {
    const portalId = String(r['int_partnership_metrics.portal_id'] ?? '');
    if (!portalId || seen.has(portalId)) continue;
    seen.set(portalId, String(r['int_partnership_metrics.portal_name'] ?? ''));
  }
  return [...seen.entries()].map(([portalId, portalName]) => ({ portalId, portalName }));
}

// Unscoped-by-date lookup for a single issuer by name — the deep-link fallback path.
// The dynamic list above is windowed to 6 months, so an issuer dormant longer than that
// (an old shared link, e.g.) would otherwise silently fail to resolve; this trades the
// window for a direct name match so it still does.
//
// Multiple Looker portal_ids can share the same stripped display name across offering
// rounds (e.g. "Infinity Fuel Reg CF" / "Infinity Fuel - Reg CF Offering 2025" / "Infinity
// Fuel - Reg CF 2026 (Round 3)" all normalize to "Infinity Fuel" — see stripIssuerSuffix in
// lib/accounts.ts). Sorting by flight_date desc (portal_id desc as a tiebreak) before taking
// rows[0] ensures the most recently active round wins instead of whatever arbitrary order
// Looker would otherwise return — without a sort this previously returned portal 3283 (dead
// since Oct 2024) instead of the live 4375 for "Infinity Fuel".
export async function fetchIssuerPortalByName(name: string): Promise<{ portalId: string; portalName: string } | null> {
  const trimmed = name.trim();
  if (!trimmed) return null;
  const fields = [
    'int_partnership_metrics.portal_id',
    'int_partnership_metrics.portal_name',
    'int_partnership_metrics.flight_date',
  ];
  const filters: Record<string, string> = {
    'int_partnership_metrics.portal_name': `%${trimmed}%`,
  };
  const sorts = ['int_partnership_metrics.flight_date desc', 'int_partnership_metrics.portal_id desc'];
  const rows = await queryLookerExplore('marketing_performance', 'partnership_metrics', fields, filters, 1, sorts);
  const row = rows[0];
  if (!row) return null;
  const portalId = String(row['int_partnership_metrics.portal_id'] ?? '');
  if (!portalId) return null;
  return { portalId, portalName: String(row['int_partnership_metrics.portal_name'] ?? '') };
}

export interface LookerVariantRow {
  isoDate:         string;
  date:            string;
  client:          string;  // portal_name
  publisher:       string;
  placement:       string;
  sendCategory:    string;  // int_partnership_metrics.send_category — a placement-level dimension, so every variant of the same split test shares one value
  variantRecordId: string;
  variantLabel:    string;
  headline:        string;
  spend:           number;
  bookedTotalSpend: number; // int_partnership_metrics.booked_total_spend — verified real/well-populated cost-to-book signal (DIS budget-aware agent). Always read alongside variant_record_id (this fetch already filters to real variants only) — without it Looker sums across variants and doubles the cost.
  fundedRoas:      number;  // % — same funded_to_spend_ratio*100 formula as fetchNewsletterData, so variant and placement ROAS stay comparable
  traffic:         number;
  starts:          number;
  tofuCount:       number;
  tofuDollars:     number;
  funded:          number;
  fundedDollars:   number;
}

// Module-level cache — this query runs ~3x slower than fetchNewsletterData despite
// returning far fewer rows (variant_record_id appears to force a materially more
// expensive Looker query plan), so re-running it on every Content Repository load was
// the dominant source of that page's lag (~5.7s of a ~9.6s request). TTL matches the
// content-analysis route's own 10-minute cache — no benefit to outliving the thing that
// calls it, and no benefit to expiring sooner than that outer cache does anyway.
let variantCache: { data: LookerVariantRow[]; ts: number } | null = null;
const VARIANT_CACHE_TTL = 10 * 60 * 1000; // 10 minutes

// Cross-portfolio, variant-grain pull used to resolve per-variant ROAS AND the fuller
// stat set (spend, traffic, starts, TOFU, funded) for split (A/B) sends — the Content
// Repository's cross-reference and its per-variant stat rail. Field list mirrors
// fetchPartnershipVariants below (same explore, same measures), kept as a separate
// function because this one is cross-portfolio/unfiltered and single-page-capped (see
// the runaway-pagination note on the query below), where that one is scoped per portal.
// Rows with no real variant_record_id are dropped: they're the unassigned/legacy bucket
// (always zero in every sample checked) and aren't useful as a variant-match candidate.
export async function fetchNewsletterVariantData(): Promise<LookerVariantRow[]> {
  if (variantCache && Date.now() - variantCache.ts < VARIANT_CACHE_TTL) {
    console.log(`[looker] fetchNewsletterVariantData: cache hit (${variantCache.data.length} rows)`);
    return variantCache.data;
  }

  const fields = [
    'int_partnership_metrics.flight_date',
    'int_partnership_metrics.portal_name',
    'int_partnership_metrics.publisher',
    'int_partnership_metrics.placement',
    'int_partnership_metrics.send_category',
    'int_partnership_metrics.variant_record_id',
    'int_partnership_metrics.variant_label',
    'int_partnership_metrics.headline',
    'int_partnership_metrics.total_cost',
    'int_partnership_metrics.booked_total_spend',
    'int_partnership_metrics.funded_to_spend_ratio',
    'int_partnership_metrics.total_traffic_count',
    'int_partnership_metrics.total_started_count',
    'int_partnership_metrics.total_tofu_count',
    'int_partnership_metrics.total_tofu_amount',
    'int_partnership_metrics.total_funded_count',
    'int_partnership_metrics.total_funded_amount',
  ];

  // Deliberately NOT queryLookerExplorePaginated: pulling variant_record_id/headline
  // with no portal_id filter and full pagination was observed to run away past 750,000
  // rows / 150+ Looker API pages before being killed — whatever's behind that (lost
  // aggregation without a portal dimension present, most likely), a single capped query
  // is the same tradeoff fetchNewsletterData already makes safely in production today.
  const rows = await queryLookerExplore('marketing_performance', 'partnership_metrics', fields, {}, 5000);
  console.log(`[looker] fetchNewsletterVariantData: ${rows.length} raw rows (all portals, capped at 5000)`);

  const mapped = rows
    .filter(r => r['int_partnership_metrics.flight_date'] && r['int_partnership_metrics.variant_record_id'])
    .map(r => {
      const iso = String(r['int_partnership_metrics.flight_date'] ?? '');
      return {
        isoDate:         iso,
        date:            isoToAppDate(iso),
        client:          String(r['int_partnership_metrics.portal_name'] ?? ''),
        publisher:       String(r['int_partnership_metrics.publisher'] ?? ''),
        placement:       String(r['int_partnership_metrics.placement'] ?? ''),
        sendCategory:    String(r['int_partnership_metrics.send_category'] ?? ''),
        variantRecordId: String(r['int_partnership_metrics.variant_record_id']),
        variantLabel:    String(r['int_partnership_metrics.variant_label'] ?? ''),
        headline:        String(r['int_partnership_metrics.headline'] ?? ''),
        spend:           n(r['int_partnership_metrics.total_cost']),
        bookedTotalSpend: n(r['int_partnership_metrics.booked_total_spend']),
        fundedRoas:      n(r['int_partnership_metrics.funded_to_spend_ratio']) * 100,
        traffic:         n(r['int_partnership_metrics.total_traffic_count']),
        starts:          n(r['int_partnership_metrics.total_started_count']),
        tofuCount:       n(r['int_partnership_metrics.total_tofu_count']),
        tofuDollars:     n(r['int_partnership_metrics.total_tofu_amount']),
        funded:          n(r['int_partnership_metrics.total_funded_count']),
        fundedDollars:   n(r['int_partnership_metrics.total_funded_amount']),
      };
    });

  console.log(`[looker] fetchNewsletterVariantData: ${mapped.length} rows with a real variant_record_id`);
  variantCache = { data: mapped, ts: Date.now() };
  return mapped;
}

export interface AggregateSendRow {
  isoDate:      string;
  client:       string; // portal_name
  publisher:    string;
  placement:    string;
  sendCategory: string;
  spend:        number; // booked_total_spend
  fundedDollars: number;
  funded:        number;
  traffic:       number;
  starts:        number;
}

// Module-level cache for the Planning Agent's aggregate-computation tools/endpoints
// (spend-weighted ROAS trend, dimension breakdowns, outlier isolation). Same 10-minute
// TTL as fetchNewsletterVariantData — these feed the same chat surface.
let aggregateCache: { data: AggregateSendRow[]; ts: number } | null = null;
const AGGREGATE_CACHE_TTL = 10 * 60 * 1000; // 10 minutes

// Cross-portfolio pull for the Planning Agent's pre-computed aggregate tools. Uses
// booked_total_spend (not total_cost) as the cost measure: verified empirically that
// total_cost carries a small doubling artifact at this (non-variant) grain — sampled
// 5,000 rows, 35 showed cost == 2x booked_total_spend — while booked_total_spend itself
// does not (sum(total_cost)/sum(booked_total_spend) across the same sample = 1.009, i.e.
// materially clean). variant_record_id is deliberately NOT included here: confirmed via
// direct testing that offset-based pagination on this explore returns duplicate/
// overlapping windows regardless of field shape (tested with AND without
// variant_record_id/headline) — pagination itself is unreliable on this explore, not
// just the variant_record_id+headline combination fetchNewsletterVariantData already
// flags. So this, like fetchNewsletterData and fetchNewsletterVariantData, is a single
// capped call: ~5,000 of the true ~6,031-send corpus (~83%). Aggregate endpoints report
// this coverage figure alongside their numbers rather than silently presenting a partial
// corpus as complete.
export async function fetchAggregateSendRows(): Promise<{ rows: AggregateSendRow[]; trueCorpusSize: number | null }> {
  if (aggregateCache && Date.now() - aggregateCache.ts < AGGREGATE_CACHE_TTL) {
    console.log(`[looker] fetchAggregateSendRows: cache hit (${aggregateCache.data.length} rows)`);
    return { rows: aggregateCache.data, trueCorpusSize: await fetchTrueCorpusCount() };
  }

  const fields = [
    'int_partnership_metrics.flight_date',
    'int_partnership_metrics.portal_name',
    'int_partnership_metrics.publisher',
    'int_partnership_metrics.placement',
    'int_partnership_metrics.send_category',
    'int_partnership_metrics.booked_total_spend',
    'int_partnership_metrics.total_funded_amount',
    'int_partnership_metrics.total_funded_count',
    'int_partnership_metrics.total_traffic_count',
    'int_partnership_metrics.total_started_count',
  ];

  const rows = await queryLookerExplore('marketing_performance', 'partnership_metrics', fields, {}, 5000);
  console.log(`[looker] fetchAggregateSendRows: ${rows.length} rows (capped — see comment above)`);

  const mapped = rows
    .filter(r => r['int_partnership_metrics.flight_date'])
    .map(r => ({
      isoDate:       String(r['int_partnership_metrics.flight_date'] ?? ''),
      client:        String(r['int_partnership_metrics.portal_name'] ?? ''),
      publisher:     String(r['int_partnership_metrics.publisher'] ?? ''),
      placement:     String(r['int_partnership_metrics.placement'] ?? ''),
      sendCategory:  String(r['int_partnership_metrics.send_category'] ?? ''),
      spend:         n(r['int_partnership_metrics.booked_total_spend']),
      fundedDollars: n(r['int_partnership_metrics.total_funded_amount']),
      funded:        n(r['int_partnership_metrics.total_funded_count']),
      traffic:       n(r['int_partnership_metrics.total_traffic_count']),
      starts:        n(r['int_partnership_metrics.total_started_count']),
    }));

  aggregateCache = { data: mapped, ts: Date.now() };
  return { rows: mapped, trueCorpusSize: await fetchTrueCorpusCount() };
}

let corpusCountCache: { count: number; ts: number } | null = null;

// True total row count via the `count` measure (no row-level pull, no cap) — lets
// aggregate endpoints report actual corpus coverage (e.g. "5,000 of 6,031 sends") instead
// of silently presenting a capped sample as the whole picture.
async function fetchTrueCorpusCount(): Promise<number | null> {
  if (corpusCountCache && Date.now() - corpusCountCache.ts < AGGREGATE_CACHE_TTL) {
    return corpusCountCache.count;
  }
  try {
    const rows = await queryLookerExplore('marketing_performance', 'partnership_metrics', ['int_partnership_metrics.count'], {}, 10);
    const count = rows[0] ? n(rows[0]['int_partnership_metrics.count']) : null;
    if (count != null) corpusCountCache = { count, ts: Date.now() };
    return count;
  } catch {
    return null;
  }
}

// ── Partnerships ───────────────────────────────────────────────────────────────

export async function fetchPartnershipsData(portalId?: string): Promise<PartnershipRow[]> {
  const fields = [
    'int_partnership_metrics.flight_date',
    'int_partnership_metrics.end_date',
    'int_partnership_metrics.portal_name',
    'int_partnership_metrics.publisher',
    'int_partnership_metrics.placement',
    'int_partnership_metrics.send_category',
    'int_partnership_metrics.total_cost',
    'int_partnership_metrics.total_traffic_count',
    'int_partnership_metrics.total_started_count',
    'int_partnership_metrics.total_tofu_count',
    'int_partnership_metrics.total_tofu_amount',
    'int_partnership_metrics.total_funded_count',
    'int_partnership_metrics.total_funded_amount',
    'int_partnership_metrics.cost_per_funded_investor',
    'int_partnership_metrics.tofu_to_funded_percentage',
    'int_partnership_metrics.funded_amount_percentage',
    'int_partnership_metrics.tofu_to_spend_ratio',
    'int_partnership_metrics.funded_to_spend_ratio',
    'int_partnership_metrics.daily_spend',
  ];

  const filters: Record<string, string> = {};
  if (portalId) filters['int_partnership_metrics.portal_id'] = portalId;

  // Single-portal queries stay comfortably under the 5000-row single-page limit. The
  // all-portals (All Issuers) query can exceed it across the full history of every
  // account, so it paginates instead of silently truncating at 5000 rows.
  const rows = portalId
    ? await queryLookerExplore('marketing_performance', 'partnership_metrics', fields, filters, 5000)
    : (await queryLookerExplorePaginated('marketing_performance', 'partnership_metrics', fields, filters)).rows;

  console.log(`[looker] fetchPartnershipsData: ${rows.length} rows${portalId ? ` for portalId=${portalId}` : ' (all portals)'}`);

  // Unchanged from before this field existed — same query, same fields, same mapping.
  // KPI totals and existing aggregations depend on this being untouched.
  const baseRows: PartnershipRow[] = rows
    .filter(r => r['int_partnership_metrics.flight_date'])
    .map(r => {
      const spend = n(r['int_partnership_metrics.total_cost']);
      const fundedDollars = n(r['int_partnership_metrics.total_funded_amount']);
      const fundedCount = n(r['int_partnership_metrics.total_funded_count']);
      const fundedToSpendRatio = n(r['int_partnership_metrics.funded_to_spend_ratio']);
      // Primary ROAS: funded_amount / spend. Fallback to funded_to_spend_ratio when primary is
      // zero but funded investors exist (data gap — amount missing but count present).
      let roas = spend > 0 ? (fundedDollars / spend) * 100 : 0;
      if (roas === 0 && fundedCount > 0 && fundedToSpendRatio > 0) {
        roas = fundedToSpendRatio * 100;
      }
      // Flag rows where investors are confirmed but ROAS still cannot be computed.
      const roasDataIncomplete = roas === 0 && fundedCount > 0;
      const endIso = String(r['int_partnership_metrics.end_date'] ?? '');
      return {
        date:               isoToAppDate(String(r['int_partnership_metrics.flight_date'] ?? '')),
        dateEnd:            endIso ? isoToAppDate(endIso) : undefined,
        publisher:          String(r['int_partnership_metrics.publisher'] ?? ''),
        placement:          String(r['int_partnership_metrics.placement'] ?? ''),
        // Native Looker dimension — '' (not "Uncategorized") at this layer so the UI decides
        // how to label a missing value; ~19% of rows have no category (verified live).
        sendCategory:       String(r['int_partnership_metrics.send_category'] ?? ''),
        previewUrl:         '',
        headline:           '',
        spend,
        fundedDollars,
        funded:             fundedCount,
        roas,
        roasDataIncomplete: roasDataIncomplete || undefined,
        traffic:            n(r['int_partnership_metrics.total_traffic_count']),
        starts:             n(r['int_partnership_metrics.total_started_count']),
        tofuAmount:         n(r['int_partnership_metrics.total_tofu_amount']),
        tofuCount:          n(r['int_partnership_metrics.total_tofu_count']),
        // Send Log's extended metric columns — Looker-native, not re-derived (see PartnershipRow
        // for the verified definitions). Already-fetched fields, previously discarded here.
        costPerFunded:      n(r['int_partnership_metrics.cost_per_funded_investor']),
        tofuToFundedPct:    n(r['int_partnership_metrics.tofu_to_funded_percentage']) * 100,
        fundedDollarPct:    n(r['int_partnership_metrics.funded_amount_percentage']) * 100,
        tofuRoas:           n(r['int_partnership_metrics.tofu_to_spend_ratio']) * 100,
      };
    });

  // Additive only — attaches a `variants` breakdown to placements that were split-tested
  // (>1 distinct variant_record_id). Never touches spend/fundedDollars/roas/etc. above, so
  // existing KPI totals and aggregations are unaffected whether this succeeds or fails.
  // Scoped to single-portal calls only: the join key (date|publisher|placement) has no
  // issuer component, and without a portalId filter (All Issuers) two different issuers
  // could share that combination and bleed a variant breakdown onto the wrong issuer's
  // row — same cross-issuer risk already called out for lookupCaRow in PartnershipsTab.
  if (portalId) {
    try {
      const variantMap = await fetchPartnershipVariants(portalId);
      if (variantMap.size > 0) {
        for (const row of baseRows) {
          const key = `${row.date}|${row.publisher.toLowerCase()}|${row.placement.toLowerCase()}`;
          const variants = variantMap.get(key);
          if (variants) row.variants = variants;
        }
      }
    } catch (err) {
      console.error('[looker] fetchPartnershipVariants failed — continuing without variant breakdown:', err);
    }
  }

  return baseRows;
}

// Groups int_partnership_metrics rows by placement key and returns only the placements
// that were genuinely split-tested (>1 distinct variant_record_id). Metrics per variant
// are already apportioned by the explore — summing a group's variants reproduces the
// parent placement's totals (verified against the placement-grain query). Rows with a
// null variant_record_id (unassigned/legacy) are dropped from the breakdown — in every
// sample checked they carry zero spend/funded/traffic/starts, so omitting them from the
// per-variant list does not change what the visible variants sum to.
export async function fetchPartnershipVariants(portalId?: string): Promise<Map<string, PartnershipVariant[]>> {
  const fields = [
    'int_partnership_metrics.flight_date',
    'int_partnership_metrics.publisher',
    'int_partnership_metrics.placement',
    'int_partnership_metrics.variant_record_id',
    'int_partnership_metrics.variant_label',
    'int_partnership_metrics.headline',
    'int_partnership_metrics.total_cost',
    'int_partnership_metrics.total_traffic_count',
    'int_partnership_metrics.total_started_count',
    'int_partnership_metrics.total_tofu_count',
    'int_partnership_metrics.total_tofu_amount',
    'int_partnership_metrics.total_funded_count',
    'int_partnership_metrics.total_funded_amount',
  ];

  const filters: Record<string, string> = {};
  if (portalId) filters['int_partnership_metrics.portal_id'] = portalId;

  const rows = portalId
    ? await queryLookerExplore('marketing_performance', 'partnership_metrics', fields, filters, 5000)
    : (await queryLookerExplorePaginated('marketing_performance', 'partnership_metrics', fields, filters)).rows;

  const grouped = new Map<string, PartnershipVariant[]>();
  for (const r of rows) {
    const variantId = r['int_partnership_metrics.variant_record_id'];
    if (!variantId) continue; // no real variant tag — not part of a split-test breakdown
    const isoDate = String(r['int_partnership_metrics.flight_date'] ?? '');
    if (!isoDate) continue;

    const key = `${isoToAppDate(isoDate)}|${String(r['int_partnership_metrics.publisher'] ?? '').toLowerCase()}|${String(r['int_partnership_metrics.placement'] ?? '').toLowerCase()}`;
    const spend = n(r['int_partnership_metrics.total_cost']);
    const fundedDollars = n(r['int_partnership_metrics.total_funded_amount']);

    const variant: PartnershipVariant = {
      variantRecordId: String(variantId),
      variantLabel:    String(r['int_partnership_metrics.variant_label'] ?? ''),
      headline:        String(r['int_partnership_metrics.headline'] ?? ''),
      spend,
      traffic:         n(r['int_partnership_metrics.total_traffic_count']),
      starts:          n(r['int_partnership_metrics.total_started_count']),
      tofuAmount:      n(r['int_partnership_metrics.total_tofu_amount']),
      tofuCount:       n(r['int_partnership_metrics.total_tofu_count']),
      funded:          n(r['int_partnership_metrics.total_funded_count']),
      fundedDollars,
      roas:            spend > 0 ? (fundedDollars / spend) * 100 : 0,
    };

    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key)!.push(variant);
  }

  // Only genuinely split placements (>1 distinct variant) are worth surfacing —
  // single-variant groups render exactly as they do today, no breakout.
  for (const [key, variants] of grouped) {
    if (variants.length < 2) grouped.delete(key);
  }

  console.log(`[looker] fetchPartnershipVariants: ${grouped.size} split placements found${portalId ? ` for portalId=${portalId}` : ' (all portals)'}`);
  return grouped;
}

// ── Age demographics ───────────────────────────────────────────────────────────

export async function fetchAgeData(portalId: string): Promise<AgeRow[]> {
  const fields = [
    'dim_investor.age_bracket',
    'fct_investment.started_investors_count',
    'fct_investment.total_started_investment_amount',
    'fct_investment.completed_investors_count',
    'fct_investment.total_completed_investment_amount',
    'fct_investment.tofu_to_funded_rate',
    'fct_investment.tofu_to_funded_amount_rate',
    'fct_investment.average_started_investment_amount',
    'fct_investment.average_completed_investment_amount',
  ];

  const rows = await queryLookerExplore(
    'marketing_performance',
    'investment_demographics',
    fields,
    { 'fct_investment.portal_id': portalId },
  );

  console.log(`[looker] fetchAgeData: ${rows.length} rows for portalId=${portalId}`);

  return rows
    .filter(r => r['dim_investor.age_bracket'])
    .map(r => ({
      age:              String(r['dim_investor.age_bracket'] ?? ''),
      tofu:             n(r['fct_investment.started_investors_count']),
      funded:           n(r['fct_investment.completed_investors_count']),
      fundedDollars:    n(r['fct_investment.total_completed_investment_amount']),
      fundedPct:        n(r['fct_investment.tofu_to_funded_rate']) * 100,
      avgFundedDollars: n(r['fct_investment.average_completed_investment_amount']),
    }));
}

// ── Critical periods diagnostic (temporary) ────────────────────────────────────

export async function fetchCriticalPeriodsAudit(): Promise<{ rows: Record<string, unknown>[]; model: string; view: string }> {
  const fields = [
    'deal_critical_periods.start_date',
    'deal_critical_periods.end_date',
    'deal_critical_periods.urgency_period_type',
    'deal_critical_periods.other_detail',
    'deal_critical_periods.percent_spend_by_period',
    'deal_critical_periods.period_days',
    'dim_deal_portal.deal_id',
  ];

  const attempts = [
    { model: 'data_warehouse',        view: 'deal_critical_periods'    },
    { model: 'marketing_performance', view: 'deal_critical_periods'    },
    { model: 'data_warehouse',        view: 'marserv_campaign_forecast' },
    { model: 'marketing_performance', view: 'marserv_campaign_forecast' },
  ];

  const errors: string[] = [];

  for (const { model, view } of attempts) {
    try {
      const rows = await queryLookerExplore(model, view, fields, {}, 500);

      console.log(`[critical-periods] found working explore: ${model}/${view}`);

      const startDates = rows.map(r => String(r['deal_critical_periods.start_date'] ?? '')).filter(Boolean).sort();
      const endDates   = rows.map(r => String(r['deal_critical_periods.end_date']   ?? '')).filter(Boolean).sort();
      const deals      = new Set(rows.map(r => r['dim_deal_portal.deal_id']).filter(Boolean));
      const types      = [...new Set(rows.map(r => r['deal_critical_periods.urgency_period_type']).filter(Boolean))];

      console.log(`[critical-periods] fetched ${rows.length} rows`);
      console.log(`[critical-periods] date range: ${startDates[0] ?? 'n/a'} → ${endDates[endDates.length - 1] ?? 'n/a'}`);
      console.log(`[critical-periods] unique deals: ${deals.size}`);
      console.log(`[critical-periods] urgency_period_types found: [${types.join(', ')}]`);

      return { rows, model, view };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.log(`[critical-periods] ${model}/${view} failed: ${msg.slice(0, 200)}`);
      errors.push(`${model}/${view}: ${msg}`);
    }
  }

  throw new Error(`All explore attempts failed:\n${errors.join('\n')}`);
}

// ── Critical periods (production) ──────────────────────────────────────────────

const criticalPeriodsCache = new Map<string, { data: CriticalPeriod[]; ts: number }>();
const CRITICAL_PERIODS_TTL = 5 * 60 * 1000; // 5 minutes

export interface CriticalPeriod {
  startDate: string;
  endDate: string;
  urgencyPeriodType: string; // urgency_period_type if non-null, otherwise other_detail
  percentSpendByPeriod: number;
  periodDays: number;
  dealId: number;
}

export async function fetchCriticalPeriods(portalId: string): Promise<CriticalPeriod[]> {
  const cached = criticalPeriodsCache.get(portalId);
  if (cached && Date.now() - cached.ts < CRITICAL_PERIODS_TTL) {
    console.log(`[critical-periods] cache hit for portalId=${portalId}`);
    return cached.data;
  }
  try {
    const rows = await queryLookerExplore(
      'marketing_performance',
      'marserv_campaign_forecast',
      [
        'deal_critical_periods.start_date',
        'deal_critical_periods.end_date',
        'deal_critical_periods.urgency_period_type',
        'deal_critical_periods.other_detail',
        'deal_critical_periods.percent_spend_by_period',
        'deal_critical_periods.period_days',
        'dim_deal_portal.deal_id',
      ],
      { 'dim_deal_portal.deal_id': portalId },
      500,
    );

    const periods: CriticalPeriod[] = rows.flatMap(r => {
      const startDate = String(r['deal_critical_periods.start_date'] ?? '').trim();
      const endDate   = String(r['deal_critical_periods.end_date']   ?? '').trim();
      if (!startDate || !endDate) return []; // skip blank rows
      const urgencyType = String(r['deal_critical_periods.urgency_period_type'] ?? '').trim();
      const otherDetail = String(r['deal_critical_periods.other_detail'] ?? '').trim();
      return [{
        startDate,
        endDate,
        urgencyPeriodType:    urgencyType || otherDetail,
        percentSpendByPeriod: n(r['deal_critical_periods.percent_spend_by_period']),
        periodDays:           n(r['deal_critical_periods.period_days']),
        dealId:               n(r['dim_deal_portal.deal_id']),
      }];
    });

    console.log(`[critical-periods] fetched ${periods.length} periods for portalId=${portalId}`);
    criticalPeriodsCache.set(portalId, { data: periods, ts: Date.now() });
    return periods;
  } catch (err) {
    console.error(`[critical-periods] fetch failed for portalId=${portalId}: ${err instanceof Error ? err.message : err}`);
    return [];
  }
}

// ── New Biz performance (B3) ────────────────────────────────────────────────────

export interface NewBizPerformanceRow {
  flightMonth: string;
  publisher: string;
  sendCategory: string;
  sendCount: number;
  cost: number;
  fundedDollars: number;
}

let newBizPerformanceCache: { data: NewBizPerformanceRow[]; ts: number } | null = null;
const NEW_BIZ_CACHE_TTL = 10 * 60 * 1000; // 10 minutes, per spec B3

// marketing_performance/partnership_metrics, grouped by month (not quarter — rolled up in TS by
// callers). B6 guardrail: is_external_spend = No is REQUIRED and enforced here — those rows
// carry funded $ at zero cost and inflate ROAS; never relax this filter.
export async function fetchNewBizPerformance(): Promise<NewBizPerformanceRow[]> {
  if (newBizPerformanceCache && Date.now() - newBizPerformanceCache.ts < NEW_BIZ_CACHE_TTL) {
    console.log(`[looker] fetchNewBizPerformance: cache hit (${newBizPerformanceCache.data.length} rows)`);
    return newBizPerformanceCache.data;
  }

  const todayStr = new Date().toISOString().slice(0, 10);
  const fields = [
    'int_partnership_metrics.flight_month',
    'int_partnership_metrics.publisher',
    'int_partnership_metrics.send_category',
    'int_partnership_metrics.send_count',
    'int_partnership_metrics.total_cost',
    'int_partnership_metrics.total_funded_amount',
  ];
  const filters: Record<string, string> = {
    'int_partnership_metrics.is_upcoming': 'No',
    'int_partnership_metrics.is_no_performance_data': 'No',
    'int_partnership_metrics.include_in_core_reporting': 'Yes',
    'int_partnership_metrics.send_category': '-Sponsored Content',
    'int_partnership_metrics.is_external_spend': 'No', // REQUIRED — see B6, never relax
    'int_partnership_metrics.total_cost': '>0',
    'int_partnership_metrics.flight_date': `2023/01/01 to ${todayStr}`,
  };

  const rows = await queryLookerExplore('marketing_performance', 'partnership_metrics', fields, filters, 5000);
  console.log(`[looker] fetchNewBizPerformance: ${rows.length} rows`);

  const mapped: NewBizPerformanceRow[] = rows.map(r => ({
    flightMonth:   String(r['int_partnership_metrics.flight_month'] ?? ''),
    // Trimmed — Looker's publisher field can carry trailing whitespace (e.g. "Yahoo Finance ")
    // that silently breaks lowercase-match lookups against Tracker/Publisher First Run's own
    // (sheet-trimmed) publisher names in lib/newbiz.ts's cohorts()/newPublishers(), found by
    // cross-checking a cohort's lifetime-spend total against perf's raw total during Phase 4.
    publisher:     String(r['int_partnership_metrics.publisher'] ?? '').trim(),
    sendCategory:  String(r['int_partnership_metrics.send_category'] ?? ''),
    sendCount:     n(r['int_partnership_metrics.send_count']),
    cost:          n(r['int_partnership_metrics.total_cost']),
    fundedDollars: n(r['int_partnership_metrics.total_funded_amount']),
  }));

  newBizPerformanceCache = { data: mapped, ts: Date.now() };
  return mapped;
}

// ── Sponsored Content performance (B3) ──────────────────────────────────────────

export interface SponsoredPerformanceRow {
  flightMonth: string;
  publisher: string;
  sendCount: number;
  mediaSpend: number;
  pixelFundedDollars: number; // Pixel ROAS basis — never blended with funded-$ ROAS elsewhere
}

let sponsoredPerformanceCache: { data: SponsoredPerformanceRow[]; ts: number } | null = null;

// marketing_performance/ongoing_sponsored_performance. Phase 0's probe (scripts/probe-newbiz.mjs)
// confirmed this explore EXISTS, but not its field catalog — the `ongoing_sponsored_performance.*`
// view prefix below follows this file's existing convention (view name = explore name, e.g.
// int_partnership_metrics.* for partnership_metrics) but is UNCONFIRMED against the live field
// list. Fails soft (returns []) rather than throwing so a wrong prefix here can't break the rest
// of the /api/new-biz payload — the real Looker error still lands in the server console for
// whoever fixes the prefix.
export async function fetchSponsoredPerformance(): Promise<SponsoredPerformanceRow[]> {
  if (sponsoredPerformanceCache && Date.now() - sponsoredPerformanceCache.ts < NEW_BIZ_CACHE_TTL) {
    console.log(`[looker] fetchSponsoredPerformance: cache hit (${sponsoredPerformanceCache.data.length} rows)`);
    return sponsoredPerformanceCache.data;
  }

  const fields = [
    'ongoing_sponsored_performance.flight_month',
    'ongoing_sponsored_performance.publisher',
    'ongoing_sponsored_performance.send_count',
    'ongoing_sponsored_performance.total_media_spend',
    'ongoing_sponsored_performance.total_pixel_funded_amount',
  ];
  const filters: Record<string, string> = {
    'ongoing_sponsored_performance.ongoing_sponsored_category': 'Sponsored Content',
  };

  try {
    const rows = await queryLookerExplore('marketing_performance', 'ongoing_sponsored_performance', fields, filters, 5000);
    console.log(`[looker] fetchSponsoredPerformance: ${rows.length} rows`);
    const mapped: SponsoredPerformanceRow[] = rows.map(r => ({
      flightMonth:         String(r['ongoing_sponsored_performance.flight_month'] ?? ''),
      publisher:           String(r['ongoing_sponsored_performance.publisher'] ?? ''),
      sendCount:           n(r['ongoing_sponsored_performance.send_count']),
      mediaSpend:          n(r['ongoing_sponsored_performance.total_media_spend']),
      pixelFundedDollars:  n(r['ongoing_sponsored_performance.total_pixel_funded_amount']),
    }));
    sponsoredPerformanceCache = { data: mapped, ts: Date.now() };
    return mapped;
  } catch (err) {
    console.error(`[looker] fetchSponsoredPerformance failed (non-fatal, returning empty — field prefix may need adjustment): ${err instanceof Error ? err.message : err}`);
    return [];
  }
}

export function getCampaignStage(sendDate: string, periods: CriticalPeriod[]): string {
  // Classify by date-range overlap — is_critical_period is NOT used (unreliable in Looker)
  const match = periods.find(p => p.startDate && p.endDate && p.startDate <= sendDate && sendDate <= p.endDate);
  if (!match) return 'Evergreen';

  // Explicit closing keywords
  const typeLabel = match.urgencyPeriodType.toLowerCase();
  if (typeLabel.includes('clos') || typeLabel.includes('final')) return 'Closing';

  // Fallback: if matched period is the last one chronologically, treat as Closing
  const lastPeriod = periods.reduce((a, b) => (a.endDate >= b.endDate ? a : b));
  if (match.endDate === lastPeriod.endDate && periods.length > 1) return 'Closing';

  return 'Key Period';
}
