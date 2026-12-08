import { NextRequest, NextResponse } from 'next/server';
import { isDemoMode } from '@/lib/demo';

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

function getActionValue(actions: MetaAction[] | undefined, type: string): number {
  const match = actions?.find(a => a.action_type === type);
  return match ? parseFloat(match.value) || 0 : 0;
}

function transformRow(row: MetaInsightRow, includeAdName = false) {
  const purchases = getActionValue(row.actions, 'purchase') ||
    getActionValue(row.actions, 'offsite_conversion.fb_pixel_purchase');
  const starts = getActionValue(row.actions, 'offsite_conversion.fb_pixel_lead') ||
    getActionValue(row.actions, 'lead');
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
    'Starts': starts,
    'Purchases': purchases,
    'Website purchases conversion value': revenue,
    'Unique CTR (link click-through rate)': ctr,
  };
}

async function fetchAllPages(
  accountId: string,
  params: URLSearchParams,
  includeAdName: boolean,
): Promise<ReturnType<typeof transformRow>[]> {
  const allRows: ReturnType<typeof transformRow>[] = [];
  let url: string | null = `${GRAPH_API}/${accountId}/insights?${params.toString()}`;

  while (url) {
    const res = await fetch(url, { next: { revalidate: 0 } });
    const json = await res.json() as {
      data?: MetaInsightRow[];
      paging?: { next?: string };
      error?: { message: string };
    };

    if (!res.ok || json.error) {
      const errBody = JSON.stringify(json);
      console.error(`[meta] API error — status=${res.status} url=${url.split('?')[0]} body=${errBody.slice(0, 1000)}`);
      throw new Error(json.error?.message ?? `Meta API returned ${res.status}: ${errBody}`);
    }

    for (const row of json.data ?? []) {
      allRows.push(transformRow(row, includeAdName));
    }

    url = json.paging?.next ?? null;
  }

  return allRows;
}

function formatDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function computePriorRange(incoming: URLSearchParams): { since: string; until: string } | null {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const datePreset = incoming.get('date_preset');
  if (datePreset) {
    const days =
      datePreset === 'last_7d' ? 7 :
      datePreset === 'last_14d' ? 14 :
      datePreset === 'last_30d' ? 30 : null;
    if (!days) return null;

    // current period: [today - days, today - 1] (N full days, excluding today)
    // prior period:   [today - days*2, today - days - 1]
    const priorUntil = new Date(today);
    priorUntil.setDate(today.getDate() - days - 1);
    const priorSince = new Date(today);
    priorSince.setDate(today.getDate() - days * 2);

    return { since: formatDate(priorSince), until: formatDate(priorUntil) };
  }

  const since = incoming.get('since');
  const until = incoming.get('until');
  if (since && until) {
    const sinceDate = new Date(since);
    const untilDate = new Date(until);
    const durationDays = Math.round((untilDate.getTime() - sinceDate.getTime()) / (1000 * 60 * 60 * 24)) + 1;

    const priorUntil = new Date(sinceDate);
    priorUntil.setDate(sinceDate.getDate() - 1);
    const priorSince = new Date(priorUntil);
    priorSince.setDate(priorUntil.getDate() - durationDays + 1);

    return { since: formatDate(priorSince), until: formatDate(priorUntil) };
  }

  return null;
}

export async function GET(req: NextRequest) {
  if (isDemoMode) {
    return NextResponse.json({ data: [], prior: null, fetched_at: new Date().toISOString() });
  }

  console.log('[meta] Handler called — token present:', !!process.env.META_ACCESS_TOKEN, 'token length:', process.env.META_ACCESS_TOKEN?.length);
  const accessToken = process.env.META_ACCESS_TOKEN;

  if (!accessToken) {
    return NextResponse.json({ error: 'META_ACCESS_TOKEN not configured' }, { status: 500 });
  }

  try {
    const incoming = req.nextUrl.searchParams;
    const rawAccountId = incoming.get('account_id');
    if (!rawAccountId) {
      return NextResponse.json({ error: 'account_id is required' }, { status: 400 });
    }
    const accountId = rawAccountId.startsWith('act_') ? rawAccountId : `act_${rawAccountId}`;

    const level = incoming.get('level') === 'ad' ? 'ad' : 'adset';
    const includeAdName = level === 'ad';
    console.log(`[meta] Request — level=${level} date_preset=${incoming.get('date_preset')} since=${incoming.get('since')} until=${incoming.get('until')} account_id=${accountId}`);

    // Build current period params
    const params = new URLSearchParams({
      access_token: accessToken,
      level,
      fields: includeAdName ? AD_FIELDS : ADSET_FIELDS,
      limit: '500',
    });

    const incomingPreset = incoming.get('date_preset');
    if (incomingPreset && ['last_7d', 'last_14d', 'last_30d'].includes(incomingPreset)) {
      const days = incomingPreset === 'last_7d' ? 7 : incomingPreset === 'last_14d' ? 14 : 30;
      const t = new Date();
      t.setHours(0, 0, 0, 0);
      const until = new Date(t);
      until.setDate(t.getDate() - 1);
      const since = new Date(t);
      since.setDate(t.getDate() - days);
      params.set('time_range', JSON.stringify({ since: formatDate(since), until: formatDate(until) }));
    } else if (incomingPreset) {
      params.set('date_preset', incomingPreset);
    }
    if (incoming.get('since') && incoming.get('until')) {
      params.set('time_range', JSON.stringify({
        since: incoming.get('since'),
        until: incoming.get('until'),
      }));
    }
    console.log(`[meta] Fetching — accountId=${accountId} fields=${includeAdName ? AD_FIELDS : ADSET_FIELDS} params=${[...params.entries()].filter(([k]) => k !== 'access_token').map(([k, v]) => `${k}=${v}`).join(' ')}`);

    // Build prior period params
    const priorRange = computePriorRange(incoming);
    let priorParams: URLSearchParams | null = null;
    if (priorRange) {
      priorParams = new URLSearchParams({
        access_token: accessToken,
        level,
        fields: includeAdName ? AD_FIELDS : ADSET_FIELDS,
        limit: '500',
        time_range: JSON.stringify({ since: priorRange.since, until: priorRange.until }),
      });
    }

    // Fetch current + prior in parallel; prior failure never blocks current
    const [currentResult, priorResult] = await Promise.allSettled([
      fetchAllPages(accountId, params, includeAdName),
      priorParams ? fetchAllPages(accountId, priorParams, includeAdName) : Promise.resolve(null),
    ]);

    if (currentResult.status === 'rejected') {
      throw currentResult.reason;
    }

    const currentRows = currentResult.value;
    const priorRows = priorResult.status === 'fulfilled' ? priorResult.value : null;

    return NextResponse.json({
      data: currentRows,
      prior: priorRows,
      fetched_at: new Date().toISOString(),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const stack = err instanceof Error ? err.stack ?? '' : '';
    console.error(`[meta] Route error: ${msg}`);
    console.error(`[meta] Stack: ${stack}`);
    return NextResponse.json({ error: msg, stack: stack.split('\n').slice(0, 8).join(' | ') }, { status: 500 });
  }
}
