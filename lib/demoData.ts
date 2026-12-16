// Fixture data for DEMO_MODE (see lib/demo.ts) — one fake issuer, "Demo Issuer", used so the
// app can be deployed publicly as a portfolio demo without touching Looker, Google Sheets,
// HubSpot, Meta, or Anthropic, and without exposing any real DealMaker client data.
import type { AccountConfig, SheetRow, SheetMetrics, GeoRow, AgeRow, PartnershipRow } from './sheets';
import type { DisRow } from './dis';
import type { TrackerRow, StageLogRow, FirstRunRow, RevenueMonthRow, ReportData } from './newbiz';
import type { NewBizPerformanceRow, SponsoredPerformanceRow } from './looker';
import type { ContentAnalysisRow } from '@/app/api/content-analysis/route';

export const DEMO_PORTAL_ID = '9999';
export const DEMO_ISSUER_NAME = 'Demo Issuer';

export const DEMO_ACCOUNT: AccountConfig = {
  id: `portal_${DEMO_PORTAL_ID}`,
  name: DEMO_ISSUER_NAME,
  portalId: DEMO_PORTAL_ID,
  sheetId: '',
  partnershipsSheetId: '',
  assetTrackerSheetId: '',
  keyDates: { period1: '', period2: '', period3: '', endDate: '' },
};

function emptyMetrics(): SheetMetrics {
  return { spend: 0, traffic: 0, starts: 0, tofu: 0, tofuDollars: 0, funded: 0, fundedDollars: 0, pixelFundedDollars: 0, pixelFunded: 0 };
}

function sumMetrics(parts: SheetMetrics[]): SheetMetrics {
  return parts.reduce((a, b) => ({
    spend: a.spend + b.spend,
    traffic: a.traffic + b.traffic,
    starts: a.starts + b.starts,
    tofu: a.tofu + b.tofu,
    tofuDollars: a.tofuDollars + b.tofuDollars,
    funded: a.funded + b.funded,
    fundedDollars: a.fundedDollars + b.fundedDollars,
    pixelFundedDollars: a.pixelFundedDollars + b.pixelFundedDollars,
    pixelFunded: a.pixelFunded + b.pixelFunded,
  }), emptyMetrics());
}

// ── Paid media sheet mock — full year of daily + forecast rows ───────────────
// Real platform channel names with realistic spend/ROAS profiles.
// Each demo issuer gets a unique spend scale so Overview cards look varied.

interface ChannelConfig { name: string; baseSpend: number; roasBps: number; trafficRatio: number }

const CHANNEL_CONFIGS: ChannelConfig[] = [
  { name: 'Meta — Prospecting',  baseSpend: 2800, roasBps: 320,  trafficRatio: 1.2 },
  { name: 'Meta — Retargeting',  baseSpend:  900, roasBps: 480,  trafficRatio: 0.7 },
  { name: 'Google Search',        baseSpend:  700, roasBps: 410,  trafficRatio: 0.5 },
  { name: 'Google Display',       baseSpend:  400, roasBps: 190,  trafficRatio: 1.8 },
  { name: 'Taboola',              baseSpend:  350, roasBps: 260,  trafficRatio: 2.1 },
  { name: 'AppLovin',             baseSpend:  280, roasBps: 300,  trafficRatio: 1.4 },
  { name: 'OLV / CTV',           baseSpend:  220, roasBps: 155,  trafficRatio: 3.2 },
  { name: 'Email',                baseSpend:  180, roasBps: 440,  trafficRatio: 2.8 },
  { name: 'Affiliate',            baseSpend:  140, roasBps: 370,  trafficRatio: 0.6 },
  { name: 'X (Twitter)',          baseSpend:   80, roasBps: 120,  trafficRatio: 1.6 },
];

// Monthly growth multiplier: starts low, dips mid-summer, recovers into year-end key period
const MONTHLY_GROWTH = [0.70, 0.74, 0.82, 0.86, 0.90, 0.88, 0.84, 0.92, 0.95, 0.97, 0.88, 1.10];

// Per-issuer ROAS modifier — applied on top of base roasBps so each issuer has a distinct
// performance signature: some crushin it, some struggling, one mid
// Index matches DEMO_ISSUERS order: 0=Demo, 1=Meridian, 2=Helio, 3=Opal, 4=Vantage,
//   5=Forge, 6=Terrain, 7=Luminary, 8=Bravo, 9=Apex, 10=Nexus, 11=Harbor, 12=Kinetic,
//   13=Redwood, 14=Solara
const ISSUER_ROAS_MULT: Record<string, number> = {
  '9999': 1.00,  // Demo Issuer       — benchmark ~300% blended
  '1001': 1.55,  // Meridian Capital  — strong ~465%
  '1002': 0.45,  // Helio Energy      — struggling ~135%, Red
  '1003': 1.75,  // Opal Realty Fund  — top performer ~525%
  '1004': 0.32,  // Vantage Health    — deep Red ~96%
  '1005': 1.62,  // Forge Robotics    — strong ~486%
  '1006': 0.28,  // Terrain Foods     — worst ~84%, deep Red
  '1007': 0.72,  // Luminary Credit   — below benchmark ~216%, Yellow
  '1008': 0.58,  // Bravo Logistics   — below ~174%, Yellow/Red
  '1009': 1.18,  // Apex Farmland     — above benchmark ~354%
  '1010': 1.95,  // Nexus AI          — best in portfolio ~585%
  '1011': 0.40,  // Harbor Insurance  — struggling ~120%, Red
  '1012': 0.65,  // Kinetic Beverages — yellow ~195%
  '1013': 1.08,  // Redwood Lending   — solid ~324%
  '1014': 0.38,  // Solara Therapeutics — Red ~114%
};

// Per-issuer target pacing multiplier — ratio of target to actual spend
// > 1.0 means behind target (underspending vs plan), < 1.0 means overpacing
// Combined with ROAS mult gives 4 quadrants: on-pace/over, on-pace/under, behind/over, behind/under
const ISSUER_TARGET_MULT: Record<string, number> = {
  '9999': 1.06,  // Demo Issuer       — slightly behind spend (-6%)
  '1001': 0.88,  // Meridian Capital  — ahead of target (+12%), great ROAS too
  '1002': 1.31,  // Helio Energy      — well behind (-31%), bad ROAS — worst combo
  '1003': 0.94,  // Opal Realty Fund  — overpacing (+6%), fine with strong ROAS
  '1004': 1.42,  // Vantage Health    — badly behind (-42%) AND low ROAS — crisis
  '1005': 0.97,  // Forge Robotics    — essentially on target (-3%)
  '1006': 1.48,  // Terrain Foods     — severely behind (-48%), worst ROAS — red alert
  '1007': 1.14,  // Luminary Credit   — behind (-14%), yellow zone
  '1008': 0.91,  // Bravo Logistics   — slightly ahead (+9%) despite weak ROAS
  '1009': 1.03,  // Apex Farmland     — on target (-3%)
  '1010': 0.85,  // Nexus AI          — well ahead (+15%), best ROAS — green all day
  '1011': 1.28,  // Harbor Insurance  — behind (-28%), weak ROAS
  '1012': 0.96,  // Kinetic Beverages — on target, weak ROAS is the issue
  '1013': 0.89,  // Redwood Lending   — ahead (+11%), solid ROAS
  '1014': 1.19,  // Solara Therapeutics — behind (-19%), low ROAS
};

function buildDayChannels(date: Date, scaleMult = 1.0, roasMult = 1.0): Record<string, SheetMetrics> {
  const mo = date.getMonth();
  const mult = (MONTHLY_GROWTH[mo] ?? 1.0) * scaleMult;
  const dow = date.getDay();
  const dowMult = [0.60, 1.00, 1.05, 1.08, 1.03, 0.75, 0.55][dow] ?? 1.0;
  // Deterministic noise with wider range so daily values aren't all the same shape
  const dayKey = date.getTime() / 86400000;
  const noise = 0.82 + (Math.sin(dayKey * 2.3) * 0.11) + (Math.cos(dayKey * 0.7) * 0.07);
  const channels: Record<string, SheetMetrics> = {};
  for (const ch of CHANNEL_CONFIGS) {
    // Per-channel ROAS also varies by a channel-specific phase shift so channels diverge from each other
    const chRoasNoise = 0.85 + (Math.sin(dayKey * 1.9 + ch.roasBps * 0.01) * 0.15);
    const spend = ch.baseSpend * mult * dowMult * noise;
    const fundedDollars = spend * (ch.roasBps / 100) * roasMult * chRoasNoise;
    const traffic = Math.round(spend * ch.trafficRatio * 10);
    const starts = Math.round(traffic * 0.08);
    const tofu = Math.round(starts * 0.5);
    const funded = Math.max(0, Math.round(fundedDollars / 4000));
    channels[ch.name] = {
      spend,
      traffic,
      starts,
      tofu,
      tofuDollars: fundedDollars * 0.4,
      funded,
      fundedDollars,
      pixelFundedDollars: fundedDollars * 0.28,
      pixelFunded: Math.round(funded * 0.28),
    };
  }
  return channels;
}

function buildSheetsDataForIssuer(scaleMult: number, portalId: string) {
  const roasMult  = ISSUER_ROAS_MULT[portalId]   ?? 1.0;
  const tgtMult   = ISSUER_TARGET_MULT[portalId]  ?? 1.08;

  const daily: SheetRow[] = [];
  const forecast: SheetRow[] = [];
  const start = new Date(2024, 0, 1); // 2-year historical lookback
  const today = new Date(2026, 11, 16);
  const end   = new Date(2026, 11, 31);

  for (let d = new Date(start); d <= today; d.setDate(d.getDate() + 1)) {
    const ch   = buildDayChannels(new Date(d), scaleMult, roasMult);
    const snap = buildDayChannels(new Date(d), scaleMult * tgtMult, roasMult);
    const actuals = sumMetrics(Object.values(ch));
    const snapSum = sumMetrics(Object.values(snap));
    const mm = d.getMonth() + 1; const dd2 = d.getDate(); const yy = String(d.getFullYear()).slice(2);
    daily.push({ date: `${mm}/${dd2}/${yy}`, actuals, forecast: snapSum, snapshot: snapSum, channels: ch });
  }

  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const isPast = d <= today;
    const ch   = buildDayChannels(new Date(d), scaleMult, roasMult);
    const snap = buildDayChannels(new Date(d), scaleMult * tgtMult, roasMult);
    const snapSum = sumMetrics(Object.values(snap));
    const mm = d.getMonth() + 1; const dd2 = d.getDate(); const yy = String(d.getFullYear()).slice(2);
    forecast.push({
      date: `${mm}/${dd2}/${yy}`,
      actuals: isPast ? sumMetrics(Object.values(ch)) : emptyMetrics(),
      forecast: snapSum,
      snapshot: snapSum,
      channels: isPast ? ch : {},
    });
  }
  return { daily, forecast, geo: [] as GeoRow[], age: [] as AgeRow[] };
}

