'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useDeepLink } from '@/lib/urlState';
import { SheetRow } from '@/lib/sheets';
import { Line } from 'react-chartjs-2';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Tooltip,
  Legend,
} from 'chart.js';
ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, Tooltip, Legend);

interface PacingData {
  daily: SheetRow[];
  forecast: SheetRow[];
}

interface PacingTabProps {
  dateRange?: string;
  customStart?: string;
  customEnd?: string;
  accountId?: string;
  accountName?: string;
  onNavigateToPartnerships?: () => void;
  onNavigateToOverview?: () => void;
}


function fmt2(n: number): string {
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtInt(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

function fmtPct(n: number): string {
  return n.toFixed(0) + '%';
}

function deltaTextClass(pct: number): string {
  if (pct >= 5) return 'text-emerald-400';
  if (pct <= -5) return 'text-red-400';
  return 'text-amber-400';
}

function deltaLabel(pct: number): string {
  return (pct >= 0 ? '+' : '') + pct.toFixed(1) + '%';
}

function pctDelta(actual: number, target: number): number {
  if (target === 0) return 0;
  return ((actual - target) / target) * 100;
}

function parsePacingDate(s: string): Date | null {
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/);
  return m ? new Date(2000 + parseInt(m[3]), parseInt(m[1]) - 1, parseInt(m[2])) : null;
}

function filterByDateRange(rows: SheetRow[], range: string, start: string, end: string): SheetRow[] {
  const today = new Date(); today.setHours(23, 59, 59, 999);
  const parseD = parsePacingDate;
  if (range === 'custom' && start && end) {
    const s = new Date(start + 'T00:00:00');
    const e = new Date(end + 'T23:59:59');
    return rows.filter(r => { const d = parseD(r.date); return d && d >= s && d <= e; });
  }
  if (range === 'mtd') {
    const firstOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);
    return rows.filter(r => { const d = parseD(r.date); return d && d >= firstOfMonth && d <= today; });
  }
  const days = range === 'last_7d' ? 7 : range === 'last_14d' ? 14 : 30;
  const cutoff = new Date(today); cutoff.setDate(today.getDate() - days);
  return rows.filter(r => { const d = parseD(r.date); return d && d >= cutoff && d <= today; });
}


function SkeletonCards() {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
      {[0, 1, 2].map(i => (
        <div key={i} className="bg-zinc-800 border border-zinc-700 rounded-xl p-4 animate-pulse">
          <div className="h-3 bg-zinc-700 rounded w-2/3 mb-3"></div>
          <div className="h-7 bg-zinc-700 rounded w-3/4 mb-2"></div>
          <div className="h-3 bg-zinc-700 rounded w-1/2 mb-2"></div>
          <div className="h-5 bg-zinc-700 rounded w-1/3"></div>
        </div>
      ))}
    </div>
  );
}

interface ChannelEntry {
  name: string;
  spend: number;
  fundedDollars: number;
  funded: number;
  cpFunded: number;
  roas: number;
  pixelFundedDollars: number;
  pixelRoas: number;
  cpPixelFunded: number;
  starts: number;
  cpStart: number;
  tofu: number;
  cpTofu: number;
  traffic: number;
}

const CHANNEL_TYPE_MAP: Record<string, 'paid' | 'comms' | 'referral' | 'organic'> = {
  // Paid — real channel names
  'Facebook Prospecting':           'paid',
  'Facebook Retargeting':           'paid',
  'Google Branded':                 'paid',
  'Google NonBranded':              'paid',
  'Google Discovery Prospecting':   'paid',
  'Google Discovery Retargeting':   'paid',
  'Google Display Retargeting':     'paid',
  'Google Pmax Prospecting':        'paid',
  'Google Youtube Prospecting':     'paid',
  'Google Youtube Retargeting':     'paid',
  'Bing Branded':                   'paid',
  'Bing NonBranded':                'paid',
  'LinkedIn Prospecting':           'paid',
  'LinkedIn Retargeting':           'paid',
  'Taboola Prospecting':            'paid',
  'Taboola Retargeting':            'paid',
  'Twitter Prospecting':            'paid',
  'Twitter Retargeting':            'paid',
  'Partnerships':                   'paid',
  // Paid — demo channel names
  'Meta — Prospecting':             'paid',
  'Meta — Retargeting':             'paid',
  'Google Search':                  'paid',
  'Google Display':                 'paid',
  'Taboola':                        'paid',
  'AppLovin':                       'paid',
  'OLV / CTV':                      'paid',
  'Affiliate':                      'paid',
  'X (Twitter)':                    'paid',
  // Comms
  'Email':                          'comms',
  // Referral
  'Referral':                       'referral',
  'Referral Retargeting':           'referral',
  // Organic
  'Direct':                         'organic',
  'Other':                          'organic',
  'Organic':                        'organic',
  'Organic Prospecting':            'organic',
  'Organic Retargeting':            'organic',
};

function getChannelType(name: string): 'paid' | 'comms' | 'referral' | 'organic' | 'other' {
  return CHANNEL_TYPE_MAP[name] ?? 'other';
}

// Channels that are attribution/tracking only — not optimizable paid media.
// They get no type badge and are excluded from Scale/Monitor/Cut filtering.
const NON_OPTIMIZABLE = new Set(['Email', 'Direct', 'Other', 'Referral', 'Organic']);
function isNonOptimizable(name: string): boolean { return NON_OPTIMIZABLE.has(name); }

// Determines threshold tier from channel name.
// Retargeting channels have a higher ROAS bar than Prospecting/Branded/default.
function getFunnelType(name: string): 'retargeting' | 'prospecting' {
  return name.includes('Retargeting') ? 'retargeting' : 'prospecting';
}

function getChannelRec(ch: ChannelEntry): {
  label: string; textClass: string; pillClass: string; usingTagFallback: boolean;
} {
  // Non-optimizable: no badge ever
  if (isNonOptimizable(ch.name))
    return { label: '', textClass: '', pillClass: '', usingTagFallback: false };
  // Partnerships: keep teal pill (Ad Network category tag)
  if (ch.name === 'Partnerships')
    return { label: 'Ad Network', textClass: '', pillClass: 'bg-teal-500/15 text-teal-400 border border-teal-500/20', usingTagFallback: false };
  // No spend data yet
  if (ch.spend === 0)
    return { label: 'No Data', textClass: 'text-zinc-500', pillClass: '', usingTagFallback: false };

  // Status signal: always use tag ROAS — it's the primary performance signal.
  // Pixel ROAS is an attribution view only, not the optimization recommendation basis.
  const usingTagFallback = false;
  const effectiveRoas    = ch.roas;

  // Thresholds in ROAS % — Scale/Monitor/Cut based on network benchmark of ~400%.
  // Retargeting has a higher expected ROAS than prospecting.
  const isRetargeting = getFunnelType(ch.name) === 'retargeting';
  const scaleAt  = isRetargeting ? 600 : 450;
  const cutBelow = isRetargeting ? 300 : 200;

  if (effectiveRoas >= scaleAt)
    return { label: 'Scale',   textClass: 'text-emerald-400', pillClass: '', usingTagFallback };
  if (effectiveRoas < cutBelow)
    return { label: 'Cut',     textClass: 'text-red-400',     pillClass: '', usingTagFallback };
  return   { label: 'Monitor', textClass: 'text-amber-400',   pillClass: '', usingTagFallback };
}

// Module-level cache so tab switches don't re-fetch (per account)
const sheetsCacheMap = new Map<string, { daily: SheetRow[]; forecast: SheetRow[] }>();
const sheetsCacheTimeMap = new Map<string, number>();
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

type TypeFilter   = '' | 'paid' | 'comms' | 'referral' | 'organic';
type StatusFilter = string[]; // active status labels; empty = show all

const TYPE_CHIPS:   { label: string; value: TypeFilter }[]   = [
  { label: 'All',      value: '' },
  { label: 'Paid',     value: 'paid' },
  { label: 'Comms',    value: 'comms' },
  { label: 'Referral', value: 'referral' },
  { label: 'Organic',  value: 'organic' },
];
const STATUS_CHIPS: { label: string; value: string }[] = [
  { label: 'Scale',   value: 'Scale' },
  { label: 'Monitor', value: 'Monitor' },
  { label: 'Cut',     value: 'Cut' },
];

// ── Channel sub-page helpers ───────────────────────────────────────────────────

interface KpiMetric { label: string; value: string; color?: string; }

function getChannelMetrics(ch: ChannelEntry): KpiMetric[] {
  const isSimple = ['comms', 'referral', 'organic'].includes(getChannelType(ch.name));
  if (isSimple) {
    const metrics: KpiMetric[] = [
      { label: 'Revenue', value: fmt2(ch.fundedDollars) },
      { label: 'Conversions', value: fmtInt(ch.funded) },
    ];
    if (ch.starts > 0)  metrics.push({ label: 'Starts', value: fmtInt(ch.starts) });
    if (ch.tofu > 0)    metrics.push({ label: 'TOFU', value: fmtInt(ch.tofu) });
    return metrics;
  }
  const metrics: KpiMetric[] = [
    { label: 'Spend', value: fmt2(ch.spend) },
    { label: 'Starts', value: ch.starts > 0 ? fmtInt(ch.starts) : '—' },
    { label: 'Cost per Start', value: ch.cpStart > 0 ? fmt2(ch.cpStart) : '—' },
    { label: 'TOFU', value: ch.tofu > 0 ? fmtInt(ch.tofu) : '—' },
    { label: 'Cost per TOFU', value: ch.cpTofu > 0 ? fmt2(ch.cpTofu) : '—' },
    { label: 'ROAS', value: fmtPct(ch.roas), color: ch.roas >= 150 ? '#34d399' : ch.roas < 50 ? '#f87171' : '#fbbf24' },
    { label: 'Revenue', value: fmt2(ch.fundedDollars) },
    { label: 'Cost per Funded', value: ch.cpFunded > 0 ? fmt2(ch.cpFunded) : '—' },
  ];
  if (ch.pixelFundedDollars > 0) {
    metrics.push(
      { label: 'Funded $ (Pixel)', value: fmt2(ch.pixelFundedDollars) },
      { label: 'ROAS (Pixel)', value: fmtPct(ch.pixelRoas), color: ch.pixelRoas > 120 ? '#34d399' : ch.pixelRoas < 60 ? '#f87171' : '#fbbf24' },
    );
  }
  return metrics;
}

