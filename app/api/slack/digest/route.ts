import { NextRequest } from 'next/server';
import { AD_ACCOUNTS } from '@/lib/accounts';
import type { SheetRow } from '@/lib/sheets';
import { isDemoMode } from '@/lib/demo';

export const runtime = 'nodejs';
export const maxDuration = 60;

// Channels that are subtotals — exclude from top-channel calculation
const SUBTOTAL_CHANNELS = new Set(['Totals', 'Prospecting', 'Retargeting']);

// Base URL for internal API calls. Deliberately NOT derived from the incoming
// request: `new URL(req.url).origin` reflects the Host header, which the caller
// controls, so a spoofed Host would redirect our own /api/sheets fetch to an
// attacker's server and feed fabricated pacing data into the digest posted to
// Slack under the trusted bot identity.
const APP_BASE_URL = process.env.NEXT_PUBLIC_APP_URL ?? `http://127.0.0.1:${process.env.PORT ?? 3000}`;

// "7/9/26" → Date object for range comparisons
function parseAppDate(d: string): Date | null {
  const parts = d.split('/');
  if (parts.length !== 3) return null;
  const [mo, day, yy] = parts.map(Number);
  if (isNaN(mo) || isNaN(day) || isNaN(yy)) return null;
  return new Date(2000 + yy, mo - 1, day);
}