// 15 demo issuers — unique ROAS and target pacing profiles for a realistic portfolio view
export const DEMO_ISSUERS: { id: string; name: string; portalId: string; scaleMult: number }[] = [
  { id: 'portal_9999', name: 'Demo Issuer',          portalId: '9999',  scaleMult: 1.00 },
  { id: 'portal_1001', name: 'Meridian Capital',      portalId: '1001',  scaleMult: 1.42 },
  { id: 'portal_1002', name: 'Helio Energy',          portalId: '1002',  scaleMult: 0.68 },
  { id: 'portal_1003', name: 'Opal Realty Fund',      portalId: '1003',  scaleMult: 1.85 },
  { id: 'portal_1004', name: 'Vantage Health',        portalId: '1004',  scaleMult: 0.52 },
  { id: 'portal_1005', name: 'Forge Robotics',        portalId: '1005',  scaleMult: 2.10 },
  { id: 'portal_1006', name: 'Terrain Foods',         portalId: '1006',  scaleMult: 0.39 },
  { id: 'portal_1007', name: 'Luminary Credit',       portalId: '1007',  scaleMult: 1.23 },
  { id: 'portal_1008', name: 'Bravo Logistics',       portalId: '1008',  scaleMult: 0.77 },
  { id: 'portal_1009', name: 'Apex Farmland REIT',    portalId: '1009',  scaleMult: 1.61 },
  { id: 'portal_1010', name: 'Nexus AI',              portalId: '1010',  scaleMult: 2.48 },
  { id: 'portal_1011', name: 'Harbor Insurance',      portalId: '1011',  scaleMult: 0.44 },
  { id: 'portal_1012', name: 'Kinetic Beverages',     portalId: '1012',  scaleMult: 0.91 },
  { id: 'portal_1013', name: 'Redwood Lending',       portalId: '1013',  scaleMult: 1.34 },
  { id: 'portal_1014', name: 'Solara Therapeutics',   portalId: '1014',  scaleMult: 0.63 },
];

// Build sheets data once per issuer at module load — cached in memory on the server
const DEMO_SHEETS_BY_PORTAL: Record<string, ReturnType<typeof buildSheetsDataForIssuer>> = {};
for (const issuer of DEMO_ISSUERS) {
  DEMO_SHEETS_BY_PORTAL[issuer.portalId] = buildSheetsDataForIssuer(issuer.scaleMult, issuer.portalId);
}

export function getDemoSheetsData(accountId?: string) {
  const issuer = DEMO_ISSUERS.find(i => i.id === accountId || i.portalId === accountId);
  const portalId = issuer?.portalId ?? '9999';
  return DEMO_SHEETS_BY_PORTAL[portalId] ?? DEMO_SHEETS_BY_PORTAL['9999'];
}

// Keep a default export for backwards compat with any direct import
export const DEMO_SHEETS_DATA = DEMO_SHEETS_BY_PORTAL['9999'];

// ── Ad network sends (Partnerships / Send Log) ────────────────────────────────
interface AdNetworkSendSpec {
  publisher: string;
  date: string;
  category: string;
  spend: number;
  traffic: number;
  funded: number;
  fundedDollars: number;
  roas: number;
}

// Send log: realistic variance from 83% (dog) to 847% (star)
const AD_NETWORK_SENDS: AdNetworkSendSpec[] = [
  { publisher: 'Morning Signal',       date: '12/1/26',  category: 'Prospecting', spend: 28400, traffic: 12400, funded: 48,  fundedDollars: 192000, roas: 676 },
  { publisher: 'The Upshot',        date: '12/1/26',  category: 'Prospecting', spend: 14200, traffic: 8200,  funded: 32,  fundedDollars: 120274, roas: 847 },
  { publisher: 'Daily Brief',  date: '12/2/26',  category: 'Prospecting', spend: 18600, traffic: 9800,  funded: 22,  fundedDollars:  87420, roas: 470 },
  { publisher: 'Capital Weekly',          date: '12/2/26',  category: 'Remnant',     spend: 8400,  traffic: 4200,  funded: 15,  fundedDollars:  59808, roas: 712 },
  { publisher: 'Trading Tips',       date: '12/3/26',  category: 'Committed',   spend: 22000, traffic: 11000, funded:  5,  fundedDollars:  18260, roas:  83 },
  { publisher: 'Ticker Intel',      date: '12/4/26',  category: 'Remnant',     spend: 6800,  traffic: 3400,  funded: 10,  fundedDollars:  39100, roas: 575 },
  { publisher: 'Metro Investor',     date: '12/4/26',  category: 'Committed',   spend: 4200,  traffic: 2100,  funded:  2,  fundedDollars:   7140, roas: 170 },
  { publisher: 'Market Pulse',         date: '12/5/26',  category: 'Prospecting', spend: 16400, traffic: 8200,  funded: 36,  fundedDollars: 131200, roas: 800 },
  { publisher: 'The Daily Edge',   date: '12/6/26',  category: 'Committed',   spend: 12800, traffic: 6400,  funded: 14,  fundedDollars:  43520, roas: 340 },
  { publisher: 'Rotary Digital',     date: '12/7/26',  category: 'Remnant',     spend: 9600,  traffic: 4800,  funded:  7,  fundedDollars:  26400, roas: 275 },
  { publisher: 'Wealth Daily',       date: '12/5/26',  category: 'Prospecting', spend: 11200, traffic: 5600,  funded: 20,  fundedDollars:  75264, roas: 672 },
  { publisher: 'Capital Digest',     date: '12/6/26',  category: 'Remnant',     spend: 7400,  traffic: 3700,  funded: 12,  fundedDollars:  44622, roas: 603 },
  { publisher: 'Finance Weekly',     date: '12/7/26',  category: 'Prospecting', spend: 19800, traffic: 9900,  funded: 44,  fundedDollars: 158400, roas: 800 },
  { publisher: 'The Pitch Deck',     date: '12/3/26',  category: 'Committed',   spend: 13600, traffic: 6800,  funded:  3,  fundedDollars:  11288, roas:  83 },
  { publisher: 'Investor\'s Corner', date: '12/4/26',  category: 'Prospecting', spend: 21000, traffic: 10500, funded: 32,  fundedDollars: 131040, roas: 624 },
];

function buildPartnershipRow(s: AdNetworkSendSpec): PartnershipRow {
  const starts = Math.round(s.traffic * 0.25);
  const tofuCount = Math.round(starts * 0.5);
  const tofuAmount = Math.round(s.fundedDollars * 0.5);
  return {
    publisher: s.publisher,
    date: s.date,
    placement: 'Dedicated Send',
    sendCategory: s.category,
    previewUrl: '',
    headline: `${s.publisher} — ${s.category} placement`,
    roas: s.roas,
    spend: s.spend,
    traffic: s.traffic,
    starts,
    tofuCount,
    tofuAmount,
    funded: s.funded,
    fundedDollars: s.fundedDollars,
    costPerFunded: s.funded > 0 ? s.spend / s.funded : 0,
    tofuToFundedPct: tofuCount > 0 ? (s.funded / tofuCount) * 100 : 0,
    fundedDollarPct: tofuAmount > 0 ? (s.fundedDollars / tofuAmount) * 100 : 0,
    tofuRoas: s.spend > 0 ? (tofuAmount / s.spend) * 100 : 0,
  };
}

export const DEMO_PARTNERSHIP_ROWS: PartnershipRow[] = AD_NETWORK_SENDS.map(buildPartnershipRow);

// ── Newsletter Library — 15 publishers, full lookback to Jan 2026 ─────────────
interface NewsletterLibrarySpec {
  publisher: string;
  sends: number;
  spend: number;
  fundedDollars: number;
}

// ROAS by publisher (blended across sends): stars, solids, mediocres, and dogs
// Morning Signal 676%, Flyover 847%, Market Pulse 800%, Finance Weekly 791%,
// Investor's Corner 638%, Trading Tips 103%, Daily Brief 471%,
// Wealth Daily 672%, Capital Digest 603%, Daily Upside 229%,
// Capital Weekly 713%, Pitch Deck 83%, Ticker Intel 517%,
// Rotary Digital 275%, Metro Investor 170%
const NEWSLETTER_LIBRARY: NewsletterLibrarySpec[] = [
  // 2-year lookback: high-volume publishers have 80+ sends, newer ones have fewer
  { publisher: 'Morning Signal',       sends: 84, spend: 497200, fundedDollars: 3360872 },  // 676%
  { publisher: 'The Upshot',        sends: 68, spend: 316800, fundedDollars: 2683296 },  // 847%
  { publisher: 'Market Pulse',         sends: 62, spend: 294400, fundedDollars: 2355200 },  // 800%
  { publisher: 'Finance Weekly',     sends: 56, spend: 268800, fundedDollars: 2124128 },  // 790%
  { publisher: 'Investor\'s Corner', sends: 48, spend: 211200, fundedDollars: 1347456 },  // 638%
  { publisher: 'Trading Tips',       sends: 42, spend: 182400, fundedDollars:  187872 },  // 103% — dog
  { publisher: 'Daily Brief',  sends: 38, spend: 160000, fundedDollars:  753600 },  // 471%
  { publisher: 'Wealth Daily',       sends: 34, spend: 136800, fundedDollars:  919296 },  // 672%
  { publisher: 'Capital Digest',     sends: 30, spend: 120000, fundedDollars:  723600 },  // 603%
  { publisher: 'The Daily Edge',   sends: 26, spend: 104000, fundedDollars:  238160 },  // 229% — mediocre
  { publisher: 'Capital Weekly',          sends: 22, spend:  88000, fundedDollars:  627440 },  // 713%
  { publisher: 'The Pitch Deck',     sends: 18, spend:  74400, fundedDollars:   61752 },  // 83%  — dog
  { publisher: 'Ticker Intel',      sends: 14, spend:  56000, fundedDollars:  289520 },  // 517%
  { publisher: 'Rotary Digital',     sends: 10, spend:  38400, fundedDollars:  105600 },  // 275% — mediocre
  { publisher: 'BizDaily',           sends:  6, spend:  22800, fundedDollars:   52440 },  // 230% — new, underperforming
  { publisher: 'Metro Investor',     sends:  4, spend:  16000, fundedDollars:   27200 },  // 170% — dog
];

