import { NextRequest, after } from 'next/server';
import { verifySlackSignature } from '@/lib/slack-verify';
import { AD_ACCOUNTS } from '@/lib/accounts';
import type { SheetRow } from '@/lib/sheets';
import { isDemoMode } from '@/lib/demo';

// Channels that are subtotals — exclude from top-channel calculation
const SUBTOTAL_CHANNELS = new Set(['Totals', 'Prospecting', 'Retargeting']);

// Base URL for internal API calls. Deliberately NOT derived from the incoming
// request: `new URL(req.url).origin` reflects the Host header, which the caller
// controls, so a spoofed Host would redirect our own /api/sheets fetch to an
// attacker's server and feed fabricated pacing data into a Slack message posted
// under the trusted bot identity.
const APP_BASE_URL = process.env.NEXT_PUBLIC_APP_URL ?? `http://127.0.0.1:${process.env.PORT ?? 3000}`;

// "2026-07-09" → "7/9/26" (matches format returned by Looker daily rows)
function isoToAppDate(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return iso;
  return `${parseInt(m[2])}/${parseInt(m[3])}/${parseInt(m[1]) % 100}`;
}

// "7/9/26" → Date object for range comparisons
function parseAppDate(d: string): Date | null {
  const parts = d.split('/');
  if (parts.length !== 3) return null;
  const [mo, day, yy] = parts.map(Number);
  if (isNaN(mo) || isNaN(day) || isNaN(yy)) return null;
  return new Date(2000 + yy, mo - 1, day);
}

function fmt$(n: number): string {
  return `$${Math.round(n).toLocaleString('en-US')}`;
}

