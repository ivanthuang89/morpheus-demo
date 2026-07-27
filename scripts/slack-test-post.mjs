/**
 * One-time test script: post EnergyX weekly performance summary to Slack.
 * Usage: node scripts/slack-test-post.mjs
 *
 * Reads LOOKER_CLIENT_ID, LOOKER_CLIENT_SECRET, LOOKER_BASE_URL, SLACK_BOT_TOKEN
 * from .env.local — no runtime or build step needed.
 *
 * Note: EnergyX portalId is 4007 (not 3971 — that is Miso Robotics).
 */

import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

// ── Load .env.local ─────────────────────────────────────────────────────────

const __dirname = dirname(fileURLToPath(import.meta.url));
const envPath = resolve(__dirname, '../.env.local');

for (const line of readFileSync(envPath, 'utf8').split('\n')) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) continue;
  const eq = trimmed.indexOf('=');
  if (eq < 0) continue;
  const key = trimmed.slice(0, eq).trim();
  const val = trimmed.slice(eq + 1).trim();
  process.env[key] ??= val;
}

// ── Config ──────────────────────────────────────────────────────────────────

const LOOKER_BASE     = process.env.LOOKER_BASE_URL ?? 'https://internal.looker.dealmaker.tech';
const CLIENT_ID       = process.env.LOOKER_CLIENT_ID;
const CLIENT_SECRET   = process.env.LOOKER_CLIENT_SECRET;
const SLACK_BOT_TOKEN = process.env.SLACK_BOT_TOKEN;

const PORTAL_ID    = '4007';  // EnergyX
const ISSUER_NAME  = 'EnergyX';
const SLACK_CHANNEL = 'C0BFL3A1LPM';

const SUBTOTAL_CHANNELS = new Set(['Totals', 'Prospecting', 'Retargeting']);

if (!CLIENT_ID || !CLIENT_SECRET) throw new Error('Missing LOOKER_CLIENT_ID or LOOKER_CLIENT_SECRET');
if (!SLACK_BOT_TOKEN) throw new Error('Missing SLACK_BOT_TOKEN');

// ── Date range: last 7 completed days (excluding today) ──────────────────────

function isoDate(d) {
  return d.toISOString().slice(0, 10);
}

const todayMidnight = new Date();
todayMidnight.setHours(0, 0, 0, 0);
const yesterday = new Date(todayMidnight);
yesterday.setDate(yesterday.getDate() - 1);
const weekStart = new Date(yesterday);
weekStart.setDate(weekStart.getDate() - 6);

const startDate = isoDate(weekStart);   // e.g. "2026-07-09"
const endDate   = isoDate(yesterday);   // e.g. "2026-07-15"

function fmtAppDate(iso) {
  // "2026-07-09" → "7/9/26"
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return iso;
  return `${parseInt(m[2])}/${parseInt(m[3])}/${parseInt(m[1]) % 100}`;
}

const dateLabel = `${fmtAppDate(startDate)} – ${fmtAppDate(endDate)}`;
console.log(`Date range: ${startDate} to ${endDate} (${dateLabel})`);

// ── Looker auth ──────────────────────────────────────────────────────────────

async function getLookerToken() {
  console.log(`[looker] Fetching token from ${LOOKER_BASE}/api/4.0/login`);
  const res = await fetch(`${LOOKER_BASE}/api/4.0/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET }).toString(),
  });
  if (!res.ok) throw new Error(`Looker login failed: ${res.status} ${await res.text()}`);
  const json = await res.json();
  console.log(`[looker] Token acquired (length=${json.access_token?.length ?? 0})`);
  return json.access_token;
}

// ── Looker query ─────────────────────────────────────────────────────────────

async function queryLooker(token, fields, filters) {
  const body = {
    model: 'marketing_performance',
    view: 'paid_media_metrics',
    fields,
    filters,
    limit: '5000',
  };
  console.log('[looker] Running query...');
  const res = await fetch(`${LOOKER_BASE}/api/4.0/queries/run/json`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Looker query failed: ${res.status} ${await res.text()}`);
  const rows = await res.json();
  console.log(`[looker] Query returned ${rows.length} rows`);
  return rows;
}

// ── Main ─────────────────────────────────────────────────────────────────────

const token = await getLookerToken();

