// Fixture data for DEMO_MODE (see lib/demo.ts) — one fake issuer, "Apex Capital", used so the
// app can be deployed publicly as a portfolio demo without touching Looker, Google Sheets,
// HubSpot, Meta, or Anthropic, and without exposing any real DealMaker client data.
import type { AccountConfig, SheetRow, SheetMetrics, GeoRow, AgeRow, PartnershipRow } from './sheets';
import type { DisRow } from './dis';
import type { TrackerRow, StageLogRow, FirstRunRow, RevenueMonthRow, ReportData } from './newbiz';
import type { NewBizPerformanceRow, SponsoredPerformanceRow } from './looker';

export const DEMO_PORTAL_ID = '9999';

export const DEMO_ACCOUNT: AccountConfig = {
  id: `portal_${DEMO_PORTAL_ID}`,
  name: 'Apex Capital',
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

// ── Paid media sheet mock (matches the universal parser output — lib/sheets.ts SheetRow) ──
const DEMO_CHANNELS: Record<string, SheetMetrics> = {
  Prospecting: { spend: 142800, traffic: 48200, starts: 3840, tofu: 1920, tofuDollars: 384000, funded: 192, fundedDollars: 768000, pixelFundedDollars: 0, pixelFunded: 0 },
  Retargeting: { spend: 38400, traffic: 18600, starts: 2790, tofu: 1116, tofuDollars: 223200, funded: 148, fundedDollars: 592000, pixelFundedDollars: 0, pixelFunded: 0 },
  Email:       { spend: 12000, traffic: 22400, starts: 1792, tofu: 896,  tofuDollars: 89600,  funded: 72,  fundedDollars: 144000, pixelFundedDollars: 0, pixelFunded: 0 },
};

const DEMO_DAILY_ROW: SheetRow = {
  date: '12/1/26',
  actuals: sumMetrics(Object.values(DEMO_CHANNELS)),
  forecast: emptyMetrics(),
  snapshot: emptyMetrics(),
  channels: DEMO_CHANNELS,
};

const DEMO_GEO: GeoRow[] = [];
const DEMO_AGE: AgeRow[] = [];

export const DEMO_SHEETS_DATA: { daily: SheetRow[]; forecast: SheetRow[]; geo: GeoRow[]; age: AgeRow[] } = {
  daily: [DEMO_DAILY_ROW],
  forecast: [],
  geo: DEMO_GEO,
  age: DEMO_AGE,
};

// ── Ad network sends (Partnerships / Send Log — 10 rows, mix of publishers) ────────────────
interface AdNetworkSendSpec {
  publisher: string;
  date: string; // M/D/YY
  category: string;
  spend: number;
  traffic: number;
  funded: number;
  fundedDollars: number;
  roas: number; // already a percentage, e.g. 676 = 676%
}

const AD_NETWORK_SENDS: AdNetworkSendSpec[] = [
  { publisher: 'Morning Brew',       date: '11/1/26',  category: 'Prospecting', spend: 28400, traffic: 12400, funded: 48, fundedDollars: 192000, roas: 676 },
  { publisher: 'The Flyover',        date: '11/3/26',  category: 'Prospecting', spend: 14200, traffic: 8200,  funded: 32, fundedDollars: 128000, roas: 901 },
  { publisher: '1440 Daily Digest',  date: '11/5/26',  category: 'Prospecting', spend: 18600, traffic: 9800,  funded: 28, fundedDollars: 112000, roas: 602 },
  { publisher: 'Kiplinger',          date: '11/8/26',  category: 'Remnant',     spend: 8400,  traffic: 4200,  funded: 18, fundedDollars: 72000,  roas: 857 },
  { publisher: 'Trading Tips',       date: '11/10/26', category: 'Committed',  spend: 22000, traffic: 11000, funded: 42, fundedDollars: 168000, roas: 764 },
  { publisher: 'Stock Gumshoe',      date: '11/12/26', category: 'Remnant',     spend: 6800,  traffic: 3400,  funded: 12, fundedDollars: 48000,  roas: 706 },
  { publisher: 'Bay Area Times',     date: '11/15/26', category: 'Committed',  spend: 4200,  traffic: 2100,  funded: 4,  fundedDollars: 16000,  roas: 381 },
  { publisher: 'MarketBeat',         date: '11/18/26', category: 'Prospecting', spend: 16400, traffic: 8200,  funded: 36, fundedDollars: 144000, roas: 878 },
  { publisher: 'The Daily Upside',   date: '11/20/26', category: 'Committed',  spend: 12800, traffic: 6400,  funded: 22, fundedDollars: 88000,  roas: 688 },
  { publisher: 'Rotary Digital',     date: '11/22/26', category: 'Remnant',     spend: 9600,  traffic: 4800,  funded: 16, fundedDollars: 64000,  roas: 667 },
];

function buildPartnershipRow(s: AdNetworkSendSpec): PartnershipRow {
  const starts = Math.round(s.traffic * 0.25);
  const tofuCount = Math.round(starts * 0.5);
  const tofuAmount = Math.round(s.fundedDollars * 0.5);
  return {
    date: s.date,
    publisher: s.publisher,
    placement: 'Dedicated Send',
    sendCategory: s.category,
    previewUrl: '',
    headline: `${s.publisher} x Apex Capital`,
    spend: s.spend,
    fundedDollars: s.fundedDollars,
    roas: s.roas,
    traffic: s.traffic,
    starts,
    tofuAmount,
    tofuCount,
    funded: s.funded,
    costPerFunded: s.funded > 0 ? s.spend / s.funded : 0,
    tofuToFundedPct: tofuCount > 0 ? (s.funded / tofuCount) * 100 : 0,
    fundedDollarPct: tofuAmount > 0 ? (s.fundedDollars / tofuAmount) * 100 : 0,
    tofuRoas: s.spend > 0 ? (tofuAmount / s.spend) * 100 : 0,
  };
}

export const DEMO_PARTNERSHIP_ROWS: PartnershipRow[] = AD_NETWORK_SENDS.map(buildPartnershipRow);

// ── Newsletter Library mock (5 publishers, aggregated into individual send rows) ───────────
interface NewsletterLibrarySpec {
  publisher: string;
  sends: number;
  spend: number;
  fundedDollars: number;
}

const NEWSLETTER_LIBRARY: NewsletterLibrarySpec[] = [
  { publisher: 'Morning Brew',      sends: 24, spend: 142000, fundedDollars: 892000 },
  { publisher: 'The Flyover',       sends: 18, spend: 84000,  fundedDollars: 612000 },
  { publisher: 'MarketBeat',        sends: 16, spend: 76000,  fundedDollars: 498000 },
  { publisher: 'Trading Tips',      sends: 14, spend: 68000,  fundedDollars: 388000 },
  { publisher: '1440 Daily Digest', sends: 12, spend: 52000,  fundedDollars: 312000 },
];

const DIS_BASE_DATE = new Date(2026, 7, 1); // Aug 1, 2026

function buildDisRows(spec: NewsletterLibrarySpec): DisRow[] {
  const perSendSpend = spec.spend / spec.sends;
  const perSendFunded = spec.fundedDollars / spec.sends;
  const fundedRoas = perSendSpend > 0 ? (perSendFunded / perSendSpend) * 100 : 0;
  const spacingDays = Math.max(1, Math.floor(120 / spec.sends));
  const rows: DisRow[] = [];
  for (let i = 0; i < spec.sends; i++) {
    const d = new Date(DIS_BASE_DATE);
    d.setDate(d.getDate() + i * spacingDays);
    const isoDate = d.toISOString().slice(0, 10);
    const date = `${d.getMonth() + 1}/${d.getDate()}/${String(d.getFullYear()).slice(2)}`;
    const traffic = Math.round(perSendSpend / 3);
    const starts = Math.round(traffic * 0.2);
    const tofuCount = Math.round(starts * 0.5);
    const tofuDollars = Math.round(perSendFunded * 0.4);
    const funded = Math.round(perSendFunded / 4000) || 1;
    rows.push({
      client: 'Apex Capital',
      date,
      isoDate,
      portalId: DEMO_PORTAL_ID,
      publisher: spec.publisher,
      placement: 'Dedicated Send',
      sendCategory: 'Ongoing',
      pdfUrl: undefined,
      spend: perSendSpend,
      traffic,
      starts,
      tofuCount,
      tofuDollars,
      funded,
      fundedDollars: perSendFunded,
      cpFunded: funded > 0 ? perSendSpend / funded : 0,
      tofuRoas: perSendSpend > 0 ? (tofuDollars / perSendSpend) * 100 : 0,
      fundedRoas,
      dayOfWeek: d.toLocaleDateString('en-US', { weekday: 'long' }),
      month: d.toLocaleDateString('en-US', { month: 'long' }),
      year: String(d.getFullYear()),
      campaignStage: 'Evergreen',
      costPerFunded: funded > 0 ? perSendSpend / funded : 0,
      tofuToFundedPct: tofuCount > 0 ? (funded / tofuCount) * 100 : 0,
      fundedDollarPct: tofuDollars > 0 ? (perSendFunded / tofuDollars) * 100 : 0,
    });
  }
  return rows;
}

export const DEMO_DIS_ROWS: DisRow[] = NEWSLETTER_LIBRARY.flatMap(buildDisRows);
export const DEMO_DIS_PUBLISHERS: string[] = NEWSLETTER_LIBRARY.map(p => p.publisher).sort();
export const DEMO_DIS_CLIENTS: string[] = ['Apex Capital'];

// ── Pipeline (New Biz Command Center) mock ─────────────────────────────────────────────────
// FY27 Q3 (Oct–Dec 2026) — goal $5,000,000, booked $2,100,000 (900K committed inventory +
// 700K active publishers scaling + 500K net new revenue, reconciling with the report labels
// NewBizTab reads directly — see lib/newbiz.ts's ExecutiveLens usage).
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
  'Morning Brew', 'The Flyover', 'MarketBeat', 'Trading Tips', '1440 Daily Digest',
  'Kiplinger', 'Stock Gumshoe', 'Bay Area Times', 'The Daily Upside', 'Rotary Digital',
];
const LATE_STAGE_CYCLE = ['Negotiating', 'Contract Review', 'Planning/Pitching'] as const;
const GO_LIVE_MONTHS: { label: string; date: Date }[] = [
  { label: 'Oct 2026', date: new Date(2026, 9, 1) },
  { label: 'Nov 2026', date: new Date(2026, 10, 1) },
  { label: 'Dec 2026', date: new Date(2026, 11, 1) },
];
const LAST_UPDATED_POOL = ['2026-11-28', '2026-12-01', '2026-12-03', '2026-12-05', '2026-12-07'].map(s => new Date(s));

