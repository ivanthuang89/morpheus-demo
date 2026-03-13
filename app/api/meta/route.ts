import { NextRequest, NextResponse } from 'next/server';

const GRAPH_API = 'https://graph.facebook.com/v19.0';

const ADSET_FIELDS = [
  'adset_name',
  'campaign_name',
  'spend',
  'impressions',
  'inline_link_clicks',
  'actions',
  'action_values',
].join(',');

const AD_FIELDS = [
  'ad_name',
  'adset_name',
  'campaign_name',
  'spend',
  'impressions',
  'inline_link_clicks',
  'actions',
  'action_values',
].join(',');

interface MetaAction {
  action_type: string;
  value: string;
}

interface MetaInsightRow {
  ad_name?: string;
  adset_name?: string;
  campaign_name?: string;
  spend?: string;
  impressions?: string;
  inline_link_clicks?: string;
  actions?: MetaAction[];
  action_values?: MetaAction[];
}

type MetaPagedResponse = {
  data?: MetaInsightRow[];
  paging?: { next?: string };
  error?: { message: string };
};

function getActionValue(actions: MetaAction[] | undefined, type: string): number {
  const match = actions?.find(a => a.action_type === type);
  return match ? parseFloat(match.value) || 0 : 0;
}

function transformRow(row: MetaInsightRow, includeAdName = false) {
  const purchases = getActionValue(row.actions, 'purchase') ||
    getActionValue(row.actions, 'offsite_conversion.fb_pixel_purchase');
  const revenue = getActionValue(row.action_values, 'purchase') ||
    getActionValue(row.action_values, 'offsite_conversion.fb_pixel_purchase');
  const impressions = parseInt(row.impressions ?? '0') || 0;
  const clicks = parseInt(row.inline_link_clicks ?? '0') || 0;
  const ctr = impressions > 0 ? clicks / impressions : 0;

  return {
    ...(includeAdName ? { 'Ad name': row.ad_name ?? '' } : {}),
    'Ad set name': row.adset_name ?? '',
    'Campaign name': row.campaign_name ?? '',
    'Amount spent (USD)': parseFloat(row.spend ?? '0') || 0,
    'Impressions': impressions,
    'Link clicks': clicks,
    'Purchases': purchases,
    'Website purchases conversion value': revenue,
    'Unique CTR (link click-through rate)': ctr,
  };
}

async function fetchAllPages(baseUrl: string, accessToken: string): Promise<MetaInsightRow[]> {
  const allRows: MetaInsightRow[] = [];
  let url: string | null = baseUrl;
  while (url) {
    const res = await fetch(url, { next: { revalidate: 0 } });
    const json = await res.json() as MetaPagedResponse;
    if (!res.ok || json.error) {
      throw new Error(json.error?.message ?? `Meta API returned ${res.status}`);
    }
    allRows.push(...(json.data ?? []));
    url = json.paging?.next ?? null;
  }
  return allRows;
}

export async function GET(req: NextRequest) {
  const accessToken = process.env.META_ACCESS_TOKEN;
  const adAccountId = process.env.META_AD_ACCOUNT_ID;

  if (!accessToken) {
    return NextResponse.json({ error: 'META_ACCESS_TOKEN not configured' }, { status: 500 });
  }
  if (!adAccountId) {
    return NextResponse.json({ error: 'META_AD_ACCOUNT_ID not configured' }, { status: 500 });
  }

  try {
    const incoming = req.nextUrl.searchParams;
    const rawAccountId = incoming.get('account_id') || adAccountId;
    const accountId = rawAccountId.startsWith('act_') ? rawAccountId : `act_${rawAccountId}`;

    // Build shared date params
    const dateParams = new URLSearchParams({ access_token: accessToken, limit: '500' });
    if (incoming.get('date_preset')) dateParams.set('date_preset', incoming.get('date_preset')!);
    if (incoming.get('since') && incoming.get('until')) {
      dateParams.set('time_range', JSON.stringify({
        since: incoming.get('since'),
        until: incoming.get('until'),
      }));
    }

    // Build per-level params
    const adsetParams = new URLSearchParams(dateParams);
    adsetParams.set('level', 'adset');
    adsetParams.set('fields', ADSET_FIELDS);

    const adParams = new URLSearchParams(dateParams);
    adParams.set('level', 'ad');
    adParams.set('fields', AD_FIELDS);

    // Fetch both levels — allSettled so a failing ad-level call never blocks adSets
    const [adsetResult, adResult] = await Promise.allSettled([
      fetchAllPages(`${GRAPH_API}/${accountId}/insights?${adsetParams.toString()}`, accessToken),
      fetchAllPages(`${GRAPH_API}/${accountId}/insights?${adParams.toString()}`, accessToken),
    ]);

    // Ad-set level is required — surface the error if it failed
    if (adsetResult.status === 'rejected') {
      throw adsetResult.reason;
    }

    const adSets = adsetResult.value.map(row => transformRow(row, false));
    const ads    = adResult.status === 'fulfilled'
      ? adResult.value.map(row => transformRow(row, true))
      : [];

    if (adResult.status === 'rejected') {
      console.warn(`[meta/route] ad-level fetch failed (adSets still returned): ${(adResult.reason as Error)?.message}`);
    }

    console.log(`[meta/route] adSets=${adSets.length} ads=${ads.length} first3adSets=${adSets.slice(0, 3).map(r => (r as Record<string, unknown>)['Ad set name']).join(' | ')} first3ads=${ads.slice(0, 3).map(r => (r as Record<string, unknown>)['Ad name']).join(' | ')}`);

    return NextResponse.json({ adSets, ads, fetched_at: new Date().toISOString() });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to fetch from Meta API' },
      { status: 500 }
    );
  }
}
