/**
 * Frontieras daily forecast-vs-target Slack digest — pilot, cron'd via
 * .github/workflows/frontieras-daily-digest.yml (GitHub Actions, daily 8am PT).
 * Usage: node scripts/frontieras-daily-digest.mjs
 *
 * Reads LOOKER_CLIENT_ID, LOOKER_CLIENT_SECRET, LOOKER_BASE_URL, SLACK_BOT_TOKEN
 * from .env.local when run locally (no runtime or build step needed), or directly
 * from process.env when those vars are already set (e.g. GitHub Actions secrets) —
 * .env.local is optional and silently skipped if absent.
 *
 * Actual-vs-target math matches components/PacingTab.tsx exactly (pctDelta,
 * targetRoas = targetFunded$/targetSpend*100 — target ROAS is not a separate
 * Looker field, it's derived the same way as actual ROAS). Data comes from
 * lib/looker.ts's fetchDailyPacingData (actuals) and fetchForecastData
 * (targets), imported directly — Node strips the TS type annotations.
 *
 * "To date" uses the same fixed lookback start (2025-01-01) that
 * app/api/sheets/route.ts uses — there is no per-account campaign-start field
 * anywhere in lib/accounts.ts, so this mirrors production's existing convention
 * rather than inventing a new one.
 *
 * Footer links to Publisher Hub's Placement Performance tab (?tab=ad-network)
 * with Frontieras pre-selected via ?account=, using the same deep-link
 * convention app/page.tsx already reads for Pacing/Overview.
 */

import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

// ── Load .env.local (optional — CI sets these as real env vars instead) ─────

const __dirname = dirname(fileURLToPath(import.meta.url));
const envPath = resolve(__dirname, '../.env.local');

try {
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    process.env[key] ??= val;
  }
} catch (err) {
  if (err.code !== 'ENOENT') throw err;
  console.log('[env] No .env.local found — using process.env directly (expected in CI)');
}

const SLACK_BOT_TOKEN = process.env.SLACK_BOT_TOKEN;
if (!process.env.LOOKER_CLIENT_ID || !process.env.LOOKER_CLIENT_SECRET) {
  throw new Error('Missing LOOKER_CLIENT_ID or LOOKER_CLIENT_SECRET');
}
if (!SLACK_BOT_TOKEN) throw new Error('Missing SLACK_BOT_TOKEN');

const SLACK_CHANNEL = 'C0BFL3A1LPM';

// ── Pull the Frontieras account entry by name ────────────────────────────────

const { AD_ACCOUNTS } = await import(resolve(__dirname, '../lib/accounts.ts'));
const account = AD_ACCOUNTS.find(a => a.name === 'Frontieras');
if (!account) throw new Error('Frontieras not found in lib/accounts.ts');
console.log(`[account] Frontieras — id=${account.id} portalId=${account.portalId}`);

// ── Fetch actuals + targets the same way app/api/sheets/route.ts does ──────

const { fetchDailyPacingData, fetchForecastData, groupLookerDailyRows } = await import(resolve(__dirname, '../lib/looker.ts'));

function isoDate(d) { return d.toISOString().slice(0, 10); }
function fmtDateShort(d) { return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); }

const todayMidnight = new Date();
todayMidnight.setHours(0, 0, 0, 0);
const yesterday = new Date(todayMidnight);
yesterday.setDate(yesterday.getDate() - 1);

const DAILY_START = '2025-01-01'; // same fixed lookback as app/api/sheets/route.ts
const yesterdayIso = isoDate(yesterday);

console.log(`[range] to date: ${DAILY_START} through ${yesterdayIso} (as of ${fmtDateShort(yesterday)})`);

const [rawDailyRows, forecastRows] = await Promise.all([
  fetchDailyPacingData(account.portalId, DAILY_START, yesterdayIso),
  fetchForecastData(account.portalId, DAILY_START, yesterdayIso),
]);
const dailyRows = groupLookerDailyRows(rawDailyRows);
console.log(`[looker] actuals: ${dailyRows.length} daily rows · targets: ${forecastRows.length} forecast rows`);

if (dailyRows.length === 0 && forecastRows.length === 0) {
  console.warn('No actuals or forecast data returned from Looker. Exiting.');
  process.exit(0);
}

// ── Sum to-date actuals and targets ─────────────────────────────────────────
// (Summing each source independently over the identical date range gives the
// same totals as PacingTab's merge-by-date-then-sum — merging only aligns rows
// for per-day display, it doesn't change the arithmetic total.)

let actualSpend = 0, actualFunded = 0;
for (const r of dailyRows) {
  actualSpend  += r.actuals.spend;
  actualFunded += r.actuals.fundedDollars;
}

let targetSpend = 0, targetFunded = 0;
for (const r of forecastRows) {
  targetSpend  += r.snapshot.spend;
  targetFunded += r.snapshot.fundedDollars;
}

function pctDelta(actual, target) {
  if (target === 0) return 0;
  return ((actual - target) / target) * 100;
}

