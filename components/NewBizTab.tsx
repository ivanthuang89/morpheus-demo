'use client';

import { useEffect, useRef, useState } from 'react';
import { Bar } from 'react-chartjs-2';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  BarElement,
  Tooltip,
  Legend,
  type TooltipItem,
} from 'chart.js';
import { Card, ControlStrip, PageHeader, DataTable, KPITile, Button, Tab, TabGroup, SearchableSelect, Skeleton, roasColor, useCountUp } from '@/components/ds';
import type { DataTableColumn, TabGroupOption } from '@/components/ds';
import { useDeepLink } from '@/lib/urlState';
import {
  goalGaps,
  weekOverWeek,
  newPublishers,
  pipelineByManager,
  pipelineByChannel,
  dealsList,
  cohorts,
  LATE_STAGES,
  reportNumber,
  reportDate as reportDateOf,
  reportString,
  type ReportData,
  type TrackerRow,
  type StageLogRow,
  type FirstRunRow,
  type RevenueMonthRow,
  type QuarterBounds,
  type ScaleTier,
  type NewPublisherPerformance,
  type PipelineGroup,
  type DealListItem,
  type Cohort,
} from '@/lib/newbiz';
import type { NewBizPerformanceRow, SponsoredPerformanceRow } from '@/lib/looker';

ChartJS.register(CategoryScale, LinearScale, BarElement, Tooltip, Legend);

// ── Response shapes — dates arrive from JSON as ISO strings, revived to Date below ────────────

type RawTrackerRow = Omit<TrackerRow, 'targetGoLiveDate' | 'lastUpdated' | 'closedWonMonthDate'> & {
  targetGoLiveDate: string | null;
  lastUpdated: string | null;
  closedWonMonthDate: string | null;
};

type RawStageLogRow = Omit<StageLogRow, 'date'> & { date: string | null };

type RawFirstRunRow = Omit<FirstRunRow, 'firstRunDate' | 'newFrom' | 'newThrough' | 'raw'> & {
  firstRunDate: string | null;
  newFrom: string | null;
  newThrough: string | null;
};

type RawQuarter = Omit<QuarterBounds, 'start' | 'end'> & { start: string; end: string };

interface RawNewBizResponse {
  report: Record<string, string[]>;
  tracker: RawTrackerRow[];
  stageLog: RawStageLogRow[];
  firstRun: RawFirstRunRow[];
  revenueMonths: RevenueMonthRow[];
  perf: NewBizPerformanceRow[];
  sponsored: SponsoredPerformanceRow[];
  quarter: RawQuarter;
}

interface NewBizData {
  report: ReportData;
  tracker: TrackerRow[];
  stageLog: StageLogRow[];
  firstRun: FirstRunRow[];
  revenueMonths: RevenueMonthRow[];
  perf: NewBizPerformanceRow[];
  sponsored: SponsoredPerformanceRow[];
  quarter: QuarterBounds;
}

function toDate(s: string | null): Date | null {
  return s ? new Date(s) : null;
}

function reviveData(raw: RawNewBizResponse): NewBizData {
  return {
    report: new Map(Object.entries(raw.report)),
    tracker: raw.tracker.map(r => ({
      ...r,
      targetGoLiveDate: toDate(r.targetGoLiveDate),
      lastUpdated: toDate(r.lastUpdated),
      closedWonMonthDate: toDate(r.closedWonMonthDate),
    })),
    stageLog: raw.stageLog.map(r => ({ ...r, date: toDate(r.date) })),
    // raw: {} — the API route strips this field before the client ever sees it (see
    // app/api/new-biz/route.ts); nothing on this tab reads .raw.
    firstRun: raw.firstRun.map(r => ({
      ...r,
      firstRunDate: toDate(r.firstRunDate),
      newFrom: toDate(r.newFrom),
      newThrough: toDate(r.newThrough),
      raw: {},
    })),
    revenueMonths: raw.revenueMonths,
    perf: raw.perf,
    sponsored: raw.sponsored,
    quarter: { ...raw.quarter, start: new Date(raw.quarter.start), end: new Date(raw.quarter.end) },
  };
}

// ── Formatting ──────────────────────────────────────────────────────────────────