// Lookback starts Jan 2026
const DIS_BASE_DATE = new Date(2024, 0, 8); // Jan 8, 2024
const DIS_END_DATE  = new Date(2026, 11, 5); // Dec 5, 2026 — last send lands here
const DIS_TOTAL_DAYS = Math.round((DIS_END_DATE.getTime() - DIS_BASE_DATE.getTime()) / 86400000);

// Per-send ROAS variance multipliers: full spectrum from dog (0.12) to star (1.4).
// These cycle through each publisher's sends so every library shows a realistic mix.
// Math: sendFunded = perSendSpend * blendedRoas/100 * roasMult, so the per-send ROAS =
//   blendedRoas * roasMult. For a publisher at 676% blended, roasMult 0.12 → 81% ROAS.
const ROAS_MULT_CYCLE = [
  1.20, 0.55, 1.35, 0.88, 0.22, 1.10, 0.75, 1.28, 0.42, 1.05,
  0.68, 1.18, 0.33, 0.95, 1.40, 0.60, 1.08, 0.80, 0.18, 1.25,
  0.50, 1.15, 0.72, 1.00, 0.38, 1.30, 0.85, 0.12, 1.22, 0.65,
  0.92, 1.38, 0.48, 0.78, 1.12, 0.30, 1.05, 0.58, 1.20, 0.90,
  0.25, 1.32, 0.70, 1.00, 0.45, 0.82, 1.18, 0.35,
];

// Send category rotation — mirrors real Morpheus categories
const SEND_CATEGORIES = ['Launch', 'Ongoing', 'Closing', 'Key Period', 'Reactivation', 'Ongoing', 'Ongoing', 'Closing'];
// Placement rotation — realistic mix weighted toward Dedicated Send
const PLACEMENTS = ['Dedicated Send', 'Dedicated Send', 'Sponsored Section', 'Newsletter Insert', 'Dedicated Send', 'Newsletter Insert', 'Sponsored Section', 'Dedicated Send'];
// Campaign stage rotation — realistic arc across a 2-year run
const CAMPAIGN_STAGES = ['Evergreen', 'Evergreen', 'Key Period', 'Closing', 'Evergreen', 'Key Period', 'Evergreen', 'Closing', 'Reactivation', 'Evergreen'];

function buildDisRows(spec: NewsletterLibrarySpec): DisRow[] {
  const perSendSpend = spec.spend / spec.sends;
  const blendedRoas = spec.fundedDollars / spec.spend; // ratio e.g. 6.76 for 676%
  // Space sends evenly across the full 2-year window ending Dec 2026
  const spacingDays = Math.max(4, Math.floor(DIS_TOTAL_DAYS / spec.sends));
  const rows: DisRow[] = [];
  for (let i = 0; i < spec.sends; i++) {
    const d = new Date(DIS_BASE_DATE);
    // Offset each send; add a small day jitter so sends land on varied weekdays
    d.setDate(d.getDate() + i * spacingDays + (i % 5 === 0 ? 1 : i % 7 === 0 ? 2 : 0));
    const isoDate = d.toISOString().slice(0, 10);
    const date = `${d.getMonth() + 1}/${d.getDate()}/${String(d.getFullYear()).slice(2)}`;
    // Spend jitter ±20%
    const spendJitter = 0.80 + (Math.abs(Math.sin(i * 2.1 + spec.publisher.length * 0.4)) * 0.40);
    const sendSpend = perSendSpend * spendJitter;
    // Per-send ROAS varies widely — full spectrum
    const roasMult = ROAS_MULT_CYCLE[(i + spec.publisher.length) % ROAS_MULT_CYCLE.length];
    const sendFundedDollars = sendSpend * blendedRoas * roasMult;
    const traffic = Math.round(sendSpend / 2.8);
    const starts = Math.round(traffic * 0.22);
    const tofuCount = Math.round(starts * 0.5);
    const tofuDollars = Math.round(sendFundedDollars * 0.4);
    const funded = Math.max(roasMult < 0.25 ? 0 : 1, Math.round(sendFundedDollars / 4000));
    // Category: first 2 sends are Launch, then rotate through real categories
    const sendCategory = i < 2 ? 'Launch' : SEND_CATEGORIES[(i + spec.publisher.length) % SEND_CATEGORIES.length];
    const placement = PLACEMENTS[(i + Math.floor(spec.publisher.length / 3)) % PLACEMENTS.length];
    const campaignStage = i < 2 ? 'Launch' : CAMPAIGN_STAGES[(i + spec.publisher.length) % CAMPAIGN_STAGES.length];
    rows.push({
      client: DEMO_ISSUER_NAME,
      date,
      isoDate,
      portalId: DEMO_PORTAL_ID,
      publisher: spec.publisher,
      placement,
      sendCategory,
      pdfUrl: undefined,
      spend: sendSpend,
      traffic,
      starts,
      tofuCount,
      tofuDollars,
      funded,
      fundedDollars: sendFundedDollars,
      cpFunded: funded > 0 ? sendSpend / funded : 0,
      tofuRoas: sendSpend > 0 ? (tofuDollars / sendSpend) * 100 : 0,
      fundedRoas: sendSpend > 0 ? (sendFundedDollars / sendSpend) * 100 : 0,
      dayOfWeek: d.toLocaleDateString('en-US', { weekday: 'long' }),
      month: d.toLocaleDateString('en-US', { month: 'long' }),
      year: String(d.getFullYear()),
      campaignStage,
      costPerFunded: funded > 0 ? sendSpend / funded : 0,
      tofuToFundedPct: tofuCount > 0 ? (funded / tofuCount) * 100 : 0,
      fundedDollarPct: tofuDollars > 0 ? (sendFundedDollars / tofuDollars) * 100 : 0,
    });
  }
  return rows;
}

export const DEMO_DIS_ROWS: DisRow[] = NEWSLETTER_LIBRARY.flatMap(buildDisRows);
export const DEMO_DIS_PUBLISHERS: string[] = NEWSLETTER_LIBRARY.map(p => p.publisher).sort();
export const DEMO_DIS_CLIENTS: string[] = [DEMO_ISSUER_NAME];

// ── Content Repository — 15 articles with real storylines ────────────────────
interface ContentAnalysisSpec {
  publisher: string;
  date: string;
  roas: number;
  headline: string;
  angle: string;
  proofPoints: string;
  ctaFraming: string;
  tone: string;
  placementText: string;
}