interface PipelineDealSpec {
  owner: string;
  estValue: number;
  stuck?: boolean; // TechBuzz Media — 14 days in Contract Review
}

const SARAH_DEALS: PipelineDealSpec[] = [
  { owner: 'Sarah Chen', estValue: 60000, stuck: true },
  { owner: 'Sarah Chen', estValue: 120000 },
  { owner: 'Sarah Chen', estValue: 110000 },
  { owner: 'Sarah Chen', estValue: 100000 },
  { owner: 'Sarah Chen', estValue: 95000 },
  { owner: 'Sarah Chen', estValue: 90000 },
  { owner: 'Sarah Chen', estValue: 85000 },
  { owner: 'Sarah Chen', estValue: 90000 },
  { owner: 'Sarah Chen', estValue: 90000 },
];
const MARCUS_DEALS: PipelineDealSpec[] = [
  { owner: 'Marcus T.', estValue: 110000 },
  { owner: 'Marcus T.', estValue: 100000 },
  { owner: 'Marcus T.', estValue: 95000 },
  { owner: 'Marcus T.', estValue: 90000 },
  { owner: 'Marcus T.', estValue: 85000 },
  { owner: 'Marcus T.', estValue: 80000 },
  { owner: 'Marcus T.', estValue: 60000 },
];
const PRIYA_DEALS: PipelineDealSpec[] = [
  { owner: 'Priya K.', estValue: 120000 },
  { owner: 'Priya K.', estValue: 110000 },
  { owner: 'Priya K.', estValue: 100000 },
  { owner: 'Priya K.', estValue: 90000 },
  { owner: 'Priya K.', estValue: 60000 },
];

