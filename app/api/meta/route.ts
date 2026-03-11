import { NextRequest, NextResponse } from 'next/server';

const GRAPH_API = 'https://graph.facebook.com/v19.0';

const FIELDS = [
  'ad_name',
  'adset_name',
  'campaign_name',
  'spend',
  'impressions',
  'inline_link_clicks',
  'actions',
  'action_values',
  'creative{thumbnail_url}',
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
  creative?: { thumbnail_url?: string };
}

interface AdSetAccumulator {
  adset_name: string;
  campaign_name: string;
  spend: number;
  impressions: number;
  clicks: number;
  purchases: number;
  revenue: number;
  thumbnail_url: string | null;
}

function getActionValue(actions: MetaAction[] | undefined, type: string): number {
  const match = actions?.find(a => a.action_type === type);
  return match ? parseFloat(match.value) || 0 : 0;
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
    const params = new URLSearchParams({
      access_token: accessToken,
      level: 'ad',
      fields: FIELDS,
      limit: '500',
    });

    if (incoming.get('date_preset')) params.set('date_preset', incoming.get('date_preset')!);
    if (incoming.get('since') && incoming.get('until')) {
      params.set('time_range', JSON.stringify({
        since: incoming.get('since'),
        until: incoming.get('until'),
      }));
    }

    const accountId = adAccountId.startsWith('act_') ? adAccountId : `act_${adAccountId}`;

    // Collect all ad-level rows, then group by adset_name
    const adsetMap = new Map<string, AdSetAccumulator>();

    let url: string | null = `${GRAPH_API}/${accountId}/insights?${params.toString()}`;
    while (url) {
      const res = await fetch(url, { next: { revalidate: 0 } });
      const json = await res.json() as {
        data?: MetaInsightRow[];
        paging?: { next?: string };
        error?: { message: string };
      };

      if (!res.ok || json.error) {
        return NextResponse.json(
          { error: json.error?.message ?? `Meta API returned ${res.status}` },
          { status: res.ok ? 500 : res.status }
        );
      }

      for (const row of json.data ?? []) {
        const key = row.adset_name ?? '';
        if (!key) continue;

        const purchases = getActionValue(row.actions, 'purchase') ||
          getActionValue(row.actions, 'offsite_conversion.fb_pixel_purchase');
        const revenue = getActionValue(row.action_values, 'purchase') ||
          getActionValue(row.action_values, 'offsite_conversion.fb_pixel_purchase');
        const spend = parseFloat(row.spend ?? '0') || 0;
        const impressions = parseInt(row.impressions ?? '0') || 0;
        const clicks = parseInt(row.inline_link_clicks ?? '0') || 0;
        const thumbnail = row.creative?.thumbnail_url ?? null;

        if (adsetMap.has(key)) {
          const acc = adsetMap.get(key)!;
          acc.spend += spend;
          acc.impressions += impressions;
          acc.clicks += clicks;
          acc.purchases += purchases;
          acc.revenue += revenue;
          // Keep first thumbnail found
          if (!acc.thumbnail_url && thumbnail) acc.thumbnail_url = thumbnail;
        } else {
          adsetMap.set(key, {
            adset_name: key,
            campaign_name: row.campaign_name ?? '',
            spend,
            impressions,
            clicks,
            purchases,
            revenue,
            thumbnail_url: thumbnail,
          });
        }
      }

      url = json.paging?.next ?? null;
    }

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
        'thumbnail_url': acc.thumbnail_url,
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