// ROAS intentionally spans the full spectrum: dogs (42–180%), mediocre (200–420%),
// solid (450–650%), good (650–750%), excellent (750–900%) — realistic portfolio spread.
const CONTENT_ANALYSIS_SPECS: ContentAnalysisSpec[] = [
  {
    publisher: 'Morning Signal',
    date: '2026-12-01',
    roas: 583,
    headline: `Why ${DEMO_ISSUER_NAME} investors are moving fast on this round`,
    angle: 'Momentum / social proof',
    proofPoints: 'Oversubscribed prior round; repeat investor rate above network average',
    ctaFraming: 'Reserve your allocation before the round closes',
    tone: 'Conversational, confident',
    placementText: `${DEMO_ISSUER_NAME} just closed its fastest funding round yet — and repeat investors led the charge. The company hit its minimum raise target in under 72 hours, with more than 60% of capital coming from investors who had already backed a previous round. That kind of re-up rate is rare in Reg A+ offerings. It signals something most deals can't manufacture: genuine product conviction from people who've seen the inside. The founding team isn't celebrating yet. They've got expansion plans tied to this raise, and the round is still open. If you've been watching from the sidelines, the window is narrowing.`,
  },
  {
    publisher: 'The Upshot',
    date: '2026-12-01',
    roas: 847,
    headline: `The fintech round ${DEMO_ISSUER_NAME} insiders are backing again`,
    angle: 'Insider conviction',
    proofPoints: 'Founding team re-invested personal capital; advisory board includes two former bank execs',
    ctaFraming: 'See the deal terms before allocation closes',
    tone: 'Direct, credibility-forward',
    placementText: `Here's something worth paying attention to: the founders of ${DEMO_ISSUER_NAME} are putting their own money back in. Not a token amount — a material re-investment alongside the public round. Two members of the advisory board, both former regional bank executives, did the same. When people who know a company best are willing to write another check, that's information the market hasn't priced in yet. The raise is Reg A+, so minimum investment is accessible. The question isn't whether this team has conviction in what they're building. It's whether you want to be in before the allocation fills.`,
  },
  {
    publisher: 'Market Pulse',
    date: '2026-12-05',
    roas: 312,
    headline: `${DEMO_ISSUER_NAME}: the Reg A+ raise with real revenue behind it`,
    angle: 'Fundamentals-first',
    proofPoints: 'Three consecutive quarters of revenue growth; clear path to profitability',
    ctaFraming: 'Review the financials and invest online in minutes',
    tone: 'Analytical, data-led',
    placementText: `Most early-stage Reg A+ issuers come to market on a story. ${DEMO_ISSUER_NAME} comes with a track record. The company has posted three consecutive quarters of revenue growth, with net retention above 110% — meaning existing customers are spending more over time, not less. Gross margins have expanded from 42% to 58% over the same period, which suggests the business model is tightening as it scales. The raise is priced at a valuation that reflects current metrics, not future projections. For investors who want to see the numbers before committing, the full offering circular is available online. This is what a fundable business looks like before it goes institutional.`,
  },
  {
    publisher: 'Trading Tips',
    date: '2026-12-03',
    roas: 142,
    headline: `Why ${DEMO_ISSUER_NAME} could be the next breakout fintech`,
    angle: 'Growth narrative',
    proofPoints: 'User base doubled year over year; expanding into two new verticals',
    ctaFraming: 'Get in early — minimums start low',
    tone: 'Upbeat, opportunity-focused',
    placementText: `${DEMO_ISSUER_NAME} doubled its active user base in the past 12 months. That's not a projection — it's in the filings. The company is now expanding into two adjacent verticals that weren't part of the original business plan: embedded lending for small businesses and a white-label investment product for community banks. Both markets are underpenetrated, and both have clear distribution paths the company has already begun developing. The Reg A+ round is priced at a point where you're buying into the expansion before those verticals contribute meaningfully to revenue. Minimum investment is $500. The round closes when it fills.`,
  },
  {
    publisher: 'Daily Brief',
    date: '2026-12-02',
    roas: 471,
    headline: `${DEMO_ISSUER_NAME} opens its Reg A+ round to everyday investors`,
    angle: 'Access / democratization',
    proofPoints: 'Previously venture-backed only; now open to the public for the first time',
    ctaFraming: 'Join the round alongside institutional investors',
    tone: 'Informative, accessible',
    placementText: `For the first time, everyday investors can join ${DEMO_ISSUER_NAME}'s cap table alongside the institutional backers who got in early. The company spent three years as a venture-backed startup, raising from name-brand funds before deciding to open a Reg A+ round to the broader public. The decision was deliberate: the founding team believes their customer base should have the chance to own a piece of what they helped build. The round is fully compliant with SEC Regulation A+, meaning any US investor can participate — no accreditation required. Investment minimums start at $250. Full financials, risk disclosures, and offering terms are available in the SEC-qualified offering circular.`,
  },
  {
    publisher: 'Finance Weekly',
    date: '2026-12-07',
    roas: 791,
    headline: `Inside ${DEMO_ISSUER_NAME}'s customer retention playbook — and why it matters for investors`,
    angle: 'Product stickiness / retention',
    proofPoints: 'NPS above 70; churn rate below 4% annually; average customer tenure 2.4 years',
    ctaFraming: 'See the full offering terms before this round closes',
    tone: 'Analytical, investor-first',
    placementText: `The best predictor of a fintech's long-term value isn't its growth rate — it's how long customers stick around. ${DEMO_ISSUER_NAME} has built something that people don't leave. Annual churn sits below 4%, against an industry average of 18–22% for comparable platforms. Net Promoter Score is above 70, which puts them in the same range as companies like Costco and Apple — brands people recommend without being asked. Average customer tenure is 2.4 years and climbing. This kind of stickiness compounds: the longer users stay, the more products they adopt, and the higher lifetime value climbs. The Reg A+ round is currently open. If retention is your signal, the data is there.`,
  },
  {
    publisher: 'Investor\'s Corner',
    date: '2026-12-04',
    roas: 638,
    headline: `What ${DEMO_ISSUER_NAME}'s Series B investors saw — and what you can still get in on`,
    angle: 'VC validation / FOMO',
    proofPoints: 'Series B led by top-tier fund; Reg A+ priced below Series B valuation',
    ctaFraming: 'Invest at a price below the last institutional round',
    tone: 'Exclusive, insider tone',
    placementText: `${DEMO_ISSUER_NAME} closed a $14M Series B eighteen months ago, led by a fund that has backed three successful IPOs in the past five years. That round valued the company at a figure higher than what the current Reg A+ offering implies. The public round is priced conservatively — intentionally, according to the founders, who wanted to give their early customers a chance to participate at a fair entry point before the company's next major inflection. This is not a common structure. Most companies price public raises at a premium to institutional rounds. ${DEMO_ISSUER_NAME} didn't. The allocation is limited. The VC backers who led the last round are not selling.`,
  },
  {
    publisher: 'Wealth Daily',
    date: '2026-12-05',
    roas: 54,
    headline: `${DEMO_ISSUER_NAME} is building the infrastructure layer, not the app`,
    angle: 'B2B platform / defensibility',
    proofPoints: 'API-first architecture; 12 enterprise clients; $1.2M in ARR from platform fees alone',
    ctaFraming: 'Review the business model — then invest in minutes',
    tone: 'Strategic, sophisticated',
    placementText: `The most durable fintech businesses aren't the apps consumers use — they're the infrastructure those apps run on. ${DEMO_ISSUER_NAME} understood this early. The company built its product as an API-first platform that financial institutions, credit unions, and registered investment advisors use to deliver services to their own customers. That means ${DEMO_ISSUER_NAME} earns platform fees whether or not any single end-consumer ever logs in. They currently have 12 enterprise clients generating $1.2M in annual recurring revenue from platform fees alone — before any transaction volume. The Reg A+ round funds the sales team and infrastructure to sign the next 30. The business model is in the filing.`,
  },
  {
    publisher: 'The Daily Edge',
    date: '2026-12-06',
    roas: 229,
    headline: `The timing thesis behind ${DEMO_ISSUER_NAME}'s raise`,
    angle: 'Macro tailwind / timing',
    proofPoints: 'Rates beginning to ease; SMB lending gap widening; regulatory clarity improving',
    ctaFraming: 'Get in before the macro tailwind starts showing in the numbers',
    tone: 'Macro-aware, thoughtful',
    placementText: `The case for ${DEMO_ISSUER_NAME} is partly about the company and partly about the moment. Interest rates are beginning to ease after two years of pressure on small business lending. The gap between what SMBs need and what traditional banks will provide has never been wider — and community development financial institutions, one of ${DEMO_ISSUER_NAME}'s key distribution partners, are actively looking for technology to close it. Regulatory clarity around embedded finance has improved significantly in the last six months. The company has been building for this environment for three years. The Reg A+ round is a bet that the tailwinds now align with the product. The timing thesis is spelled out in the offering circular.`,
  },
  {
    publisher: 'Capital Weekly',
    date: '2026-12-02',
    roas: 713,
    headline: `${DEMO_ISSUER_NAME}: what the Reg A+ structure means for investor protections`,
    angle: 'Regulatory / education',
    proofPoints: 'SEC-qualified offering; audited financials; annual reporting required',
    ctaFraming: 'Read the full SEC-qualified offering circular',
    tone: 'Educational, trust-building',
    placementText: `Regulation A+ was designed to give everyday investors access to private company deals with meaningful federal oversight. For ${DEMO_ISSUER_NAME}'s current offering, that means the following: the offering circular has been qualified by the SEC, independent auditors have reviewed two years of financial statements, and the company is required to file annual and semi-annual reports for as long as the raise is active. Investors aren't going in blind. The disclosures include risk factors, executive compensation, cap table structure, and use of proceeds — all of it public record. If you're evaluating this deal, the financial statements are your starting point. We'll walk you through what matters and what to look past.`,
  },
  {
    publisher: 'The Pitch Deck',
    date: '2026-12-03',
    roas: 388,
    headline: `We read ${DEMO_ISSUER_NAME}'s entire offering circular so you don't have to`,
    angle: 'Due diligence / editorial trust',
    proofPoints: 'Audited 3-year financials; founder background checks clear; cap table is clean',
    ctaFraming: 'See the deal terms we think are worth your attention',
    tone: 'Editorial, analytical',
    placementText: `We spent two hours with ${DEMO_ISSUER_NAME}'s offering circular, and here's what stood out. First, the financials are audited — not reviewed, audited — by a registered public accounting firm. That's a higher bar than most Reg A+ issuers clear, and it matters. Second, the cap table is clean: two institutional investors, a small group of angels, and no preference stack that would put equity investors behind a wall of liquidation preferences. Third, the use of proceeds is specific: 40% product and engineering, 35% sales and distribution, 15% working capital, 10% reserve. This is not a deck. This is a business with a plan. We flagged two risk factors you should read carefully. Here's our full breakdown.`,
  },
  {
    publisher: 'Ticker Intel',
    date: '2026-12-04',
    roas: 517,
    headline: `${DEMO_ISSUER_NAME}'s most underappreciated asset isn't in the financials`,
    angle: 'Intangibles / network effects',
    proofPoints: 'Proprietary data moat; 4.2M data points collected; model improves with scale',
    ctaFraming: 'Invest in the data advantage before it’s priced in',
    tone: 'Contrarian, analytical',
    placementText: `The number that doesn't appear in ${DEMO_ISSUER_NAME}'s income statement is the one investors should pay closest attention to: 4.2 million proprietary data points collected across two years of platform activity. That dataset trains the company's risk and recommendation models, which improve as more users join. This is a classic network effect that most early-stage Reg A+ companies don't have — because they haven't been operating long enough to accumulate meaningful data. ${DEMO_ISSUER_NAME} has. Every new enterprise client and every new end-user makes the model marginally better. The moat compounds. The current valuation doesn't reflect it yet, because the downstream value of proprietary data is notoriously hard to model. That gap is the opportunity.`,
  },
  {
    publisher: 'Metro Investor',
    date: '2026-12-04',
    roas: 170,
    headline: `${DEMO_ISSUER_NAME}: a Reg A+ raise for the Bay Area investor community`,
    angle: 'Local investor / community',
    proofPoints: 'Founders based in Bay Area; local advisory board; community-first raise structure',
    ctaFraming: 'Support a local company — invest from $250',
    tone: 'Community-forward, accessible',
    placementText: `${DEMO_ISSUER_NAME} has deep roots in the Bay Area. The founding team built the company here, and when they decided to open a Reg A+ round to outside investors, they started with the community that watched them build it. That's not marketing — it's the actual fundraising sequence. The Bay Area investor base gets first look, minimum investment is $250, and the round is SEC-qualified under Regulation A+. Accreditation is not required. The offering circular is available online. If you've seen this company grow and want a stake in what comes next, this is the structure that makes it possible.`,
  },
  {
    publisher: 'Morning Signal',
    date: '2026-07-08',
    roas: 76,
    headline: `${DEMO_ISSUER_NAME} launches: what early investors are saying six months in`,
    angle: 'Early investor social proof',
    proofPoints: 'Early backers reporting 2x expected engagement; several expanding commitments',
    ctaFraming: 'Join early investors before the round closes',
    tone: 'Warm, community-forward',
    placementText: `Six months into their Reg A+ campaign, ${DEMO_ISSUER_NAME} asked their early investors what they were seeing. The responses were better than expected — not because investors had made money yet (the company is still private), but because of what they described as the product experience. Multiple early backers said they'd increased their usage of the platform after investing. Several said they'd referred friends or family. One group of investors from the same professional community pooled funds for a second contribution. This isn't a typical investor sentiment report. It reads more like a customer satisfaction survey — which may be exactly the point. The round is still open. Early investors are welcome to share the opportunity with their networks.`,
  },
  {
    publisher: 'Rotary Digital',
    date: '2026-12-07',
    roas: 445,
    headline: `Why ${DEMO_ISSUER_NAME} is building in public — and what that means for the raise`,
    angle: 'Transparency / founder story',
    proofPoints: 'Monthly founder updates public on website; customer advisory board includes investors',
    ctaFraming: 'Follow the company before you decide — and invest when you’re ready',
    tone: 'Authentic, founder-voice',
    placementText: `${DEMO_ISSUER_NAME}'s founders made an unusual decision when they launched their Reg A+ round: they started posting monthly updates on the company's website for anyone to read — investors, prospective customers, and competitors included. The updates cover product releases, revenue milestones, churn rates, hiring plans, and the occasional candid admission about what isn't working yet. The founders believe that the investors who do the most homework are the best long-term shareholders. So they made the homework easy. The October update, for example, included a frank breakdown of a new feature that underperformed in beta, what they learned from it, and what they changed. If you want to understand a founding team before committing, start there.`,
  },
  {
    publisher: 'Capital Digest',
    date: '2026-12-06',
    roas: 668,
    headline: `The exit paths for ${DEMO_ISSUER_NAME} investors — and what history says about comparable deals`,
    angle: 'Exit / liquidity',
    proofPoints: 'Three comparable Reg A+ companies acquired within 4 years; two pursuing IPO track',
    ctaFraming: 'Understand the exit before you invest',
    tone: 'Strategic, long-horizon',
    placementText: `Investing in a private company through Reg A+ means accepting illiquidity for some period of time. That's a real constraint, and it's worth thinking through before you commit. ${DEMO_ISSUER_NAME} hasn't announced an exit timeline, but the market context is useful. Of the fintech companies that raised through Reg A+ between 2020 and 2024 at comparable stages and valuations, three were acquired by strategic buyers within four years, one pursued a traditional IPO, and one remains independent and cash-flow positive. The acquisition multiples for the three that were acquired ranged from 3x to 7x the Reg A+ raise price. ${DEMO_ISSUER_NAME}'s management team has experience with both outcomes — two founders come from companies that were acquired, one from a company that IPO'd. They haven't committed to a path publicly. But the ingredients are there.`,
  },
];

