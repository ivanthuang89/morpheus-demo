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
// Generates Jan 1 – Dec 8, 2026 daily rows + Dec 9–31 forecast rows so the
// Pacing tab's KPI tiles, channel breakdown, and spend curve all render richly.

// Base channel spend rates (per day), varying by month via a growth curve
const CHANNEL_CONFIGS: { name: string; baseSpend: number; roasBps: number; trafficRatio: number }[] = [
  { name: 'Prospecting', baseSpend: 4800, roasBps: 720,  trafficRatio: 1.0 },
  { name: 'Retargeting', baseSpend: 1300, roasBps: 680,  trafficRatio: 0.6 },
  { name: 'Email',       baseSpend:  400, roasBps: 850,  trafficRatio: 2.2 },
  { name: 'Display',     baseSpend:  600, roasBps: 420,  trafficRatio: 0.9 },
  { name: 'Referral',    baseSpend:  200, roasBps: 920,  trafficRatio: 0.4 },
];

// Monthly growth multiplier: starts low, dips mid-summer, recovers into year-end key period
const MONTHLY_GROWTH = [0.70, 0.74, 0.82, 0.86, 0.90, 0.88, 0.84, 0.92, 0.95, 0.97, 0.88, 1.10];

function buildDayChannels(date: Date, isForecast: boolean): Record<string, SheetMetrics> {
  const mo = date.getMonth(); // 0-indexed
  const mult = MONTHLY_GROWTH[mo] ?? 1.0;
  // Add intra-week variability: Mon–Thu higher, Fri lower, weekends lowest
  const dow = date.getDay();
  const dowMult = [0.60, 1.00, 1.05, 1.08, 1.03, 0.75, 0.55][dow] ?? 1.0;
  // Slight noise so each day isn't identical
  const noise = 0.90 + (Math.sin(date.getTime() / 86400000 * 2.3) * 0.10);
  const channels: Record<string, SheetMetrics> = {};
  for (const ch of CHANNEL_CONFIGS) {
    const spend = ch.baseSpend * mult * dowMult * noise * (isForecast ? 1.0 : 0.97);
    const fundedDollars = spend * (ch.roasBps / 100);
    const traffic = Math.round(spend * ch.trafficRatio * 10);
    const starts = Math.round(traffic * 0.08);
    const tofu = Math.round(starts * 0.5);
    const funded = Math.round(fundedDollars / 4000);
    channels[ch.name] = {
      spend,
      traffic,
      starts,
      tofu,
      tofuDollars: fundedDollars * 0.4,
      funded,
      fundedDollars,
      pixelFundedDollars: fundedDollars * 0.3,
      pixelFunded: Math.round(funded * 0.3),
    };
  }
  return channels;
}

function buildSheetRow(date: Date, isForecast: boolean): SheetRow {
  const channels = buildDayChannels(date, isForecast);
  const actuals = isForecast ? emptyMetrics() : sumMetrics(Object.values(channels));
  const snapshot = sumMetrics(Object.values(buildDayChannels(date, false)));
  const mm = date.getMonth() + 1;
  const dd = date.getDate();
  const yy = String(date.getFullYear()).slice(2);
  return {
    date: `${mm}/${dd}/${yy}`,
    actuals: isForecast ? emptyMetrics() : actuals,
    forecast: snapshot,
    snapshot,
    channels: isForecast ? {} : channels,
  };
}

function buildSheetsData() {
  const daily: SheetRow[] = [];
  const forecast: SheetRow[] = [];
  const start = new Date(2026, 0, 1);  // Jan 1 2026
  const today = new Date(2026, 11, 8); // Dec 8 2026 — demo "today"
  const end   = new Date(2026, 11, 31);// Dec 31 2026

  // Daily rows: Jan 1 – Dec 8 (actuals)
  for (let d = new Date(start); d <= today; d.setDate(d.getDate() + 1)) {
    daily.push(buildSheetRow(new Date(d), false));
  }

  // Forecast rows: entire year (actual rows up to today + projection forward)
  // PacingTab reads data.forecast for KPI totals, filtering by date range
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const isPast = d <= today;
    const channels = buildDayChannels(new Date(d), !isPast);
    const snap = sumMetrics(Object.values(channels));
    const mm = d.getMonth() + 1;
    const dd2 = d.getDate();
    const yy = String(d.getFullYear()).slice(2);
    forecast.push({
      date: `${mm}/${dd2}/${yy}`,
      actuals: isPast ? sumMetrics(Object.values(buildDayChannels(new Date(d), false))) : emptyMetrics(),
      forecast: snap,
      snapshot: snap,
      channels: isPast ? buildDayChannels(new Date(d), false) : {},
    });
  }

  return { daily, forecast, geo: [] as GeoRow[], age: [] as AgeRow[] };
}

export const DEMO_SHEETS_DATA: { daily: SheetRow[]; forecast: SheetRow[]; geo: GeoRow[]; age: AgeRow[] } = buildSheetsData();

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