function getMondayKey(d: Date): string {
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  const mon = new Date(d);
  mon.setDate(d.getDate() + diff);
  return mon.toISOString().slice(0, 10);
}

function isWeeklyRange(dateRange: string, customStart: string, customEnd: string): boolean {
  if (dateRange === 'last_7d' || dateRange === 'last_14d' || dateRange === 'last_30d' || dateRange === 'mtd') return false;
  if (dateRange === 'custom' && customStart && customEnd) {
    return new Date(customEnd + 'T00:00:00').getTime() - new Date(customStart + 'T00:00:00').getTime() > 30 * 86400000;
  }
  return false;
}

function CampaignPerformanceChart({ daily, dateRange, customStart, customEnd, rangeLabel }: {
  daily: SheetRow[];
  dateRange: string; customStart: string; customEnd: string; rangeLabel: string;
}) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);

  const points = useMemo(() => {
    const filtered = filterByDateRange(daily, dateRange, customStart, customEnd)
      .filter(r => r.actuals.spend > 0 || r.actuals.fundedDollars > 0);
    const weekly = isWeeklyRange(dateRange, customStart, customEnd);
    const map = new Map<string, { spend: number; fundedDollars: number; snapshotFunded: number }>();
    for (const row of filtered) {
      const d = parsePacingDate(row.date);
      if (!d) continue;
      const key = weekly ? getMondayKey(d) : d.toISOString().slice(0, 10);
      if (!map.has(key)) map.set(key, { spend: 0, fundedDollars: 0, snapshotFunded: 0 });
      const e = map.get(key)!;
      e.spend += row.actuals.spend;
      e.fundedDollars += row.actuals.fundedDollars;
      e.snapshotFunded += row.snapshot.fundedDollars;
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, d]) => ({
        label: new Date(key + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
        spend: d.spend,
        fundedDollars: d.fundedDollars,
        snapshotFunded: d.snapshotFunded,
      }));
  }, [daily, dateRange, customStart, customEnd]);

  if (!mounted || points.length < 2) return null;

  const axisColor = '#a1a1aa';
  const gridColor = '#ffffff15';
  const chartData = {
    labels: points.map(p => p.label),
    datasets: [
      { label: 'Actual Spend', data: points.map(p => Math.round(p.spend)), borderColor: '#f59e0b', backgroundColor: '#f59e0b', pointBackgroundColor: '#f59e0b', tension: 0.3, yAxisID: 'ySpend' },
      { label: 'Actual Funded $', data: points.map(p => Math.round(p.fundedDollars)), borderColor: '#818cf8', backgroundColor: '#818cf8', pointBackgroundColor: '#818cf8', tension: 0.3, yAxisID: 'yFunded' },
      { label: 'Target Funded $', data: points.map(p => Math.round(p.snapshotFunded)), borderColor: 'rgba(255,255,255,0.4)', backgroundColor: 'rgba(255,255,255,0.4)', pointBackgroundColor: 'rgba(255,255,255,0.4)', borderDash: [5, 5], tension: 0.3, yAxisID: 'yFunded' },
    ],
  };
  const options = {
    responsive: true, maintainAspectRatio: false,
    plugins: {
      legend: { position: 'top' as const, labels: { color: axisColor, boxWidth: 12, font: { size: 11 } } },
      tooltip: { mode: 'index' as const, intersect: false },
    },
    scales: {
      x: { ticks: { color: axisColor, font: { size: 10 } }, grid: { color: gridColor }, border: { color: gridColor } },
      yFunded: { type: 'linear' as const, position: 'left' as const, ticks: { color: '#818cf8', font: { size: 10 }, callback: (v: unknown) => `$${Number(v).toLocaleString('en-US', { notation: 'compact' })}` }, grid: { color: gridColor }, border: { color: gridColor } },
      ySpend: { type: 'linear' as const, position: 'right' as const, ticks: { color: '#f59e0b', font: { size: 10 }, callback: (v: unknown) => `$${Number(v).toLocaleString('en-US', { notation: 'compact' })}` }, grid: { drawOnChartArea: false }, border: { color: gridColor } },
    },
  };
  return (
    <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-4">
      <div className="mb-3">
        <h4 className="text-sm font-semibold text-white">Campaign Performance</h4>
        <p className="text-xs text-zinc-500">{rangeLabel}</p>
      </div>
      <div style={{ height: '220px' }}><Line data={chartData} options={options} /></div>
    </div>
  );
}

function ChannelTrendChart({ channelName, daily, dateRange, customStart, customEnd, rangeLabel }: {
  channelName: string; daily: SheetRow[];
  dateRange: string; customStart: string; customEnd: string; rangeLabel: string;
}) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);

  const points = useMemo(() => {
    const filtered = filterByDateRange(daily, dateRange, customStart, customEnd);
    const weekly = isWeeklyRange(dateRange, customStart, customEnd);
    const map = new Map<string, { spend: number; fundedDollars: number }>();
    for (const row of filtered) {
      const d = parsePacingDate(row.date);
      if (!d) continue;
      const ch = row.channels[channelName];
      if (!ch) continue;
      const key = weekly ? getMondayKey(d) : d.toISOString().slice(0, 10);
      if (!map.has(key)) map.set(key, { spend: 0, fundedDollars: 0 });
      const e = map.get(key)!;
      e.spend += ch.spend;
      e.fundedDollars += ch.fundedDollars;
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, d]) => ({
        label: new Date(key + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
        spend: d.spend,
        roas: d.spend > 0 ? (d.fundedDollars / d.spend) * 100 : 0,
      }));
  }, [channelName, daily, dateRange, customStart, customEnd]);

  if (!mounted || points.length < 2) return null;

  const axisColor = '#a1a1aa';
  const gridColor = '#ffffff15';
  const chartData = {
    labels: points.map(p => p.label),
    datasets: [
      { label: 'ROAS %', data: points.map(p => parseFloat(p.roas.toFixed(1))), borderColor: '#818cf8', backgroundColor: '#818cf8', pointBackgroundColor: '#818cf8', tension: 0.3, yAxisID: 'yRoas' },
      { label: 'Spend $', data: points.map(p => Math.round(p.spend)), borderColor: '#f59e0b', backgroundColor: '#f59e0b', pointBackgroundColor: '#f59e0b', tension: 0.3, yAxisID: 'ySpend' },
    ],
  };
  const options = {
    responsive: true, maintainAspectRatio: false,
    plugins: {
      legend: { position: 'top' as const, labels: { color: axisColor, boxWidth: 12, font: { size: 11 } } },
      tooltip: { mode: 'index' as const, intersect: false },
    },
    scales: {
      x: { ticks: { color: axisColor, font: { size: 10 } }, grid: { color: gridColor }, border: { color: gridColor } },
      yRoas: { type: 'linear' as const, position: 'left' as const, ticks: { color: '#818cf8', font: { size: 10 }, callback: (v: unknown) => `${v}%` }, grid: { color: gridColor }, border: { color: gridColor } },
      ySpend: { type: 'linear' as const, position: 'right' as const, ticks: { color: '#f59e0b', font: { size: 10 }, callback: (v: unknown) => `$${Number(v).toLocaleString('en-US', { notation: 'compact' })}` }, grid: { drawOnChartArea: false }, border: { color: gridColor } },
    },
  };
  return (
    <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-4">
      <div className="mb-3">
        <h4 className="text-sm font-semibold text-white">Performance Trends</h4>
        <p className="text-xs text-zinc-500">{rangeLabel}</p>
      </div>
      <div style={{ height: '220px' }}><Line data={chartData} options={options} /></div>
    </div>
  );
}

type SortDir = 'asc' | 'desc';
type SortCol = 'date' | 'spend' | 'traffic' | 'starts' | 'cpStart' | 'tofu' | 'cpTofu' | 'funded' | 'fundedDollars' | 'pixelFundedDollars' | 'cpFunded' | 'roas' | 'pixelRoas' | 'clickToStart' | 'startToTofu' | 'tofuToFunded' | 'clickToFund' | 'costPerClick' | 'startToFunded';

const NON_FUNNEL = new Set(['Email', 'Direct', 'Organic', 'Organic Prospecting', 'Organic Retargeting', 'Referral', 'Referral Retargeting', 'Other']);
function hasFunnelMetrics(name: string): boolean { return !NON_FUNNEL.has(name); }

function fmtRate(val: number | null): string {
  if (val === null || !isFinite(val)) return '—';
  return (val * 100).toFixed(1) + '%';
}
function fmtCostPerClick(val: number | null): string {
  if (val === null || !isFinite(val)) return '—';
  return '$' + val.toFixed(2);
}