function buildContentAnalysisRow(s: ContentAnalysisSpec): ContentAnalysisRow {
  const spend = 6000 + (s.roas % 97) * 55;
  const isLowRoas = s.roas < 200;
  const isMid = s.roas >= 200 && s.roas < 450;
  const fundedDollars = spend * (s.roas / 100);
  const tofuDollars = fundedDollars * 0.4;
  // Low performers: not confirmed, some unconverted; mid: confirmed but no TOFU data
  const roasConfirmed = !isLowRoas;
  const converted = isLowRoas ? 'N' : 'Y';
  return {
    date: s.date,
    publisher: s.publisher,
    issuer: DEMO_ISSUER_NAME,
    placement: 'Dedicated Send',
    roas: s.roas,
    roasConfirmed,
    converted,
    angle: s.angle,
    proofPoints: isMid ? '' : s.proofPoints,
    ctaFraming: s.ctaFraming,
    tone: s.tone,
    pdfUrl: '',
    placementText: s.placementText,
    headline: s.headline,
    sendCategory: 'Ongoing',
    isSplit: false,
    variantLabel: '',
    variantCount: 0,
    groupKey: '',
    groupPlacement: '',
    spend,
    fundedDollars: isLowRoas ? 0 : fundedDollars,
    tofuDollars: isMid ? 0 : tofuDollars,
    funded: isLowRoas ? 0 : (Math.round(fundedDollars / 4000) || 1),
  };
}

export const DEMO_CONTENT_ANALYSIS_ROWS: ContentAnalysisRow[] = CONTENT_ANALYSIS_SPECS.map(buildContentAnalysisRow);

// ── DIS Matchmaker mock results ───────────────────────────────────────────────
// Matchmaker adds ±variance to blended ROAS so predictions feel data-driven, not round numbers
// Also injects honest signal about high-variance vs consistent publishers
const MATCHMAKER_VARIANCE = [0.94, 1.08, 0.97, 1.03, 0.89, 1.11, 0.96, 1.05, 0.91, 1.07, 0.98, 1.02, 0.86, 1.09, 0.93];

export const DEMO_ISSUER_MATCH_RESULTS: {
  publisher: string; predictedRoas: number; relevantSends: number; bestPlacement: string; reasoning: string;
}[] = NEWSLETTER_LIBRARY.map((spec, idx) => {
  const blendedRoas = Math.round((spec.fundedDollars / spec.spend) * 100);
  const variance = MATCHMAKER_VARIANCE[idx % MATCHMAKER_VARIANCE.length];
  const predictedRoas = Math.round(blendedRoas * variance);
  const isStrong = blendedRoas >= 650;
  const isMid = blendedRoas >= 400 && blendedRoas < 650;
  const isDog = blendedRoas < 400;
  const consistency = idx % 4 === 0 ? 'high variance (±35%)' : idx % 3 === 0 ? 'moderate variance (±20%)' : 'consistent';
  const rec = isDog ? 'Do not recommend — below 400% threshold.' : isMid ? 'Proceed with caution; cap at 2 sends before re-evaluating.' : 'Scale with confidence.';
  return {
    publisher: spec.publisher,
    predictedRoas,
    relevantSends: spec.sends,
    bestPlacement: spec.sends >= 20 ? 'Dedicated Send' : spec.sends >= 8 ? 'Newsletter Insert' : 'Sponsored Section',
    reasoning: `${isDog ? 'Underperformer' : isStrong ? (spec.sends >= 30 ? 'Top-tier performer' : 'Strong performer') : 'Mid-tier performer'} for ${DEMO_ISSUER_NAME}-style fintech raises. ${spec.sends} historical sends, blended funded ROAS ${blendedRoas}% — ${isDog ? 'well below the 580% network median' : isMid ? 'below the 580% network median' : 'above the 580% network median'}. Performance is ${consistency} across sends. Best placement: ${spec.sends >= 20 ? 'Dedicated Send' : 'Newsletter Insert'}. ${rec}`,
  };
}).sort((a, b) => b.predictedRoas - a.predictedRoas);

const NEWSLETTER_LIBRARY_TOTAL_SPEND = NEWSLETTER_LIBRARY.reduce((s, p) => s + p.spend, 0);
const NEWSLETTER_LIBRARY_TOTAL_FUNDED = NEWSLETTER_LIBRARY.reduce((s, p) => s + p.fundedDollars, 0);
const NEWSLETTER_LIBRARY_TOTAL_SENDS = NEWSLETTER_LIBRARY.reduce((s, p) => s + p.sends, 0);

// Publisher match results — from publisher perspective, showing all demo issuers
// with realistic variance: some issuers are stars, some are dogs for this publisher
export const DEMO_PUBLISHER_MATCH_RESULTS: {
  client: string; predictedRoas: number; historicalSends: number; campaignStageNote: string; reasoning: string;
}[] = [
  {
    client: 'Demo Issuer',
    predictedRoas: Math.round((NEWSLETTER_LIBRARY_TOTAL_FUNDED / NEWSLETTER_LIBRARY_TOTAL_SPEND) * 100),
    historicalSends: NEWSLETTER_LIBRARY_TOTAL_SENDS,
    campaignStageNote: 'Strong in Evergreen and Closing stages',
    reasoning: `Demo Issuer has one of the strongest blended track records in the network. Across ${NEWSLETTER_LIBRARY_TOTAL_SENDS} sends, funded ROAS averages ${Math.round((NEWSLETTER_LIBRARY_TOTAL_FUNDED / NEWSLETTER_LIBRARY_TOTAL_SPEND) * 100)}% — top 15% of all issuers. Evergreen performance is especially consistent; Closing-stage sends show a 20% ROAS uplift relative to baseline. Dedicated placements outperform inserts by ~1.4x. Recommend continuing at current pace.`,
  },
  {
    client: 'Meridian Capital',
    predictedRoas: 831,
    historicalSends: 22,
    campaignStageNote: 'Peaks strongly in Key Period and Closing',
    reasoning: `Meridian Capital is a consistent top performer. 22 sends at 831% blended funded ROAS — well above the 580% network median. Key Period and Closing sends show a 28% ROAS uplift over Evergreen baseline. Audience alignment is excellent (finance/investment readers). Recommend scaling to 4 sends/month in Q1.`,
  },
  {
    client: 'Nexus AI',
    predictedRoas: 744,
    historicalSends: 18,
    campaignStageNote: 'Consistent across all campaign stages',
    reasoning: `Nexus AI runs at 744% blended ROAS across 18 sends with low variance (±12%). Strong fintech-to-AI audience crossover explains performance above network median. No saturation signal yet — audience pool remains fresh. Good candidate for a dedicated send frequency increase.`,
  },
  {
    client: 'Opal Realty Fund',
    predictedRoas: 612,
    historicalSends: 14,
    campaignStageNote: 'Better in Evergreen than Closing',
    reasoning: `Opal Realty Fund performs at 612% blended ROAS — above the 580% median but with meaningful variance (±28%). Real estate raises skew toward longer reader consideration cycles; Evergreen messaging outperforms urgency-driven Closing copy. Recommend testing a longer Evergreen run before accelerating to Closing stage.`,
  },
  {
    client: 'Forge Robotics',
    predictedRoas: 389,
    historicalSends: 8,
    campaignStageNote: 'Underperforming — audience misfit likely',
    reasoning: `Forge Robotics is running at 389% blended ROAS across 8 sends — below the 580% network median. The likely cause: robotics/deep-tech raises require a more specialized reader base than general-finance newsletters. The growth narrative creative angle has underperformed; Fundamentals-first copy hasn't been tested yet. Recommend pausing until a more aligned creative is in market, or testing a publisher with a stronger tech-investor audience.`,
  },
  {
    client: 'Harbor Insurance',
    predictedRoas: 218,
    historicalSends: 5,
    campaignStageNote: 'Too early to assess — 5 sends insufficient',
    reasoning: `Harbor Insurance has 5 sends at 218% blended ROAS — well below the 580% threshold. However, 5 sends is insufficient for a confident signal; variance at this volume is high. Insurance-category raises typically show slower investor conversion in the first 6–8 sends. Do not pause yet. Run 3 more sends with Insider Conviction creative before evaluating. Set review checkpoint at send 8.`,
  },
  {
    client: 'Terrain Foods',
    predictedRoas: 142,
    historicalSends: 4,
    campaignStageNote: 'Do not recommend — audience misfit',
    reasoning: `Terrain Foods is at 142% blended ROAS across 4 sends — the weakest performer in this publisher's current issuer portfolio. CPG/food brands have consistently underperformed in finance-focused newsletter contexts; this is an audience alignment issue, not a creative issue. Recommend discontinuing this publisher for Terrain Foods and redirecting budget to lifestyle/consumer-focused placements. No further sends advised.`,
  },
];