function fmtDateShort(d: Date): string {
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function fmt$(n: number): string {
  return `$${Math.round(n).toLocaleString('en-US')}`;
}

function fmtRoas(spend: number, fundedDollars: number): string {
  return spend > 0 ? `${(fundedDollars / spend).toFixed(2)}x` : '—';
}

interface ChannelTotals {
  spend: number;
  fundedDollars: number;
}

function sumChannels(rows: SheetRow[]): Record<string, ChannelTotals> {
  // Null-prototype: channel names come from the sheet, and a channel literally
  // named "__proto__" would otherwise make the `!totals[ch]` guard below read
  // Object.prototype as truthy and accumulate onto it.
  const totals: Record<string, ChannelTotals> = Object.create(null);
  for (const row of rows) {
    for (const [ch, m] of Object.entries(row.channels)) {
      if (SUBTOTAL_CHANNELS.has(ch)) continue;
      if (!totals[ch]) totals[ch] = { spend: 0, fundedDollars: 0 };
      totals[ch].spend += m.spend;
      totals[ch].fundedDollars += m.fundedDollars;
    }
  }
  return totals;
}

function topChannelByRoas(totals: Record<string, ChannelTotals>): { name: string; roas: number } | null {
  let best: { name: string; roas: number } | null = null;
  for (const [ch, { spend, fundedDollars }] of Object.entries(totals)) {
    if (spend < 100) continue;
    const roas = spend > 0 ? fundedDollars / spend : 0;
    if (!best || roas > best.roas) best = { name: ch, roas };
  }
  return best;
}

function roasStatus(roasPct: number): { emoji: string; label: string } {
  if (roasPct >= 150) return { emoji: '✅', label: 'On Scale' };
  if (roasPct >= 100) return { emoji: '🟢', label: 'Good' };
  if (roasPct >= 50) return { emoji: '🟡', label: 'Monitor' };
  return { emoji: '🔴', label: 'Cut — ROAS below target' };
}

interface DigestResult {
  account: string;
  ok: boolean;
  error?: string;
}

async function buildAndSendDigest(
  account: (typeof AD_ACCOUNTS)[number],
  botToken: string,
): Promise<DigestResult> {
  if (!account.slackChannelId) {
    return { account: account.name, ok: false, error: 'No slackChannelId configured' };
  }

  // Last 7 completed days (excludes today) plus the prior 7 days for WoW comparison
  const todayMidnight = new Date();
  todayMidnight.setHours(0, 0, 0, 0);
  const yesterday = new Date(todayMidnight);
  yesterday.setDate(yesterday.getDate() - 1);
  const weekStart = new Date(yesterday);
  weekStart.setDate(weekStart.getDate() - 6);
  const prevWeekEnd = new Date(weekStart);
  prevWeekEnd.setDate(prevWeekEnd.getDate() - 1);
  const prevWeekStart = new Date(prevWeekEnd);
  prevWeekStart.setDate(prevWeekStart.getDate() - 6);

  const dateLabel = `${fmtDateShort(weekStart)} – ${fmtDateShort(yesterday)}`;

  let daily: SheetRow[] = [];
  try {
    const res = await fetch(`${APP_BASE_URL}/api/sheets?accountId=${encodeURIComponent(account.id)}`, {
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json() as { daily?: SheetRow[] };
    daily = data.daily ?? [];
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[slack/digest] sheets fetch failed for ${account.name}:`, msg);
    return { account: account.name, ok: false, error: `sheets fetch failed: ${msg}` };
  }

  const currentRows = daily.filter(r => {
    const d = parseAppDate(r.date);
    return d !== null && d.getTime() >= weekStart.getTime() && d.getTime() <= yesterday.getTime();
  });
  const priorRows = daily.filter(r => {
    const d = parseAppDate(r.date);
    return d !== null && d.getTime() >= prevWeekStart.getTime() && d.getTime() <= prevWeekEnd.getTime();
  });

  if (currentRows.length === 0) {
    console.log(`[slack/digest] no data for ${account.name} in window ${dateLabel} — skipping post`);
    return { account: account.name, ok: false, error: `No data found for ${dateLabel}` };
  }

  const totalSpend = currentRows.reduce((s, r) => s + r.actuals.spend, 0);
  const totalFundedDollars = currentRows.reduce((s, r) => s + r.actuals.fundedDollars, 0);
  const totalFundedCount = currentRows.reduce((s, r) => s + r.actuals.funded, 0);
  const roasPct = totalSpend > 0 ? (totalFundedDollars / totalSpend) * 100 : 0;

  const currentChannelTotals = sumChannels(currentRows);
  const top = topChannelByRoas(currentChannelTotals);

  let topChannelText = 'N/A';
  if (top) {
    topChannelText = `${top.name} (${top.roas.toFixed(2)}x)`;
    const priorChannelTotals = sumChannels(priorRows);
    const prior = priorChannelTotals[top.name];
    if (prior && prior.spend > 100) {
      const priorRoas = prior.fundedDollars / prior.spend;
      const deltaPct = priorRoas > 0 ? ((top.roas - priorRoas) / priorRoas) * 100 : 0;
      const arrow = deltaPct >= 0 ? '+' : '';
      topChannelText += ` (${arrow}${deltaPct.toFixed(0)}% WoW)`;
    }
  }

  const status = roasStatus(roasPct);
  const portalUrl = `https://morpheus.dealmaker-labs.com/?tab=pacing&account=${account.id}`;

  const blocks = [
    {
      type: 'header',
      text: { type: 'plain_text', text: `${account.name} — Weekly Performance (${dateLabel})`, emoji: true },
    },
    {
      type: 'section',
      fields: [
        { type: 'mrkdwn', text: `*Spend*\n${fmt$(totalSpend)}` },
        { type: 'mrkdwn', text: `*Funded $*\n${fmt$(totalFundedDollars)}` },
        { type: 'mrkdwn', text: `*ROAS*\n${fmtRoas(totalSpend, totalFundedDollars)}` },
        { type: 'mrkdwn', text: `*Funded Count*\n${totalFundedCount}` },
        { type: 'mrkdwn', text: `*Top Channel*\n${topChannelText}` },
      ],
    },
    {
      type: 'section',
      text: { type: 'mrkdwn', text: `${status.emoji} ${status.label}` },
    },
    {
      type: 'context',
      elements: [{ type: 'mrkdwn', text: `<${portalUrl}|View full report in Morpheus>` }],
    },
  ];

  try {
    const res = await fetch('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${botToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        channel: account.slackChannelId,
        blocks,
        text: `${account.name} — Weekly Performance (${dateLabel})`,
      }),
    });
    const data = await res.json();
    if (!data.ok) {
      console.error(`[slack/digest] Slack post failed for ${account.name}:`, data.error);
      return { account: account.name, ok: false, error: `Slack API error: ${data.error}` };
    }
    console.log(`[slack/digest] posted digest for ${account.name} to ${account.slackChannelId}`);
    return { account: account.name, ok: true };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[slack/digest] Slack post threw for ${account.name}:`, msg);
    return { account: account.name, ok: false, error: `Slack post threw: ${msg}` };
  }
}

export async function POST(req: NextRequest) {
  if (isDemoMode) {
    return new Response(JSON.stringify({ message: 'Slack digest is disabled in demo mode.' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const digestSecret = process.env.DIGEST_SECRET;
  if (!digestSecret) {
    console.error('[slack/digest] DIGEST_SECRET not configured');
    return new Response(JSON.stringify({ error: 'DIGEST_SECRET not configured' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const authHeader = req.headers.get('authorization') ?? '';
  const providedToken = authHeader.replace(/^Bearer\s+/i, '');
  if (providedToken !== digestSecret) {
    console.log('[slack/digest] rejected: invalid or missing bearer token');
    return new Response('Unauthorized', { status: 401 });
  }

  const botToken = process.env.SLACK_BOT_TOKEN;
  if (!botToken) {
    console.error('[slack/digest] SLACK_BOT_TOKEN not configured');
    return new Response(JSON.stringify({ error: 'SLACK_BOT_TOKEN not configured' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  let accountId: string | undefined;
  try {
    const rawBody = await req.text();
    if (rawBody) {
      const body = JSON.parse(rawBody);
      accountId = body.accountId;
    }
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  let targets = AD_ACCOUNTS.filter(a => a.slackChannelId);
  if (accountId) {
    const account = AD_ACCOUNTS.find(a => a.id === accountId);
    if (!account) {
      return new Response(JSON.stringify({ error: `No account configured for id "${accountId}"` }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    targets = [account];
  }

  console.log(`[slack/digest] running for ${targets.length} account(s)`);

  const results: DigestResult[] = [];
  for (const account of targets) {
    results.push(await buildAndSendDigest(account, botToken));
  }

  const sent = results.filter(r => r.ok).length;
  const failed = results.filter(r => !r.ok);
  console.log(`[slack/digest] done — sent=${sent} failed=${failed.length}`);

  return new Response(JSON.stringify({ status: 'ok', sent, failed: failed.length, results }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}