const fields = [
  'fct_marketing_funnel_metrics.date_date',
  'fct_marketing_funnel_metrics.marketing_funnel',
  'fct_marketing_funnel_metrics.channel',
  'fct_marketing_funnel_metrics.total_spend',
  'fct_marketing_funnel_metrics.total_funded_count',
  'fct_marketing_funnel_metrics.total_funded_amount',
  'fct_marketing_funnel_metrics.portal_id',
];

const filters = {
  'fct_marketing_funnel_metrics.portal_id': PORTAL_ID,
  'fct_marketing_funnel_metrics.date_date': `${startDate} to ${endDate}`,
};

const rows = await queryLooker(token, fields, filters);

if (rows.length === 0) {
  console.warn('No data returned from Looker for this date range. Exiting.');
  process.exit(0);
}

// ── Aggregate totals ─────────────────────────────────────────────────────────

function n(v) { return parseFloat(String(v ?? '0')) || 0; }

let totalSpend        = 0;
let totalFundedAmount = 0;
let totalFundedCount  = 0;

const channelTotals = {};

for (const r of rows) {
  const spend   = n(r['fct_marketing_funnel_metrics.total_spend']);
  const funded$ = n(r['fct_marketing_funnel_metrics.total_funded_amount']);
  const fundedN = n(r['fct_marketing_funnel_metrics.total_funded_count']);
  const mf      = String(r['fct_marketing_funnel_metrics.marketing_funnel'] ?? '').trim();
  const ch      = String(r['fct_marketing_funnel_metrics.channel'] ?? '').trim();
  const channel = [ch, mf].filter(Boolean).join(' ').trim() || 'Unknown';

  totalSpend        += spend;
  totalFundedAmount += funded$;
  totalFundedCount  += fundedN;

  if (!SUBTOTAL_CHANNELS.has(channel) && spend > 0) {
    if (!channelTotals[channel]) channelTotals[channel] = { spend: 0, fundedDollars: 0 };
    channelTotals[channel].spend        += spend;
    channelTotals[channel].fundedDollars += funded$;
  }
}

const roas = totalSpend > 0 ? totalFundedAmount / totalSpend : 0;

// Top channel by ROAS (min $100 spend)
let topChannel = 'N/A';
let topChannelRoas = 0;
for (const [ch, { spend, fundedDollars }] of Object.entries(channelTotals)) {
  if (spend < 100) continue;
  const chRoas = fundedDollars / spend;
  if (chRoas > topChannelRoas) { topChannelRoas = chRoas; topChannel = ch; }
}

function fmt$(n) { return `$${Math.round(n).toLocaleString('en-US')}`; }

console.log('\n=== EnergyX Weekly Summary ===');
console.log(`Date range:    ${dateLabel}`);
console.log(`Total Spend:   ${fmt$(totalSpend)}`);
console.log(`Funded $:      ${fmt$(totalFundedAmount)}`);
console.log(`ROAS:          ${roas.toFixed(2)}x`);
console.log(`Funded Count:  ${totalFundedCount}`);
console.log(`Top Channel:   ${topChannel}${topChannelRoas > 0 ? ` (${topChannelRoas.toFixed(2)}x)` : ''}`);
console.log('');

// ── Build Slack blocks ───────────────────────────────────────────────────────

const portalUrl = `https://morpheus.dealmaker-labs.com/?tab=pacing&account=act_756036956560992`;

const blocks = [
  {
    type: 'header',
    text: { type: 'plain_text', text: `${ISSUER_NAME} — Weekly Performance Summary`, emoji: true },
  },
  {
    type: 'section',
    text: { type: 'mrkdwn', text: `*Date Range:* ${dateLabel}` },
  },
  {
    type: 'section',
    fields: [
      { type: 'mrkdwn', text: `*Total Spend*\n${fmt$(totalSpend)}` },
      { type: 'mrkdwn', text: `*Funded $*\n${fmt$(totalFundedAmount)}` },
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

// ── Post to Slack ─────────────────────────────────────────────────────────────

console.log(`[slack] Posting to channel ${SLACK_CHANNEL}...`);

const slackRes = await fetch('https://slack.com/api/chat.postMessage', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${SLACK_BOT_TOKEN}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ channel: SLACK_CHANNEL, blocks }),
});

const slackJson = await slackRes.json();
console.log('[slack] Response:', JSON.stringify(slackJson, null, 2));

if (slackJson.ok) {
  console.log(`\nSuccess! Message posted to ${SLACK_CHANNEL} (ts=${slackJson.ts})`);
} else {
  console.error(`\nSlack API error: ${slackJson.error}`);
  process.exit(1);
}
