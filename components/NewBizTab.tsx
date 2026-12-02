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
import { Card, ControlStrip, PageHeader, DataTable, KPITile, Button, TabGroup, Skeleton, roasColor, useCountUp } from '@/components/ds';
import type { DataTableColumn, TabGroupOption } from '@/components/ds';
import { useDeepLink } from '@/lib/urlState';
import {
  goalGaps,
  weekOverWeek,
  newPublishers,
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
    <div className="space-y-6">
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

function ComingSoonLens({ label }: { label: string }) {
  return (
    <Card className="flex flex-col items-center justify-center gap-1 py-16 text-center">
      <p className="text-body font-medium text-text-secondary">{label} lens — coming soon</p>
      <p className="text-micro text-text-tertiary">Executive is the only lens built so far.</p>
    </Card>
  );
}

// ── Executive lens ───────────────────────────────────────────────────────────────

interface WeekOverWeekRow {
  stage: string;
  thisWeek: number;
  lastWeek: number;
  change: number;
}

const STAGE_DISPLAY_ORDER = ['Outreach', 'Negotiating', 'Contract Review', 'Planning/Pitching', 'Won', 'Dead'];

function ExecutiveLens({ data }: { data: NewBizData }) {
  const [copiedCSuite, setCopiedCSuite] = useState(false);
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

  // Channel isn't on NewPublisherPerformance (Publisher First Run has no Channel column) —
  // best-effort lookup against Tracker by publisher name for display only.
  const channelByPublisher = new Map<string, string>();
  for (const t of tracker) {
    const key = t.publisher.toLowerCase();
    if (t.channel && !channelByPublisher.has(key)) channelByPublisher.set(key, t.channel);
  }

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
    { key: 'stage', header: 'Stage', render: r => r.stage },
    { key: 'thisWeek', header: 'This week', numeric: true, render: r => fmtN(r.thisWeek) },
    { key: 'lastWeek', header: 'Last week', numeric: true, render: r => fmtN(r.lastWeek) },
    {
      key: 'change',
      header: 'Change',
      numeric: true,
      render: r => (
        <span className={r.change > 0 ? 'text-positive' : r.change < 0 ? 'text-negative' : 'text-text-tertiary'}>
          {r.change > 0 ? '+' : ''}{fmtN(r.change)}
        </span>
      ),
    },
  ];

  const newPubColumns: DataTableColumn<(typeof newPubs)[number]>[] = [
    { key: 'publisher', header: 'Publisher', render: p => p.publisher },
    { key: 'channel', header: 'Channel', render: p => channelByPublisher.get(p.publisher.toLowerCase()) ?? '—' },
    { key: 'spend', header: 'Spend', numeric: true, render: p => fmtC(p.spend) },
    { key: 'fundedDollars', header: 'Funded $', numeric: true, render: p => fmtC(p.fundedDollars) },
    {
      key: 'roasPct',
      header: 'ROAS',
      numeric: true,
      render: p => <span className={`font-semibold ${roasColor(p.roasPct)}`}>{Math.round(p.roasPct)}%</span>,
    },
    {
      key: 'tier',
      header: 'Scale decision',
      render: p => (
        <span className={`text-micro font-semibold uppercase tracking-wide px-2 py-0.5 rounded-full bg-surface-raised ${scaleTierClass(p.tier)}`}>
          {p.tier}
        </span>
      ),
    },
  ];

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
    <div className="space-y-6">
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
        <div className="flex items-center justify-between mb-2">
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
        <h4 className="text-section-heading text-text mb-2">Week over week</h4>
        <DataTable columns={wowColumns} rows={wowRows} rowKey={r => r.stage} emptyMessage="No stage movement this week" />
      </div>

      {/* 6. New publisher returns */}
      <div>
        <h4 className="text-section-heading text-text mb-2">New publisher returns, this quarter</h4>
        <DataTable columns={newPubColumns} rows={newPubs} rowKey={p => p.publisher} emptyMessage="No new publishers this quarter" />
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

      {/* 8. Sponsored */}
      {sponsored.length === 0 ? (
        <Card className="text-center py-8">
          <p className="text-body text-text-secondary">Sponsored data unavailable — field prefix unconfirmed</p>
        </Card>
      ) : (
        <Card>
          <h4 className="text-section-heading text-text mb-2">Sponsored Content</h4>
          <p className="text-body text-text-secondary">{sponsored.length} rows loaded.</p>
        </Card>
      )}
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
      .catch(() => { setError('Failed to load New Biz data'); setLoading(false); });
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
    <div className="space-y-6">
      <PageHeader title="New Business" subtitle={data.quarter.label} />
      <ControlStrip>
        <TabGroup options={LENS_OPTIONS} value={lens} onChange={changeLens} />
      </ControlStrip>
      {lens === 'executive' && <ExecutiveLens data={data} />}
      {lens === 'team' && <ComingSoonLens label="Team" />}
      {lens === 'by-manager' && <ComingSoonLens label="By manager" />}
    </div>
  );
}