const ALL_DEALS: PipelineDealSpec[] = [...SARAH_DEALS, ...MARCUS_DEALS, ...PRIYA_DEALS];

function buildTrackerRows(): TrackerRow[] {
  return ALL_DEALS.map((d, i) => {
    const publisher = d.stuck ? 'TechBuzz Media' : PIPELINE_PUBLISHER_POOL[i % PIPELINE_PUBLISHER_POOL.length];
    const channel = CHANNELS[i % CHANNELS.length];
    const goLive = GO_LIVE_MONTHS[i % GO_LIVE_MONTHS.length];
    const lastUpdated = LAST_UPDATED_POOL[i % LAST_UPDATED_POOL.length];
    const stage: string = d.stuck ? 'Contract Review' : LATE_STAGE_CYCLE[i % LATE_STAGE_CYCLE.length];
    const row: TrackerRow = {
      owner: d.owner,
      publisher,
      channel,
      stage,
      estValue: d.estValue,
      targetGoLive: goLive.label,
      targetGoLiveDate: goLive.date,
      notes: d.stuck ? 'Stuck on legal redlines' : '',
      lastUpdated,
      updatedBy: d.owner,
      wonFirstLiveMonth: '',
      wonFirstMonthValue: 0,
      closedWonMonth: '',
      closedWonMonthDate: null,
      daysInContractReview: stage === 'Contract Review' ? (d.stuck ? 14 : 4) : null,
      deadReason: '',
      planningStatus: 'Waiting on Client',
    };
    return row;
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
    details: '',
    changedBy: t.owner,
  }));
}

