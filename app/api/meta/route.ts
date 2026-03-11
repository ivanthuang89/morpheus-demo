import { NextRequest, NextResponse } from 'next/server';

const GRAPH_API = 'https://graph.facebook.com/v19.0';

const FIELDS = [
  'adset_name',
  'campaign_name',
  'spend',
  'impressions',
  'inline_link_clicks',
  'inline_link_click_through_rate',
  'actions',
  'action_values',
].join(',');

interface MetaAction {
  action_type: string;
  value: string;
}

interface MetaInsightRow {
  adset_name?: string;
  campaign_name?: string;
  spend?: string;
  impressions?: string;
  inline_link_clicks?: string;
  inline_link_click_through_rate?: string;
  actions?: MetaAction[];
  action_values?: MetaAction[];
}

function getActionValue(actions: MetaAction[] | undefined, type: string): number {
  const match = actions?.find(a => a.action_type === type);
  return match ? parseFloat(match.value) || 0 : 0;
}

function transformRow(row: MetaInsightRow) {
  const purchases = getActionValue(row.actions, 'purchase') ||
    getActionValue(row.actions, 'offsite_conversion.fb_pixel_purchase');
  const revenue = getActionValue(row.action_values, 'purchase') ||
    getActionValue(row.action_values, 'offsite_conversion.fb_pixel_purchase');
  const ctr = parseFloat(row.inline_link_click_through_rate ?? '0') || 0;

  return {
    'Ad set name': row.adset_name ?? '',
    'Campaign name': row.campaign_name ?? '',
    'Amount spent (USD)': parseFloat(row.spend ?? '0') || 0,
    'Impressions': parseInt(row.impressions ?? '0') || 0,
    'Link clicks': parseInt(row.inline_link_clicks ?? '0') || 0,
    'Purchases': purchases,
    'Website purchases conversion value': revenue,
    // CTR from Meta is already a percentage (e.g. 5.49 = 5.49%)
    'Unique CTR (link click-through rate)': ctr,
  };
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
      level: 'adset',
      fields: FIELDS,
      limit: '500',
    });

    // Forward date params
    if (incoming.get('date_preset')) params.set('date_preset', incoming.get('date_preset')!);
    if (incoming.get('since') && incoming.get('until')) {
      params.set('time_range', JSON.stringify({
        since: incoming.get('since'),
        until: incoming.get('until'),
      }));
    }

    const accountId = adAccountId.startsWith('act_') ? adAccountId : `act_${adAccountId}`;
    const allRows: ReturnType<typeof transformRow>[] = [];

    // Fetch all pages
    let url: string | null = `${GRAPH_API}/${accountId}/insights?${params.toString()}`;
    while (url) {
      const res = await fetch(url, { next: { revalidate: 0 } });
      const json = await res.json() as { data?: MetaInsightRow[]; paging?: { next?: string }; error?: { message: string } };

      if (!res.ok || json.error) {
        return NextResponse.json(
          { error: json.error?.message ?? `Meta API returned ${res.status}` },
          { status: res.ok ? 500 : res.status }
        );
      }

      for (const row of json.data ?? []) {
        allRows.push(transformRow(row));
      }

      url = json.paging?.next ?? null;
    }

    return NextResponse.json({ data: allRows, fetched_at: new Date().toISOString() });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to fetch from Meta API' },
      { status: 500 }
    );
  }
}