function fmtC(n: number): string {
  return '$' + Math.round(n).toLocaleString('en-US');
}
function fmtN(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}
function fmtDate(d: Date): string {
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function cssVar(name: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

// A4/B5 scale-decision pill — data-quality signal, so it reads from the same semantic palette
// roasColor does (never the accent token — accent is structure/interaction only, A5).
function scaleTierClass(tier: ScaleTier): string {
  if (tier === 'Scale now' || tier === 'Scale') return 'text-positive';
  if (tier === 'Hold') return 'text-warning';
  if (tier === 'Fix or cut') return 'text-negative';
  return 'text-text-tertiary'; // 'Too early' — an honesty label (A5), not a quality judgment
}

function ScaleTierPill({ tier }: { tier: ScaleTier }) {
  return (
    <span className={`text-micro font-semibold uppercase tracking-wide px-2 py-0.5 rounded-full bg-surface-raised ${scaleTierClass(tier)}`}>
      {tier}
    </span>
  );
}

const TIER_RANK: Record<ScaleTier, number> = { 'Scale now': 0, Scale: 1, Hold: 2, 'Fix or cut': 3, 'Too early': 4 };

// Shared "new publisher returns" columns — Executive's table and Team's "Where to scale spend"
// render the identical shape, just with different row sets/sort order.
function buildNewPubColumns(channelByPublisher: Map<string, string>): DataTableColumn<NewPublisherPerformance>[] {
  return [
    { key: 'publisher', header: 'Publisher', truncate: true, width: '220px', render: p => p.publisher },
    { key: 'channel', header: 'Channel', truncate: true, width: '130px', render: p => channelByPublisher.get(p.publisher.toLowerCase()) ?? '—' },
    { key: 'spend', header: 'Spend', numeric: true, width: '110px', render: p => fmtC(p.spend) },
    { key: 'fundedDollars', header: 'Funded $', numeric: true, width: '110px', render: p => fmtC(p.fundedDollars) },
    {
      key: 'roasPct',
      header: 'ROAS',
      numeric: true,
      width: '90px',
      render: p => <span className={`font-semibold ${roasColor(p.roasPct)}`}>{Math.round(p.roasPct)}%</span>,
    },
    { key: 'tier', header: 'Scale decision', align: 'center', width: '140px', render: p => <ScaleTierPill tier={p.tier} /> },
  ];
}

// First value (lowercased publisher) wins — these are best-effort display lookups against
// Tracker, not an authoritative per-publisher registry.
function buildFieldByPublisher(tracker: TrackerRow[], field: 'channel' | 'owner'): Map<string, string> {
  const map = new Map<string, string>();
  for (const t of tracker) {
    const key = t.publisher.toLowerCase();
    const value = field === 'channel' ? t.channel : t.owner;
    if (value && !map.has(key)) map.set(key, value);
  }
  return map;
}

// Shared "pipeline by X" table (B7: pipeline by manager, pipeline by channel) — same shape,
// grouped by a different TrackerRow field (see lib/newbiz.ts's pipelineByManager/pipelineByChannel).
function buildPipelineColumns(keyHeader: string): DataTableColumn<PipelineGroup>[] {
  // Fixed, narrow width for every stage count column — these are all 1-2 digit counts, the
  // "main offender" the padding/width audit called out (values floating at variable widths).
  const stageColumns: DataTableColumn<PipelineGroup>[] = STAGE_DISPLAY_ORDER.map(stage => ({
    key: `stage-${stage}`,
    header: stage,
    numeric: true,
    width: '110px',
    render: (g: PipelineGroup) => fmtN(g.countsByStage[stage] ?? 0),
  }));
  return [
    { key: 'key', header: keyHeader, truncate: true, width: '140px', render: g => g.key },
    ...stageColumns,
    { key: 'estValueSum', header: 'Est. Value (late stage)', numeric: true, width: '150px', render: g => fmtC(g.estValueSum) },
    { key: 'wonValue', header: 'Won $', numeric: true, width: '110px', render: g => fmtC(g.wonValue) },
    {
      key: 'noEstimateCount',
      header: 'No estimate',
      numeric: true,
      width: '110px',
      render: g => g.noEstimateCount > 0 ? <span className="text-warning">{g.noEstimateCount}</span> : '—',
    },
    {
      key: 'stuckCount',
      header: 'Stuck 14+ days',
      numeric: true,
      width: '110px',
      render: g => g.stuckCount > 0 ? <span className="text-warning">{g.stuckCount}</span> : '—',
    },
  ];
}

// ── Loading / error placeholders ─────────────────────────────────────────────────

function SkeletonKPITile() {
  return (
    <Card className="flex flex-col items-center justify-center gap-2 p-4">
      <Skeleton className="h-3 w-14" />
      <Skeleton className="h-7 w-20" />
    </Card>
  );
}

function LoadingState() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-6 w-48" />
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        {[0, 1, 2, 3].map(i => <SkeletonKPITile key={i} />)}
      </div>
      <Card>
        <Skeleton className="h-24 w-full" />
      </Card>
      <Card>
        <Skeleton className="h-40 w-full" />
      </Card>
    </div>
  );
}

// ── Lens ───────────────────────────────────────────────────────────────────────

type Lens = 'executive' | 'team' | 'by-manager';

const LENS_OPTIONS: TabGroupOption<Lens>[] = [
  { value: 'executive', label: 'Executive' },
  { value: 'team', label: 'Team' },
  { value: 'by-manager', label: 'By manager' },
];

// ── Executive lens ───────────────────────────────────────────────────────────────

interface WeekOverWeekRow {
  stage: string;
  thisWeek: number;
  lastWeek: number;
  change: number;
}