function ChannelDailyTable({ channelName, daily, dateRange, customStart, customEnd }: {
  channelName: string; daily: SheetRow[];
  dateRange: string; customStart: string; customEnd: string;
}) {
  const [sortCol, setSortCol] = useState<SortCol>('date');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const [view, setView] = useState<'performance' | 'funnel'>('performance');

  const rows = useMemo(() => {
    const filtered = filterByDateRange(daily, dateRange, customStart, customEnd);
    return filtered
      .filter(row => {
        const ch = row.channels[channelName];
        return ch && (ch.spend > 0 || ch.funded > 0 || ch.fundedDollars > 0);
      })
      .map(row => {
        const ch = row.channels[channelName];
        const spend = ch.spend;
        const funded = ch.funded;
        const fundedDollars = ch.fundedDollars;
        const pixelFundedDollars = ch.pixelFundedDollars ?? 0;
        const starts = ch.starts ?? 0;
        const tofu = ch.tofu ?? 0;
        const traffic = ch.traffic ?? 0;
        const cpFunded = funded > 0 ? spend / funded : 0;
        const cpStart = starts > 0 ? spend / starts : 0;
        const cpTofu = tofu > 0 ? spend / tofu : 0;
        const roas = spend > 0 ? (fundedDollars / spend) * 100 : 0;
        const pixelRoas = spend > 0 && pixelFundedDollars > 0 ? (pixelFundedDollars / spend) * 100 : 0;
        // Funnel computed
        const lpCvr = traffic > 0 ? starts / traffic : 0;
        const startToTofu = starts > 0 ? tofu / starts : 0;
        const startToFunded = starts > 0 ? funded / starts : 0;
        const tofuToFunded = tofu > 0 ? funded / tofu : 0;
        const clickToFund = traffic > 0 ? funded / traffic : 0;
        const costPerClick = traffic > 0 ? spend / traffic : 0;
        const dateObj = parsePacingDate(row.date);
        return { date: row.date, dateObj, spend, traffic, starts, cpStart, tofu, cpTofu, funded, fundedDollars, pixelFundedDollars, cpFunded, roas, pixelRoas, lpCvr, startToTofu, startToFunded, tofuToFunded, clickToFund, costPerClick };
      });
  }, [channelName, daily, dateRange, customStart, customEnd]);

  const hasPixel = useMemo(() => rows.some(r => r.pixelFundedDollars > 0), [rows]);
  const noFunnel = !hasFunnelMetrics(channelName);

  const sorted = useMemo(() => {
    const dir = sortDir === 'desc' ? -1 : 1;
    return [...rows].sort((a, b) => {
      let av: number, bv: number;
      if (sortCol === 'date') {
        av = a.dateObj?.getTime() ?? 0;
        bv = b.dateObj?.getTime() ?? 0;
      } else if (sortCol in a) {
        av = a[sortCol as keyof typeof a] as number;
        bv = b[sortCol as keyof typeof b] as number;
      } else {
        av = 0; bv = 0;
      }
      return (av - bv) * dir;
    });
  }, [rows, sortCol, sortDir]);

  const totals = useMemo(() => {
    const t = { spend: 0, traffic: 0, starts: 0, tofu: 0, funded: 0, fundedDollars: 0, pixelFundedDollars: 0 };
    for (const r of rows) {
      t.spend              += r.spend;
      t.traffic            += r.traffic;
      t.starts             += r.starts;
      t.tofu               += r.tofu;
      t.funded             += r.funded;
      t.fundedDollars      += r.fundedDollars;
      t.pixelFundedDollars += r.pixelFundedDollars;
    }
    return t;
  }, [rows]);

  if (rows.length === 0) return null;

  function handleSort(col: SortCol) {
    if (col === sortCol) {
      setSortDir(d => d === 'desc' ? 'asc' : 'desc');
    } else {
      setSortCol(col);
      setSortDir('desc');
    }
  }

  function arrow(col: SortCol) {
    if (col !== sortCol) return <span style={{ color: '#4a5568', marginLeft: 3 }}>↕</span>;
    return <span style={{ color: '#00B4D8', marginLeft: 3 }}>{sortDir === 'desc' ? '↓' : '↑'}</span>;
  }

  const fmtD = (n: number) => '$' + Math.round(n).toLocaleString('en-US');
  const fmtN = (n: number) => Math.round(n).toLocaleString('en-US');
  const fmtR = (n: number) => n.toFixed(0) + '%';
  const roasColor = (n: number) => n >= 150 ? '#34d399' : n >= 100 ? '#fbbf24' : '#f87171';

  const thStyle: React.CSSProperties = { fontSize: 10, fontWeight: 500, color: '#a1a1aa', padding: '6px 8px', textAlign: 'center', cursor: 'pointer', whiteSpace: 'nowrap', userSelect: 'none', textTransform: 'uppercase', letterSpacing: '0.07em' };
  const thLeft: React.CSSProperties = { ...thStyle, textAlign: 'left' };
  const tdStyle: React.CSSProperties = { fontSize: 11, color: '#e4e4e7', padding: '8px 8px', textAlign: 'center', whiteSpace: 'nowrap', verticalAlign: 'middle', fontFamily: 'ui-monospace, monospace' };
  const tdLeft: React.CSSProperties = { ...tdStyle, textAlign: 'left', fontFamily: 'inherit' };

  const perfCols: { key: SortCol; label: string; title?: string }[] = [
    { key: 'date',              label: 'Date' },
    { key: 'spend',             label: 'Spend' },
    { key: 'starts',            label: 'Starts' },
    { key: 'cpStart',           label: 'Cost/Start' },
    { key: 'tofu',              label: 'TOFU' },
    { key: 'cpTofu',            label: 'Cost/TOFU' },
    { key: 'funded',            label: 'Convs.' },
    { key: 'fundedDollars',     label: 'Revenue' },
    ...(hasPixel ? [{ key: 'pixelFundedDollars' as SortCol, label: 'Revenue (px)' }] : []),
    { key: 'cpFunded',          label: 'Cost/Conv.' },
    { key: 'roas',              label: 'ROAS' },
    ...(hasPixel ? [{ key: 'pixelRoas' as SortCol, label: 'ROAS (px)' }] : []),
  ];

  const funnelCols: { key: SortCol; label: string; title?: string }[] = [
    { key: 'date',          label: 'Date' },
    { key: 'spend',         label: 'Spend' },
    { key: 'traffic',       label: 'Clicks',      title: 'Clicks (Traffic)' },
    { key: 'starts',        label: 'Starts' },
    { key: 'funded',        label: 'Convs.' },
    { key: 'clickToStart',  label: 'CTS%',        title: 'Click-to-Start %' },
    { key: 'clickToFund',   label: 'CTF%',        title: 'Click-to-Fund %' },
    { key: 'clickToStart',  label: 'Start%',      title: 'Start Rate %' },
    { key: 'startToTofu',   label: 'S-TOFU%',     title: 'Start-to-TOFU %' },
    { key: 'startToFunded', label: 'S-Conv%',     title: 'Start-to-Conv %' },
    { key: 'tofuToFunded',  label: 'TOFU-Conv%',  title: 'TOFU-to-Conv %' },
  ];

  const cols = view === 'funnel' ? funnelCols : perfCols;

  return (
    <div style={{ background: '#0f1a24', border: '1px solid #1a2d3d', borderRadius: '10px', overflow: 'hidden' }}>
      <div style={{ padding: '14px 16px 10px', borderBottom: '1px solid rgba(255,255,255,0.05)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <h4 className="text-sm font-semibold text-white">Daily Breakdown</h4>
        <div style={{ display: 'flex', gap: 4 }}>
          {(['performance', 'funnel'] as const).map(v => (
            <button
              key={v}
              onClick={() => { setView(v); setSortCol('date'); setSortDir('desc'); }}
              style={{
                fontSize: 11, padding: '3px 10px', borderRadius: 6, cursor: 'pointer', border: '1px solid',
                background: view === v ? 'rgba(8,145,178,0.15)' : 'rgba(39,39,42,0.8)',
                borderColor: view === v ? '#0891b2' : '#3f3f46',
                color: view === v ? '#67e8f9' : '#71717a',
                transition: 'all 150ms',
              }}
            >
              {v.charAt(0).toUpperCase() + v.slice(1)}
            </button>
          ))}
        </div>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
              {cols.map((col, i) => (
                <th
                  key={col.key + '-' + i}
                  title={col.title ?? col.label}
                  style={i === 0 ? thLeft : thStyle}
                  onClick={() => handleSort(col.key)}
                  onMouseEnter={e => (e.currentTarget.style.color = '#b0c4d8')}
                  onMouseLeave={e => (e.currentTarget.style.color = '#a1a1aa')}
                >
                  {col.label}{arrow(col.key)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.map((row, idx) => {
              const bg = idx % 2 === 1 ? 'rgba(255,255,255,0.02)' : 'transparent';
              if (view === 'funnel') {
                return (
                  <tr key={row.date + idx} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)', background: bg }}>
                    <td style={tdLeft}>{row.date}</td>
                    <td style={tdStyle}>{fmtD(row.spend)}</td>
                    <td style={tdStyle}>{row.traffic > 0 ? fmtN(row.traffic) : '—'}</td>
                    <td style={tdStyle}>{row.starts > 0 ? fmtN(row.starts) : '—'}</td>
                    <td style={tdStyle}>{row.funded > 0 ? fmtN(row.funded) : '—'}</td>
                    <td style={tdStyle}>{noFunnel ? '—' : fmtRate(row.traffic > 0 ? row.starts / row.traffic : null)}</td>
                    <td style={tdStyle}>{noFunnel ? '—' : fmtRate(row.traffic > 0 ? row.funded / row.traffic : null)}</td>
                    <td style={tdStyle}>{noFunnel ? '—' : fmtRate(row.traffic > 0 ? row.starts / row.traffic : null)}</td>
                    <td style={tdStyle}>{noFunnel ? '—' : fmtRate(row.starts > 0 ? row.tofu / row.starts : null)}</td>
                    <td style={tdStyle}>{noFunnel ? '—' : fmtRate(row.starts > 0 ? row.funded / row.starts : null)}</td>
                    <td style={tdStyle}>{noFunnel ? '—' : fmtRate(row.tofu > 0 ? row.funded / row.tofu : null)}</td>
                  </tr>
                );
              }
              return (
                <tr key={row.date + idx} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)', background: bg }}>
                  <td style={tdLeft}>{row.date}</td>
                  <td style={tdStyle}>{fmtD(row.spend)}</td>
                  <td style={tdStyle}>{row.starts > 0 ? fmtN(row.starts) : '—'}</td>
                  <td style={tdStyle}>{row.cpStart > 0 ? fmtD(row.cpStart) : '—'}</td>
                  <td style={tdStyle}>{row.tofu > 0 ? fmtN(row.tofu) : '—'}</td>
                  <td style={tdStyle}>{row.cpTofu > 0 ? fmtD(row.cpTofu) : '—'}</td>
                  <td style={tdStyle}>{fmtN(row.funded)}</td>
                  <td style={tdStyle}>{fmtD(row.fundedDollars)}</td>
                  {hasPixel && <td style={tdStyle}>{row.pixelFundedDollars > 0 ? fmtD(row.pixelFundedDollars) : '—'}</td>}
                  <td style={tdStyle}>{row.cpFunded > 0 ? fmtD(row.cpFunded) : '—'}</td>
                  <td style={{ ...tdStyle, fontWeight: 600, color: row.spend > 0 ? roasColor(row.roas) : '#a1a1aa' }}>{row.spend > 0 ? fmtR(row.roas) : '—'}</td>
                  {hasPixel && <td style={{ ...tdStyle, fontWeight: 600, color: row.pixelRoas > 0 ? roasColor(row.pixelRoas) : '#a1a1aa' }}>{row.pixelRoas > 0 ? fmtR(row.pixelRoas) : '—'}</td>}
                </tr>
              );
            })}
            {/* Total summary row */}
            {(() => {
              const t = totals;
              const tCpStart  = t.starts > 0  ? t.spend / t.starts  : null;
              const tCpTofu   = t.tofu > 0    ? t.spend / t.tofu    : null;
              const tCpFunded = t.funded > 0  ? t.spend / t.funded  : null;
              const tRoas     = t.spend > 0   ? (t.fundedDollars / t.spend) * 100 : null;
              const tPixelRoas = (t.spend > 0 && t.pixelFundedDollars > 0) ? (t.pixelFundedDollars / t.spend) * 100 : null;
              const totalBg: React.CSSProperties = { background: 'rgba(255,255,255,0.03)', borderTop: '2px solid rgba(255,255,255,0.1)' };
              const tdT: React.CSSProperties = { ...tdStyle, fontWeight: 700, color: '#f4f4f5' };
              const tdTL: React.CSSProperties = { ...tdLeft, fontWeight: 700, color: '#f4f4f5' };
              if (view === 'funnel') {
                return (
                  <tr style={totalBg}>
                    <td style={tdTL}>Total</td>
                    <td style={tdT}>{fmtD(t.spend)}</td>
                    <td style={tdT}>{t.traffic > 0 ? fmtN(t.traffic) : '—'}</td>
                    <td style={tdT}>{t.starts > 0 ? fmtN(t.starts) : '—'}</td>
                    <td style={tdT}>{t.funded > 0 ? fmtN(t.funded) : '—'}</td>
                    <td style={tdT}>{noFunnel ? '—' : fmtRate(t.traffic > 0 ? t.starts / t.traffic : null)}</td>
                    <td style={tdT}>{noFunnel ? '—' : fmtRate(t.traffic > 0 ? t.funded / t.traffic : null)}</td>
                    <td style={tdT}>{noFunnel ? '—' : fmtRate(t.traffic > 0 ? t.starts / t.traffic : null)}</td>
                    <td style={tdT}>{noFunnel ? '—' : fmtRate(t.starts > 0 ? t.tofu / t.starts : null)}</td>
                    <td style={tdT}>{noFunnel ? '—' : fmtRate(t.starts > 0 ? t.funded / t.starts : null)}</td>
                    <td style={tdT}>{noFunnel ? '—' : fmtRate(t.tofu > 0 ? t.funded / t.tofu : null)}</td>
                  </tr>
                );
              }
              return (
                <tr style={totalBg}>
                  <td style={tdTL}>Total</td>
                  <td style={tdT}>{fmtD(t.spend)}</td>
                  <td style={tdT}>{t.starts > 0 ? fmtN(t.starts) : '—'}</td>
                  <td style={tdT}>{tCpStart !== null ? fmtD(tCpStart) : '—'}</td>
                  <td style={tdT}>{t.tofu > 0 ? fmtN(t.tofu) : '—'}</td>
                  <td style={tdT}>{tCpTofu !== null ? fmtD(tCpTofu) : '—'}</td>
                  <td style={tdT}>{fmtN(t.funded)}</td>
                  <td style={tdT}>{fmtD(t.fundedDollars)}</td>
                  {hasPixel && <td style={tdT}>{t.pixelFundedDollars > 0 ? fmtD(t.pixelFundedDollars) : '—'}</td>}
                  <td style={tdT}>{tCpFunded !== null ? fmtD(tCpFunded) : '—'}</td>
                  <td style={{ ...tdT, color: tRoas !== null ? roasColor(tRoas) : '#a1a1aa' }}>{tRoas !== null ? fmtR(tRoas) : '—'}</td>
                  {hasPixel && <td style={{ ...tdT, color: tPixelRoas !== null ? roasColor(tPixelRoas) : '#a1a1aa' }}>{tPixelRoas !== null ? fmtR(tPixelRoas) : '—'}</td>}
                </tr>
              );
            })()}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ChannelSubPage({ channel, daily, dateRange, customStart, customEnd, rangeLabel, onBack }: {
  channel: ChannelEntry; daily: SheetRow[];
  dateRange: string; customStart: string; customEnd: string; rangeLabel: string;
  onBack: () => void;
}) {
  // Recompute aggregates live so KPI cards update when date selector changes
  const liveChannel = useMemo(() => {
    const filtered = filterByDateRange(daily, dateRange, customStart, customEnd);
    let spend = 0, fundedDollars = 0, funded = 0, pixelFundedDollars = 0, starts = 0, tofu = 0, traffic = 0;
    for (const row of filtered) {
      const ch = row.channels[channel.name];
      if (!ch) continue;
      spend += ch.spend;
      fundedDollars += ch.fundedDollars;
      funded += ch.funded;
      pixelFundedDollars += (ch.pixelFundedDollars ?? 0);
      starts += ch.starts ?? 0;
      tofu += ch.tofu ?? 0;
      traffic += ch.traffic ?? 0;
    }
    return {
      name: channel.name,
      spend,
      fundedDollars,
      funded,
      cpFunded: funded > 0 ? spend / funded : 0,
      roas: spend > 0 ? (fundedDollars / spend) * 100 : 0,
      pixelFundedDollars,
      pixelRoas: spend > 0 && pixelFundedDollars > 0 ? (pixelFundedDollars / spend) * 100 : 0,
      cpPixelFunded: 0,
      starts,
      cpStart: starts > 0 ? spend / starts : 0,
      tofu,
      cpTofu: tofu > 0 ? spend / tofu : 0,
      traffic,
    };
  }, [channel.name, daily, dateRange, customStart, customEnd]);

  const rec = getChannelRec(liveChannel);
  const metrics = getChannelMetrics(liveChannel);
  const colClass = metrics.length <= 2 ? 'grid-cols-2' : metrics.length <= 4 ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-2 sm:grid-cols-4 xl:grid-cols-5';
  const valFS = (s: string): number => s.length > 10 ? 22 : s.length > 7 ? 26 : 30;
  return (
    <div className="space-y-6">
      <div>
        <button
          onClick={onBack}
          style={{ color: '#2d8fa5', fontWeight: 500, fontSize: '13px', cursor: 'pointer', border: '1px solid #2d8fa5', borderRadius: '6px', padding: '4px 10px', background: 'rgba(45,143,165,0.1)', transition: 'background 150ms' }}
          onMouseEnter={e => (e.currentTarget.style.background = 'rgba(45,143,165,0.2)')}
          onMouseLeave={e => (e.currentTarget.style.background = 'rgba(45,143,165,0.1)')}
        >‹ Back to Pacing</button>
        <h2 className="text-lg font-semibold text-white mt-3 flex items-center gap-2">
          {channel.name === 'Partnerships' ? 'Ad Network' : channel.name}
          {rec.label && (
            <span className="flex items-center gap-1">
              {rec.pillClass ? (
                <span className={`text-xs font-semibold px-2 py-0.5 rounded-md ${rec.pillClass}`}>
                  {rec.label}
                </span>
              ) : (
                <span className={`font-semibold ${rec.textClass}`}>
                  {'● '}{rec.label}
                </span>
              )}
              {rec.usingTagFallback && (
                <span style={{ fontSize: 9, color: '#4a5568', fontFamily: 'ui-monospace, monospace', letterSpacing: '0.04em' }} title="Using tag ROAS (no pixel data)">T</span>
              )}
            </span>
          )}
        </h2>
      </div>
      <div className={`grid gap-2 ${colClass}`}>
        {metrics.map(m => (
          <div key={m.label} className="bg-zinc-800 border border-zinc-700 rounded-xl p-4 text-center flex flex-col items-center justify-center">
            <p style={{ fontSize: 11, color: '#a1a1aa', fontWeight: 500, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 8 }}>{m.label}</p>
            <p style={{ fontSize: valFS(m.value), fontWeight: 700, color: m.color ?? 'white', lineHeight: 1.1, fontFamily: 'ui-monospace, monospace' }}>{m.value}</p>
          </div>
        ))}
      </div>
      <ChannelTrendChart
        channelName={channel.name}
        daily={daily}
        dateRange={dateRange}
        customStart={customStart}
        customEnd={customEnd}
        rangeLabel={rangeLabel}
      />
      <ChannelDailyTable
        channelName={channel.name}
        daily={daily}
        dateRange={dateRange}
        customStart={customStart}
        customEnd={customEnd}
      />
    </div>
  );
}

export default function PacingTab({ dateRange = 'last_30d', customStart = '', customEnd = '', accountId = '', accountName = '', onNavigateToPartnerships, onNavigateToOverview }: PacingTabProps) {
  const [data, setData] = useState<PacingData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [typeFilter,      setTypeFilter]      = useState<TypeFilter>('');
  const [statusFilter,    setStatusFilter]    = useState<StatusFilter>([]);
  const [selectedChannel, setSelectedChannel] = useState<ChannelEntry | null>(null);
  const pendingChannelRef = useRef('');

  // ── Pacing URL deep-linking (pc_* params, via the shared UrlState layer) ────────────────────
  // pc_type/pc_status/pc_channel read raw initialValue directly rather than three independent
  // one-shot onRestore callbacks — a channel deep link intentionally SKIPS type/status restore
  // entirely (the linked channel should always be visible regardless of what type/status
  // filters happened to be in a shared URL), which needs all three values available together
  // to decide, not applied independently.
  const { initialValue: pcTypeInitial, setValue: setPcTypeParam } = useDeepLink('pc_type', () => {});
  const { initialValue: pcStatusInitial, setValue: setPcStatusParam } = useDeepLink('pc_status', () => {});
  const { initialValue: pcChannelInitial, setValue: setPcChannelParam } = useDeepLink('pc_channel', () => {});

  // ── Restore filter state from URL on mount ─────────────────────────────────
  useEffect(() => {
    if (pcChannelInitial) {
      // channel deep link: skip type/status restore so the linked channel is always visible
      pendingChannelRef.current = pcChannelInitial;
      return;
    }
    const ct = pcTypeInitial as TypeFilter;
    if (ct && ['paid', 'comms', 'referral', 'organic'].includes(ct)) setTypeFilter(ct);
    if (pcStatusInitial) {
      const values = pcStatusInitial.split(',')
        .map((s: string) => s.charAt(0).toUpperCase() + s.slice(1))
        .filter((s: string) => ['Scale', 'Monitor', 'Cut'].includes(s));
      if (values.length > 0) setStatusFilter(values);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Restore selected channel once data loads ───────────────────────────────
  useEffect(() => {
    if (!pendingChannelRef.current || !data) return;
    const channelName = pendingChannelRef.current;
    pendingChannelRef.current = '';
    const filteredDaily = filterByDateRange(data.daily ?? [], dateRange, customStart, customEnd);
    // Null-prototype — see the note on channelData below.
    const agg: Record<string, { spend: number; fundedDollars: number; funded: number; pixelFundedDollars: number; starts: number; tofu: number; traffic: number }> = Object.create(null);
    for (const r of filteredDaily) {
      for (const [ch, m] of Object.entries(r.channels ?? {})) {
        if (!agg[ch]) agg[ch] = { spend: 0, fundedDollars: 0, funded: 0, pixelFundedDollars: 0, starts: 0, tofu: 0, traffic: 0 };
        agg[ch].spend              += m.spend;
        agg[ch].fundedDollars      += m.fundedDollars;
        agg[ch].funded             += m.funded;
        agg[ch].pixelFundedDollars += m.pixelFundedDollars ?? 0;
        agg[ch].starts             += m.starts ?? 0;
        agg[ch].tofu               += m.tofu ?? 0;
        agg[ch].traffic            += m.traffic ?? 0;
      }
    }
    const d = agg[channelName];
    if (!d) return;
    setSelectedChannel({
      name:               channelName,
      spend:              d.spend,
      fundedDollars:      d.fundedDollars,
      funded:             d.funded,
      cpFunded:           d.funded > 0 ? d.spend / d.funded : 0,
      roas:               d.spend > 0 ? (d.fundedDollars / d.spend) * 100 : 0,
      pixelFundedDollars: d.pixelFundedDollars,
      pixelRoas:          d.spend > 0 && d.pixelFundedDollars > 0 ? (d.pixelFundedDollars / d.spend) * 100 : 0,
      cpPixelFunded:      0,
      starts:             d.starts,
      cpStart:            d.starts > 0 ? d.spend / d.starts : 0,
      tofu:               d.tofu,
      cpTofu:             d.tofu > 0 ? d.spend / d.tofu : 0,
      traffic:            d.traffic,
    });
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const CH_SORT_COLS = ['name', 'spend', 'traffic', 'starts', 'cpStart', 'tofu', 'cpTofu', 'funded', 'fundedDollars', 'cpFunded', 'roas', 'pixelFundedDollars', 'pixelRoas', 'clickToStart', 'startToTofu', 'tofuToFunded', 'clickToFund', 'costPerClick', 'startToFunded'] as const;
  type ChSortCol = typeof CH_SORT_COLS[number];
  const [chSortCol,       setChSortCol]       = useState<ChSortCol>('roas');
  const [chSortDir,       setChSortDir]       = useState<SortDir>('desc');
  const [chView,          setChView]          = useState<'performance' | 'funnel'>('performance');

  const { setValue: setPcSortParam } = useDeepLink('pc_sort', raw => {
    const last_ = raw.lastIndexOf('_');
    if (last_ <= 0) return;
    const col = raw.slice(0, last_);
    const dir = raw.slice(last_ + 1);
    if ((dir !== 'asc' && dir !== 'desc') || !CH_SORT_COLS.includes(col as ChSortCol)) return;
    setChSortCol(col as ChSortCol);
    setChSortDir(dir);
  });
  const { setValue: setPcViewParam } = useDeepLink('pc_view', raw => {
    if (raw === 'performance' || raw === 'funnel') setChView(raw);
  });

  // ── Sync filter + channel selection + chart sort/view changes to URL ───────
  useEffect(() => {
    setPcTypeParam(selectedChannel ? null : (typeFilter || null));
    setPcStatusParam(selectedChannel ? null : (statusFilter.length > 0 ? statusFilter.map(s => s.toLowerCase()).join(',') : null));
    setPcChannelParam(selectedChannel?.name ?? null);
    setPcSortParam((chSortCol !== 'roas' || chSortDir !== 'desc') ? `${chSortCol}_${chSortDir}` : null);
    setPcViewParam(chView !== 'performance' ? chView : null);
  }, [typeFilter, statusFilter, selectedChannel, chSortCol, chSortDir, chView]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const cacheKey = accountId ?? '';
    const cached = sheetsCacheMap.get(cacheKey);
    const cachedTime = sheetsCacheTimeMap.get(cacheKey) ?? 0;
    if (cached && Date.now() - cachedTime < CACHE_TTL) {
      setData(cached);
      setLoading(false);
      return;
    }
    setLoading(true);
    fetch(`/api/sheets?accountId=${encodeURIComponent(accountId ?? '')}`)
      .then(r => r.json())
      .then(d => {
        sheetsCacheMap.set(cacheKey, d);
        sheetsCacheTimeMap.set(cacheKey, Date.now());
        setData(d);
        setLoading(false);
      })
      .catch(() => { setError('Failed to load pacing data'); setLoading(false); });
  }, [accountId]);

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-white">Pacing</h2>
        </div>
        <SkeletonCards />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="bg-red-950 border border-red-700 rounded-xl px-4 py-3 text-red-300 text-sm">
        {error || 'No pacing data available.'}
      </div>
    );
  }

  const rows = filterByDateRange(data.forecast ?? [], dateRange, customStart, customEnd)
    .filter(r => r.actuals.spend > 0 || r.snapshot.spend > 0);

  // KPI totals — sourced exclusively from actuals (Looker Totals row), never from channel sums
  let actualSpend = 0, targetSpend = 0;
  let actualFunded = 0, targetFunded = 0;
  let actualPixelFunded = 0;
  let actualStarts = 0;
  let actualTofu = 0;
  let actualFundedCount = 0;
  for (const r of rows) {
    actualSpend       += r.actuals.spend;
    actualFunded      += r.actuals.fundedDollars;
    actualPixelFunded += r.actuals.pixelFundedDollars;
    actualStarts      += r.actuals.starts ?? 0;
    actualTofu        += r.actuals.tofu ?? 0;
    actualFundedCount += r.actuals.funded ?? 0;
    targetSpend       += r.snapshot.spend;
    targetFunded      += r.snapshot.fundedDollars;
  }

  const actualRoas      = actualSpend > 0 ? (actualFunded / actualSpend) * 100 : 0;
  const cpStart         = actualStarts > 0 ? actualSpend / actualStarts : 0;
  const cpTofu          = actualTofu  > 0 ? actualSpend / actualTofu  : 0;
  const actualPixelRoas = actualSpend > 0 && actualPixelFunded > 0 ? (actualPixelFunded / actualSpend) * 100 : 0;
  const targetRoas      = targetSpend > 0 ? (targetFunded / targetSpend) * 100 : 0;
  const spendPct        = pctDelta(actualSpend, targetSpend);
  const funded$Pct      = pctDelta(actualFunded, targetFunded);
  const roasPct         = pctDelta(actualRoas, targetRoas);

  // Channel aggregates
  const filteredDaily = filterByDateRange(data.daily ?? [], dateRange, customStart, customEnd);
  // Null-prototype: channel names come from the sheet, and a channel literally
  // named "__proto__" would otherwise make the `!channelData[ch]` guard below
  // read Object.prototype as truthy and accumulate onto it.
  const channelData: Record<string, { spend: number; fundedDollars: number; funded: number; pixelFundedDollars: number; starts: number; tofu: number; traffic: number }> = Object.create(null);
  for (const r of filteredDaily) {
    for (const [ch, m] of Object.entries(r.channels ?? {})) {
      if (!channelData[ch]) channelData[ch] = { spend: 0, fundedDollars: 0, funded: 0, pixelFundedDollars: 0, starts: 0, tofu: 0, traffic: 0 };
      channelData[ch].spend               += m.spend;
      channelData[ch].fundedDollars       += m.fundedDollars;
      channelData[ch].funded              += m.funded;
      channelData[ch].pixelFundedDollars  += m.pixelFundedDollars ?? 0;
      channelData[ch].starts              += m.starts ?? 0;
      channelData[ch].tofu                += m.tofu ?? 0;
      channelData[ch].traffic             += m.traffic ?? 0;
    }
  }
  const channelList: ChannelEntry[] = Object.entries(channelData)
    .filter(([, d]) => d.spend > 0 || d.funded > 0 || d.fundedDollars > 0)
    .map(([name, d]) => ({
      name,
      spend: d.spend,
      fundedDollars: d.fundedDollars,
      funded: d.funded,
      cpFunded: d.funded > 0 ? d.spend / d.funded : 0,
      roas: d.spend > 0 ? (d.fundedDollars / d.spend) * 100 : 0,
      pixelFundedDollars: d.pixelFundedDollars,
      pixelRoas: d.spend > 0 && d.pixelFundedDollars > 0 ? (d.pixelFundedDollars / d.spend) * 100 : 0,
      cpPixelFunded: 0, // pixel investor count not available in current data model
      starts:   d.starts,
      cpStart:  d.starts > 0 ? d.spend / d.starts : 0,
      tofu:     d.tofu,
      cpTofu:   d.tofu > 0 ? d.spend / d.tofu : 0,
      traffic:  d.traffic,
    }))
    .sort((a, b) => b.spend - a.spend);

  const today = new Date();
  const mtdLabel = `${today.getMonth() + 1}/1 — ${today.getMonth() + 1}/${today.getDate()}`;
  const rangeLabel = dateRange === 'last_7d'  ? 'Last 7 Days'
    : dateRange === 'last_14d' ? 'Last 14 Days'
    : dateRange === 'mtd'      ? `MTD (${mtdLabel})`
    : dateRange === 'custom' && customStart && customEnd ? `${customStart} — ${customEnd}`
    : 'Last 30 Days';

  const filteredChannels = channelList.filter(ch => {
    const type = getChannelType(ch.name);
    // Type filter: All=everything, Paid=paid only, Comms=Email, Referral=Referral, Organic=Direct/Other/Organic
    if (typeFilter && type !== typeFilter) return false;
    // Status filter: show only channels whose rec label matches any selected status
    // Uses getChannelRec for all channel types — non-optimizable returns '', Partnerships returns 'Ad Network',
    // so those are correctly excluded when Scale/Monitor/Cut filters are active
    if (statusFilter.length > 0 && !statusFilter.includes(getChannelRec(ch).label)) return false;
    return true;
  });


  if (selectedChannel) {
    return (
      <ChannelSubPage
        channel={selectedChannel}
        daily={data.daily ?? []}
        dateRange={dateRange}
        customStart={customStart}
        customEnd={customEnd}
        rangeLabel={rangeLabel}
        onBack={() => setSelectedChannel(null)}
      />
    );
  }

  return (
    <div className="space-y-6">

      {/* Header */}
      <div className="flex items-center gap-3">
        <h2 className="text-lg font-semibold text-white">Pacing</h2>
        {rows.length > 0 && (
          <span className="text-xs text-zinc-500">{rangeLabel} · {rows.length} days with actuals</span>
        )}
      </div>

      {/* Summary cards */}
      {(() => {
        const roasColor = (roas: number) =>
          roas >= 150 ? '#34d399' : roas >= 100 ? '#fbbf24' : '#f87171';
        // Dynamic font size: shrink for long formatted strings
        const valFS = (s: string): number => s.length > 10 ? 22 : s.length > 7 ? 26 : 30;
        const lbl: React.CSSProperties = { fontSize: 11, color: '#a1a1aa', fontWeight: 500, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 8 };
        const tgt: React.CSSProperties = { fontSize: 11, color: '#a1a1aa', marginTop: 6 };
        const card = 'pacing-number bg-zinc-800 border border-zinc-700 rounded-xl p-4 text-center flex flex-col items-center justify-center';
        return (
          <div className="space-y-2">
            {/* Row 1: Funnel */}
            <div className="grid grid-cols-5 gap-2">
              {/* Total Spend */}
              {(() => { const v = fmt2(actualSpend); return (
                <div className={card}>
                  <p style={lbl}>Total Spend</p>
                  <p style={{ fontSize: valFS(v), fontWeight: 700, color: '#fff', lineHeight: 1.1, fontFamily: 'ui-monospace, monospace' }}>{v}</p>
                  <p style={tgt}>Target: {fmt2(targetSpend)}</p>
                  <span className={`mt-1.5 text-xs font-mono font-semibold ${deltaTextClass(spendPct)}`}>{deltaLabel(spendPct)}</span>
                </div>
              ); })()}
              {/* Total Starts */}
              {(() => { const v = actualStarts > 0 ? actualStarts.toLocaleString('en-US') : '—'; return (
                <div className={card}>
                  <p style={lbl}>Total Starts</p>
                  <p style={{ fontSize: valFS(v), fontWeight: 700, color: '#fff', lineHeight: 1.1, fontFamily: 'ui-monospace, monospace' }}>{v}</p>
                </div>
              ); })()}
              {/* Cost per Start */}
              {(() => { const v = cpStart > 0 ? fmt2(cpStart) : '—'; return (
                <div className={card}>
                  <p style={lbl}>Cost per Start</p>
                  <p style={{ fontSize: valFS(v), fontWeight: 700, color: '#fff', lineHeight: 1.1, fontFamily: 'ui-monospace, monospace' }}>{v}</p>
                </div>
              ); })()}
              {/* Total TOFU */}
              {(() => { const v = actualTofu > 0 ? actualTofu.toLocaleString('en-US') : '—'; return (
                <div className={card}>
                  <p style={lbl}>Total TOFU</p>
                  <p style={{ fontSize: valFS(v), fontWeight: 700, color: '#fff', lineHeight: 1.1, fontFamily: 'ui-monospace, monospace' }}>{v}</p>
                </div>
              ); })()}
              {/* Cost per TOFU */}
              {(() => { const v = cpTofu > 0 ? fmt2(cpTofu) : '—'; return (
                <div className={card}>
                  <p style={lbl}>Cost per TOFU</p>
                  <p style={{ fontSize: valFS(v), fontWeight: 700, color: '#fff', lineHeight: 1.1, fontFamily: 'ui-monospace, monospace' }}>{v}</p>
                </div>
              ); })()}
            </div>
            {/* Row 2: Funded outcomes */}
            <div className="grid grid-cols-5 gap-2">
              {/* Funded $ */}
              {(() => { const v = fmt2(actualFunded); return (
                <div className={card}>
                  <p style={lbl}>Revenue</p>
                  <p style={{ fontSize: valFS(v), fontWeight: 700, color: '#fff', lineHeight: 1.1, fontFamily: 'ui-monospace, monospace' }}>{v}</p>
                  <p style={tgt}>Target: {fmt2(targetFunded)}</p>
                  <span className={`mt-1.5 text-xs font-mono font-semibold ${deltaTextClass(funded$Pct)}`}>{deltaLabel(funded$Pct)}</span>
                </div>
              ); })()}
              {/* Funded $ (Pixel) */}
              {(() => { const v = actualPixelFunded > 0 ? fmt2(actualPixelFunded) : '—'; return (
                <div className={card}>
                  <p style={lbl}>Revenue (Pixel)</p>
                  <p style={{ fontSize: valFS(v), fontWeight: 700, color: '#fff', lineHeight: 1.1, fontFamily: 'ui-monospace, monospace' }}>{v}</p>
                </div>
              ); })()}
              {/* Cost per Funded */}
              {(() => { const v = actualFundedCount > 0 ? fmt2(actualSpend / actualFundedCount) : '—'; return (
                <div className={card}>
                  <p style={lbl}>Cost per Conv.</p>
                  <p style={{ fontSize: valFS(v), fontWeight: 700, color: '#fff', lineHeight: 1.1, fontFamily: 'ui-monospace, monospace' }}>{v}</p>
                </div>
              ); })()}
              {/* Funded ROAS */}
              {(() => { const v = fmtPct(actualRoas); return (
                <div className={card}>
                  <p style={lbl}>ROAS</p>
                  <p style={{ fontSize: valFS(v), fontWeight: 700, color: '#fff', lineHeight: 1.1, fontFamily: 'ui-monospace, monospace' }}>{v}</p>
                  <p style={tgt}>Target: {fmtPct(targetRoas)}</p>
                  <span className={`mt-1.5 text-xs font-mono font-semibold ${deltaTextClass(roasPct)}`}>{deltaLabel(roasPct)}</span>
                </div>
              ); })()}
              {/* Funded ROAS (Pixel) */}
              {(() => { const v = actualPixelRoas > 0 ? fmtPct(actualPixelRoas) : '—'; return (
                <div className={card}>
                  <p style={lbl}>ROAS (Pixel)</p>
                  <p style={{ fontSize: valFS(v), fontWeight: 700, color: actualPixelRoas > 0 ? roasColor(actualPixelRoas) : '#f4f4f5', lineHeight: 1.1, fontFamily: 'ui-monospace, monospace' }}>{v}</p>
                </div>
              ); })()}
            </div>
          </div>
        );
      })()}

      {/* Campaign Performance chart */}
      <CampaignPerformanceChart
        daily={data.daily ?? []}
        dateRange={dateRange}
        customStart={customStart}
        customEnd={customEnd}
        rangeLabel={rangeLabel}
      />

      {/* Channel breakdown */}
      {channelList.length > 0 && (
        <div>
          {/* Header + filter chips */}
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-zinc-300">Channel Breakdown ({rangeLabel})</h3>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 mb-3">
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[10px] text-zinc-500 uppercase tracking-wider mr-0.5">Type</span>
              {TYPE_CHIPS.map(({ label, value }) => {
                const active = typeFilter === value;
                return (
                  <button key={label} onClick={() => setTypeFilter(active ? '' : value)}
                    className={`text-xs px-2.5 py-1 rounded-lg border transition-colors ${active ? 'bg-cyan-900/60 border-cyan-700 text-cyan-300' : 'bg-zinc-800 border-zinc-700 text-zinc-500 hover:text-zinc-300'}`}>
                    {label}
                  </button>
                );
              })}
            </div>
            {chView !== 'funnel' && (
              <>
                <div className="hidden sm:block w-px h-4 bg-zinc-700" />
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-[10px] text-zinc-500 uppercase tracking-wider mr-0.5">Status</span>
                  <button
                    onClick={() => setStatusFilter([])}
                    className={`text-xs px-2.5 py-1 rounded-lg border transition-colors ${statusFilter.length === 0 ? 'bg-cyan-900/60 border-cyan-700 text-cyan-300' : 'bg-zinc-800 border-zinc-700 text-zinc-500 hover:text-zinc-300'}`}
                  >
                    All
                  </button>
                  {STATUS_CHIPS.map(({ label, value }) => {
                    const active = statusFilter.includes(value);
                    return (
                      <button key={label} onClick={() => setStatusFilter(prev => active ? prev.filter(s => s !== value) : [...prev, value])}
                        className={`text-xs px-2.5 py-1 rounded-lg border transition-colors ${active ? 'bg-cyan-900/60 border-cyan-700 text-cyan-300' : 'bg-zinc-800 border-zinc-700 text-zinc-500 hover:text-zinc-300'}`}>
                        {label}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>

          {/* Performance / Funnel toggle */}
          <div className="flex gap-1 mb-3">
            {(['performance', 'funnel'] as const).map(v => (
              <button
                key={v}
                onClick={() => { setChView(v); setChSortCol('roas'); setChSortDir('desc'); }}
                className={`text-xs px-3 py-1 rounded-lg border transition-colors ${chView === v ? 'bg-cyan-900/60 border-cyan-700 text-cyan-300' : 'bg-zinc-800 border-zinc-700 text-zinc-500 hover:text-zinc-300'}`}
              >
                {v.charAt(0).toUpperCase() + v.slice(1)}
              </button>
            ))}
          </div>

          {/* Channel table */}
          {(() => {
            const hasPixel = chView === 'performance' && channelList.some(ch => ch.pixelFundedDollars > 0);
            const perfCols = 10 + (hasPixel ? 2 : 0);
            const colSpan = chView === 'funnel' ? 11 : perfCols;

            const funnelVal = (ch: ChannelEntry, col: string): number => {
              const nf = !hasFunnelMetrics(ch.name);
              if (col === 'traffic') return ch.traffic;
              if (col === 'starts')  return ch.starts;
              if (col === 'tofu')    return ch.tofu;
              if (col === 'funded')  return ch.funded;
              if (nf) return -1;
              if (col === 'clickToStart')  return ch.traffic > 0 ? ch.starts / ch.traffic : 0;
              if (col === 'startToTofu')   return ch.starts > 0 ? ch.tofu / ch.starts : 0;
              if (col === 'startToFunded') return ch.starts > 0 ? ch.funded / ch.starts : 0;
              if (col === 'tofuToFunded')  return ch.tofu > 0 ? ch.funded / ch.tofu : 0;
              if (col === 'clickToFund')   return ch.traffic > 0 ? ch.funded / ch.traffic : 0;
              if (col === 'costPerClick')  return ch.traffic > 0 ? ch.spend / ch.traffic : 0;
              return 0;
            };

            const sorted = [...filteredChannels].sort((a, b) => {
              const dir = chSortDir === 'desc' ? -1 : 1;
              if (chSortCol === 'name') return a.name.localeCompare(b.name) * dir;
              if (chView === 'funnel') {
                if (chSortCol === 'spend') return (a.spend - b.spend) * dir;
                return (funnelVal(a, chSortCol) - funnelVal(b, chSortCol)) * dir;
              }
              if (chSortCol === 'spend')              return (a.spend - b.spend) * dir;
              if (chSortCol === 'starts')             return (a.starts - b.starts) * dir;
              if (chSortCol === 'cpStart')            return (a.cpStart - b.cpStart) * dir;
              if (chSortCol === 'tofu')               return (a.tofu - b.tofu) * dir;
              if (chSortCol === 'cpTofu')             return (a.cpTofu - b.cpTofu) * dir;
              if (chSortCol === 'fundedDollars')      return (a.fundedDollars - b.fundedDollars) * dir;
              if (chSortCol === 'pixelFundedDollars') return (a.pixelFundedDollars - b.pixelFundedDollars) * dir;
              if (chSortCol === 'cpFunded')           return (a.cpFunded - b.cpFunded) * dir;
              if (chSortCol === 'roas')               return (a.roas - b.roas) * dir;
              if (chSortCol === 'pixelRoas')          return (a.pixelRoas - b.pixelRoas) * dir;
              return 0;
            });

            // Split into optimizable (paid) and attribution-only groups
            const optimizableRows  = sorted.filter(ch => !isNonOptimizable(ch.name));
            const attributionRows  = sorted.filter(ch =>  isNonOptimizable(ch.name));
            const showDivider = optimizableRows.length > 0 && attributionRows.length > 0;

            const handleChSort = (col: typeof chSortCol) => {
              if (col === chSortCol) setChSortDir(d => d === 'desc' ? 'asc' : 'desc');
              else { setChSortCol(col); setChSortDir('desc'); }
            };

            const arrow = (col: typeof chSortCol) => {
              if (col !== chSortCol) return <span style={{ color: '#4a5568', marginLeft: 3 }}>↕</span>;
              return <span style={{ color: '#00B4D8', marginLeft: 3 }}>{chSortDir === 'desc' ? '↓' : '↑'}</span>;
            };

            const roasClr = (roas: number, spend: number) =>
              spend === 0 ? '#71717a' : roas >= 150 ? '#34d399' : roas >= 100 ? '#fbbf24' : '#f87171';

            const fmtD = (n: number) => '$' + Math.round(n).toLocaleString('en-US');

            const thS: React.CSSProperties = { fontSize: 10, color: '#a1a1aa', fontWeight: 500, padding: '6px 8px', textAlign: 'left', cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap', textTransform: 'uppercase', letterSpacing: '0.07em' };
            const thC: React.CSSProperties = { ...thS, textAlign: 'center' };
            const tdS: React.CSSProperties = { fontSize: 11, color: '#e4e4e7', padding: '8px 8px', borderBottom: '1px solid rgba(255,255,255,0.05)' };
            const tdC: React.CSSProperties = { ...tdS, textAlign: 'center', fontFamily: 'ui-monospace, monospace' };

            const renderRow = (ch: ChannelEntry, i: number, isAttribution: boolean) => {
              const rec  = getChannelRec(ch);
              const dash = <span style={{ color: '#4a5568' }}>—</span>;
              const rowBg = i % 2 === 1 ? 'rgba(255,255,255,0.02)' : 'transparent';

              const statusCell = (
                <td style={{ ...tdC }}>
                  {rec.label ? (
                    rec.pillClass ? (
                      <span className={`text-xs font-semibold px-1.5 py-0.5 rounded-md inline-flex items-center gap-1 ${rec.pillClass}`}>
                        {rec.label}
                        {rec.usingTagFallback && (
                          <span style={{ fontSize: 9, fontWeight: 500, background: '#334155', color: '#94A3B8', borderRadius: 3, padding: '1px 3px' }} title="Using tag ROAS (no pixel data)">T</span>
                        )}
                      </span>
                    ) : (
                      <span className={`text-xs inline-flex items-center gap-1 ${rec.textClass}`}>
                        {'● '}{rec.label}
                        {rec.usingTagFallback && (
                          <span style={{ fontSize: 9, fontWeight: 500, background: '#334155', color: '#94A3B8', borderRadius: 3, padding: '1px 3px' }} title="Using tag ROAS (no pixel data)">T</span>
                        )}
                      </span>
                    )
                  ) : dash}
                </td>
              );

              if (chView === 'funnel') {
                const nf = !hasFunnelMetrics(ch.name);
                const fmtN = (n: number) => n > 0 ? n.toLocaleString('en-US') : '—';
                return (
                  <tr key={ch.name} onClick={() => ch.name === 'Partnerships' && onNavigateToPartnerships ? onNavigateToPartnerships() : setSelectedChannel(ch)} className="cursor-pointer hover:bg-white/[0.04] transition-colors" style={{ background: rowBg }}>
                    <td style={{ ...tdS, minWidth: 160 }}><span className="font-medium text-white">{ch.name === 'Partnerships' ? 'Ad Network' : ch.name}</span></td>
                    <td style={tdC}>{ch.spend > 0 ? fmtD(ch.spend) : dash}</td>
                    <td style={tdC}>{fmtN(ch.traffic)}</td>
                    <td style={tdC}>{fmtN(ch.starts)}</td>
                    <td style={tdC}>{fmtN(ch.funded)}</td>
                    <td style={tdC}>{nf ? dash : fmtRate(ch.traffic > 0 ? ch.starts / ch.traffic : null)}</td>
                    <td style={tdC}>{nf ? dash : fmtRate(ch.traffic > 0 ? ch.funded / ch.traffic : null)}</td>
                    <td style={tdC}>{nf ? dash : fmtRate(ch.traffic > 0 ? ch.starts / ch.traffic : null)}</td>
                    <td style={tdC}>{nf ? dash : fmtRate(ch.starts > 0 ? ch.tofu / ch.starts : null)}</td>
                    <td style={tdC}>{nf ? dash : fmtRate(ch.starts > 0 ? ch.funded / ch.starts : null)}</td>
                    <td style={tdC}>{nf ? dash : fmtRate(ch.tofu > 0 ? ch.funded / ch.tofu : null)}</td>
                  </tr>
                );
              }

              return (
                <tr key={ch.name} onClick={() => ch.name === 'Partnerships' && onNavigateToPartnerships ? onNavigateToPartnerships() : setSelectedChannel(ch)} className="cursor-pointer hover:bg-white/[0.04] transition-colors" style={{ background: rowBg }}>
                  <td style={tdS}><span className="font-medium text-white">{ch.name === 'Partnerships' ? 'Ad Network' : ch.name}</span></td>
                  {statusCell}
                  <td style={tdC}>{ch.spend > 0 ? fmtD(ch.spend) : dash}</td>
                  <td style={tdC}>{ch.starts > 0 ? ch.starts.toLocaleString('en-US') : dash}</td>
                  <td style={tdC}>{ch.cpStart > 0 ? fmtD(ch.cpStart) : dash}</td>
                  <td style={tdC}>{ch.tofu > 0 ? ch.tofu.toLocaleString('en-US') : dash}</td>
                  <td style={tdC}>{ch.cpTofu > 0 ? fmtD(ch.cpTofu) : dash}</td>
                  <td style={tdC}>{ch.fundedDollars > 0 ? fmtD(ch.fundedDollars) : dash}</td>
                  {hasPixel && <td style={tdC}>{ch.pixelFundedDollars > 0 ? fmtD(ch.pixelFundedDollars) : dash}</td>}
                  <td style={tdC}>{ch.cpFunded > 0 ? fmtD(ch.cpFunded) : dash}</td>
                  <td style={{ ...tdC, fontWeight: 600, color: roasClr(ch.roas, ch.spend) }}>
                    {ch.spend > 0 ? (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        {ch.roas.toFixed(0) + '%'}
                        {rec.usingTagFallback && (
                          <span style={{ fontSize: 9, fontWeight: 500, background: '#334155', color: '#94A3B8', borderRadius: 3, padding: '1px 4px', letterSpacing: '0.02em' }}>tag</span>
                        )}
                      </span>
                    ) : dash}
                  </td>
                  {hasPixel && (
                    <td style={{ ...tdC, fontWeight: 600, color: ch.pixelFundedDollars > 0 ? roasClr(ch.pixelRoas, ch.spend) : '#a1a1aa' }}>
                      {ch.pixelFundedDollars > 0 ? ch.pixelRoas.toFixed(0) + '%' : dash}
                    </td>
                  )}
                </tr>
              );
            };

            return (
              <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
                <div className={chView === 'funnel' ? 'overflow-x-auto' : ''}>
                <table className={chView === 'funnel' ? 'table-fixed' : 'w-full table-fixed'} style={chView === 'funnel' ? { minWidth: 1060 } : {}}>
                  <colgroup>
                    {chView === 'funnel' ? (
                      <>
                        <col style={{ width: 160 }} />
                        {Array.from({ length: 10 }).map((_, i) => <col key={i} style={{ width: 90 }} />)}
                      </>
                    ) : (
                      <>
                        <col style={{ width: '14%' }} />
                        <col style={{ width: '8%' }} />
                        {Array.from({ length: perfCols - 2 }).map((_, i) => <col key={i} style={{ width: `${78 / (perfCols - 2)}%` }} />)}
                      </>
                    )}
                  </colgroup>
                  <thead style={{ borderBottom: '1px solid rgba(255,255,255,0.05)', background: 'rgba(0,0,0,0.2)' }}>
                    <tr>
                      <th style={thS} onClick={() => handleChSort('name')}>Channel{arrow('name')}</th>
                      {chView !== 'funnel' && <th style={{ ...thC, cursor: 'default' }}>Status</th>}
                      {chView === 'funnel' ? (
                        <>
                          <th style={{ ...thC, minWidth: 80 }} onClick={() => handleChSort('spend')}>Spend{arrow('spend')}</th>
                          <th style={{ ...thC, minWidth: 80 }} title="Clicks (Traffic)" onClick={() => handleChSort('traffic')}>Clicks{arrow('traffic')}</th>
                          <th style={{ ...thC, minWidth: 80 }} onClick={() => handleChSort('starts')}>Starts{arrow('starts')}</th>
                          <th style={{ ...thC, minWidth: 80 }} onClick={() => handleChSort('funded')}>Convs.{arrow('funded')}</th>
                          <th style={{ ...thC, minWidth: 80 }} title="Click-to-Start %" onClick={() => handleChSort('clickToStart')}>CTS%{arrow('clickToStart')}</th>
                          <th style={{ ...thC, minWidth: 80 }} title="Click-to-Fund %" onClick={() => handleChSort('clickToFund')}>CTF%{arrow('clickToFund')}</th>
                          <th style={{ ...thC, minWidth: 80 }} title="Start Rate %" onClick={() => handleChSort('clickToStart')}>Start%{arrow('clickToStart')}</th>
                          <th style={{ ...thC, minWidth: 80 }} title="Start-to-TOFU %" onClick={() => handleChSort('startToTofu')}>S-TOFU%{arrow('startToTofu')}</th>
                          <th style={{ ...thC, minWidth: 80 }} title="Start-to-Funded %" onClick={() => handleChSort('startToFunded')}>S-Fund%{arrow('startToFunded')}</th>
                          <th style={{ ...thC, minWidth: 80 }} title="TOFU-to-Funded %" onClick={() => handleChSort('tofuToFunded')}>TOFU-Fund%{arrow('tofuToFunded')}</th>
                        </>
                      ) : (
                        <>
                          <th style={thC} onClick={() => handleChSort('spend')}>Spend{arrow('spend')}</th>
                          <th style={thC} onClick={() => handleChSort('starts')}>Starts{arrow('starts')}</th>
                          <th style={thC} onClick={() => handleChSort('cpStart')}>Cost/Start{arrow('cpStart')}</th>
                          <th style={thC} onClick={() => handleChSort('tofu')}>TOFU{arrow('tofu')}</th>
                          <th style={thC} onClick={() => handleChSort('cpTofu')}>Cost/TOFU{arrow('cpTofu')}</th>
                          <th style={thC} onClick={() => handleChSort('fundedDollars')}>Funded ${arrow('fundedDollars')}</th>
                          {hasPixel && <th style={thC} onClick={() => handleChSort('pixelFundedDollars')}>Funded $ (px){arrow('pixelFundedDollars')}</th>}
                          <th style={thC} onClick={() => handleChSort('cpFunded')}>Cost/Funded{arrow('cpFunded')}</th>
                          <th style={thC} onClick={() => handleChSort('roas')}>ROAS{arrow('roas')}</th>
                          {hasPixel && <th style={thC} onClick={() => handleChSort('pixelRoas')}>ROAS (px){arrow('pixelRoas')}</th>}
                        </>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {optimizableRows.map((ch, i) => renderRow(ch, i, false))}
                    {showDivider && (
                      <tr>
                        <td colSpan={colSpan} style={{ padding: '5px 16px', background: '#0a131c', borderTop: '1px solid #1a2d3d', borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                          <span style={{ fontSize: 10, color: '#3d5a6a', fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase' }}>Attribution only</span>
                        </td>
                      </tr>
                    )}
                    {attributionRows.map((ch, i) => renderRow(ch, i, true))}
                  </tbody>
                </table>
                </div>
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
}
