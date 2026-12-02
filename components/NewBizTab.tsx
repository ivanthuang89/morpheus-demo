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
import { AlertTriangle } from 'lucide-react';
import { Card, ControlStrip, PageHeader, DataTable, KPITile, Button, TabGroup, SearchableSelect, Skeleton, roasColor, useCountUp } from '@/components/ds';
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
  scaleDecision,
  LATE_STAGES,
  OPEN_STAGES,
  reportNumber,
  reportDate as reportDateOf,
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

const STAGE_DISPLAY_ORDER = ['Outreach', 'Negotiating', 'Contract Review', 'Planning/Pitching', 'Won', 'Dead'];
const FUNNEL_STAGES = STAGE_DISPLAY_ORDER.filter(s => s !== 'Dead');

// ── Phase 6: shared chart/visual helpers ──────────────────────────────────────────
// Chart.js canvas datasets need real resolved color strings (CSS custom properties don't apply
// inside <canvas>) — every OTHER color below (alert strip, arc meter, funnel bars, pills) stays
// on real DOM elements and uses this app's actual semantic tokens/Tailwind classes directly, per
// "use semantic color tokens throughout, never hardcode except inside Chart.js canvas datasets."

const PIPELINE_BLUE = '#257de0'; // single-series bar color — distinct, more saturated than --color-accent, deliberately for chart legibility against the dark canvas background
const TIER_HEX: Record<ScaleTier, string> = {
  'Scale now': '#0aac23',
  Scale: '#257de0',
  Hold: '#f47230',
  'Fix or cut': '#ec4647',
  'Too early': '#5E666D', // no tier color given for this one — matches --color-text-tertiary, the same muted/neutral treatment "Too early" gets everywhere else (an honesty label, not a quality judgment)
};

function funnelBarClass(stage: string): string {
  if (stage === 'Contract Review') return 'bg-warning';
  if (stage === 'Won') return 'bg-positive';
  return 'bg-accent';
}