const STAGE_DISPLAY_ORDER = ['Outreach', 'Negotiating', 'Contract Review', 'Planning/Pitching', 'Won', 'Dead'];

// ── Cohorts + copy-for-Slack (B5 cohorts, B6 guardrail, B8 Executive thread) ──────

interface CohortRow extends Cohort {
  roasPct: number; // lifetimeFundedDollars / lifetimeSpend * 100 — recomputed here, never summed from per-row ROAS
}

function buildCohortRows(cohortList: Cohort[]): CohortRow[] {
  return cohortList.map(c => ({ ...c, roasPct: c.lifetimeSpend > 0 ? (c.lifetimeFundedDollars / c.lifetimeSpend) * 100 : 0 }));
}

const cohortColumns: DataTableColumn<CohortRow>[] = [
  { key: 'quarterLabel', header: 'Cohort', width: '110px', render: c => c.quarterLabel },
  { key: 'publishers', header: 'Publishers', numeric: true, width: '100px', render: c => fmtN(c.publishers.length) },
  { key: 'lifetimeSpend', header: 'Lifetime Spend', numeric: true, width: '130px', render: c => fmtC(c.lifetimeSpend) },
  { key: 'lifetimeFundedDollars', header: 'Lifetime Funded $', numeric: true, width: '150px', render: c => fmtC(c.lifetimeFundedDollars) },
  {
    key: 'roasPct',
    header: 'ROAS',
    numeric: true,
    width: '90px',
    render: c => <span className={`font-semibold ${roasColor(c.roasPct)}`}>{Math.round(c.roasPct)}%</span>,
  },
  {
    key: 'launch',
    header: 'Launch quarter (spend / funded)',
    align: 'right',
    width: '200px',
    render: c => c.showLaunchSubtotal
      ? `${fmtC(c.launchQuarterSpend)} / ${fmtC(c.launchQuarterFundedDollars)}`
      : <span className="text-text-tertiary">—</span>,
  },
  {
    key: 'note',
    header: 'Note',
    truncate: true,
    width: '260px',
    render: c => c.dominantPublisherNote ?? <span className="text-text-tertiary">—</span>,
  },
];

// B8: "Executive thread: new publishers this quarter plus cohorts plus the funded-basis
// footnote. In morpheus, build this live from B3/B5 instead of reading the Command Center cell."
function buildExecutiveThread(newPubs: NewPublisherPerformance[], cohortRows: CohortRow[]): string {
  const lines: string[] = [];
  lines.push(`*New publishers this quarter (${newPubs.length})*`);
  if (newPubs.length === 0) {
    lines.push('None');
  } else {
    for (const p of newPubs) {
      const roasLabel = p.spend > 0 ? `${Math.round(p.roasPct)}% ROAS` : 'no spend yet';
      lines.push(`• ${p.publisher} — ${fmtC(p.spend)} spend, ${roasLabel}, ${p.tier}`);
    }
  }
  lines.push('');
  lines.push('*Cohorts (lifetime, by first-run quarter)*');
  if (cohortRows.length === 0) {
    lines.push('No cohort data yet');
  } else {
    for (const c of cohortRows) {
      const note = c.dominantPublisherNote ? ` (${c.dominantPublisherNote})` : '';
      lines.push(`• ${c.quarterLabel}: ${fmtN(c.publishers.length)} publishers, ${fmtC(c.lifetimeSpend)} / ${Math.round(c.roasPct)}% ROAS${note}`);
    }
  }
  lines.push('');
  lines.push('_Funded $ excludes externally-booked placements (is_external_spend = Yes) — zero-cost rows that would otherwise inflate ROAS (B6)._');
  return lines.join('\n');
}

