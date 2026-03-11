import { NextRequest, NextResponse } from 'next/server';

const GRAPH_API = 'https://graph.facebook.com/v19.0';

const INSIGHT_FIELDS = [
  'ad_name',
  'adset_id',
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
  adset_id?: string;
  adset_name?: string;
  campaign_name?: string;
  spend?: string;
  impressions?: string;
  inline_link_clicks?: string;
  actions?: MetaAction[];
  action_values?: MetaAction[];
}

interface MetaAdRow {
  adset_id?: string;
  creative?: { thumbnail_url?: string };
}

interface AdSetAccumulator {
  adset_id: string;
  adset_name: string;
  campaign_name: string;
  spend: number;
  impressions: number;
  clicks: number;
  purchases: number;
  revenue: number;
}

function getActionValue(actions: MetaAction[] | undefined, type: string): number {
  const match = actions?.find(a => a.action_type === type);
  return match ? parseFloat(match.value) || 0 : 0;
}

async function fetchAllPages<T>(
  firstUrl: string
): Promise<T[]> {
  const results: T[] = [];
  let url: string | null = firstUrl;
  while (url) {
    const res = await fetch(url, { next: { revalidate: 0 } });
    const json = await res.json() as {
      data?: T[];
      paging?: { next?: string };
      error?: { message: string };
    };
    if (!res.ok || json.error) {
      throw new Error(json.error?.message ?? `Meta API returned ${res.status}`);
    }
    results.push(...(json.data ?? []));
    url = json.paging?.next ?? null;
  }
  return results;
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
    const accountId = adAccountId.startsWith('act_') ? adAccountId : `act_${adAccountId}`;

    // --- Step 1: Fetch insights at ad level ---
    const insightParams = new URLSearchParams({
      access_token: accessToken,
      level: 'ad',
      fields: INSIGHT_FIELDS,
      limit: '500',
    });
    if (incoming.get('date_preset')) insightParams.set('date_preset', incoming.get('date_preset')!);
    if (incoming.get('since') && incoming.get('until')) {
      insightParams.set('time_range', JSON.stringify({
        since: incoming.get('since'),
        until: incoming.get('until'),
      }));
    }

    const insightRows = await fetchAllPages<MetaInsightRow>(
      `${GRAPH_API}/${accountId}/insights?${insightParams.toString()}`
    );

    // Group by adset_id, summing metrics
    const adsetMap = new Map<string, AdSetAccumulator>();
    for (const row of insightRows) {
      const adsetId = row.adset_id ?? '';
      if (!adsetId) continue;

      const purchases = getActionValue(row.actions, 'purchase') ||
        getActionValue(row.actions, 'offsite_conversion.fb_pixel_purchase');
      const revenue = getActionValue(row.action_values, 'purchase') ||
        getActionValue(row.action_values, 'offsite_conversion.fb_pixel_purchase');
      const spend = parseFloat(row.spend ?? '0') || 0;
      const impressions = parseInt(row.impressions ?? '0') || 0;
      const clicks = parseInt(row.inline_link_clicks ?? '0') || 0;

      if (adsetMap.has(adsetId)) {
        const acc = adsetMap.get(adsetId)!;
        acc.spend += spend;
        acc.impressions += impressions;
        acc.clicks += clicks;
        acc.purchases += purchases;
        acc.revenue += revenue;
      } else {
        adsetMap.set(adsetId, {
          adset_id: adsetId,
          adset_name: row.adset_name ?? '',
          campaign_name: row.campaign_name ?? '',
          spend,
          impressions,
          clicks,
          purchases,
          revenue,
        });
      }
    }

    // --- Step 2: Fetch thumbnails from /ads ---
    const adParams = new URLSearchParams({
      access_token: accessToken,
      fields: 'adset_id,creative{thumbnail_url}',
      limit: '500',
    });

    const adRows = await fetchAllPages<MetaAdRow>(
      `${GRAPH_API}/${accountId}/ads?${adParams.toString()}`
    );

    // Build adset_id → thumbnail_url map (first thumbnail per ad set wins)
    const thumbnailMap = new Map<string, string>();
    for (const ad of adRows) {
      const adsetId = ad.adset_id ?? '';
      const thumb = ad.creative?.thumbnail_url;
      if (adsetId && thumb && !thumbnailMap.has(adsetId)) {
        thumbnailMap.set(adsetId, thumb);
      }
    }

    // --- Step 3: Build response, joining thumbnail by adset_id ---
    const data = Array.from(adsetMap.values()).map(acc => {
      const ctr = acc.impressions > 0 ? acc.clicks / acc.impressions : 0;
      return {
        'Ad set name': acc.adset_name,
        'Campaign name': acc.campaign_name,
        'Amount spent (USD)': acc.spend,
        'Impressions': acc.impressions,
        'Link clicks': acc.clicks,
        'Purchases': acc.purchases,
        'Website purchases conversion value': acc.revenue,
        'Unique CTR (link click-through rate)': ctr,
        'thumbnail_url': thumbnailMap.get(acc.adset_id) ?? null,
      };
    });

    return NextResponse.json({ data, fetched_at: new Date().toISOString() });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to fetch from Meta API' },
      { status: 500 }
    );
  }
}