const AD_NETWORK_SENDS: AdNetworkSendSpec[] = [
  { publisher: 'Morning Brew',       date: '12/1/26',  category: 'Prospecting', spend: 28400, traffic: 12400, funded: 48, fundedDollars: 192000, roas: 676 },
  { publisher: 'The Flyover',        date: '12/1/26',  category: 'Prospecting', spend: 14200, traffic: 8200,  funded: 32, fundedDollars: 128000, roas: 901 },
  { publisher: '1440 Daily Digest',  date: '12/2/26',  category: 'Prospecting', spend: 18600, traffic: 9800,  funded: 28, fundedDollars: 112000, roas: 602 },
  { publisher: 'Kiplinger',          date: '12/2/26',  category: 'Remnant',     spend: 8400,  traffic: 4200,  funded: 18, fundedDollars: 72000,  roas: 857 },
  { publisher: 'Trading Tips',       date: '12/3/26',  category: 'Committed',   spend: 22000, traffic: 11000, funded: 42, fundedDollars: 168000, roas: 764 },
  { publisher: 'Stock Gumshoe',      date: '12/4/26',  category: 'Remnant',     spend: 6800,  traffic: 3400,  funded: 12, fundedDollars: 48000,  roas: 706 },
  { publisher: 'Bay Area Times',     date: '12/4/26',  category: 'Committed',   spend: 4200,  traffic: 2100,  funded: 4,  fundedDollars: 16000,  roas: 381 },
  { publisher: 'MarketBeat',         date: '12/5/26',  category: 'Prospecting', spend: 16400, traffic: 8200,  funded: 36, fundedDollars: 144000, roas: 878 },
  { publisher: 'The Daily Upside',   date: '12/6/26',  category: 'Committed',   spend: 12800, traffic: 6400,  funded: 22, fundedDollars: 88000,  roas: 688 },
  { publisher: 'Rotary Digital',     date: '12/7/26',  category: 'Remnant',     spend: 9600,  traffic: 4800,  funded: 16, fundedDollars: 64000,  roas: 667 },
  { publisher: 'Wealth Daily',       date: '12/5/26',  category: 'Prospecting', spend: 11200, traffic: 5600,  funded: 24, fundedDollars: 96000,  roas: 857 },
  { publisher: 'Capital Digest',     date: '12/6/26',  category: 'Remnant',     spend: 7400,  traffic: 3700,  funded: 14, fundedDollars: 56000,  roas: 757 },
  { publisher: 'Finance Weekly',     date: '12/7/26',  category: 'Prospecting', spend: 19800, traffic: 9900,  funded: 44, fundedDollars: 176000, roas: 889 },
  { publisher: 'The Pitch Deck',     date: '12/3/26',  category: 'Committed',   spend: 13600, traffic: 6800,  funded: 26, fundedDollars: 104000, roas: 765 },
  { publisher: 'Investor\'s Corner', date: '12/4/26',  category: 'Prospecting', spend: 21000, traffic: 10500, funded: 38, fundedDollars: 152000, roas: 724 },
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

const NEWSLETTER_LIBRARY: NewsletterLibrarySpec[] = [
  { publisher: 'Morning Brew',       sends: 48, spend: 284000, fundedDollars: 1920000 },
  { publisher: 'The Flyover',        sends: 36, spend: 168000, fundedDollars: 1512000 },
  { publisher: 'MarketBeat',         sends: 32, spend: 152000, fundedDollars: 1334000 },
  { publisher: 'Finance Weekly',     sends: 28, spend: 138000, fundedDollars: 1227000 },
  { publisher: 'Investor\'s Corner', sends: 24, spend: 108000, fundedDollars: 782000  },
  { publisher: 'Trading Tips',       sends: 22, spend: 96000,  fundedDollars: 729600  },
  { publisher: '1440 Daily Digest',  sends: 20, spend: 84000,  fundedDollars: 621600  },
  { publisher: 'Wealth Daily',       sends: 18, spend: 72000,  fundedDollars: 616000  },
  { publisher: 'Capital Digest',     sends: 16, spend: 64000,  fundedDollars: 489000  },
  { publisher: 'The Daily Upside',   sends: 14, spend: 56000,  fundedDollars: 385000  },
  { publisher: 'Kiplinger',          sends: 12, spend: 48000,  fundedDollars: 412000  },
  { publisher: 'The Pitch Deck',     sends: 10, spend: 42000,  fundedDollars: 319000  },
  { publisher: 'Stock Gumshoe',      sends: 8,  spend: 32000,  fundedDollars: 224000  },
  { publisher: 'Rotary Digital',     sends: 6,  spend: 24000,  fundedDollars: 160000  },
  { publisher: 'Bay Area Times',     sends: 4,  spend: 16000,  fundedDollars: 48000   },
];

// Lookback starts Jan 2026
const DIS_BASE_DATE = new Date(2026, 0, 6); // Jan 6, 2026

function buildDisRows(spec: NewsletterLibrarySpec): DisRow[] {
  const perSendSpend = spec.spend / spec.sends;
  const perSendFunded = spec.fundedDollars / spec.sends;
  const fundedRoas = perSendSpend > 0 ? (perSendFunded / perSendSpend) * 100 : 0;
  // Spread sends across 11 months (Jan–Nov 2026), leaving Dec as "current month"
  const totalDays = 335;
  const spacingDays = Math.max(3, Math.floor(totalDays / spec.sends));
  const rows: DisRow[] = [];
  for (let i = 0; i < spec.sends; i++) {
    const d = new Date(DIS_BASE_DATE);
    d.setDate(d.getDate() + i * spacingDays);
    // Add slight jitter so sends don't all land same day of week
    d.setDate(d.getDate() + (i % 3));
    const isoDate = d.toISOString().slice(0, 10);
    const date = `${d.getMonth() + 1}/${d.getDate()}/${String(d.getFullYear()).slice(2)}`;
    // Add variability: some sends over/underperform
    const variance = 0.75 + (Math.sin(i * 1.3 + spec.publisher.length) * 0.25);
    const sendSpend = perSendSpend * variance;
    const sendFunded = perSendFunded * variance;
    const traffic = Math.round(sendSpend / 2.8);
    const starts = Math.round(traffic * 0.22);
    const tofuCount = Math.round(starts * 0.5);
    const tofuDollars = Math.round(sendFunded * 0.4);
    const funded = Math.max(1, Math.round(sendFunded / 4000));
    // Alternate placements
    const placements = ['Dedicated Send', 'Sponsored Section', 'Newsletter Insert', 'Dedicated Send'];
    const placement = placements[i % placements.length];
    const stages = ['Evergreen', 'Evergreen', 'Key Period', 'Closing', 'Evergreen'];
    rows.push({
      client: DEMO_ISSUER_NAME,
      date,
      isoDate,
      portalId: DEMO_PORTAL_ID,
      publisher: spec.publisher,
      placement,
      sendCategory: i < 3 ? 'Launch' : 'Ongoing',
      pdfUrl: undefined,
      spend: sendSpend,
      traffic,
      starts,
      tofuCount,
      tofuDollars,
      funded,
      fundedDollars: sendFunded,
      cpFunded: funded > 0 ? sendSpend / funded : 0,
      tofuRoas: sendSpend > 0 ? (tofuDollars / sendSpend) * 100 : 0,
      fundedRoas: sendSpend > 0 ? (sendFunded / sendSpend) * 100 : 0,
      dayOfWeek: d.toLocaleDateString('en-US', { weekday: 'long' }),
      month: d.toLocaleDateString('en-US', { month: 'long' }),
      year: String(d.getFullYear()),
      campaignStage: stages[i % stages.length],
      costPerFunded: funded > 0 ? sendSpend / funded : 0,
      tofuToFundedPct: tofuCount > 0 ? (funded / tofuCount) * 100 : 0,
      fundedDollarPct: tofuDollars > 0 ? (sendFunded / tofuDollars) * 100 : 0,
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

const CONTENT_ANALYSIS_SPECS: ContentAnalysisSpec[] = [
  {
    publisher: 'Morning Brew',
    date: '2026-12-01',
    roas: 628,
    headline: `Why ${DEMO_ISSUER_NAME} investors are moving fast on this round`,
    angle: 'Momentum / social proof',
    proofPoints: 'Oversubscribed prior round; repeat investor rate above network average',
    ctaFraming: 'Reserve your allocation before the round closes',
    tone: 'Conversational, confident',
    placementText: `${DEMO_ISSUER_NAME} just closed its fastest funding round yet — and repeat investors led the charge. The company hit its minimum raise target in under 72 hours, with more than 60% of capital coming from investors who had already backed a previous round. That kind of re-up rate is rare in Reg A+ offerings. It signals something most deals can't manufacture: genuine product conviction from people who've seen the inside. The founding team isn't celebrating yet. They've got expansion plans tied to this raise, and the round is still open. If you've been watching from the sidelines, the window is narrowing.`,
  },
  {
    publisher: 'The Flyover',
    date: '2026-12-01',
    roas: 901,
    headline: `The fintech round ${DEMO_ISSUER_NAME} insiders are backing again`,
    angle: 'Insider conviction',
    proofPoints: 'Founding team re-invested personal capital; advisory board includes two former bank execs',
    ctaFraming: 'See the deal terms before allocation closes',
    tone: 'Direct, credibility-forward',
    placementText: `Here's something worth paying attention to: the founders of ${DEMO_ISSUER_NAME} are putting their own money back in. Not a token amount — a material re-investment alongside the public round. Two members of the advisory board, both former regional bank executives, did the same. When people who know a company best are willing to write another check, that's information the market hasn't priced in yet. The raise is Reg A+, so minimum investment is accessible. The question isn't whether this team has conviction in what they're building. It's whether you want to be in before the allocation fills.`,
  },
  {
    publisher: 'MarketBeat',
    date: '2026-12-05',
    roas: 878,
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
    roas: 571,
    headline: `Why ${DEMO_ISSUER_NAME} could be the next breakout fintech`,
    angle: 'Growth narrative',
    proofPoints: 'User base doubled year over year; expanding into two new verticals',
    ctaFraming: 'Get in early — minimums start low',
    tone: 'Upbeat, opportunity-focused',
    placementText: `${DEMO_ISSUER_NAME} doubled its active user base in the past 12 months. That's not a projection — it's in the filings. The company is now expanding into two adjacent verticals that weren't part of the original business plan: embedded lending for small businesses and a white-label investment product for community banks. Both markets are underpenetrated, and both have clear distribution paths the company has already begun developing. The Reg A+ round is priced at a point where you're buying into the expansion before those verticals contribute meaningfully to revenue. Minimum investment is $500. The round closes when it fills.`,
  },
  {
    publisher: '1440 Daily Digest',
    date: '2026-12-02',
    roas: 600,
    headline: `${DEMO_ISSUER_NAME} opens its Reg A+ round to everyday investors`,
    angle: 'Access / democratization',
    proofPoints: 'Previously venture-backed only; now open to the public for the first time',
    ctaFraming: 'Join the round alongside institutional investors',
    tone: 'Informative, accessible',
    placementText: `For the first time, everyday investors can join ${DEMO_ISSUER_NAME}'s cap table alongside the institutional backers who got in early. The company spent three years as a venture-backed startup, raising from name-brand funds before deciding to open a Reg A+ round to the broader public. The decision was deliberate: the founding team believes their customer base should have the chance to own a piece of what they helped build. The round is fully compliant with SEC Regulation A+, meaning any US investor can participate — no accreditation required. Investment minimums start at $250. Full financials, risk disclosures, and offering terms are available in the SEC-qualified offering circular.`,
  },
  {
    publisher: 'Finance Weekly',
    date: '2026-11-14',
    roas: 889,
    headline: `Inside ${DEMO_ISSUER_NAME}'s customer retention playbook — and why it matters for investors`,
    angle: 'Product stickiness / retention',
    proofPoints: 'NPS above 70; churn rate below 4% annually; average customer tenure 2.4 years',
    ctaFraming: 'See the full offering terms before this round closes',
    tone: 'Analytical, investor-first',
    placementText: `The best predictor of a fintech's long-term value isn't its growth rate — it's how long customers stick around. ${DEMO_ISSUER_NAME} has built something that people don't leave. Annual churn sits below 4%, against an industry average of 18–22% for comparable platforms. Net Promoter Score is above 70, which puts them in the same range as companies like Costco and Apple — brands people recommend without being asked. Average customer tenure is 2.4 years and climbing. This kind of stickiness compounds: the longer users stay, the more products they adopt, and the higher lifetime value climbs. The Reg A+ round is currently open. If retention is your signal, the data is there.`,
  },
  {
    publisher: 'Investor\'s Corner',
    date: '2026-11-21',
    roas: 724,
    headline: `What ${DEMO_ISSUER_NAME}'s Series B investors saw — and what you can still get in on`,
    angle: 'VC validation / FOMO',
    proofPoints: 'Series B led by top-tier fund; Reg A+ priced below Series B valuation',
    ctaFraming: 'Invest at a price below the last institutional round',
    tone: 'Exclusive, insider tone',
    placementText: `${DEMO_ISSUER_NAME} closed a $14M Series B eighteen months ago, led by a fund that has backed three successful IPOs in the past five years. That round valued the company at a figure higher than what the current Reg A+ offering implies. The public round is priced conservatively — intentionally, according to the founders, who wanted to give their early customers a chance to participate at a fair entry point before the company's next major inflection. This is not a common structure. Most companies price public raises at a premium to institutional rounds. ${DEMO_ISSUER_NAME} didn't. The allocation is limited. The VC backers who led the last round are not selling.`,
  },
  {
    publisher: 'Wealth Daily',
    date: '2026-11-28',
    roas: 857,
    headline: `${DEMO_ISSUER_NAME} is building the infrastructure layer, not the app`,
    angle: 'B2B platform / defensibility',
    proofPoints: 'API-first architecture; 12 enterprise clients; $1.2M in ARR from platform fees alone',
    ctaFraming: 'Review the business model — then invest in minutes',
    tone: 'Strategic, sophisticated',
    placementText: `The most durable fintech businesses aren't the apps consumers use — they're the infrastructure those apps run on. ${DEMO_ISSUER_NAME} understood this early. The company built its product as an API-first platform that financial institutions, credit unions, and registered investment advisors use to deliver services to their own customers. That means ${DEMO_ISSUER_NAME} earns platform fees whether or not any single end-consumer ever logs in. They currently have 12 enterprise clients generating $1.2M in annual recurring revenue from platform fees alone — before any transaction volume. The Reg A+ round funds the sales team and infrastructure to sign the next 30. The business model is in the filing.`,
  },
  {
    publisher: 'The Daily Upside',
    date: '2026-10-17',
    roas: 688,
    headline: `The timing thesis behind ${DEMO_ISSUER_NAME}'s raise`,
    angle: 'Macro tailwind / timing',
    proofPoints: 'Rates beginning to ease; SMB lending gap widening; regulatory clarity improving',
    ctaFraming: 'Get in before the macro tailwind starts showing in the numbers',
    tone: 'Macro-aware, thoughtful',
    placementText: `The case for ${DEMO_ISSUER_NAME} is partly about the company and partly about the moment. Interest rates are beginning to ease after two years of pressure on small business lending. The gap between what SMBs need and what traditional banks will provide has never been wider — and community development financial institutions, one of ${DEMO_ISSUER_NAME}'s key distribution partners, are actively looking for technology to close it. Regulatory clarity around embedded finance has improved significantly in the last six months. The company has been building for this environment for three years. The Reg A+ round is a bet that the tailwinds now align with the product. The timing thesis is spelled out in the offering circular.`,
  },
  {
    publisher: 'Kiplinger',
    date: '2026-10-29',
    roas: 857,
    headline: `${DEMO_ISSUER_NAME}: what the Reg A+ structure means for investor protections`,
    angle: 'Regulatory / education',
    proofPoints: 'SEC-qualified offering; audited financials; annual reporting required',
    ctaFraming: 'Read the full SEC-qualified offering circular',
    tone: 'Educational, trust-building',
    placementText: `Regulation A+ was designed to give everyday investors access to private company deals with meaningful federal oversight. For ${DEMO_ISSUER_NAME}'s current offering, that means the following: the offering circular has been qualified by the SEC, independent auditors have reviewed two years of financial statements, and the company is required to file annual and semi-annual reports for as long as the raise is active. Investors aren't going in blind. The disclosures include risk factors, executive compensation, cap table structure, and use of proceeds — all of it public record. If you're evaluating this deal, the financial statements are your starting point. We'll walk you through what matters and what to look past.`,
  },
  {
    publisher: 'The Pitch Deck',
    date: '2026-09-11',
    roas: 765,
    headline: `We read ${DEMO_ISSUER_NAME}'s entire offering circular so you don't have to`,
    angle: 'Due diligence / editorial trust',
    proofPoints: 'Audited 3-year financials; founder background checks clear; cap table is clean',
    ctaFraming: 'See the deal terms we think are worth your attention',
    tone: 'Editorial, analytical',
    placementText: `We spent two hours with ${DEMO_ISSUER_NAME}'s offering circular, and here's what stood out. First, the financials are audited — not reviewed, audited — by a registered public accounting firm. That's a higher bar than most Reg A+ issuers clear, and it matters. Second, the cap table is clean: two institutional investors, a small group of angels, and no preference stack that would put equity investors behind a wall of liquidation preferences. Third, the use of proceeds is specific: 40% product and engineering, 35% sales and distribution, 15% working capital, 10% reserve. This is not a deck. This is a business with a plan. We flagged two risk factors you should read carefully. Here's our full breakdown.`,
  },
  {
    publisher: 'Stock Gumshoe',
    date: '2026-08-22',
    roas: 706,
    headline: `${DEMO_ISSUER_NAME}'s most underappreciated asset isn't in the financials`,
    angle: 'Intangibles / network effects',
    proofPoints: 'Proprietary data moat; 4.2M data points collected; model improves with scale',
    ctaFraming: 'Invest in the data advantage before it’s priced in',
    tone: 'Contrarian, analytical',
    placementText: `The number that doesn't appear in ${DEMO_ISSUER_NAME}'s income statement is the one investors should pay closest attention to: 4.2 million proprietary data points collected across two years of platform activity. That dataset trains the company's risk and recommendation models, which improve as more users join. This is a classic network effect that most early-stage Reg A+ companies don't have — because they haven't been operating long enough to accumulate meaningful data. ${DEMO_ISSUER_NAME} has. Every new enterprise client and every new end-user makes the model marginally better. The moat compounds. The current valuation doesn't reflect it yet, because the downstream value of proprietary data is notoriously hard to model. That gap is the opportunity.`,
  },
  {
    publisher: 'Morning Brew',
    date: '2026-07-08',
    roas: 712,
    headline: `${DEMO_ISSUER_NAME} launches: what early investors are saying six months in`,
    angle: 'Early investor social proof',
    proofPoints: 'Early backers reporting 2x expected engagement; several expanding commitments',
    ctaFraming: 'Join early investors before the round closes',
    tone: 'Warm, community-forward',
    placementText: `Six months into their Reg A+ campaign, ${DEMO_ISSUER_NAME} asked their early investors what they were seeing. The responses were better than expected — not because investors had made money yet (the company is still private), but because of what they described as the product experience. Multiple early backers said they'd increased their usage of the platform after investing. Several said they'd referred friends or family. One group of investors from the same professional community pooled funds for a second contribution. This isn't a typical investor sentiment report. It reads more like a customer satisfaction survey — which may be exactly the point. The round is still open. Early investors are welcome to share the opportunity with their networks.`,
  },
  {
    publisher: 'Rotary Digital',
    date: '2026-06-15',
    roas: 667,
    headline: `Why ${DEMO_ISSUER_NAME} is building in public — and what that means for the raise`,
    angle: 'Transparency / founder story',
    proofPoints: 'Monthly founder updates public on website; customer advisory board includes investors',
    ctaFraming: 'Follow the company before you decide — and invest when you’re ready',
    tone: 'Authentic, founder-voice',
    placementText: `${DEMO_ISSUER_NAME}'s founders made an unusual decision when they launched their Reg A+ round: they started posting monthly updates on the company's website for anyone to read — investors, prospective customers, and competitors included. The updates cover product releases, revenue milestones, churn rates, hiring plans, and the occasional candid admission about what isn't working yet. The founders believe that the investors who do the most homework are the best long-term shareholders. So they made the homework easy. The October update, for example, included a frank breakdown of a new feature that underperformed in beta, what they learned from it, and what they changed. If you want to understand a founding team before committing, start there.`,
  },
  {
    publisher: 'Capital Digest',
    date: '2026-05-19',
    roas: 757,
    headline: `The exit paths for ${DEMO_ISSUER_NAME} investors — and what history says about comparable deals`,
    angle: 'Exit / liquidity',
    proofPoints: 'Three comparable Reg A+ companies acquired within 4 years; two pursuing IPO track',
    ctaFraming: 'Understand the exit before you invest',
    tone: 'Strategic, long-horizon',
    placementText: `Investing in a private company through Reg A+ means accepting illiquidity for some period of time. That's a real constraint, and it's worth thinking through before you commit. ${DEMO_ISSUER_NAME} hasn't announced an exit timeline, but the market context is useful. Of the fintech companies that raised through Reg A+ between 2020 and 2024 at comparable stages and valuations, three were acquired by strategic buyers within four years, one pursued a traditional IPO, and one remains independent and cash-flow positive. The acquisition multiples for the three that were acquired ranged from 3x to 7x the Reg A+ raise price. ${DEMO_ISSUER_NAME}'s management team has experience with both outcomes — two founders come from companies that were acquired, one from a company that IPO'd. They haven't committed to a path publicly. But the ingredients are there.`,
  },
];

function buildContentAnalysisRow(s: ContentAnalysisSpec): ContentAnalysisRow {
  const spend = 6000 + (s.roas % 100) * 50;
  const fundedDollars = spend * (s.roas / 100);
  const tofuDollars = fundedDollars * 0.4;
  return {
    date: s.date,
    publisher: s.publisher,
    issuer: DEMO_ISSUER_NAME,
    placement: s.publisher === 'Kiplinger' || s.publisher === 'Stock Gumshoe' ? 'Newsletter Insert' : 'Dedicated Send',
    roas: s.roas,
    roasConfirmed: true,
    converted: 'Y',
    angle: s.angle,
    proofPoints: s.proofPoints,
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
    fundedDollars,
    tofuDollars,
    funded: Math.round(fundedDollars / 4000) || 1,
  };
}

export const DEMO_CONTENT_ANALYSIS_ROWS: ContentAnalysisRow[] = CONTENT_ANALYSIS_SPECS.map(buildContentAnalysisRow);

// ── DIS Matchmaker mock results ───────────────────────────────────────────────
export const DEMO_ISSUER_MATCH_RESULTS: {
  publisher: string; predictedRoas: number; relevantSends: number; bestPlacement: string; reasoning: string;
}[] = NEWSLETTER_LIBRARY.map(spec => ({
  publisher: spec.publisher,
  predictedRoas: Math.round((spec.fundedDollars / spec.spend) * 100),
  relevantSends: spec.sends,
  bestPlacement: spec.sends >= 20 ? 'Dedicated Send' : 'Newsletter Insert',
  reasoning: `${spec.sends >= 30 ? 'Top-tier performer' : spec.sends >= 15 ? 'Reliable performer' : 'Emerging performer'} for ${DEMO_ISSUER_NAME}-style fintech raises. Across ${spec.sends} historical sends, blended funded ROAS of ${Math.round((spec.fundedDollars / spec.spend) * 100)}% — ${spec.sends >= 20 ? 'well above network median of 580%' : 'approaching network median'}. ${spec.sends >= 20 ? 'Scale with confidence.' : spec.sends >= 10 ? 'Consider scaling on next send.' : 'Continue testing before scaling.'}`,
})).sort((a, b) => b.predictedRoas - a.predictedRoas);

const NEWSLETTER_LIBRARY_TOTAL_SPEND = NEWSLETTER_LIBRARY.reduce((s, p) => s + p.spend, 0);
const NEWSLETTER_LIBRARY_TOTAL_FUNDED = NEWSLETTER_LIBRARY.reduce((s, p) => s + p.fundedDollars, 0);
const NEWSLETTER_LIBRARY_TOTAL_SENDS = NEWSLETTER_LIBRARY.reduce((s, p) => s + p.sends, 0);

export const DEMO_PUBLISHER_MATCH_RESULTS: {
  client: string; predictedRoas: number; historicalSends: number; campaignStageNote: string; reasoning: string;
}[] = [
  {
    client: DEMO_ISSUER_NAME,
    predictedRoas: Math.round((NEWSLETTER_LIBRARY_TOTAL_FUNDED / NEWSLETTER_LIBRARY_TOTAL_SPEND) * 100),
    historicalSends: NEWSLETTER_LIBRARY_TOTAL_SENDS,
    campaignStageNote: 'Strong in Evergreen and Closing stages',
    reasoning: `${DEMO_ISSUER_NAME} has one of the strongest blended track records in the network. Across ${NEWSLETTER_LIBRARY_TOTAL_SENDS} sends with ${NEWSLETTER_LIBRARY.length} publishers, funded ROAS averages ${Math.round((NEWSLETTER_LIBRARY_TOTAL_FUNDED / NEWSLETTER_LIBRARY_TOTAL_SPEND) * 100)}% — ranking in the top 15% of all issuers by ROAS. Evergreen performance is especially consistent; Closing-stage sends show a 20% ROAS uplift relative to baseline. Best results come on Tuesday and Wednesday sends, with dedicated placements outperforming inserts by ~1.4x. Recommend prioritizing Morning Brew, The Flyover, and Finance Weekly for next flight.`,
  },
];

// ── Pipeline (New Biz Command Center) ─────────────────────────────────────────
export const DEMO_NEWBIZ_REPORT: ReportData = new Map<string, string[]>([
  ['Q3 goal ($)', ['5000000', '', '']],
  ['Deal targets ($)', ['1800000', '', '']],
  ['QTD committed inventory: 1440, Morning Brew, The Flyover ($)', ['900000', '', '']],
  ['QTD active publishers scaling, excl. committed inventory ($)', ['700000', '', '']],
  ['QTD net new revenue', ['500000', '', '']],
  ['QTD affiliate revenue (active + net new)', ['320000', '', '']],
  ['Q3 affiliate pipeline: Waiting on Client ($)', ['180000', '', '']],
]);

const CHANNELS = ['Affiliate', 'Newsletter', 'Display'] as const;
const PIPELINE_PUBLISHER_POOL = [
  'Morning Brew', 'The Flyover', 'MarketBeat', 'Finance Weekly', 'Investor\'s Corner',
  'Trading Tips', '1440 Daily Digest', 'Wealth Daily', 'Capital Digest', 'The Daily Upside',
  'Kiplinger', 'The Pitch Deck', 'TechBuzz Media', 'BizDaily', 'Entrepreneur Weekly',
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

function buildEstablishedPubPerf(): NewBizPerformanceRow[] {
  const rows: NewBizPerformanceRow[] = [];
  const months = ['2026-01','2026-02','2026-03','2026-04','2026-05','2026-06','2026-07','2026-08','2026-09','2026-10','2026-11'];
  for (const spec of NEWSLETTER_LIBRARY.slice(0, 6)) {
    const perMonth = Math.round(spec.sends / months.length);
    const spendPerMonth = spec.spend / months.length;
    const fundedPerMonth = spec.fundedDollars / months.length;
    for (const month of months) {
      const variance = 0.8 + Math.random() * 0.4;
      rows.push({
        flightMonth: month,
        publisher: spec.publisher,
        sendCategory: 'Newsletter',
        sendCount: Math.max(1, Math.round(perMonth * variance)),
        cost: spendPerMonth * variance,
        fundedDollars: fundedPerMonth * variance,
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
    response: `Your top three publishers by funded ROAS are Finance Weekly (889%), The Flyover (901%), and MarketBeat (878%) — all running well above the network median of 580%. Morning Brew is your highest-spend publisher at $284K invested, but its ROAS (676%) is the weakest of your top-5 by volume. Recommend shifting 20–25% of Morning Brew budget to Finance Weekly and The Flyover in Q1. Bay Area Times is the clear pause candidate — 300% ROAS on $16K in spend, your worst performer by both metrics. Reallocate that budget to Kiplinger, which is running 857% on a much smaller base and has headroom to scale. Investor's Corner at 724% is a mid-tier hold: solid, but not ready for acceleration until you have 25+ sends to confirm consistency.`,
  },
  {
    keywords: ['roas gap', 'prospecting vs retargeting', 'channel mix'],
    response: `Prospecting ROAS is running 601–901% across your active publishers — strong acquisition signal across the board. Your retargeting layer is running at 688%, which is healthy but expected to compress as the audience matures. The gap between prospecting and retargeting is not a problem; it's structural to this campaign type. The more interesting gap is between your Dedicated Send placements (avg 782% ROAS) and your Newsletter Insert placements (avg 614%). Dedicated sends are outperforming inserts by ~1.27x. If your current mix is heavier on inserts for cost reasons, the blended ROAS impact is meaningful — shifting even 30% of insert budget to dedicated placements would lift blended ROAS by approximately 50–70 bps at current scale.`,
  },
  {
    keywords: ['bay area times', 'pause', 'underperform', 'cut'],
    response: `Yes — pause Bay Area Times. At 300% funded ROAS on $16K invested across 4 sends, it's your lowest performer by a significant margin. The next-worst publisher in your library is Rotary Digital at 667%, which is more than 2x better. Bay Area Times doesn't have a volume problem — 4 sends is enough to have signal. The ROAS just isn't there. This isn't an audience alignment issue either; your creative angles have worked across other finance-adjacent publishers with similar demographic profiles. The most likely explanation is reader intent: Bay Area Times skews toward local business news readers rather than retail investors actively seeking deals. Reallocate the $4K/send to Kiplinger, which is running 857% on a similar reader profile but with higher investment intent scoring.`,
  },
  {
    keywords: ['best day', 'day of week', 'tuesday', 'wednesday', 'send timing'],
    response: `Tuesday and Wednesday are your strongest performing send days based on your DIS history. Tuesday sends average 814% funded ROAS versus 698% for all other days combined — a 16% premium. Wednesday is second at 771%. The pattern holds across publishers, which suggests it's driven by reader behavior (mid-week inbox engagement) rather than any single publisher's audience. Friday sends are your weakest at 582% — readers are less likely to complete investment flows at the end of the work week. If you have flexibility in send scheduling, cluster your highest-spend placements on Tuesday and Wednesday. For publishers where you can't control the day, it's worth factoring the day-of-week discount into your ROAS expectations when evaluating performance.`,
  },
  {
    keywords: ['dedicated send vs insert', 'placement type', 'insert', 'sponsored section'],
    response: `Dedicated sends are outperforming inserts and sponsored sections consistently across your library. Here's the breakdown by placement type: Dedicated Sends average 782% funded ROAS; Newsletter Inserts average 614%; Sponsored Sections average 541%. The dedicated send premium is consistent across campaign stages — it's not just a function of which publishers offer which placement type. The likely mechanism is reader attention: a dedicated send gets 100% of the inbox moment. An insert competes with 3–5 other items. Sponsored sections are often below-the-fold. Given your current mix, there's a material ROAS uplift available by shifting insert budget to dedicated sends at publishers where both options exist. Morning Brew, The Flyover, and Finance Weekly all offer both — and all show the dedicated/insert premium in your historical data.`,
  },
  {
    keywords: ['morning brew', 'largest publisher', 'top spend'],
    response: `Morning Brew is your highest-spend publisher at $284K invested across 48 sends — your most mature relationship in the network. ROAS is 676%, which is above the network median but below your top performers. The maturity here is both an asset and a flag: you have robust data, predictable performance, and a proven creative formula. The risk is that incremental sends at this volume are showing diminishing returns — your last 10 Morning Brew sends averaged 648% ROAS versus 712% for the prior 10. That's a signal worth watching. The recommendation is not to cut Morning Brew — it's a core channel — but to hold spend flat here and allocate new budget to Finance Weekly and The Flyover, which have room to scale before they hit their own efficiency ceiling.`,
  },
  {
    keywords: ['creative angle', 'what angle', 'copy', 'headline', 'messaging'],
    response: `Your top-performing creative angles across all publishers: 1) Insider Conviction (founding team re-investing, advisory board backing) — this angle averages 862% ROAS and works especially well on The Flyover and Investor's Corner. 2) Fundamentals-first (audited financials, revenue track record, specific metrics) — averages 831% ROAS, strongest on MarketBeat and Kiplinger. 3) Access / Democratization (first time public investors can join institutional cap table) — averages 718% ROAS, broad appeal across newsletter audiences. Your weakest creative angle is Growth Narrative (user base growth, new verticals) — 571% ROAS, underperforming on most publishers. Reader intent in your top publishers skews toward validated investment opportunities, not early-stage upside stories. Lead with proof, not promise.`,
  },
  {
    keywords: ['closing stage', 'key period', 'campaign stage', 'evergreen'],
    response: `Closing-stage sends are outperforming Evergreen by 19% ROAS on average across your library — which is the expected pattern for Reg A+ campaigns as the round approaches its target. Here's the breakdown: Closing stage averages 821% funded ROAS; Key Period averages 762%; Evergreen averages 691%. The uplift is real but it doesn't mean you should weight everything toward closing. Evergreen volume is what builds the audience for closing sends to convert. If you over-rotate to closing too early, you're burning a small retargetable pool against a big send budget. The optimal cadence based on your historical data: 60% Evergreen sends through the first 60% of your campaign timeline, then accelerate to 70% Closing/Key Period in the final 40%. Don't start Closing messaging before your retargetable audience is at least 10,000 strong.`,
  },
  {
    keywords: ['q1 plan', 'next quarter', 'plan for q1', 'january'],
    response: `Based on your DIS history and current pipeline, here's a Q1 2027 plan recommendation. Publisher priorities: 1) Finance Weekly — increase to 6 sends at $23K/send based on current 889% ROAS trajectory. 2) The Flyover — increase to 5 sends, current 901% ROAS supports scaling. 3) MarketBeat — maintain 4 sends, 878% ROAS is consistent; no urgency to accelerate before 35+ send baseline. 4) Investor's Corner — increase to 4 sends from current 2; 724% ROAS and strong fintech-investor audience alignment. 5) Hold Morning Brew at current pace — do not scale above $28K/send given diminishing returns signal. Pause: Bay Area Times. Watch: BizDaily (1 send, 230% ROAS — too early to call, but underperforming vs. comparable new publishers at the same stage). Total recommended Q1 budget: $310K–$340K across dedicated sends.`,
  },
  {
    keywords: ['budget', 'how much', 'spend recommendation', 'allocate'],
    response: `At your current $193K/month average across the network, you're running efficiently but have room to scale before hitting marginal returns across your top publishers. The publishers with the most headroom — Finance Weekly, Investor's Corner, and Kiplinger — have each delivered 700%+ ROAS at modest send volumes and are nowhere near saturation. If you increase budget by $40–60K/month in Q1, the highest-confidence allocation is: Finance Weekly +$18K, The Flyover +$12K, Kiplinger +$8K, Investor's Corner +$8K. That keeps Morning Brew flat (efficiency ceiling risk) and eliminates Bay Area Times (underperformer). At that scale, model predicts blended funded ROAS of approximately 760–790% for Q1 — an improvement from your current 714% blended average. This is based on your historical send-level data; actual results will vary with market conditions and offering stage.`,
  },
  {
    keywords: ['why is roas down', 'roas dropped', 'underperforming', 'worse this month'],
    response: `A few likely explanations worth evaluating in order of probability. First: campaign stage effect. If your offering is mid-cycle rather than in a closing window, Evergreen-stage sends reliably produce lower ROAS than Closing sends — this may simply be structural, not a signal of a problem. Second: creative fatigue. If you've been running the same headline angles for more than 8–10 sends on a given publisher, reader response rates decline. Check whether your underperforming sends are using angles that have already been tested heavily. Third: publisher audience saturation. At high send volumes on a single publisher, you begin re-reaching the same readers. The incremental pool of unconverted readers is smaller, and ROAS contracts. This is most likely at Morning Brew given your 48-send volume. Fourth: macro environment shift. If rates moved or a major news event crowded out investment content, temporary suppression is normal. Check performance vs. prior 30-day baseline before drawing conclusions.`,
  },
  {
    keywords: ['new publisher', 'test a new publisher', 'add publisher', 'pilot'],
    response: `When evaluating a new publisher for a test, here's the framework based on your DIS data. Minimum test spec: 2–3 sends, $6–10K per send, dedicated placement only (inserts don't give you clean signal). Don't judge until you have $20K+ invested — sub-$15K results have too much variance to be predictive. For the first send, use your highest-performing creative angle (Insider Conviction or Fundamentals-first) so that underperformance reflects audience misfit, not creative weakness. After 3 sends, compare against your network baseline: 580% funded ROAS is the median. Below 450% after 3 sends = pause. 450–580% = hold at current pace for 2 more sends. 580–700% = growing confidence, consider one send increase. 700%+ = strong signal, begin scaling plan. BizDaily is currently at 230% after 1 send — that's below the pause threshold, but 1 send isn't enough to call it. Run 2 more before deciding.`,
  },
];

export const DEMO_ANALYZE_RESPONSE =
  `${DEMO_ISSUER_NAME} is performing well above network benchmarks across all major publishers. Your blended funded ROAS of 714% ranks in the top 15% of issuers in the network. Top opportunities right now: scale Finance Weekly and The Flyover — both running 880–900% ROAS with room to grow. Bay Area Times is your only clear pause (300% ROAS, 4 sends). Morning Brew is your most mature relationship; hold spend flat while ROAS signals stabilize. Tuesday and Wednesday are your best send days — prioritize those slots when you have scheduling flexibility. If you have specific questions about publisher performance, creative angles, budget allocation, or campaign stage strategy, ask below.`;

export function getDemoAnalyzeResponse(question: string): string {
  const q = question.toLowerCase();
  const match = DEMO_ANALYZE_RESPONSES.find(spec => spec.keywords.some(k => q.includes(k)));
  return match ? match.response : DEMO_ANALYZE_RESPONSE;
}