// Replaces the old WoW DataTable — same thisWeek/lastWeek/change-by-stage data (from
// weekOverWeek()), rendered as funnel bars instead of table rows. Stages are the Tracker's own
// (Outreach/Negotiating/Contract Review/Planning-Pitching/Won) — not a generic funnel vocabulary
// — to stay consistent with every other stage label on this tab.
function PipelineFunnel({ thisWeekByStage, lastWeekByStage }: { thisWeekByStage: Map<string, number>; lastWeekByStage: Map<string, number> }) {
  const maxVal = Math.max(1, ...FUNNEL_STAGES.map(s => thisWeekByStage.get(s) ?? 0));
  return (
    <div className="space-y-2.5">
      {FUNNEL_STAGES.map(stage => {
        const thisWeek = thisWeekByStage.get(stage) ?? 0;
        const lastWeek = lastWeekByStage.get(stage) ?? 0;
        const change = thisWeek - lastWeek;
        const pct = Math.max(2, (thisWeek / maxVal) * 100); // 2% floor so a zero-value stage still shows a visible sliver
        return (
          <div key={stage} className="flex items-center gap-3">
            <span className="w-[150px] shrink-0 text-body text-text-secondary truncate">{stage}</span>
            <div className="flex-1 h-6 rounded-[var(--radius-sm)] bg-surface-raised overflow-hidden">
              <div className={`h-full rounded-[var(--radius-sm)] ${funnelBarClass(stage)}`} style={{ width: `${pct}%` }} />
            </div>
            <span className="w-[70px] shrink-0 text-right text-body tabular-nums text-text">{fmtN(thisWeek)}</span>
            <span className={`w-[60px] shrink-0 text-right text-micro tabular-nums ${change > 0 ? 'text-positive' : change < 0 ? 'text-negative' : 'text-text-tertiary'}`}>
              {change > 0 ? '+' : ''}{fmtN(change)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

// Compact "$2.38M" dollar formatting — used only within the Goal card's small arc labels, where
// full comma-separated numbers (fmtC, used everywhere else on this page) don't fit legibly in a
// ~100px circle. Same compact-notation technique already used for the Chart.js axis/tooltip
// labels elsewhere in this file.
function fmtCompactC(n: number): string {
  return '$' + n.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 2 });
}

// Goal card's arc meter — plain inline SVG, no external lib. `trackColor`/`fillColor` are
// resolved color strings (via cssVar() at the call site, or a literal hex) — SVG itself fully
// supports CSS custom properties directly (unlike <canvas>), but these arcs intentionally share
// the same literal chart palette (PIPELINE_BLUE / TIER_HEX) as the rest of this redesign's
// Chart.js bars, for one consistent color language across both.
function MiniArc({
  size,
  strokeWidth,
  pct,
  fillColor,
  trackColor,
  centerValue,
  centerSub,
}: {
  size: number;
  strokeWidth: number;
  pct: number;
  fillColor: string;
  trackColor: string;
  centerValue: string;
  centerSub: string;
}) {
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, pct));
  const offset = circumference * (1 - clamped / 100);
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke={trackColor} strokeWidth={strokeWidth} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={fillColor}
          strokeWidth={strokeWidth}
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          strokeLinecap="round"
          style={{ transition: 'stroke-dashoffset var(--motion-medium) var(--motion-ease)' }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center px-1 text-center">
        <span className="text-body font-semibold tabular-nums text-text leading-tight">{centerValue}</span>
        <span className="text-micro text-text-tertiary leading-tight">{centerSub}</span>
      </div>
    </div>
  );
}

// Quarter summary card's labeled callout row — label/value pair, thin bottom divider (omitted on
// the last row).
function SummaryRow({ label, value, valueClassName, isLast, borderColor }: {
  label: string;
  value: string;
  valueClassName: string;
  isLast: boolean;
  borderColor: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-[11px]" style={isLast ? undefined : { borderBottom: `0.5px solid ${borderColor}` }}>
      <span className="text-label text-text-secondary">{label}</span>
      <span className={`text-[14px] font-medium ${valueClassName}`}>{value}</span>
    </div>
  );
}

// Compact card row for a new publisher's return — replaces the DataTable row shape in Executive
// and By-manager lenses (Team's "Where to scale spend" keeps the full DataTable).
function NewPubCardRow({ p, channelByPublisher }: { p: NewPublisherPerformance; channelByPublisher: Map<string, string> }) {
  const channel = channelByPublisher.get(p.publisher.toLowerCase()) ?? '—';
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-border last:border-b-0">
      <div className="min-w-0">
        <p className="text-body text-text truncate">{p.publisher}</p>
        <p className="text-micro text-text-tertiary">{channel}</p>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <span className={`font-semibold tabular-nums ${roasColor(p.roasPct)}`}>{Math.round(p.roasPct)}%</span>
        <ScaleTierPill tier={p.tier} />
      </div>
    </div>
  );
}

function NewPubCardList({ rows, channelByPublisher, emptyMessage }: { rows: NewPublisherPerformance[]; channelByPublisher: Map<string, string>; emptyMessage: string }) {
  if (rows.length === 0) return <p className="text-body text-text-tertiary">{emptyMessage}</p>;
  return (
    <Card padding="none">
      {rows.map(p => <NewPubCardRow key={p.publisher} p={p} channelByPublisher={channelByPublisher} />)}
    </Card>
  );
}

// Contract Review alert strip (Team lens) — bg-warning/border-warning/text-warning, same opacity
// convention this file's own error box already uses (bg-negative/10 border-negative/30). A more
// sensitive 10-day threshold than the formal "stuck" definition used elsewhere (Days in Contract
// Review >= 14, B5) — deliberately earlier warning for a top-of-page attention strip.
function ContractReviewAlertStrip({ rows }: { rows: TrackerRow[] }) {
  const stuck = rows
    .filter(r => r.stage === 'Contract Review' && r.daysInContractReview !== null && r.daysInContractReview > 10)
    .sort((a, b) => (b.daysInContractReview ?? 0) - (a.daysInContractReview ?? 0));
  if (stuck.length === 0) return null;
  return (
    <div className="flex items-start gap-2.5 rounded-[var(--radius)] px-4 py-3 bg-warning/10 border border-warning/30">
      <AlertTriangle className="w-4 h-4 text-warning shrink-0 mt-0.5" />
      <div className="min-w-0">
        <p className="text-body font-medium text-warning">Stuck in Contract Review (10+ days)</p>
        <p className="text-micro text-text-secondary mt-0.5">{stuck.map(r => `${r.publisher} (${r.daysInContractReview}d)`).join(', ')}</p>
      </div>
    </div>
  );
}

// Horizontal bar chart — pipeline by manager, single pipeline-blue series. Height scales with
// row count per the redesign spec: (managerCount * 40) + 60px.
function ManagerBarChart({ groups }: { groups: PipelineGroup[] }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  if (groups.length === 0) return <p className="text-body text-text-tertiary">No pipeline this quarter</p>;
  if (!mounted) return null;
  const axisColor = cssVar('--color-text-tertiary', '#5E666D');
  const gridColor = cssVar('--color-border', '#262B30');
  const data = {
    labels: groups.map(g => g.key),
    datasets: [{ label: 'Est. Value (late stage)', data: groups.map(g => Math.round(g.estValueSum)), backgroundColor: PIPELINE_BLUE }],
  };
  const options = {
    indexAxis: 'y' as const,
    responsive: true,
    maintainAspectRatio: false,
    plugins: { legend: { display: false }, tooltip: { callbacks: { label: (ctx: TooltipItem<'bar'>) => fmtC(ctx.parsed.x ?? 0) } } },
    scales: {
      x: { ticks: { color: axisColor, font: { size: 10 }, callback: (v: unknown) => `$${Number(v).toLocaleString('en-US', { notation: 'compact' })}` }, grid: { color: gridColor }, border: { color: gridColor } },
      y: { ticks: { color: axisColor, font: { size: 11 } }, grid: { display: false }, border: { color: gridColor } },
    },
  };
  return <div style={{ height: groups.length * 40 + 60 }}><Bar data={data} options={options} /></div>;
}

// Horizontal bar chart — pipeline by channel, each bar colored by that channel's own ROAS tier
// (scaleDecision() — same tier function/thresholds as the Scale decision pill elsewhere, just
// applied at the channel-aggregation grain instead of publisher-grain; "preserve existing data
// logic" per the redesign brief).
function ChannelBarChart({ groups, channelRoas }: { groups: PipelineGroup[]; channelRoas: Map<string, { spend: number; funded: number }> }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  if (groups.length === 0) return <p className="text-body text-text-tertiary">No pipeline this quarter</p>;
  if (!mounted) return null;
  const axisColor = cssVar('--color-text-tertiary', '#5E666D');
  const gridColor = cssVar('--color-border', '#262B30');
  const barColors = groups.map(g => {
    const r = channelRoas.get(g.key) ?? { spend: 0, funded: 0 };
    const roasPct = r.spend > 0 ? (r.funded / r.spend) * 100 : 0;
    return TIER_HEX[scaleDecision(roasPct, r.spend)];
  });
  const data = {
    labels: groups.map(g => g.key),
    datasets: [{ label: 'Est. Value (late stage)', data: groups.map(g => Math.round(g.estValueSum)), backgroundColor: barColors }],
  };
  const options = {
    indexAxis: 'y' as const,
    responsive: true,
    maintainAspectRatio: false,
    plugins: { legend: { display: false }, tooltip: { callbacks: { label: (ctx: TooltipItem<'bar'>) => fmtC(ctx.parsed.x ?? 0) } } },
    scales: {
      x: { ticks: { color: axisColor, font: { size: 10 }, callback: (v: unknown) => `$${Number(v).toLocaleString('en-US', { notation: 'compact' })}` }, grid: { color: gridColor }, border: { color: gridColor } },
      y: { ticks: { color: axisColor, font: { size: 11 } }, grid: { display: false }, border: { color: gridColor } },
    },
  };
  return <div style={{ height: groups.length * 40 + 60 }}><Bar data={data} options={options} /></div>;
}

// Compact card rows — Contract Review delays and late-stage-by-go-live-month (Team lens). Kept
// as rows (not charts) since names and exact dates are what matters here, per the redesign brief.
function ContractReviewCardRows({ rows }: { rows: TrackerRow[] }) {
  if (rows.length === 0) return <p className="text-body text-text-tertiary">Nothing in Contract Review this quarter</p>;
  return (
    <Card padding="none">
      {rows.map(r => (
        <div key={r.publisher} className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-border last:border-b-0">
          <div className="min-w-0">
            <p className="text-body text-text truncate">{r.publisher}</p>
            <p className="text-micro text-text-tertiary">{r.owner} · {r.channel} · {r.estValue > 0 ? fmtC(r.estValue) : 'No estimate'}</p>
          </div>
          <span className={`shrink-0 text-body tabular-nums font-semibold ${r.daysInContractReview !== null && r.daysInContractReview >= 14 ? 'text-warning' : 'text-text'}`}>
            {r.daysInContractReview === null ? 'Not logged' : `${r.daysInContractReview}d`}
          </span>
        </div>
      ))}
    </Card>
  );
}

interface GoLiveMonthRow {
  month: string;
  monthDate: Date | null;
  count: number;
  estValueSum: number;
}

function GoLiveMonthCardRows({ rows }: { rows: GoLiveMonthRow[] }) {
  if (rows.length === 0) return <p className="text-body text-text-tertiary">No late-stage pipeline this quarter</p>;
  return (
    <Card padding="none">
      {rows.map(r => (
        <div key={r.month} className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-border last:border-b-0">
          <span className={`text-body ${r.month === 'No go-live' ? 'text-text-tertiary' : 'text-text'}`}>{r.month}</span>
          <span className="text-body text-text-secondary tabular-nums">{fmtN(r.count)} deals · {fmtC(r.estValueSum)}</span>
        </div>
      ))}
    </Card>
  );
}

// Flagged/to-update deals — compact card rows with a stage badge and days-open count (By manager
// lens), replacing the full Deals DataTable.
function FlaggedDealCardRows({ deals }: { deals: DealListItem[] }) {
  const flagged = deals.filter(d => d.flags.length > 0);
  if (flagged.length === 0) return <p className="text-body text-text-tertiary">No deals need an update</p>;
  return (
    <Card padding="none">
      {flagged.map(d => (
        <div key={d.row.publisher} className="px-4 py-2.5 border-b border-border last:border-b-0">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-body text-text truncate">{d.row.publisher}</span>
              <span className="shrink-0 text-micro font-semibold uppercase tracking-wide px-2 py-0.5 rounded-full bg-surface-raised text-text-secondary">
                {d.bucket === 'Dead' ? 'Dead' : d.row.stage}
              </span>
            </div>
            <span className="shrink-0 text-micro tabular-nums text-text-tertiary">{d.daysSince === null ? '—' : `${d.daysSince}d open`}</span>
          </div>
          <p className="text-micro text-warning mt-1">{d.flags.join('; ')}</p>
        </div>
      ))}
    </Card>
  );
}

// Stage breakdown for one manager — horizontal bar chart, single pipeline-blue series.
// Height = (stageCount * 40) + 60px. `stages` defaults to OPEN_STAGES rather than
// STAGE_DISPLAY_ORDER (which also includes Won/Dead) — pipelineByManager's own stage counts for
// Won/Dead use a different in-quarter test than dealsList()'s Won/Dead buckets (B5's own two
// separate definitions), so showing both Won and Dead here as well as in the KPI tiles above
// produced two different numbers for the same label on the same screen. Scoping this chart to
// the open stages (already covered by the Open KPI tile) avoids that rather than reconciling
// two intentionally-different metrics into one.
function StageBarChart({ countsByStage, stages = OPEN_STAGES }: { countsByStage: Record<string, number>; stages?: string[] }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  if (!mounted) return null;
  const axisColor = cssVar('--color-text-tertiary', '#5E666D');
  const gridColor = cssVar('--color-border', '#262B30');
  const data = {
    labels: stages,
    datasets: [{ data: stages.map(s => countsByStage[s] ?? 0), backgroundColor: PIPELINE_BLUE }],
  };
  const options = {
    indexAxis: 'y' as const,
    responsive: true,
    maintainAspectRatio: false,
    plugins: { legend: { display: false } },
    scales: {
      x: { ticks: { color: axisColor, font: { size: 10 } }, grid: { color: gridColor }, border: { color: gridColor } },
      y: { ticks: { color: axisColor, font: { size: 11 } }, grid: { display: false }, border: { color: gridColor } },
    },
  };
  return <div style={{ height: stages.length * 40 + 60 }}><Bar data={data} options={options} /></div>;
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

// ── Quarter summary — generated replacement for the static "C-suite post" report field ──────

interface QuarterSummaryInput {
  booked: number;
  goal: number;
  weeksLeft: number;
  weeklyNeeded: number;
  newPublisherCount: number;
  topChannel: { name: string; roasPct: number } | null;
  stuckCount: number;
}

// 3 sentences max, no hedging, no "currently"/"at this time". Past tense for what happened
// (booked, went live), present tense for what's needed (leading, stuck, needed). Dollar
// formatting matches fmtC() everywhere else on this page (full comma-separated numbers, not
// compact M/K notation) — a second number format for the same figures shown elsewhere on this
// same screen would recreate the exact KPI-tile-vs-chart mismatch already fixed once in the
// By-manager lens (OPEN_STAGES scoping).
function generateQuarterSummary(input: QuarterSummaryInput): string {
  const { booked, goal, weeksLeft, weeklyNeeded, newPublisherCount, topChannel, stuckCount } = input;
  const goalPct = goal > 0 ? Math.round((booked / goal) * 100) : 0;

  const s1 = `The team has booked ${fmtC(booked)} (${goalPct}% of the ${fmtC(goal)} goal) with ${weeksLeft} week${weeksLeft === 1 ? '' : 's'} remaining and ${newPublisherCount} new publisher${newPublisherCount === 1 ? '' : 's'} live this quarter.`;

  const channelClause = topChannel
    ? `${topChannel.name} is leading on ROAS at ${Math.round(topChannel.roasPct)}%`
    : 'No channel has enough spend yet to rank by ROAS';
  const stuckClause = stuckCount > 0
    ? `${stuckCount} deal${stuckCount === 1 ? '' : 's'} ${stuckCount === 1 ? 'is' : 'are'} stuck in Contract Review`
    : 'nothing is stuck in Contract Review';
  const s2 = `${channelClause} — ${stuckClause}.`;

  const s3 = `${fmtC(Math.round(weeklyNeeded))}/week needed to close the gap.`;

  return `${s1} ${s2} ${s3}`;
}

function ExecutiveLens({ data }: { data: NewBizData }) {
  const [copiedSummary, setCopiedSummary] = useState(false);
  const [copiedThread, setCopiedThread] = useState(false);
  const [chartMounted, setChartMounted] = useState(false);
  useEffect(() => { setChartMounted(true); }, []);

  const { report, tracker, stageLog, firstRun, revenueMonths, perf, sponsored, quarter } = data;

  const reportDate = reportDateOf(report, 'Report date') ?? new Date();
  const goal = reportNumber(report, 'Q3 goal ($)');
  const dealTargets = reportNumber(report, 'Deal targets ($)');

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

  // Top-performing channel by ROAS — same channel-level aggregation as Team lens's
  // ChannelBarChart (perf joined via channelByPublisher, scoped to channels with active
  // pipeline this quarter via pipelineByChannel()), reused here for the quarter summary.
  const channelRoas = new Map<string, { spend: number; funded: number }>();
  for (const p of perf) {
    const ch = channelByPublisher.get(p.publisher.toLowerCase()) ?? 'Unassigned';
    const cur = channelRoas.get(ch) ?? { spend: 0, funded: 0 };
    cur.spend += p.cost;
    cur.funded += p.fundedDollars;
    channelRoas.set(ch, cur);
  }
  let topChannel: { name: string; roasPct: number } | null = null;
  for (const g of pipelineByChannel(tracker, quarter)) {
    const r = channelRoas.get(g.key) ?? { spend: 0, funded: 0 };
    if (r.spend <= 0) continue; // no real spend yet — nothing to rank
    const roasPct = (r.funded / r.spend) * 100;
    if (!topChannel || roasPct > topChannel.roasPct) topChannel = { name: g.key, roasPct };
  }

  // Deals stuck in Contract Review — dealsList()'s own "14+ days in Contract Review" to-update
  // flag (B5), not a separate re-derivation.
  const newPublisherNames = new Set(newPubs.map(p => p.publisher.toLowerCase()));
  const stuckCount = dealsList(tracker, stageLog, newPublisherNames, new Date(), quarter)
    .filter(d => d.flags.includes('14+ days in Contract Review')).length;

  const wow = weekOverWeek(stageLog, tracker, reportDate);
  const thisWeekByStage = new Map<string, number>();
  for (const m of wow.movesThisWeek) thisWeekByStage.set(m.stage, (thisWeekByStage.get(m.stage) ?? 0) + 1);
  const lastWeekByStage = new Map<string, number>();
  for (const m of wow.movesLastWeek) lastWeekByStage.set(m.stage, (lastWeekByStage.get(m.stage) ?? 0) + 1);

  const quarterSummary = generateQuarterSummary({
    booked,
    goal,
    weeksLeft: gg.weeksLeft,
    weeklyNeeded: gg.perWeek,
    newPublisherCount: newPubs.length,
    topChannel,
    stuckCount,
  });

  const bookedCount = useCountUp(booked);
  const toGoCount = useCountUp(gg.toGo);
  const perWeekCount = useCountUp(gg.perWeek);
  const newPubCount = useCountUp(newPubs.length);

  const barFillPct = goal > 0 ? Math.min(100, (booked / goal) * 100) : 0;
  const gap1Pct = Math.min(100, gg.gap1Pct * 100);
  const dealTargetsOpen = Math.max(0, dealTargets - booked);
  // Gap 2 has no natural denominator to show as a percentage (it's "booked beyond deal
  // targets," open-ended) — the arc reads as a binary achieved/not-achieved indicator instead:
  // fully lit once any incremental has been booked, fully empty otherwise.
  const gap2Pct = gg.gap2Booked > 0 ? 100 : 0;
  const affiliateTotal = gg.affiliateBooked + gg.affiliatePipeline;
  const affiliatePct = affiliateTotal > 0 ? (gg.affiliateBooked / affiliateTotal) * 100 : 0;
  const quarterSpanMs = quarter.end.getTime() - quarter.start.getTime();
  const quarterElapsedPct = quarterSpanMs > 0
    ? Math.min(100, Math.max(0, ((reportDate.getTime() - quarter.start.getTime()) / quarterSpanMs) * 100))
    : 0;
  const affiliateOnTrack = affiliatePct >= quarterElapsedPct;

  // Quarter summary card's structured rows — same inputs as generateQuarterSummary() above
  // (which still backs the Copy button's Slack-formatted text), rendered as label/value rows
  // instead of a paragraph.
  const goalPct = goal > 0 ? Math.round((booked / goal) * 100) : 0;
  const weeksElapsed = Math.max(1, Math.ceil((reportDate.getTime() - quarter.start.getTime()) / (7 * 86_400_000)));
  const bookedPerWeekSoFar = booked / weeksElapsed;
  // Row 5 uses the same >10-day threshold as Team lens's ContractReviewAlertStrip — a more
  // sensitive, earlier warning than B5's formal 14-day "stuck" definition (stuckCount above,
  // which still backs the Copy button's paragraph text).
  const stuckOver10Count = tracker.filter(r => r.stage === 'Contract Review' && r.daysInContractReview !== null && r.daysInContractReview > 10).length;

  const summaryRows: { label: string; value: string; className: string }[] = [
    { label: 'Booked to date', value: `${fmtC(booked)} · ${goalPct}% of ${fmtC(goal)} goal`, className: 'text-text' },
    {
      label: 'Weekly run rate needed',
      value: `${fmtC(gg.perWeek)}/week · ${gg.weeksLeft} week${gg.weeksLeft === 1 ? '' : 's'} left`,
      className: gg.perWeek > bookedPerWeekSoFar ? 'text-warning' : 'text-positive',
    },
    {
      label: 'Leading channel',
      value: topChannel ? `${topChannel.name} · ${Math.round(topChannel.roasPct)}% ROAS` : 'No channel yet',
      className: topChannel ? 'text-positive' : 'text-text-tertiary',
    },
    { label: 'New publishers live', value: `${newPubs.length} this quarter`, className: 'text-text' },
    {
      label: 'Contract review',
      value: stuckOver10Count > 0 ? `${stuckOver10Count} deal${stuckOver10Count === 1 ? '' : 's'} stuck` : 'clear',
      className: stuckOver10Count > 0 ? 'text-negative' : 'text-positive',
    },
  ];

  const accentColor = cssVar('--color-accent', '#3B82F6');
  const axisColor = cssVar('--color-text-tertiary', '#5E666D');
  const gridColor = cssVar('--color-border', '#262B30');
  const arcTrackColor = cssVar('--color-surface-raised', '#1C2024');
  const borderColor = cssVar('--color-border', '#262B30');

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
      {/* KPITiles */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <KPITile label="Booked" value={fmtC(bookedCount)} />
        <KPITile label="To go" value={fmtC(toGoCount)} />
        <KPITile label="Per week" value={fmtC(perWeekCount)} />
        <KPITile label="New publishers this quarter" value={fmtN(newPubCount)} />
      </div>

      {/* Goal card — 4-section arc/bar row: Revenue goal, Gap 1, Gap 2, Affiliate pacing */}
      <Card padding="none">
        <div className="flex items-stretch">
          {/* Section 1 — Revenue goal */}
          <div className="flex-1 flex flex-col items-center justify-center text-center gap-3 p-5">
            <MiniArc
              size={116}
              strokeWidth={10}
              pct={barFillPct}
              fillColor={PIPELINE_BLUE}
              trackColor={arcTrackColor}
              centerValue={`${Math.round(barFillPct)}%`}
              centerSub={`${fmtCompactC(booked)} of ${fmtCompactC(goal)}`}
            />
            <div>
              <p className="text-body font-medium text-text">Revenue goal</p>
              <p className="text-micro text-text-secondary">{fmtCompactC(gg.toGo)} remaining</p>
            </div>
          </div>

          <div className="self-stretch" style={{ width: '0.5px', backgroundColor: borderColor }} />

          {/* Section 2 — Gap 1 · deals */}
          <div className="flex-1 flex flex-col items-center justify-center text-center gap-3 p-5">
            <MiniArc
              size={96}
              strokeWidth={9}
              pct={gap1Pct}
              fillColor={PIPELINE_BLUE}
              trackColor={arcTrackColor}
              centerValue={`${Math.round(gap1Pct)}%`}
              centerSub="of deal targets"
            />
            <div>
              <p className="text-body font-medium text-text">Gap 1 · deals</p>
              <p className="text-micro text-text-secondary">{fmtCompactC(dealTargetsOpen)} still open</p>
            </div>
          </div>

          <div className="self-stretch" style={{ width: '0.5px', backgroundColor: borderColor }} />

          {/* Section 3 — Gap 2 · incremental */}
          <div className="flex-1 flex flex-col items-center justify-center text-center gap-3 p-5">
            <MiniArc
              size={96}
              strokeWidth={9}
              pct={gap2Pct}
              fillColor={TIER_HEX.Hold}
              trackColor={arcTrackColor}
              centerValue={fmtCompactC(gg.gap2Booked)}
              centerSub="incremental sourced"
            />
            <div>
              <p className="text-body font-medium text-text">Gap 2 · incremental</p>
              <p className={`text-micro ${gg.gap2Booked === 0 ? 'text-warning' : 'text-text-secondary'}`}>
                {fmtCompactC(gg.gap2Booked)} incremental
              </p>
            </div>
          </div>

          <div className="self-stretch" style={{ width: '0.5px', backgroundColor: borderColor }} />

          {/* Section 4 — Affiliate pacing */}
          <div className="flex-1 flex flex-col items-center justify-center text-center gap-3 p-5">
            <div className="w-full max-w-[180px]">
              <p className="text-display tabular-nums text-text">{fmtCompactC(gg.affiliateBooked)}</p>
              <div className="relative h-2 rounded-full overflow-hidden mt-2" style={{ backgroundColor: arcTrackColor }}>
                <div className="h-full rounded-full" style={{ width: `${Math.max(0, Math.min(100, affiliatePct))}%`, backgroundColor: TIER_HEX['Scale now'] }} />
              </div>
              <div className="flex items-center justify-between mt-1.5 text-micro">
                <span className="text-positive">{fmtCompactC(gg.affiliateBooked)}</span>
                <span className="text-text-secondary">{fmtCompactC(gg.affiliatePipeline)}</span>
              </div>
            </div>
            <div>
              <p className="text-body font-medium text-text">Affiliate pacing</p>
              <p className={`text-micro ${affiliateOnTrack ? 'text-positive' : 'text-warning'}`}>
                {affiliateOnTrack ? 'on track' : 'behind'}
              </p>
            </div>
          </div>
        </div>
      </Card>

      {/* Pipeline Funnel — replaces the Week over week DataTable, same thisWeek/lastWeek-by-stage data */}
      <Card>
        <h4 className="text-section-heading text-text mb-3">Pipeline funnel — this week</h4>
        <PipelineFunnel thisWeekByStage={thisWeekByStage} lastWeekByStage={lastWeekByStage} />
      </Card>

      {/* Quarter summary + New publisher returns, side by side */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <div className="flex items-center justify-between mb-1.5">
            <h4 className="text-section-heading text-text">Quarter summary</h4>
            <Button
              variant="secondary"
              onClick={() => {
                navigator.clipboard.writeText(quarterSummary);
                setCopiedSummary(true);
                setTimeout(() => setCopiedSummary(false), 1500);
              }}
            >
              {copiedSummary ? 'Copied' : 'Copy'}
            </Button>
          </div>
          <div>
            {summaryRows.map((row, i) => (
              <SummaryRow
                key={row.label}
                label={row.label}
                value={row.value}
                valueClassName={row.className}
                isLast={i === summaryRows.length - 1}
                borderColor={borderColor}
              />
            ))}
          </div>
        </Card>

        <div>
          <h4 className="text-section-heading text-text mb-1.5">New publisher returns, this quarter</h4>
          <NewPubCardList rows={newPubs} channelByPublisher={channelByPublisher} emptyMessage="No new publishers this quarter" />
        </div>
      </div>

      {/* Net new revenue by month */}
      <Card>
        <h4 className="text-section-heading text-text mb-3">Net new revenue by month, 2026 YTD</h4>
        {chartMounted && revenueMonths.length > 0 ? (
          <div style={{ height: '140px' }}><Bar data={chartData} options={chartOptions} /></div>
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

      {/* Sponsored */}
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

  // Channel-level ROAS for the channel bar chart's tier coloring — aggregated from the same
  // lifetime perf rows and classified via the same scaleDecision() tiers as the Scale decision
  // pill elsewhere (only the grouping key — channel instead of publisher — is new).
  const channelRoas = new Map<string, { spend: number; funded: number }>();
  for (const p of perf) {
    const ch = channelByPublisher.get(p.publisher.toLowerCase()) ?? 'Unassigned';
    const cur = channelRoas.get(ch) ?? { spend: 0, funded: 0 };
    cur.spend += p.cost;
    cur.funded += p.fundedDollars;
    channelRoas.set(ch, cur);
  }

  const newPubColumns = buildNewPubColumns(channelByPublisher);

  const recentChangeColumns: DataTableColumn<StageLogRow>[] = [
    { key: 'date', header: 'Date', width: '120px', render: r => fmtDate(r.date!) },
    { key: 'publisher', header: 'Publisher', truncate: true, width: '180px', render: r => r.publisher },
    { key: 'owner', header: 'Owner', width: '100px', render: r => r.owner },
    { key: 'change', header: 'Change', truncate: true, width: '150px', render: r => r.change },
    { key: 'details', header: 'Details', truncate: true, width: '340px', render: r => r.details || '—' },
  ];

  return (
    <div className="space-y-4">
      <ContractReviewAlertStrip rows={tracker} />

      <div>
        <h4 className="text-section-heading text-text mb-1.5">Where to scale spend: new publishers</h4>
        <DataTable compact columns={newPubColumns} rows={whereToScale} rowKey={p => p.publisher} emptyMessage="No new publishers this quarter" />
      </div>

      <Card>
        <h4 className="text-section-heading text-text mb-3">Pipeline by manager</h4>
        <ManagerBarChart groups={byManager} />
      </Card>

      <Card>
        <h4 className="text-section-heading text-text mb-3">Pipeline by channel</h4>
        <ChannelBarChart groups={byChannel} channelRoas={channelRoas} />
      </Card>

      <div>
        <h4 className="text-section-heading text-text mb-1.5">Contract Review delays</h4>
        <ContractReviewCardRows rows={contractReviewRows} />
      </div>

      <div>
        <h4 className="text-section-heading text-text mb-1.5">Late-stage pipeline by go-live month</h4>
        <GoLiveMonthCardRows rows={lateStageByMonth} />
      </div>

      <div>
        <h4 className="text-section-heading text-text mb-1.5">Recent tracker changes</h4>
        <DataTable compact columns={recentChangeColumns} rows={recentChanges} rowKey={r => `${r.publisher}-${r.date!.getTime()}-${r.change}-${r.details}`} emptyMessage="No recent changes" />
      </div>
    </div>
  );
}

// ── By manager lens ──────────────────────────────────────────────────────────────

function ByManagerLens({ data }: { data: NewBizData }) {
  const { tracker, stageLog, firstRun, perf, quarter } = data;

  const managers = [...new Set(tracker.map(t => t.owner).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  // A5: "By manager defaults to the first manager alphabetically, with a SearchableSelect."
  const [selectedManager, setSelectedManager] = useState<string>(() => managers[0] ?? '');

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
  const openCount = managerDeals.filter(d => d.bucket === 'Open').length;
  const wonCount = managerDeals.filter(d => d.bucket === 'Won').length;
  const deadCount = managerDeals.filter(d => d.bucket === 'Dead').length;

  return (
    <div className="space-y-4">
      <ControlStrip>
        <SearchableSelect
          options={managers}
          value={selectedManager}
          onChange={setSelectedManager}
          placeholder="Search managers…"
          commitOnSelectOnly
          className="min-w-[200px]"
        />
      </ControlStrip>

      {/* "To update" count moved into the KPI tiles row as the 4th tile, accent-colored */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <KPITile label="Open" value={fmtN(openCount)} />
        <KPITile label="Won" value={fmtN(wonCount)} />
        <KPITile label="Dead" value={fmtN(deadCount)} />
        <KPITile label="To update" value={fmtN(toUpdateCount)} valueClassName="text-accent" />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <h4 className="text-section-heading text-text mb-3">{`${selectedManager || 'Manager'}'s stage breakdown`}</h4>
          <StageBarChart countsByStage={managerPipeline?.countsByStage ?? {}} />
        </Card>

        <div>
          <h4 className="text-section-heading text-text mb-1.5">{`${selectedManager || 'Manager'}'s new-publisher performance`}</h4>
          <NewPubCardList rows={managerNewPubs} channelByPublisher={channelByPublisher} emptyMessage="No new publishers for this manager this quarter" />
        </div>
      </div>

      <div>
        <h4 className="text-section-heading text-text mb-1.5">Deals to update</h4>
        <FlaggedDealCardRows deals={managerDeals} />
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