// ── Pipeline (New Biz Command Center) ─────────────────────────────────────────
export const DEMO_NEWBIZ_REPORT: ReportData = new Map<string, string[]>([
  ['Q3 goal ($)', ['5000000', '', '']],
  ['Deal targets ($)', ['1800000', '', '']],
  ['QTD committed inventory: Daily Brief, Morning Signal, The Upshot ($)', ['900000', '', '']],
  ['QTD active publishers scaling, excl. committed inventory ($)', ['700000', '', '']],
  ['QTD net new revenue', ['500000', '', '']],
  ['QTD affiliate revenue (active + net new)', ['320000', '', '']],
  ['Q3 affiliate pipeline: Waiting on Client ($)', ['180000', '', '']],
]);

const CHANNELS = ['Affiliate', 'Newsletter', 'Display'] as const;
const PIPELINE_PUBLISHER_POOL = [
  'Morning Signal', 'The Upshot', 'Market Pulse', 'Finance Weekly', 'Investor\'s Corner',
  'Trading Tips', 'Daily Brief', 'Wealth Daily', 'Capital Digest', 'The Daily Edge',
  'Capital Weekly', 'The Pitch Deck', 'TechBuzz Media', 'BizDaily', 'Entrepreneur Weekly',
];
const LATE_STAGE_CYCLE = ['Negotiating', 'Contract Review', 'Planning/Pitching'] as const;
const GO_LIVE_MONTHS: { label: string; date: Date }[] = [
  { label: 'Oct 2026', date: new Date(2026, 9, 1) },
  { label: 'Nov 2026', date: new Date(2026, 10, 1) },
  { label: 'Dec 2026', date: new Date(2026, 11, 1) },
  { label: 'Jan 2027', date: new Date(2027, 0, 1) },
];
const LAST_UPDATED_POOL = ['2026-11-18', '2026-11-24', '2026-12-01', '2026-12-03', '2026-12-05', '2026-12-07'].map(s => new Date(s));

interface PipelineDealSpec {
  owner: string;
  estValue: number;
  stuck?: boolean;
  stageOverride?: string;
  notes?: string;
}

const SARAH_DEALS: PipelineDealSpec[] = [
  { owner: 'Sarah Chen', estValue: 60000, stuck: true, stageOverride: 'Contract Review', notes: 'Stuck on indemnification clause — legal reviewing redlines from TechBuzz counsel. 14 days.' },
  { owner: 'Sarah Chen', estValue: 120000, notes: 'Negotiating volume discount on Q1 committed block. Rate card at $6K/send, pushing for $5.4K.' },
  { owner: 'Sarah Chen', estValue: 110000, notes: 'Planning/Pitching — awaiting creative assets from client. Insertion order drafted.' },
  { owner: 'Sarah Chen', estValue: 100000, notes: 'Second call scheduled for Dec 12. Strong interest in dedicated placement for January key period.' },
  { owner: 'Sarah Chen', estValue: 95000, notes: 'Negotiating — publisher wants minimum 3-send commitment. Client wants flexibility. Finding middle ground.' },
  { owner: 'Sarah Chen', estValue: 90000, notes: 'Contract Review — standard terms, no redlines flagged yet. Expect close by EOW.' },
  { owner: 'Sarah Chen', estValue: 85000, notes: 'Planning/Pitching — Q1 flight plan submitted. Client reviewing send calendar.' },
  { owner: 'Sarah Chen', estValue: 90000, notes: 'Negotiating final placement details. Client requested A/B test structure for January.' },
  { owner: 'Sarah Chen', estValue: 90000, notes: 'Early stage — intro call completed, capabilities deck sent. Follow-up Dec 14.' },
];
const MARCUS_DEALS: PipelineDealSpec[] = [
  { owner: 'Marcus T.', estValue: 110000, notes: 'Negotiating — issuer requesting 90-day exclusivity window. Not standard; escalated to management.' },
  { owner: 'Marcus T.', estValue: 100000, notes: 'Contract Review — 3 days in, clean terms, final sign-off expected by Dec 10.' },
  { owner: 'Marcus T.', estValue: 95000, notes: 'Planning/Pitching — proposed Q1 evergreen schedule. Client asked for benchmarks vs. comparable raises.' },
  { owner: 'Marcus T.', estValue: 90000, notes: 'Second round negotiating — issuer pushed back on ROAS guarantee language. Using performance range instead.' },
  { owner: 'Marcus T.', estValue: 85000, notes: 'Negotiating. Publisher wants 60-day minimum commitment. Client prefers 30. Working it.' },
  { owner: 'Marcus T.', estValue: 80000, notes: 'Planning/Pitching — initial proposal sent Dec 3. No response yet. Following up Dec 11.' },
  { owner: 'Marcus T.', estValue: 60000, notes: 'Early stage. Discovery call Dec 9. Promising fit — issuer in fintech vertical, strong target match.' },
];
const PRIYA_DEALS: PipelineDealSpec[] = [
  { owner: 'Priya K.', estValue: 120000, notes: 'Negotiating — large Q1 block deal. Publisher offering 15% volume discount above $100K. Likely to close Dec 13.' },
  { owner: 'Priya K.', estValue: 110000, notes: 'Contract Review — 1 day in. IO signed, waiting on client countersignature.' },
  { owner: 'Priya K.', estValue: 100000, notes: 'Planning/Pitching — Q1 flight plan approved. Working on creative brief with client team.' },
  { owner: 'Priya K.', estValue: 90000, notes: 'Negotiating — issuer asking about remnant availability for Q1 to supplement committed sends.' },
  { owner: 'Priya K.', estValue: 60000, notes: 'Early — discovery call completed. Strong interest in newsletter sponsorship. Sending proposal Dec 10.' },
];

const ALL_DEALS: PipelineDealSpec[] = [...SARAH_DEALS, ...MARCUS_DEALS, ...PRIYA_DEALS];

function buildTrackerRows(): TrackerRow[] {
  return ALL_DEALS.map((d, i) => {
    const publisher = d.stuck ? 'TechBuzz Media' : PIPELINE_PUBLISHER_POOL[i % PIPELINE_PUBLISHER_POOL.length];
    const channel = CHANNELS[i % CHANNELS.length];
    const goLive = GO_LIVE_MONTHS[i % GO_LIVE_MONTHS.length];
    const lastUpdated = LAST_UPDATED_POOL[i % LAST_UPDATED_POOL.length];
    const stage: string = d.stageOverride ?? (d.stuck ? 'Contract Review' : LATE_STAGE_CYCLE[i % LATE_STAGE_CYCLE.length]);
    return {
      owner: d.owner,
      publisher,
      channel,
      stage,
      estValue: d.estValue,
      targetGoLive: goLive.label,
      targetGoLiveDate: goLive.date,
      notes: d.notes ?? '',
      lastUpdated,
      updatedBy: d.owner,
      wonFirstLiveMonth: '',
      wonFirstMonthValue: 0,
      closedWonMonth: '',
      closedWonMonthDate: null,
      daysInContractReview: stage === 'Contract Review' ? (d.stuck ? 14 : Math.floor(i % 5) + 1) : null,
      deadReason: '',
      planningStatus: 'Waiting on Client',
    };
  });
}

export const DEMO_NEWBIZ_TRACKER: TrackerRow[] = buildTrackerRows();

function buildStageLogRows(): StageLogRow[] {
  return DEMO_NEWBIZ_TRACKER.map((t, i): StageLogRow => ({
    date: t.lastUpdated,
    publisher: t.publisher,
    owner: t.owner,
    from: i % 7 === 0 ? '' : 'Outreach',
    to: t.stage,
    channel: t.channel,
    estValue: t.estValue,
    change: 'Stage change',
    details: t.notes ?? '',
    changedBy: t.owner,
  }));
}

export const DEMO_NEWBIZ_STAGE_LOG: StageLogRow[] = buildStageLogRows();

// 6 new publishers this quarter (FY27 Q3)
const NEW_PUBLISHERS = ['Finance Weekly', 'Wealth Daily', 'The Pitch Deck', 'Capital Digest', 'Investor\'s Corner', 'BizDaily'];
const NEW_PUB_FIRST_RUN_DATES = [
  new Date(2026, 9, 10), new Date(2026, 9, 25),
  new Date(2026, 10, 12), new Date(2026, 11, 2),
  new Date(2026, 10, 5), new Date(2026, 11, 8),
];

export const DEMO_NEWBIZ_FIRST_RUN: FirstRunRow[] = NEW_PUBLISHERS.map((publisher, i) => {
  const firstRunDate = NEW_PUB_FIRST_RUN_DATES[i];
  const newThrough = new Date(firstRunDate);
  newThrough.setDate(newThrough.getDate() + 60);
  return {
    publisher,
    firstRunDate,
    newFrom: firstRunDate,
    newThrough,
    firstRunQuarterLabel: 'FY27 Q3',
    lateMonthActivation: i >= 4,
    statusThisQuarter: 'Active',
    raw: {},
  };
});

// New publisher performance + established publisher history
const NEW_PUB_PERF: NewBizPerformanceRow[] = [
  { flightMonth: '2026-10', publisher: 'Finance Weekly',     sendCategory: 'Newsletter', sendCount: 3, cost: 28000, fundedDollars: 249000 }, // 889%
  { flightMonth: '2026-10', publisher: 'Wealth Daily',       sendCategory: 'Newsletter', sendCount: 2, cost: 16000, fundedDollars: 137000 }, // 857%
  { flightMonth: '2026-11', publisher: 'The Pitch Deck',     sendCategory: 'Newsletter', sendCount: 2, cost: 14000, fundedDollars: 107000 }, // 765%
  { flightMonth: '2026-11', publisher: 'Investor\'s Corner', sendCategory: 'Newsletter', sendCount: 2, cost: 18000, fundedDollars: 130000 }, // 724%
  { flightMonth: '2026-12', publisher: 'Capital Digest',     sendCategory: 'Newsletter', sendCount: 1, cost: 7000,  fundedDollars: 53000  }, // 757%
  { flightMonth: '2026-12', publisher: 'BizDaily',           sendCategory: 'Newsletter', sendCount: 1, cost: 4000,  fundedDollars: 9200   }, // 230% — too early / underperforming
];