function ExecutiveLens({ data }: { data: NewBizData }) {
  const [copiedCSuite, setCopiedCSuite] = useState(false);
  const [copiedThread, setCopiedThread] = useState(false);
  const [chartMounted, setChartMounted] = useState(false);
  useEffect(() => { setChartMounted(true); }, []);

  const { report, tracker, stageLog, firstRun, revenueMonths, perf, sponsored, quarter } = data;

  const reportDate = reportDateOf(report, 'Report date') ?? new Date();
  const goal = reportNumber(report, 'Q3 goal ($)');
  const dealTargets = reportNumber(report, 'Deal targets ($)');
  // Live data check (see scripts/probe-newbiz.mjs / Phase 1 smoke test) showed the "C-suite
  // post" row's actual text sits in column B (index 0), not column C (index 1) as originally
  // specced — using what the sheet actually has.
  const csuitePost = reportString(report, 'C-suite post', 0);

  // "Booked" is read from the Report tab's own pre-computed figures rather than recomputed from
  // Tracker.estValue (lib/newbiz.ts's computeBooked/computeAffiliatePipeline/etc. use the latter
  // and were built on an unconfirmed "Cost to Issuer = Tracker Est. Value" assumption — flagged
  // as such in that file). Live-data check: this file's C-suite post text ("$2.37M booked...
  // $1.27M committed inventory... $857K active publishers scaling... $243K net new") matches
  // committed-inventory + active-publishers-scaling + QTD-net-new-revenue to the dollar, and
  // Tracker.estValue-based computeBooked() was off by ~22x. Same lesson as Publisher First
  // Run's "First-run quarter" column: when the sheet already computes an authoritative number,
  // read it instead of re-deriving it.
  const booked =
    reportNumber(report, 'QTD committed inventory: 1440, Morning Brew, The Flyover ($)') +
    reportNumber(report, 'QTD active publishers scaling, excl. committed inventory ($)') +
    reportNumber(report, 'QTD net new revenue');
  const affiliateBooked = reportNumber(report, 'QTD affiliate revenue (active + net new)');
  const affiliatePipeline = reportNumber(report, 'Q3 affiliate pipeline: Waiting on Client ($)');

  const gg = goalGaps({ goal, dealTargets, booked, affiliateBooked, affiliatePipeline, reportDate, quarter });

  const newPubs = newPublishers(
    firstRun,
    perf.map(p => ({ publisher: p.publisher, cost: p.cost, fundedDollars: p.fundedDollars })),
    quarter,
  );

  // B6 guardrail (always exclude is_external_spend=Yes) is already enforced upstream in
  // fetchNewBizPerformance's Looker filter (lib/looker.ts) — perf never carries those rows, so
  // cohorts() doesn't need to re-filter here. flightMonth is "YYYY-MM" (Looker's month grain,
  // per B3 — "Group by month, not quarter"); cohorts() only needs month-level precision to test
  // which quarter/launch-window a row falls in, so the "-01" day stub is exact, not a shortcut.
  const cohortRows = buildCohortRows(
    cohorts(firstRun, perf.map(p => ({ publisher: p.publisher, isoDate: `${p.flightMonth}-01`, cost: p.cost, fundedDollars: p.fundedDollars }))),
  );
  const executiveThread = buildExecutiveThread(newPubs, cohortRows);

  // Channel isn't on NewPublisherPerformance (Publisher First Run has no Channel column) —
  // best-effort lookup against Tracker by publisher name for display only.
  const channelByPublisher = buildFieldByPublisher(tracker, 'channel');

  const wow = weekOverWeek(stageLog, tracker, reportDate);
  const thisWeekByStage = new Map<string, number>();
  for (const m of wow.movesThisWeek) thisWeekByStage.set(m.stage, (thisWeekByStage.get(m.stage) ?? 0) + 1);
  const lastWeekByStage = new Map<string, number>();
  for (const m of wow.movesLastWeek) lastWeekByStage.set(m.stage, (lastWeekByStage.get(m.stage) ?? 0) + 1);
  const wowRows: WeekOverWeekRow[] = STAGE_DISPLAY_ORDER
    .map(stage => ({ stage, thisWeek: thisWeekByStage.get(stage) ?? 0, lastWeek: lastWeekByStage.get(stage) ?? 0 }))
    .map(r => ({ ...r, change: r.thisWeek - r.lastWeek }))
    .filter(r => r.thisWeek > 0 || r.lastWeek > 0);

  const bookedCount = useCountUp(booked);
  const toGoCount = useCountUp(gg.toGo);
  const perWeekCount = useCountUp(gg.perWeek);
  const newPubCount = useCountUp(newPubs.length);

  const barFillPct = goal > 0 ? Math.min(100, (booked / goal) * 100) : 0;
  const markerPct = goal > 0 ? Math.min(100, (dealTargets / goal) * 100) : 0;

  const wowColumns: DataTableColumn<WeekOverWeekRow>[] = [
    { key: 'stage', header: 'Stage', width: '180px', render: r => r.stage },
    { key: 'thisWeek', header: 'This week', numeric: true, width: '120px', render: r => fmtN(r.thisWeek) },
    { key: 'lastWeek', header: 'Last week', numeric: true, width: '120px', render: r => fmtN(r.lastWeek) },
    {
      key: 'change',
      header: 'Change',
      numeric: true,
      width: '120px',
      render: r => (
        <span className={r.change > 0 ? 'text-positive' : r.change < 0 ? 'text-negative' : 'text-text-tertiary'}>
          {r.change > 0 ? '+' : ''}{fmtN(r.change)}
        </span>
      ),
    },
  ];

  const newPubColumns = buildNewPubColumns(channelByPublisher);

  const accentColor = cssVar('--color-accent', '#3B82F6');
  const axisColor = cssVar('--color-text-tertiary', '#5E666D');
  const gridColor = cssVar('--color-border', '#262B30');

  const chartData = {
    labels: revenueMonths.map(m => m.month),
    datasets: [
      {
        label: 'Net new revenue',
        data: revenueMonths.map(m => Math.round(m.categories['Net new'] ?? 0)),
        backgroundColor: accentColor,
      },
    ],
  };
  const chartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: { display: false },
      tooltip: { callbacks: { label: (ctx: TooltipItem<'bar'>) => fmtC(ctx.parsed.y ?? 0) } },
    },
    scales: {
      x: { ticks: { color: axisColor, font: { size: 10 } }, grid: { display: false }, border: { color: gridColor } },
      y: { ticks: { color: axisColor, font: { size: 10 }, callback: (v: unknown) => `$${Number(v).toLocaleString('en-US', { notation: 'compact' })}` }, grid: { color: gridColor }, border: { color: gridColor } },
    },
  };

  return (
    <div className="space-y-4">
      {/* 2. KPITiles */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <KPITile label="Booked" value={fmtC(bookedCount)} />
        <KPITile label="To go" value={fmtC(toGoCount)} />
        <KPITile label="Per week" value={fmtC(perWeekCount)} />
        <KPITile label="New publishers this quarter" value={fmtN(newPubCount)} />
      </div>

      {/* 3. Goal card */}
      <Card>
        <h4 className="text-section-heading text-text mb-3">Goal</h4>
        <div className="relative h-3 rounded-full bg-surface-raised overflow-hidden">
          <div className="h-full rounded-full bg-accent" style={{ width: `${barFillPct}%` }} />
          {markerPct > 0 && (
            <div
              className="absolute top-0 bottom-0 w-0.5 bg-text"
              style={{ left: `${markerPct}%` }}
              title={`Deal targets: ${fmtC(dealTargets)}`}
            />
          )}
        </div>
        <div className="mt-3 flex items-center justify-between text-micro text-text-secondary">
          <span>{fmtC(booked)} booked</span>
          <span>Goal {fmtC(goal)}</span>
        </div>
        <div className="mt-4 space-y-1.5 text-body">
          <p className="text-text">
            Gap 1: <span className="font-semibold">{Math.round(gg.gap1Pct * 100)}%</span> of deal targets booked ({fmtC(booked)} of {fmtC(dealTargets)})
          </p>
          <p className="text-text">
            Gap 2: <span className="font-semibold">{fmtC(gg.gap2Booked)}</span> booked beyond deal targets
          </p>
          <p className="text-micro text-text-tertiary">
            Affiliate booked {fmtC(gg.affiliateBooked)} / pipeline {fmtC(gg.affiliatePipeline)} — context only, never added to Gap 2
          </p>
        </div>
      </Card>

      {/* 4. C-suite post card */}
      <Card>
        <div className="flex items-center justify-between mb-1.5">
          <h4 className="text-section-heading text-text">C-suite post</h4>
          <Button
            variant="secondary"
            onClick={() => {
              navigator.clipboard.writeText(csuitePost);
              setCopiedCSuite(true);
              setTimeout(() => setCopiedCSuite(false), 1500);
            }}
          >
            {copiedCSuite ? 'Copied' : 'Copy'}
          </Button>
        </div>
        <p className="text-body text-text-secondary whitespace-pre-wrap">{csuitePost || 'No C-suite post found for this report.'}</p>
      </Card>

      {/* 5. Week over week */}
      <div>
        <h4 className="text-section-heading text-text mb-1.5">Week over week</h4>
        <DataTable compact columns={wowColumns} rows={wowRows} rowKey={r => r.stage} emptyMessage="No stage movement this week" />
      </div>

      {/* 6. New publisher returns */}
      <div>
        <h4 className="text-section-heading text-text mb-1.5">New publisher returns, this quarter</h4>
        <DataTable compact columns={newPubColumns} rows={newPubs} rowKey={p => p.publisher} emptyMessage="No new publishers this quarter" />
      </div>

      {/* 7. Net new revenue by month */}
      <Card>
        <h4 className="text-section-heading text-text mb-3">Net new revenue by month, 2026 YTD</h4>
        {chartMounted && revenueMonths.length > 0 ? (
          <div style={{ height: '220px' }}><Bar data={chartData} options={chartOptions} /></div>
        ) : (
          <p className="text-body text-text-tertiary">No revenue data available.</p>
        )}
      </Card>

      {/* Cohorts, with a Copy button for the Slack thread (B7/B8) */}
      <Card>
        <div className="flex items-center justify-between mb-1.5">
          <h4 className="text-section-heading text-text">Cohorts by first-run quarter</h4>
          <Button
            variant="secondary"
            onClick={() => {
              navigator.clipboard.writeText(executiveThread);
              setCopiedThread(true);
              setTimeout(() => setCopiedThread(false), 1500);
            }}
          >
            {copiedThread ? 'Copied' : 'Copy for Slack'}
          </Button>
        </div>
        <DataTable compact columns={cohortColumns} rows={cohortRows} rowKey={c => c.quarterLabel} emptyMessage="No cohort data yet" />
        <p className="text-micro text-text-tertiary mt-2">
          Funded $ excludes externally-booked placements (is_external_spend = Yes) — always enforced upstream in the Looker query (B6).
        </p>
      </Card>

      {/* 8. Sponsored */}
      {sponsored.length === 0 ? (
        <Card className="text-center py-8">
          <p className="text-body text-text-secondary">Sponsored data unavailable — field prefix unconfirmed</p>
        </Card>
      ) : (
        <Card>
          <h4 className="text-section-heading text-text mb-1.5">Sponsored Content</h4>
          <p className="text-body text-text-secondary">{sponsored.length} rows loaded.</p>
        </Card>
      )}
    </div>
  );
}