async function postToSlack(responseUrl: string, body: object): Promise<void> {
  try {
    await fetch(responseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (e) {
    console.error('[slack/command] postToSlack failed:', e);
  }
}

async function handleCommand(commandText: string, responseUrl: string): Promise<void> {
  const parts = commandText.trim().split(/\s+/);
  const action = parts[0]?.toLowerCase() ?? '';
  const issuerQuery = parts.slice(1).join(' ').trim();

  if (!action || action !== 'report') {
    await postToSlack(responseUrl, {
      response_type: 'ephemeral',
      text: 'Available commands: `/morpheus report [issuer name]`',
    });
    return;
  }

  if (!issuerQuery) {
    await postToSlack(responseUrl, {
      response_type: 'ephemeral',
      text: 'Please specify an issuer. Example: `/morpheus report EnergyX`',
    });
    return;
  }

  const account = AD_ACCOUNTS.find(a =>
    a.name.toLowerCase().includes(issuerQuery.toLowerCase()) ||
    issuerQuery.toLowerCase().includes(a.name.toLowerCase()),
  );

  if (!account) {
    await postToSlack(responseUrl, {
      response_type: 'ephemeral',
      text: `Issuer not found: *${issuerQuery}*. Check the name and try again.`,
    });
    return;
  }

  // Last 7 completed days excluding today
  const todayMidnight = new Date();
  todayMidnight.setHours(0, 0, 0, 0);
  const yesterday = new Date(todayMidnight);
  yesterday.setDate(yesterday.getDate() - 1);
  const weekStart = new Date(yesterday);
  weekStart.setDate(weekStart.getDate() - 6);

  const isoStart = weekStart.toISOString().slice(0, 10);
  const isoEnd   = yesterday.toISOString().slice(0, 10);
  const dateLabel = `${isoToAppDate(isoStart)} – ${isoToAppDate(isoEnd)}`;

  // Fetch pacing data via internal API
  let daily: SheetRow[] = [];
  try {
    const res = await fetch(`${APP_BASE_URL}/api/sheets?accountId=${encodeURIComponent(account.id)}`, {
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json() as { daily?: SheetRow[] };
    daily = data.daily ?? [];
  } catch (e) {
    console.error('[slack/command] sheets fetch failed:', e);
    await postToSlack(responseUrl, {
      response_type: 'ephemeral',
      text: `Failed to fetch data for *${account.name}*. Please try again.`,
    });
    return;
  }

  // Filter to the 7-day window
  const startTs = weekStart.getTime();
  const endTs   = yesterday.getTime();
  const rows = daily.filter(r => {
    const d = parseAppDate(r.date);
    return d !== null && d.getTime() >= startTs && d.getTime() <= endTs;
  });

  if (rows.length === 0) {
    await postToSlack(responseUrl, {
      response_type: 'in_channel',
      text: `No data found for *${account.name}* in the last 7 days (${dateLabel}).`,
    });
    return;
  }

  // Aggregate totals
  const totalSpend        = rows.reduce((s, r) => s + r.actuals.spend, 0);
  const totalFundedDollars = rows.reduce((s, r) => s + r.actuals.fundedDollars, 0);
  const totalFundedCount  = rows.reduce((s, r) => s + r.actuals.funded, 0);
  const roas = totalSpend > 0 ? totalFundedDollars / totalSpend : 0;

  // Top channel by ROAS — min $100 spend, exclude subtotals
  // Null-prototype: channel names come from the sheet, and a channel literally
  // named "__proto__" would otherwise make the `!channelTotals[ch]` guard below
  // read Object.prototype as truthy and accumulate onto it.
  const channelTotals: Record<string, { spend: number; fundedDollars: number }> = Object.create(null);
  for (const row of rows) {
    for (const [ch, m] of Object.entries(row.channels)) {
      if (SUBTOTAL_CHANNELS.has(ch)) continue;
      if (!channelTotals[ch]) channelTotals[ch] = { spend: 0, fundedDollars: 0 };
      channelTotals[ch].spend += m.spend;
      channelTotals[ch].fundedDollars += m.fundedDollars;
    }
  }
  let topChannel = 'N/A';
  let topChannelRoas = 0;
  for (const [ch, { spend, fundedDollars }] of Object.entries(channelTotals)) {
    if (spend < 100) continue;
    const chRoas = spend > 0 ? fundedDollars / spend : 0;
    if (chRoas > topChannelRoas) { topChannelRoas = chRoas; topChannel = ch; }
  }

  const portalUrl = `https://morpheus.dealmaker-labs.com/?tab=pacing&account=${account.id}`;

  const blocks = [
    {
      type: 'header',
      text: { type: 'plain_text', text: `${account.name} — Weekly Performance Summary`, emoji: true },
    },
    {
      type: 'section',
      text: { type: 'mrkdwn', text: `*Date Range:* ${dateLabel}` },
    },
    {
      type: 'section',
      fields: [
        { type: 'mrkdwn', text: `*Total Spend*\n${fmt$(totalSpend)}` },
        { type: 'mrkdwn', text: `*Funded $*\n${fmt$(totalFundedDollars)}` },
        { type: 'mrkdwn', text: `*ROAS*\n${roas.toFixed(2)}x` },
        { type: 'mrkdwn', text: `*Funded Count*\n${totalFundedCount}` },
        {
          type: 'mrkdwn',
          text: `*Top Channel*\n${topChannel}${topChannelRoas > 0 ? ` (${topChannelRoas.toFixed(2)}x)` : ''}`,
        },
      ],
    },
    {
      type: 'context',
      elements: [{ type: 'mrkdwn', text: `<${portalUrl}|View full report in Morpheus>` }],
    },
  ];

  console.log(`[slack/command] report ready for ${account.name}: spend=${fmt$(totalSpend)} funded=${fmt$(totalFundedDollars)} roas=${roas.toFixed(2)}x`);
  await postToSlack(responseUrl, { response_type: 'in_channel', blocks });
}

export async function POST(req: NextRequest) {
  if (isDemoMode) {
    return new Response('Slack commands are disabled in demo mode.', { status: 200 });
  }

  console.log('[slack/command] POST hit — headers:', JSON.stringify(Object.fromEntries(req.headers.entries())));

  try {
    console.log('[slack/command] request received');

    const rawBody = await req.text();

    if (!verifySlackSignature(req, rawBody)) {
      return new Response('Unauthorized', { status: 401 });
    }

    const params = new URLSearchParams(rawBody);
    const commandText = params.get('text') ?? '';
    const responseUrl  = params.get('response_url') ?? '';

    after(async () => {
      console.log(`[slack/command] handling: "${commandText}"`);
      await handleCommand(commandText, responseUrl);
    });

    return new Response(
      JSON.stringify({
        response_type: 'in_channel',
        text: 'Morpheus is processing your request...',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  } catch (err) {
    console.error('[slack/command] unhandled error:', err);
    return new Response('Internal error', { status: 500 });
  }
}