const actualRoas = actualSpend > 0 ? (actualFunded / actualSpend) * 100 : 0;
const targetRoas = targetSpend > 0 ? (targetFunded / targetSpend) * 100 : 0; // derived, not a separate Looker field
const roasPct     = pctDelta(actualRoas, targetRoas);
const funded$Pct  = pctDelta(actualFunded, targetFunded);
const spendPct    = pctDelta(actualSpend, targetSpend);

// ── Status: on-track vs behind, based on Funded $ variance ──────────────────

const BEHIND_THRESHOLD = -10;
const statusLine = funded$Pct <= BEHIND_THRESHOLD
  ? `Behind pace — Funded $ is ${Math.abs(funded$Pct).toFixed(1)}% below target.`
  : `On track — Funded $ is pacing to target.`;

// ── Formatting ───────────────────────────────────────────────────────────────

function fmtCompact$(n) {
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
  return `$${Math.round(n).toLocaleString('en-US')}`;
}

function fmtPct(n) { return `${n.toFixed(0)}%`; }
function fmtVariance(n) { return `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`; }

function metricLine(label, actual, target, variance) {
  return `${label.padEnd(13)}${actual.padStart(8)} vs ${target.padStart(9)} target   (${variance})`;
}

const metricLines = [
  metricLine('Funded ROAS', fmtPct(actualRoas), fmtPct(targetRoas), fmtVariance(roasPct)),
  metricLine('Funded $',    fmtCompact$(actualFunded), fmtCompact$(targetFunded), fmtVariance(funded$Pct)),
  metricLine('Spend',       fmtCompact$(actualSpend),  fmtCompact$(targetSpend),  fmtVariance(spendPct)),
].join('\n');

console.log('\n=== Frontieras Daily Update ===');
console.log(`As of:   ${fmtDateShort(yesterday)}`);
console.log(metricLines);
console.log(statusLine);
console.log('');

// ── Post to Slack ────────────────────────────────────────────────────────────

// Deep-links to Publisher Hub's Placement Performance tab with Frontieras pre-selected —
// same ?tab=/?account= scheme app/page.tsx reads (portalId preferred, matching how the
// app's own URL-sync effect writes ?account= for other tabs).
const placementPerformanceAccountParam = account.portalId ?? account.id;
const placementPerformanceUrl = `https://morpheus.dealmaker-labs.com/?tab=ad-network&account=${placementPerformanceAccountParam}`;

// Hardcoded for the Frontieras pilot — CIP has no generic issuer deep-link scheme yet.
const CIP_URL = 'https://app.dealmaker.tech/v2/deals/3117/analytics/campaign-intelligence/4204/overview';

console.log(`[url] account param variable: placementPerformanceAccountParam = "${placementPerformanceAccountParam}" (account.portalId=${JSON.stringify(account.portalId)}, account.id=${JSON.stringify(account.id)})`);
console.log(`[url] Placement Performance URL (final, pre-escape): ${placementPerformanceUrl}`);

// Slack's Block Kit mrkdwn format requires literal "&" in text (including inside a
// <url|label> link) to be escaped as "&amp;" — an unescaped "&" can cause Slack's
// renderer to truncate the link at that point, silently dropping everything after it
// (e.g. the &account= query param). See https://api.slack.com/reference/surfaces/formatting#escaping
function slackEscape(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const placementPerformanceUrlEscaped = slackEscape(placementPerformanceUrl);
const cipUrlEscaped = slackEscape(CIP_URL);
console.log(`[url] Placement Performance URL (Slack-escaped, what actually gets sent): ${placementPerformanceUrlEscaped}`);

const blocks = [
  {
    type: 'header',
    text: { type: 'plain_text', text: `Frontieras — Daily Update (as of ${fmtDateShort(yesterday)})`, emoji: true },
  },
  {
    type: 'context',
    elements: [{ type: 'mrkdwn', text: `_Campaign to date · as of ${fmtDateShort(yesterday)}_` }],
  },
  {
    type: 'section',
    text: { type: 'mrkdwn', text: '```' + metricLines + '```\n' + statusLine },
  },
  {
    type: 'context',
    elements: [
      { type: 'mrkdwn', text: `<${placementPerformanceUrlEscaped}|View Placement Performance>` },
      { type: 'mrkdwn', text: `<${cipUrlEscaped}|View in Campaign Intelligence Platform>` },
    ],
  },
];

console.log(`[slack] Posting to channel ${SLACK_CHANNEL}...`);

const slackRes = await fetch('https://slack.com/api/chat.postMessage', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${SLACK_BOT_TOKEN}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    channel: SLACK_CHANNEL,
    blocks,
    text: `Frontieras — Daily Update (as of ${fmtDateShort(yesterday)})`,
  }),
});

const slackJson = await slackRes.json();
console.log('[slack] Response:', JSON.stringify(slackJson, null, 2));

if (slackJson.ok) {
  console.log(`\nSuccess! Message posted to ${SLACK_CHANNEL} (ts=${slackJson.ts})`);
} else {
  console.error(`\nSlack API error: ${slackJson.error}`);
  process.exit(1);
}