// ── Team lens ────────────────────────────────────────────────────────────────────

interface GoLiveMonthRow {
  month: string;
  monthDate: Date | null;
  count: number;
  estValueSum: number;
}

// Not quarter-scoped — unlike Pipeline by manager/channel (B5 explicitly scopes those to "Tracker
// rows in this quarter"), this is a forward-looking operational view grouped BY go-live month, so
// it's expected to span quarters (e.g. a Contract Review deal with a Jan go-live, one quarter
// out). Live-data check: Yahoo Finance (Contract Review, 20 days, go-live Jan 2027 / FY27 Q4) is
// named in this report's own C-suite post as currently stuck — quarter-scoping this view would
// have silently dropped it.
function buildLateStageByGoLiveMonth(tracker: TrackerRow[]): GoLiveMonthRow[] {
  const rows = tracker.filter(r => LATE_STAGES.includes(r.stage));
  const byMonth = new Map<string, GoLiveMonthRow>();
  for (const r of rows) {
    const key = r.targetGoLive || 'No go-live';
    const cur = byMonth.get(key) ?? { month: key, monthDate: r.targetGoLiveDate, count: 0, estValueSum: 0 };
    cur.count += 1;
    cur.estValueSum += r.estValue;
    byMonth.set(key, cur);
  }
  return [...byMonth.values()].sort((a, b) => {
    if (!a.monthDate && !b.monthDate) return 0;
    if (!a.monthDate) return 1; // "No go-live" sorts last
    if (!b.monthDate) return -1;
    return a.monthDate.getTime() - b.monthDate.getTime();
  });
}