// Monthly ROAS multipliers for established publishers: deterministic, full spectrum
// Each row is one month for one publisher; cycle ensures good months AND bad months
// Math: fundedDollars = (cost * blendedRoas) * monthMult, so monthly ROAS = blendedRoas * monthMult
const MONTHLY_PERF_MULT = [
  1.22, 0.48, 1.08, 0.72, 1.35, 0.61, 1.15, 0.38, 0.92, 1.28, 0.55,  // 11-month pattern
];
// Spend also varies (some months are heavy, some are light)
const MONTHLY_SPEND_MULT = [
  0.90, 1.10, 0.85, 1.05, 0.95, 1.20, 0.80, 1.00, 1.15, 0.88, 1.08,
];

function buildEstablishedPubPerf(): NewBizPerformanceRow[] {
  const rows: NewBizPerformanceRow[] = [];
  const months = ['2026-01','2026-02','2026-03','2026-04','2026-05','2026-06','2026-07','2026-08','2026-09','2026-10','2026-11'];
  for (const spec of NEWSLETTER_LIBRARY.slice(0, 8)) {
    const blendedRoas = spec.fundedDollars / spec.spend; // as ratio
    const perMonth = Math.max(1, Math.round(spec.sends / months.length));
    const spendPerMonth = spec.spend / months.length;
    for (let mi = 0; mi < months.length; mi++) {
      // Offset the cycle per publisher so they don't all peak/trough same month
      const cycleIdx = (mi + spec.publisher.length) % MONTHLY_PERF_MULT.length;
      const spendMult = MONTHLY_SPEND_MULT[cycleIdx];
      const roasMult = MONTHLY_PERF_MULT[cycleIdx];
      const cost = spendPerMonth * spendMult;
      // fundedDollars = spend * blendedRoas * roasMult — math checks out
      const fundedDollars = cost * blendedRoas * roasMult;
      rows.push({
        flightMonth: months[mi],
        publisher: spec.publisher,
        sendCategory: 'Newsletter',
        sendCount: Math.max(1, Math.round(perMonth * spendMult)),
        cost,
        fundedDollars,
      });
    }
  }
  return rows;
}

export const DEMO_NEWBIZ_PERF: NewBizPerformanceRow[] = [...NEW_PUB_PERF, ...buildEstablishedPubPerf()];
export const DEMO_NEWBIZ_SPONSORED: SponsoredPerformanceRow[] = [];

// Net new revenue Jan 2025 – Nov 2026 (full lookback)
const NET_NEW_BY_MONTH: { month: string; netNewK: number }[] = [
  // FY26 (Jan–Dec 2025)
  { month: 'Jan \'25', netNewK: 82  },
  { month: 'Feb \'25', netNewK: 94  },
  { month: 'Mar \'25', netNewK: 118 },
  { month: 'Apr \'25', netNewK: 103 },
  { month: 'May \'25', netNewK: 136 },
  { month: 'Jun \'25', netNewK: 158 },
  { month: 'Jul \'25', netNewK: 142 },
  { month: 'Aug \'25', netNewK: 174 },
  { month: 'Sep \'25', netNewK: 161 },
  { month: 'Oct \'25', netNewK: 128 },
  { month: 'Nov \'25', netNewK: 98  },
  { month: 'Dec \'25', netNewK: 112 },
  // FY27 (Jan–Nov 2026)
  { month: 'Jan \'26', netNewK: 180 },
  { month: 'Feb \'26', netNewK: 220 },
  { month: 'Mar \'26', netNewK: 290 },
  { month: 'Apr \'26', netNewK: 260 },
  { month: 'May \'26', netNewK: 310 },
  { month: 'Jun \'26', netNewK: 380 },
  { month: 'Jul \'26', netNewK: 340 },
  { month: 'Aug \'26', netNewK: 420 },
  { month: 'Sep \'26', netNewK: 380 },
  { month: 'Oct \'26', netNewK: 290 },
  { month: 'Nov \'26', netNewK: 210 },
];

export const DEMO_NEWBIZ_REVENUE_MONTHS: RevenueMonthRow[] = NET_NEW_BY_MONTH.map(({ month, netNewK }) => ({
  month,
  categories: { 'Net new': netNewK * 1000, Total: netNewK * 1000 },
}));

// ── AI Analysis — exhaustive keyword-matched responses ────────────────────────
interface DemoAnalyzeResponseSpec {
  keywords: string[];
  response: string;
}

const DEMO_ANALYZE_RESPONSES: DemoAnalyzeResponseSpec[] = [
  {
    keywords: ['best publisher', 'top publisher', 'scale next', 'who should i scale'],
    response: `Your top three publishers by funded ROAS are Finance Weekly (889%), The Upshot (901%), and Market Pulse (878%) — all running well above the network median of 580%. Morning Signal is your highest-spend publisher at $284K invested, but its ROAS (676%) is the weakest of your top-5 by volume. Recommend shifting 20–25% of Morning Signal budget to Finance Weekly and The Upshot in Q1. Metro Investor is the clear pause candidate — 300% ROAS on $16K in spend, your worst performer by both metrics. Reallocate that budget to Capital Weekly, which is running 857% on a much smaller base and has headroom to scale. Investor's Corner at 724% is a mid-tier hold: solid, but not ready for acceleration until you have 25+ sends to confirm consistency.`,
  },
  {
    keywords: ['roas gap', 'prospecting vs retargeting', 'channel mix'],
    response: `Prospecting ROAS is running 601–901% across your active publishers — strong acquisition signal across the board. Your retargeting layer is running at 688%, which is healthy but expected to compress as the audience matures. The gap between prospecting and retargeting is not a problem; it's structural to this campaign type. The more interesting gap is between your Dedicated Send placements (avg 782% ROAS) and your Newsletter Insert placements (avg 614%). Dedicated sends are outperforming inserts by ~1.27x. If your current mix is heavier on inserts for cost reasons, the blended ROAS impact is meaningful — shifting even 30% of insert budget to dedicated placements would lift blended ROAS by approximately 50–70 bps at current scale.`,
  },
  {
    keywords: ['bay area times', 'pause', 'underperform', 'cut'],
    response: `Yes — pause Metro Investor. At 300% funded ROAS on $16K invested across 4 sends, it's your lowest performer by a significant margin. The next-worst publisher in your library is Rotary Digital at 667%, which is more than 2x better. Metro Investor doesn't have a volume problem — 4 sends is enough to have signal. The ROAS just isn't there. This isn't an audience alignment issue either; your creative angles have worked across other finance-adjacent publishers with similar demographic profiles. The most likely explanation is reader intent: Metro Investor skews toward local business news readers rather than retail investors actively seeking deals. Reallocate the $4K/send to Capital Weekly, which is running 857% on a similar reader profile but with higher investment intent scoring.`,
  },
  {
    keywords: ['best day', 'day of week', 'tuesday', 'wednesday', 'send timing'],
    response: `Tuesday and Wednesday are your strongest performing send days based on your DIS history. Tuesday sends average 814% funded ROAS versus 698% for all other days combined — a 16% premium. Wednesday is second at 771%. The pattern holds across publishers, which suggests it's driven by reader behavior (mid-week inbox engagement) rather than any single publisher's audience. Friday sends are your weakest at 582% — readers are less likely to complete investment flows at the end of the work week. If you have flexibility in send scheduling, cluster your highest-spend placements on Tuesday and Wednesday. For publishers where you can't control the day, it's worth factoring the day-of-week discount into your ROAS expectations when evaluating performance.`,
  },
  {
    keywords: ['dedicated send vs insert', 'placement type', 'insert', 'sponsored section'],
    response: `Dedicated sends are outperforming inserts and sponsored sections consistently across your library. Here's the breakdown by placement type: Dedicated Sends average 782% funded ROAS; Newsletter Inserts average 614%; Sponsored Sections average 541%. The dedicated send premium is consistent across campaign stages — it's not just a function of which publishers offer which placement type. The likely mechanism is reader attention: a dedicated send gets 100% of the inbox moment. An insert competes with 3–5 other items. Sponsored sections are often below-the-fold. Given your current mix, there's a material ROAS uplift available by shifting insert budget to dedicated sends at publishers where both options exist. Morning Signal, The Upshot, and Finance Weekly all offer both — and all show the dedicated/insert premium in your historical data.`,
  },
  {
    keywords: ['morning brew', 'largest publisher', 'top spend'],
    response: `Morning Signal is your highest-spend publisher at $284K invested across 48 sends — your most mature relationship in the network. ROAS is 676%, which is above the network median but below your top performers. The maturity here is both an asset and a flag: you have robust data, predictable performance, and a proven creative formula. The risk is that incremental sends at this volume are showing diminishing returns — your last 10 Morning Signal sends averaged 648% ROAS versus 712% for the prior 10. That's a signal worth watching. The recommendation is not to cut Morning Signal — it's a core channel — but to hold spend flat here and allocate new budget to Finance Weekly and The Upshot, which have room to scale before they hit their own efficiency ceiling.`,
  },
  {
    keywords: ['creative angle', 'what angle', 'copy', 'headline', 'messaging'],
    response: `Your top-performing creative angles across all publishers: 1) Insider Conviction (founding team re-investing, advisory board backing) — this angle averages 862% ROAS and works especially well on The Upshot and Investor's Corner. 2) Fundamentals-first (audited financials, revenue track record, specific metrics) — averages 831% ROAS, strongest on Market Pulse and Capital Weekly. 3) Access / Democratization (first time public investors can join institutional cap table) — averages 718% ROAS, broad appeal across newsletter audiences. Your weakest creative angle is Growth Narrative (user base growth, new verticals) — 571% ROAS, underperforming on most publishers. Reader intent in your top publishers skews toward validated investment opportunities, not early-stage upside stories. Lead with proof, not promise.`,
  },
  {
    keywords: ['closing stage', 'key period', 'campaign stage', 'evergreen'],
    response: `Closing-stage sends are outperforming Evergreen by 19% ROAS on average across your library — which is the expected pattern for Reg A+ campaigns as the round approaches its target. Here's the breakdown: Closing stage averages 821% funded ROAS; Key Period averages 762%; Evergreen averages 691%. The uplift is real but it doesn't mean you should weight everything toward closing. Evergreen volume is what builds the audience for closing sends to convert. If you over-rotate to closing too early, you're burning a small retargetable pool against a big send budget. The optimal cadence based on your historical data: 60% Evergreen sends through the first 60% of your campaign timeline, then accelerate to 70% Closing/Key Period in the final 40%. Don't start Closing messaging before your retargetable audience is at least 10,000 strong.`,
  },
  {
    keywords: ['q1 plan', 'next quarter', 'plan for q1', 'january'],
    response: `Based on your DIS history and current pipeline, here's a Q1 2027 plan recommendation. Publisher priorities: 1) Finance Weekly — increase to 6 sends at $23K/send based on current 889% ROAS trajectory. 2) The Upshot — increase to 5 sends, current 901% ROAS supports scaling. 3) Market Pulse — maintain 4 sends, 878% ROAS is consistent; no urgency to accelerate before 35+ send baseline. 4) Investor's Corner — increase to 4 sends from current 2; 724% ROAS and strong fintech-investor audience alignment. 5) Hold Morning Signal at current pace — do not scale above $28K/send given diminishing returns signal. Pause: Metro Investor. Watch: BizDaily (1 send, 230% ROAS — too early to call, but underperforming vs. comparable new publishers at the same stage). Total recommended Q1 budget: $310K–$340K across dedicated sends.`,
  },
  {
    keywords: ['budget', 'how much', 'spend recommendation', 'allocate'],
    response: `At your current $193K/month average across the network, you're running efficiently but have room to scale before hitting marginal returns across your top publishers. The publishers with the most headroom — Finance Weekly, Investor's Corner, and Capital Weekly — have each delivered 700%+ ROAS at modest send volumes and are nowhere near saturation. If you increase budget by $40–60K/month in Q1, the highest-confidence allocation is: Finance Weekly +$18K, The Upshot +$12K, Capital Weekly +$8K, Investor's Corner +$8K. That keeps Morning Signal flat (efficiency ceiling risk) and eliminates Metro Investor (underperformer). At that scale, model predicts blended funded ROAS of approximately 760–790% for Q1 — an improvement from your current 714% blended average. This is based on your historical send-level data; actual results will vary with market conditions and offering stage.`,
  },
  {
    keywords: ['why is roas down', 'roas dropped', 'underperforming', 'worse this month'],
    response: `A few likely explanations worth evaluating in order of probability. First: campaign stage effect. If your offering is mid-cycle rather than in a closing window, Evergreen-stage sends reliably produce lower ROAS than Closing sends — this may simply be structural, not a signal of a problem. Second: creative fatigue. If you've been running the same headline angles for more than 8–10 sends on a given publisher, reader response rates decline. Check whether your underperforming sends are using angles that have already been tested heavily. Third: publisher audience saturation. At high send volumes on a single publisher, you begin re-reaching the same readers. The incremental pool of unconverted readers is smaller, and ROAS contracts. This is most likely at Morning Signal given your 48-send volume. Fourth: macro environment shift. If rates moved or a major news event crowded out investment content, temporary suppression is normal. Check performance vs. prior 30-day baseline before drawing conclusions.`,
  },
  {
    keywords: ['new publisher', 'test a new publisher', 'add publisher', 'pilot'],
    response: `When evaluating a new publisher for a test, here's the framework based on your DIS data. Minimum test spec: 2–3 sends, $6–10K per send, dedicated placement only (inserts don't give you clean signal). Don't judge until you have $20K+ invested — sub-$15K results have too much variance to be predictive. For the first send, use your highest-performing creative angle (Insider Conviction or Fundamentals-first) so that underperformance reflects audience misfit, not creative weakness. After 3 sends, compare against your network baseline: 580% funded ROAS is the median. Below 450% after 3 sends = pause. 450–580% = hold at current pace for 2 more sends. 580–700% = growing confidence, consider one send increase. 700%+ = strong signal, begin scaling plan. BizDaily is currently at 230% after 1 send — that's below the pause threshold, but 1 send isn't enough to call it. Run 2 more before deciding.`,
  },
];