export const DEMO_NEWBIZ_STAGE_LOG: StageLogRow[] = buildStageLogRows();

// 4 new publishers this quarter (FY27 Q3)
const NEW_PUBLISHERS = ['Finance Weekly', 'Wealth Daily', 'The Pitch Deck', 'Capital Digest'];
const NEW_PUB_FIRST_RUN_DATES = [new Date(2026, 9, 10), new Date(2026, 9, 25), new Date(2026, 10, 12), new Date(2026, 11, 2)];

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
    lateMonthActivation: false,
    statusThisQuarter: 'Active',
    raw: {},
  };
});

// perf — new-publisher performance (drives newPublishers()'s scale tier) plus a couple of
// months for the 5 established Newsletter Library publishers (drives cohorts()).
const NEW_PUB_PERF: NewBizPerformanceRow[] = [
  { flightMonth: '2026-10', publisher: 'Finance Weekly', sendCategory: 'Newsletter', sendCount: 2, cost: 18000, fundedDollars: 72000 },  // 400% — Scale now
  { flightMonth: '2026-10', publisher: 'Wealth Daily',    sendCategory: 'Newsletter', sendCount: 2, cost: 12000, fundedDollars: 30000 },  // 250% — Scale
  { flightMonth: '2026-11', publisher: 'The Pitch Deck',  sendCategory: 'Newsletter', sendCount: 1, cost: 9000,  fundedDollars: 14400 },  // 160% — Hold
  { flightMonth: '2026-12', publisher: 'Capital Digest',  sendCategory: 'Newsletter', sendCount: 1, cost: 3000,  fundedDollars: 9000 },   // 300% but spend < $5K — Too early
];

function buildEstablishedPubPerf(): NewBizPerformanceRow[] {
  const rows: NewBizPerformanceRow[] = [];
  for (const spec of NEWSLETTER_LIBRARY) {
    const halfSpend = spec.spend / 2;
    const halfFunded = spec.fundedDollars / 2;
    const halfSends = Math.round(spec.sends / 2);
    rows.push({ flightMonth: '2026-10', publisher: spec.publisher, sendCategory: 'Newsletter', sendCount: halfSends, cost: halfSpend, fundedDollars: halfFunded });
    rows.push({ flightMonth: '2026-11', publisher: spec.publisher, sendCategory: 'Newsletter', sendCount: spec.sends - halfSends, cost: halfSpend, fundedDollars: halfFunded });
  }
  return rows;
}

export const DEMO_NEWBIZ_PERF: NewBizPerformanceRow[] = [...NEW_PUB_PERF, ...buildEstablishedPubPerf()];
export const DEMO_NEWBIZ_SPONSORED: SponsoredPerformanceRow[] = [];

// Net new revenue by month, Jan–Nov 2026 (in $K per the spec, stored here in dollars)
const NET_NEW_BY_MONTH: { month: string; netNewK: number }[] = [
  { month: 'Jan', netNewK: 180 }, { month: 'Feb', netNewK: 220 }, { month: 'Mar', netNewK: 290 },
  { month: 'Apr', netNewK: 260 }, { month: 'May', netNewK: 310 }, { month: 'Jun', netNewK: 380 },
  { month: 'Jul', netNewK: 340 }, { month: 'Aug', netNewK: 420 }, { month: 'Sep', netNewK: 380 },
  { month: 'Oct', netNewK: 290 }, { month: 'Nov', netNewK: 210 },
];

export const DEMO_NEWBIZ_REVENUE_MONTHS: RevenueMonthRow[] = NET_NEW_BY_MONTH.map(({ month, netNewK }) => ({
  month,
  categories: { 'Net new': netNewK * 1000, Total: netNewK * 1000 },
}));

// ── AI Analysis canned response ─────────────────────────────────────────────────────────────
export const DEMO_ANALYZE_RESPONSE =
  'Apex Capital is performing well above network benchmarks. The Flyover and MarketBeat are your strongest performers at 901% and 878% ROAS respectively. Consider scaling spend on both — currently underweight relative to Morning Brew. Bay Area Times is underperforming at 381%; recommend pausing or reducing to remnant only.';