function TeamLens({ data }: { data: NewBizData }) {
  const { tracker, stageLog, firstRun, perf, quarter } = data;

  const channelByPublisher = buildFieldByPublisher(tracker, 'channel');

  const newPubs = newPublishers(
    firstRun,
    perf.map(p => ({ publisher: p.publisher, cost: p.cost, fundedDollars: p.fundedDollars })),
    quarter,
  );
  // "Where to scale spend" — ranked by scale tier, then ROAS, so the strongest scale candidates
  // lead rather than following newPublishers()'s own (first-run-order) row order.
  const whereToScale = [...newPubs].sort((a, b) => (TIER_RANK[a.tier] - TIER_RANK[b.tier]) || (b.roasPct - a.roasPct));

  const byManager = pipelineByManager(tracker, quarter);
  const byChannel = pipelineByChannel(tracker, quarter);

  // Not quarter-scoped — "who's stuck right now" is a current-status view, independent of which
  // quarter the deal's eventual go-live lands in (see buildLateStageByGoLiveMonth's comment for
  // the live-data case — Yahoo Finance — that this guards against).
  const contractReviewRows = tracker
    .filter(r => r.stage === 'Contract Review')
    .sort((a, b) => (b.daysInContractReview ?? -1) - (a.daysInContractReview ?? -1));

  const lateStageByMonth = buildLateStageByGoLiveMonth(tracker);

  const recentChanges = [...stageLog]
    .filter(s => s.date)
    .sort((a, b) => b.date!.getTime() - a.date!.getTime())
    .slice(0, 30);

  const newPubColumns = buildNewPubColumns(channelByPublisher);
  const managerColumns = buildPipelineColumns('Manager');
  const channelColumns = buildPipelineColumns('Channel');

  const contractReviewColumns: DataTableColumn<TrackerRow>[] = [
    { key: 'publisher', header: 'Publisher', truncate: true, width: '220px', render: r => r.publisher },
    { key: 'owner', header: 'Owner', width: '110px', render: r => r.owner },
    { key: 'channel', header: 'Channel', truncate: true, width: '130px', render: r => r.channel },
    {
      key: 'estValue',
      header: 'Est. Value',
      numeric: true,
      width: '130px',
      render: r => r.estValue > 0 ? fmtC(r.estValue) : <span className="text-text-tertiary">No estimate</span>,
    },
    {
      key: 'daysInContractReview',
      header: 'Days in Contract Review',
      numeric: true,
      width: '170px',
      render: r => r.daysInContractReview === null
        ? <span className="text-text-tertiary">Not logged</span>
        : <span className={r.daysInContractReview >= 14 ? 'text-warning font-semibold' : 'text-text'}>{r.daysInContractReview}</span>,
    },
  ];

  const goLiveMonthColumns: DataTableColumn<GoLiveMonthRow>[] = [
    { key: 'month', header: 'Go-live month', width: '180px', render: r => r.month === 'No go-live' ? <span className="text-text-tertiary">No go-live</span> : r.month },
    { key: 'count', header: 'Deals', numeric: true, width: '120px', render: r => fmtN(r.count) },
    { key: 'estValueSum', header: 'Est. Value', numeric: true, width: '150px', render: r => fmtC(r.estValueSum) },
  ];

  const recentChangeColumns: DataTableColumn<StageLogRow>[] = [
    { key: 'date', header: 'Date', width: '120px', render: r => fmtDate(r.date!) },
    { key: 'publisher', header: 'Publisher', truncate: true, width: '180px', render: r => r.publisher },
    { key: 'owner', header: 'Owner', width: '100px', render: r => r.owner },
    { key: 'change', header: 'Change', truncate: true, width: '150px', render: r => r.change },
    { key: 'details', header: 'Details', truncate: true, width: '340px', render: r => r.details || '—' },
  ];

  return (
    <div className="space-y-4">
      <div>
        <h4 className="text-section-heading text-text mb-1.5">Where to scale spend: new publishers</h4>
        <DataTable compact columns={newPubColumns} rows={whereToScale} rowKey={p => p.publisher} emptyMessage="No new publishers this quarter" />
      </div>

      <div>
        <h4 className="text-section-heading text-text mb-1.5">Pipeline by manager</h4>
        <DataTable compact columns={managerColumns} rows={byManager} rowKey={g => g.key} emptyMessage="No pipeline this quarter" />
      </div>

      <div>
        <h4 className="text-section-heading text-text mb-1.5">Pipeline by channel</h4>
        <DataTable compact columns={channelColumns} rows={byChannel} rowKey={g => g.key} emptyMessage="No pipeline this quarter" />
      </div>

      <div>
        <h4 className="text-section-heading text-text mb-1.5">Contract Review delays</h4>
        <DataTable compact columns={contractReviewColumns} rows={contractReviewRows} rowKey={r => r.publisher} emptyMessage="Nothing in Contract Review this quarter" />
      </div>

      <div>
        <h4 className="text-section-heading text-text mb-1.5">Late-stage pipeline by go-live month</h4>
        <DataTable compact columns={goLiveMonthColumns} rows={lateStageByMonth} rowKey={r => r.month} emptyMessage="No late-stage pipeline this quarter" />
      </div>

      <div>
        <h4 className="text-section-heading text-text mb-1.5">Recent tracker changes</h4>
        <DataTable compact columns={recentChangeColumns} rows={recentChanges} rowKey={r => `${r.publisher}-${r.date!.getTime()}-${r.change}-${r.details}`} emptyMessage="No recent changes" />
      </div>
    </div>
  );
}