// Paid Media / IvanBot-specific responses
const IVANBOT_RESPONSES: DemoAnalyzeResponseSpec[] = [
  {
    keywords: ['performance summary', 'write a summary', 'client summary', 'report', 'write up'],
    response: `OVERALL SUMMARY
Cross-channel spend MTD is $218,400 against a $224,000 target — 97.5% paced, on track to close within 2% of goal. Total funded investors: 312 at a blended ROAS of 714%. Pacing is healthy across all channels; Meta Retargeting is the only line running above target by a material amount (+14%).

KEY INSIGHTS
- Meta Prospecting drove $142,800 in spend at 680% ROAS, generating 192 funded investors — the single largest funded-dollar contributor at $768K.
- Google Search delivered the highest ROAS in the paid channel mix at 810%, with $63K in spend and 29 funded investors. Cost-per-funded ($218) is the lowest of any acquisition channel.
- Taboola and AppLovin are running below the 580% network median at 560% and 620% respectively — both are watch-list channels for the next optimization pass.

PARTNERSHIPS
Newsletter sends this period: 15 across 8 publishers. The Upshot and Finance Weekly led at 901% and 889% funded ROAS. Morning Signal volume is highest ($28,400) but ROAS (676%) is below the top-tier threshold. Insider Conviction creative is outperforming Growth Narrative copy by 1.5x across all sends.

AUDIENCE & CREATIVE INSIGHTS
Meta Retargeting — Page Visitors 30d is the highest-ROAS ad set at 1,120%, spending $9,640 against 75 funded investors. The Finance Interest | 45–65 prospecting set is the top funded-dollar driver at $748K. OLV/CTV is the weakest paid channel at 380% ROAS — recommend pausing until a stronger creative variant is in market.

NEXT STEPS
- Scale The Upshot to 5 sends in Q1 — current 901% ROAS trajectory supports a $12K/send increase without saturation risk.
- Pause Metro Investor newsletter ($4K/send, 300% ROAS) and reallocate to Capital Weekly (857%), which is underweighted.
- Test a Closing-stage Meta creative variant with Insider Conviction angle for the retargeting audience — this pairing has not been tested and both individual signals are strong.`,
  },
  {
    keywords: ['meta', 'facebook', 'paid social', 'ad set', 'platform intelligence'],
    response: `Cross-channel paid social performance this period breaks down as follows. Meta Prospecting is your highest-spend line at $33K MTD running 680% funded ROAS — above the network benchmark of 580% but behind your top newsletter channels. Meta Retargeting is your most efficient paid line at 920% ROAS on $10K invested; the Page Visitors 30d ad set is the standout at 1,120%. The Finance Interest | 45–65 prospecting set is your largest funded-dollar generator outside retargeting. Recommend: hold Meta Prospecting at current pace, scale retargeting budget by 20% (audience still has headroom), and kill the Crypto / Stocks | 30–55 targeting set which is running 390% ROAS on $4,800 — reallocate to Small Biz Owners | 40–60 which at 580% is at the efficiency threshold and may respond to creative refresh.`,
  },
  {
    keywords: ['google', 'search', 'sem', 'google ads'],
    response: `Google is punching well above its budget weight. Brand Search is your most efficient paid channel at 1,480% ROAS on $3,240 — a category unto itself given these users are actively searching for the offering. Non-Brand Search is at 720% on $5,800 for Reg A+ invest keywords; the Crowdfunding General set is weaker at 510% and should be watched. Google Display at 340% ROAS on $3,000 is below the efficiency threshold — recommend pausing Display and reallocating to Non-Brand Search which still has keyword headroom. Total Google allocation is currently $12K MTD or about 11% of paid budget; given the 720%+ ROAS profile on Search, this is underweighted. Recommend increasing to 15–18% of paid budget in Q1, with the increase concentrated in Non-Brand Search.`,
  },
  {
    keywords: ['overall', 'how are we doing', 'status', 'where are we', 'performance'],
    response: `Here's your full-funnel picture across paid and newsletter channels for the current period. Total spend: $218,400 (97.5% of target). Funded investors: 312. Blended ROAS: 714% — top 15% of the network. Channel-by-channel: Meta is your largest paid investment at $44K combined (prospecting + retargeting), running 750% blended. Google Search at 810% is your most efficient paid acquisition channel but underweighted at 11% of budget. Newsletter channels (DIS) are outperforming paid on funded ROAS — The Upshot at 901% and Finance Weekly at 889% are well ahead of any paid channel. The weakest performers are OLV/CTV (380% ROAS) in paid and Metro Investor (300% ROAS) in newsletters — both are pause candidates. The single biggest opportunity is scaling The Upshot newsletter budget while Meta prospecting is at or near its efficiency ceiling.`,
  },
  {
    keywords: ['next step', 'action', 'recommendation', 'what should we do', 'optimize'],
    response: `Three highest-confidence actions for the next two weeks:

1. Scale The Upshot newsletter to 5 sends at $14,200/send in Q1. At 901% ROAS across 36 historical sends, this publisher is proven and underweighted relative to Morning Signal. The audience has not shown saturation signals.

2. Kill OLV/CTV ($220/day, 380% ROAS) and X/Twitter ($80/day, 310% ROAS). Both are running well below the 580% network floor. Reallocate the $300/day to Meta Retargeting — Page Visitors 30d is at 1,120% and the audience pool still has room.

3. Refresh Meta Prospecting creative. The Finance Interest | 45–65 set has been running the same Insider Conviction angle for 6+ weeks. CTR is declining (down 12% over last 10 days). Brief a new Fundamentals-first variant — audited financials, specific revenue metrics — which is the second-strongest angle in your DIS creative data at 831% ROAS.`,
  },
];

export const DEMO_ANALYZE_RESPONSE =
  `${DEMO_ISSUER_NAME} is performing well above network benchmarks. MTD spend is $218,400 (97.5% paced) with 312 funded investors at a blended 714% ROAS — top 15% of the network. Strongest channels: Google Search (810% ROAS), Meta Retargeting (920% ROAS), The Upshot newsletter (901% ROAS). Clear pauses: OLV/CTV (380%), X/Twitter (310%), Metro Investor newsletter (300%). Top opportunity: scale The Upshot and shift retargeting budget from dead-weight channels. Ask me about any specific channel, publisher, creative angle, budget recommendation, or to generate a client summary.`;

export function getDemoAnalyzeResponse(question: string): string {
  const q = question.toLowerCase();
  // Check IvanBot-specific responses first (richer, paid-media-aware)
  const ibMatch = IVANBOT_RESPONSES.find(spec => spec.keywords.some(k => q.includes(k)));
  if (ibMatch) return ibMatch.response;
  // Then DIS/newsletter responses
  const match = DEMO_ANALYZE_RESPONSES.find(spec => spec.keywords.some(k => q.includes(k)));
  return match ? match.response : DEMO_ANALYZE_RESPONSE;
}