// ── By manager lens ──────────────────────────────────────────────────────────────

const DEAL_FILTER_OPTIONS: { id: 'all' | 'open' | 'won' | 'dead'; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'open', label: 'Open' },
  { id: 'won', label: 'Won' },
  { id: 'dead', label: 'Dead' },
];

function ByManagerLens({ data }: { data: NewBizData }) {
  const { tracker, stageLog, firstRun, perf, quarter } = data;

  const managers = [...new Set(tracker.map(t => t.owner).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  // A5: "By manager defaults to the first manager alphabetically, with a SearchableSelect."
  const [selectedManager, setSelectedManager] = useState<string>(() => managers[0] ?? '');
  const [dealFilter, setDealFilter] = useState<'all' | 'open' | 'won' | 'dead'>('all');
  const [onlyToUpdate, setOnlyToUpdate] = useState(false);

  const channelByPublisher = buildFieldByPublisher(tracker, 'channel');
  const ownerByPublisher = buildFieldByPublisher(tracker, 'owner');

  const newPubs = newPublishers(
    firstRun,
    perf.map(p => ({ publisher: p.publisher, cost: p.cost, fundedDollars: p.fundedDollars })),
    quarter,
  );
  const newPublisherNames = new Set(newPubs.map(p => p.publisher.toLowerCase()));
  const managerNewPubs = newPubs.filter(p => ownerByPublisher.get(p.publisher.toLowerCase()) === selectedManager);

  const managerPipeline = pipelineByManager(tracker, quarter).find(g => g.key === selectedManager);

  const allDeals = dealsList(tracker, stageLog, newPublisherNames, new Date(), quarter);
  const managerDeals = allDeals.filter(d => d.row.owner === selectedManager);
  const toUpdateCount = managerDeals.filter(d => d.flags.length > 0).length;

  const filteredDeals = managerDeals.filter(d => {
    if (dealFilter !== 'all' && d.bucket.toLowerCase() !== dealFilter) return false;
    if (onlyToUpdate && d.flags.length === 0) return false;
    return true;
  });

  const dealColumns: DataTableColumn<DealListItem>[] = [
    { key: 'publisher', header: 'Publisher', truncate: true, width: '180px', render: d => d.row.publisher },
    { key: 'stage', header: 'Stage', width: '130px', render: d => d.bucket === 'Dead' ? 'Dead' : d.row.stage },
    { key: 'channel', header: 'Channel', truncate: true, width: '110px', render: d => d.row.channel },
    {
      key: 'estValue',
      header: 'Est. Value',
      numeric: true,
      width: '120px',
      render: d => d.row.estValue > 0 ? fmtC(d.row.estValue) : <span className="text-text-tertiary">No estimate</span>,
    },
    {
      key: 'goLive',
      header: 'Target Go-Live',
      width: '130px',
      render: d => d.row.targetGoLive || <span className="text-text-tertiary">No go-live</span>,
    },
    {
      key: 'daysSince',
      header: 'Days since update',
      numeric: true,
      width: '130px',
      render: d => d.daysSince === null ? '—' : fmtN(d.daysSince),
    },
    {
      // No `truncate` — flag text wraps within this fixed width rather than being cut off, since
      // it's the whole point of the column (what needs to happen on this deal).
      key: 'flags',
      header: 'To update',
      width: '280px',
      render: d => d.flags.length === 0
        ? <span className="text-text-tertiary">—</span>
        : <span className="text-warning text-micro">{d.flags.join('; ')}</span>,
    },
  ];

  const newPubColumns = buildNewPubColumns(channelByPublisher);

  return (
    <div className="space-y-4">
      <ControlStrip
        actions={
          <span className="text-micro font-semibold px-2.5 py-1 rounded-full bg-accent-subtle text-accent">
            {toUpdateCount} to update
          </span>
        }
      >
        <SearchableSelect
          options={managers}
          value={selectedManager}
          onChange={setSelectedManager}
          placeholder="Search managers…"
          commitOnSelectOnly
          className="min-w-[200px]"
        />
      </ControlStrip>

      <div className="grid grid-cols-3 sm:grid-cols-6 gap-4">
        {STAGE_DISPLAY_ORDER.map(stage => (
          <KPITile key={stage} label={stage} value={fmtN(managerPipeline?.countsByStage[stage] ?? 0)} />
        ))}
      </div>

      <div>
        <div className="flex items-center justify-between mb-2 flex-wrap gap-2">
          <h4 className="text-section-heading text-text">Deals</h4>
          <div className="flex items-center gap-3 flex-wrap">
            <div className="flex items-center gap-1">
              {DEAL_FILTER_OPTIONS.map(opt => (
                <Tab key={opt.id} active={dealFilter === opt.id} onClick={() => setDealFilter(opt.id)}>{opt.label}</Tab>
              ))}
            </div>
            <label className="flex items-center gap-1.5 text-body text-text-secondary cursor-pointer">
              <input type="checkbox" checked={onlyToUpdate} onChange={e => setOnlyToUpdate(e.target.checked)} className="accent-[var(--color-accent)]" />
              Only deals to update
            </label>
          </div>
        </div>
        <DataTable compact columns={dealColumns} rows={filteredDeals} rowKey={d => d.row.publisher} emptyMessage="No deals match these filters" />
      </div>

      <div>
        <h4 className="text-section-heading text-text mb-1.5">{selectedManager || 'Manager'}'s new-publisher performance</h4>
        <DataTable compact columns={newPubColumns} rows={managerNewPubs} rowKey={p => p.publisher} emptyMessage="No new publishers for this manager this quarter" />
      </div>
    </div>
  );
}

// ── Tab shell ────────────────────────────────────────────────────────────────────

export default function NewBizTab() {
  const [data, setData] = useState<NewBizData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const hasFetched = useRef(false);

  const [lens, setLens] = useState<Lens>('executive');
  const { setValue: setLensParam } = useDeepLink('nb_lens', raw => {
    if (raw === 'executive' || raw === 'team' || raw === 'by-manager') setLens(raw);
  });

  useEffect(() => {
    if (!hasFetched.current) { setLoading(true); hasFetched.current = true; }
    setError('');
    fetch('/api/new-biz')
      .then(r => r.json())
      .then((json: RawNewBizResponse | { error: string }) => {
        if ('error' in json) throw new Error(json.error);
        setData(reviveData(json));
        setLoading(false);
      })
      .catch(() => { setError('Failed to load Pipeline data'); setLoading(false); });
  }, []);

  function changeLens(next: Lens) {
    setLens(next);
    setLensParam(next === 'executive' ? null : next);
  }

  if (loading) return <LoadingState />;
  if (error) {
    return <div className="bg-negative/10 border border-negative/30 rounded-[var(--radius)] px-4 py-3 text-negative text-body">{error}</div>;
  }
  if (!data) return null;

  return (
    <div className="space-y-4">
      <PageHeader title="Pipeline" subtitle={data.quarter.label} />
      <ControlStrip>
        <TabGroup options={LENS_OPTIONS} value={lens} onChange={changeLens} />
      </ControlStrip>
      {lens === 'executive' && <ExecutiveLens data={data} />}
      {lens === 'team' && <TeamLens data={data} />}
      {lens === 'by-manager' && <ByManagerLens data={data} />}
    </div>
  );
}
