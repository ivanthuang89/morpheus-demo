'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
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

function deltaBg(pct: number): string {
  if (pct >= 5) return 'bg-emerald-950 border border-emerald-700';
  if (pct <= -5) return 'bg-red-950 border border-red-800';
  return 'bg-amber-950 border border-amber-700';
}

function deltaColor(pct: number): string {
  if (pct >= 5) return '#22C55E';
  if (pct <= -5) return '#EF4444';
  return '#F59E0B';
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
}

const CHANNEL_TYPE_MAP: Record<string, 'paid' | 'comms' | 'referral' | 'partnerships' | 'organic'> = {
  // Paid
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
  'Partnerships':                   'partnerships',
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

function getChannelType(name: string): 'paid' | 'comms' | 'referral' | 'partnerships' | 'organic' | 'other' {
  return CHANNEL_TYPE_MAP[name] ?? 'other';
}

function getChannelRec(ch: ChannelEntry) {
  const type = getChannelType(ch.name);
  if (type === 'comms')
    return { label: 'Comms', color: 'border-zinc-700', badge: 'bg-zinc-800 text-zinc-400', dot: 'bg-zinc-500' };
  if (type === 'referral')
    return { label: 'Referral', color: 'border-zinc-700', badge: 'bg-zinc-800 text-zinc-400', dot: 'bg-zinc-500' };
  if (type === 'partnerships')
    return { label: 'Partnerships', color: 'border-zinc-700', badge: 'bg-zinc-800 text-zinc-400', dot: 'bg-zinc-500' };
  if (ch.funded === 0)
    return { label: 'No Data', color: 'border-zinc-700', badge: 'bg-zinc-800 text-zinc-500', dot: 'bg-zinc-600' };
  if (ch.roas >= 150)
    return { label: 'Scale', color: 'border-emerald-800', badge: 'bg-emerald-950 text-emerald-400', dot: 'bg-emerald-400' };
  if (ch.roas < 50 && ch.spend > 500)
    return { label: 'Cut', color: 'border-red-900', badge: 'bg-red-950 text-red-400', dot: 'bg-red-500' };
  return { label: 'Monitor', color: 'border-amber-900/60', badge: 'bg-amber-950 text-amber-400', dot: 'bg-amber-400' };
}

// Module-level cache so tab switches don't re-fetch (per account)
const sheetsCacheMap = new Map<string, { daily: SheetRow[]; forecast: SheetRow[] }>();
const sheetsCacheTimeMap = new Map<string, number>();
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

type TypeFilter   = '' | 'paid' | 'comms' | 'referral' | 'partnerships' | 'organic';
type StatusFilter = '' | 'Scale' | 'Monitor' | 'Cut';

const TYPE_CHIPS:   { label: string; value: TypeFilter }[]   = [
  { label: 'All',          value: '' },
  { label: 'Paid',         value: 'paid' },
  { label: 'Partnerships', value: 'partnerships' },
  { label: 'Comms',        value: 'comms' },
  { label: 'Referral',     value: 'referral' },
  { label: 'Organic',      value: 'organic' },
];
const STATUS_CHIPS: { label: string; value: StatusFilter }[] = [
  { label: 'Scale',   value: 'Scale' },
  { label: 'Monitor', value: 'Monitor' },
  { label: 'Cut',     value: 'Cut' },
];

// ── Channel sub-page helpers ───────────────────────────────────────────────────

interface KpiMetric { label: string; value: string; color?: string; }

function getChannelMetrics(ch: ChannelEntry): KpiMetric[] {
  const isSimple = ['comms', 'referral', 'organic'].includes(getChannelType(ch.name));
  if (isSimple) {
    return [
      { label: 'Funded $', value: fmt2(ch.fundedDollars) },
      { label: 'Funded Investors', value: fmtInt(ch.funded) },
    ];
  }
  const metrics: KpiMetric[] = [
    { label: 'Spend', value: fmt2(ch.spend) },
    { label: 'Funded ROAS', value: fmtPct(ch.roas), color: ch.roas >= 150 ? '#22C55E' : ch.roas < 50 ? '#EF4444' : '#F59E0B' },
    { label: 'Funded $', value: fmt2(ch.fundedDollars) },
    { label: 'Cost per Funded', value: ch.cpFunded > 0 ? fmt2(ch.cpFunded) : '—' },
  ];
  if (ch.pixelFundedDollars > 0) {
    metrics.push(
      { label: 'Funded $ (Pixel)', value: fmt2(ch.pixelFundedDollars) },
      { label: 'ROAS (Pixel)', value: fmtPct(ch.pixelRoas), color: ch.pixelRoas > 200 ? '#22C55E' : ch.pixelRoas < 50 ? '#EF4444' : '#F59E0B' },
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

  const axisColor = '#8899aa';
  const gridColor = '#ffffff15';
  const chartData = {
    labels: points.map(p => p.label),
    datasets: [
      { label: 'Actual Spend', data: points.map(p => Math.round(p.spend)), borderColor: '#f59e0b', backgroundColor: '#f59e0b', pointBackgroundColor: '#f59e0b', tension: 0.3, yAxisID: 'ySpend' },
      { label: 'Actual Funded $', data: points.map(p => Math.round(p.fundedDollars)), borderColor: '#2d8fa5', backgroundColor: '#2d8fa5', pointBackgroundColor: '#2d8fa5', tension: 0.3, yAxisID: 'yFunded' },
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
      yFunded: { type: 'linear' as const, position: 'left' as const, ticks: { color: '#2d8fa5', font: { size: 10 }, callback: (v: unknown) => `$${Number(v).toLocaleString('en-US', { notation: 'compact' })}` }, grid: { color: gridColor }, border: { color: gridColor } },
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

  const axisColor = '#8899aa';
  const gridColor = '#ffffff15';
  const chartData = {
    labels: points.map(p => p.label),
    datasets: [
      { label: 'Funded ROAS %', data: points.map(p => parseFloat(p.roas.toFixed(1))), borderColor: '#2d8fa5', backgroundColor: '#2d8fa5', pointBackgroundColor: '#2d8fa5', tension: 0.3, yAxisID: 'yRoas' },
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
      yRoas: { type: 'linear' as const, position: 'left' as const, ticks: { color: '#2d8fa5', font: { size: 10 }, callback: (v: unknown) => `${v}%` }, grid: { color: gridColor }, border: { color: gridColor } },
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
type SortCol = 'date' | 'spend' | 'funded' | 'fundedDollars' | 'pixelFundedDollars' | 'cpFunded' | 'roas' | 'pixelRoas';

function ChannelDailyTable({ channelName, daily, dateRange, customStart, customEnd }: {
  channelName: string; daily: SheetRow[];
  dateRange: string; customStart: string; customEnd: string;
}) {
  const [sortCol, setSortCol] = useState<SortCol>('date');
  const [sortDir, setSortDir] = useState<SortDir>('desc');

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
        const cpFunded = funded > 0 ? spend / funded : 0;
        const roas = spend > 0 ? (fundedDollars / spend) * 100 : 0;
        const pixelRoas = spend > 0 && pixelFundedDollars > 0 ? (pixelFundedDollars / spend) * 100 : 0;
        const dateObj = parsePacingDate(row.date);
        return { date: row.date, dateObj, spend, funded, fundedDollars, pixelFundedDollars, cpFunded, roas, pixelRoas };
      });
  }, [channelName, daily, dateRange, customStart, customEnd]);

  const hasPixel = useMemo(() => rows.some(r => r.pixelFundedDollars > 0), [rows]);

  const sorted = useMemo(() => {
    const dir = sortDir === 'desc' ? -1 : 1;
    return [...rows].sort((a, b) => {
      let av: number, bv: number;
      if (sortCol === 'date') {
        av = a.dateObj?.getTime() ?? 0;
        bv = b.dateObj?.getTime() ?? 0;
      } else {
        av = a[sortCol] as number;
        bv = b[sortCol] as number;
      }
      return (av - bv) * dir;
    });
  }, [rows, sortCol, sortDir]);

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
    if (col !== sortCol) return <span style={{ color: '#4a6a7a', fontSize: '10px', marginLeft: '3px' }}>↕</span>;
    return <span style={{ color: '#2d8fa5', fontSize: '10px', marginLeft: '3px' }}>{sortDir === 'desc' ? '↓' : '↑'}</span>;
  }

  const fmtD = (n: number) => '$' + Math.round(n).toLocaleString('en-US');
  const fmtN = (n: number) => Math.round(n).toLocaleString('en-US');
  const fmtR = (n: number) => n.toFixed(0) + '%';
  const roasColor = (n: number) => n >= 150 ? '#2ec99a' : n >= 100 ? '#f59e0b' : '#ef4444';

  const thStyle: React.CSSProperties = { fontSize: '11px', fontWeight: 500, color: '#8899aa', padding: '8px 12px', textAlign: 'right', cursor: 'pointer', whiteSpace: 'nowrap', userSelect: 'none' };
  const thLeft: React.CSSProperties = { ...thStyle, textAlign: 'left' };
  const tdStyle: React.CSSProperties = { fontSize: '12px', color: '#cbd5e1', padding: '8px 12px', textAlign: 'right', whiteSpace: 'nowrap' };
  const tdLeft: React.CSSProperties = { ...tdStyle, textAlign: 'left' };

  const cols: { key: SortCol; label: string }[] = [
    { key: 'date',              label: 'Date' },
    { key: 'spend',             label: 'Spend' },
    { key: 'funded',            label: 'Funded' },
    { key: 'fundedDollars',     label: 'Funded $' },
    ...(hasPixel ? [{ key: 'pixelFundedDollars' as SortCol, label: 'Funded $ (Pixel)' }] : []),
    { key: 'cpFunded',          label: 'Cost / Funded' },
    { key: 'roas',              label: 'ROAS' },
    ...(hasPixel ? [{ key: 'pixelRoas' as SortCol,          label: 'ROAS (Pixel)' }] : []),
  ];

  return (
    <div style={{ background: '#0f1a24', border: '1px solid #1a2d3d', borderRadius: '10px', overflow: 'hidden' }}>
      <div style={{ padding: '14px 16px 10px', borderBottom: '1px solid #1a2d3d' }}>
        <h4 className="text-sm font-semibold text-white">Daily Breakdown</h4>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ borderBottom: '1px solid #1a2d3d' }}>
              {cols.map((col, i) => (
                <th
                  key={col.key}
                  style={i === 0 ? thLeft : thStyle}
                  onClick={() => handleSort(col.key)}
                  onMouseEnter={e => (e.currentTarget.style.color = '#b0c4d8')}
                  onMouseLeave={e => (e.currentTarget.style.color = '#8899aa')}
                >
                  {col.label}{arrow(col.key)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.map((row, idx) => (
              <tr key={row.date + idx} style={{ borderBottom: '1px solid #1a2d3d', background: idx % 2 === 1 ? '#111f2d' : 'transparent' }}>
                <td style={tdLeft}>{row.date}</td>
                <td style={tdStyle}>{fmtD(row.spend)}</td>
                <td style={tdStyle}>{fmtN(row.funded)}</td>
                <td style={tdStyle}>{fmtD(row.fundedDollars)}</td>
                {hasPixel && <td style={tdStyle}>{row.pixelFundedDollars > 0 ? fmtD(row.pixelFundedDollars) : '—'}</td>}
                <td style={tdStyle}>{row.cpFunded > 0 ? fmtD(row.cpFunded) : '—'}</td>
                <td style={{ ...tdStyle, fontWeight: 600, color: row.spend > 0 ? roasColor(row.roas) : '#8899aa' }}>{row.spend > 0 ? fmtR(row.roas) : '—'}</td>
                {hasPixel && <td style={{ ...tdStyle, fontWeight: 600, color: row.pixelRoas > 0 ? roasColor(row.pixelRoas) : '#8899aa' }}>{row.pixelRoas > 0 ? fmtR(row.pixelRoas) : '—'}</td>}
              </tr>
            ))}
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
    let spend = 0, fundedDollars = 0, funded = 0, pixelFundedDollars = 0;
    for (const row of filtered) {
      const ch = row.channels[channel.name];
      if (!ch) continue;
      spend += ch.spend;
      fundedDollars += ch.fundedDollars;
      funded += ch.funded;
      pixelFundedDollars += (ch.pixelFundedDollars ?? 0);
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
    };
  }, [channel.name, daily, dateRange, customStart, customEnd]);

  const rec = getChannelRec(liveChannel);
  const metrics = getChannelMetrics(liveChannel);
  const colClass = metrics.length === 2 ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-4';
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
          {channel.name}
          <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full flex items-center gap-1 ${rec.badge}`}>
            <span className={`w-1.5 h-1.5 rounded-full ${rec.dot}`} />
            {rec.label}
          </span>
        </h2>
      </div>
      <div className={`grid gap-4 ${colClass}`}>
        {metrics.map(m => (
          <div key={m.label} className="bg-zinc-800 border border-zinc-700 rounded-xl p-5">
            <p className="text-xs font-medium uppercase tracking-wide mb-3" style={{ color: '#8EACC8' }}>{m.label}</p>
            <p className="text-2xl font-bold" style={{ color: m.color ?? 'white' }}>{m.value}</p>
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
  const [typeFilter,   setTypeFilter]   = useState<TypeFilter>('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('');
  const [selectedChannel, setSelectedChannel] = useState<ChannelEntry | null>(null);

  // Scroll sync refs for mirrored top scrollbar
  const topScrollRef   = useRef<HTMLDivElement>(null);
  const cardsWrapperRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const wrapper = cardsWrapperRef.current;
    const top     = topScrollRef.current;
    if (!wrapper || !top) return;
    let syncing = false;
    const onWrapper = () => { if (!syncing) { syncing = true; top.scrollLeft = wrapper.scrollLeft; syncing = false; } };
    const onTop     = () => { if (!syncing) { syncing = true; wrapper.scrollLeft = top.scrollLeft; syncing = false; } };
    wrapper.addEventListener('scroll', onWrapper);
    top.addEventListener('scroll', onTop);
    return () => { wrapper.removeEventListener('scroll', onWrapper); top.removeEventListener('scroll', onTop); };
  }, [data]);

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

  let actualSpend = 0, targetSpend = 0;
  let actualFunded = 0, targetFunded = 0;
  for (const r of rows) {
    actualSpend  += r.actuals.spend;
    actualFunded += r.actuals.fundedDollars;
    targetSpend  += r.snapshot.spend;
    targetFunded += r.snapshot.fundedDollars;
  }

  const actualRoas = actualSpend > 0 ? (actualFunded / actualSpend) * 100 : 0;
  const targetRoas = targetSpend > 0 ? (targetFunded / targetSpend) * 100 : 0;
  const spendPct   = pctDelta(actualSpend, targetSpend);
  const funded$Pct = pctDelta(actualFunded, targetFunded);
  const roasPct    = pctDelta(actualRoas, targetRoas);

  // Channel aggregates
  const filteredDaily = filterByDateRange(data.daily ?? [], dateRange, customStart, customEnd);
  const channelData: Record<string, { spend: number; fundedDollars: number; funded: number; pixelFundedDollars: number }> = {};
  for (const r of filteredDaily) {
    for (const [ch, m] of Object.entries(r.channels ?? {})) {
      if (!channelData[ch]) channelData[ch] = { spend: 0, fundedDollars: 0, funded: 0, pixelFundedDollars: 0 };
      channelData[ch].spend               += m.spend;
      channelData[ch].fundedDollars       += m.fundedDollars;
      channelData[ch].funded              += m.funded;
      channelData[ch].pixelFundedDollars  += m.pixelFundedDollars ?? 0;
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
    if (typeFilter && type !== typeFilter) return false;
    if (statusFilter) {
      // Status filters (Scale/Monitor/Cut) only apply to paid channels
      if (type !== 'paid') return false;
      if (getChannelRec(ch).label !== statusFilter) return false;
    }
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

      {/* Back to Overview */}
      {onNavigateToOverview && (
        <button
          onClick={onNavigateToOverview}
          className="text-xs transition-colors hover:text-zinc-300"
          style={{ color: '#8899aa', background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}
        >
          ← Overview
        </button>
      )}

      {/* Account name title */}
      {accountName && (
        <h1 style={{ fontSize: 24, fontWeight: 700, color: '#e2e8f0', margin: 0 }}>{accountName}</h1>
      )}

      {/* Header */}
      <div className="flex items-center gap-3">
        <h2 className="text-lg font-semibold text-white">Pacing</h2>
        {rows.length > 0 && (
          <span className="text-xs text-zinc-500">{rangeLabel} · {rows.length} days with actuals</span>
        )}
      </div>

      {/* 3 Summary cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-zinc-800 border border-zinc-700 rounded-xl p-5">
          <p className="text-xs font-medium uppercase tracking-wide mb-3" style={{ color: '#8EACC8' }}>Total Spend</p>
          <p className="text-2xl font-bold text-white">{fmt2(actualSpend)}</p>
          <p className="text-xs mt-1.5" style={{ color: '#8EACC8' }}>Target: {fmt2(targetSpend)}</p>
          <span className={`inline-block mt-2 text-xs font-semibold px-2 py-0.5 rounded-full ${deltaBg(spendPct)}`} style={{ color: deltaColor(spendPct) }}>{deltaLabel(spendPct)}</span>
        </div>
        <div className="bg-zinc-800 border border-zinc-700 rounded-xl p-5">
          <p className="text-xs font-medium uppercase tracking-wide mb-3" style={{ color: '#8EACC8' }}>Funded $</p>
          <p className="text-2xl font-bold text-white">{fmt2(actualFunded)}</p>
          <p className="text-xs mt-1.5" style={{ color: '#8EACC8' }}>Target: {fmt2(targetFunded)}</p>
          <span className={`inline-block mt-2 text-xs font-semibold px-2 py-0.5 rounded-full ${deltaBg(funded$Pct)}`} style={{ color: deltaColor(funded$Pct) }}>{deltaLabel(funded$Pct)}</span>
        </div>
        <div className="bg-zinc-800 border border-zinc-700 rounded-xl p-5">
          <p className="text-xs font-medium uppercase tracking-wide mb-3" style={{ color: '#8EACC8' }}>Funded ROAS</p>
          <p className="text-2xl font-bold text-white">{fmtPct(actualRoas)}</p>
          <p className="text-xs mt-1.5" style={{ color: '#8EACC8' }}>Target: {fmtPct(targetRoas)}</p>
          <span className={`inline-block mt-2 text-xs font-semibold px-2 py-0.5 rounded-full ${deltaBg(roasPct)}`} style={{ color: deltaColor(roasPct) }}>{deltaLabel(roasPct)}</span>
        </div>
      </div>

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
            {/* Type group */}
            <div className="flex items-center gap-1">
              <span className="text-[10px] text-zinc-500 uppercase tracking-wide mr-0.5">Type</span>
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
            {/* Subtle divider */}
            <div className="hidden sm:block w-px h-4 bg-zinc-700" />
            {/* Status group */}
            <div className="flex items-center gap-1">
              <span className="text-[10px] text-zinc-500 uppercase tracking-wide mr-0.5">Status</span>
              {STATUS_CHIPS.map(({ label, value }) => {
                const active = statusFilter === value;
                return (
                  <button key={label} onClick={() => setStatusFilter(active ? '' : value)}
                    className={`text-xs px-2.5 py-1 rounded-lg border transition-colors ${active ? 'bg-cyan-900/60 border-cyan-700 text-cyan-300' : 'bg-zinc-800 border-zinc-700 text-zinc-500 hover:text-zinc-300'}`}>
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Mirrored top scrollbar */}
          <div
            ref={topScrollRef}
            className="overflow-x-auto overflow-y-hidden border-b border-zinc-800"
            style={{ height: '10px' }}
          >
            <div style={{ minWidth: '560px', height: '1px' }} />
          </div>

          {/* Scrollable cards container */}
          <div ref={cardsWrapperRef} className="overflow-x-auto w-full">
            <div style={{ minWidth: '560px' }} className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
              {filteredChannels.map(ch => {
                const isPro = /prospecting/i.test(ch.name);
                const isRtg = /retargeting/i.test(ch.name);
                const rec = getChannelRec(ch);
                const type = getChannelType(ch.name);
                const isSimple = type === 'comms' || type === 'referral' || type === 'organic';

                return (
                  <div
                    key={ch.name}
                    className="bg-zinc-900 border border-zinc-700 rounded-xl p-3 transition-colors hover:bg-zinc-800/70 cursor-pointer"
                    onClick={() => type === 'partnerships' && onNavigateToPartnerships ? onNavigateToPartnerships() : setSelectedChannel(ch)}
                  >
                    {/* Card header */}
                    <div className="flex items-start justify-between mb-2">
                      <div>
                        <p className="text-sm font-semibold text-white leading-tight flex items-center gap-1.5">
                          {ch.name}
                          <span className="text-zinc-500 text-xs">→</span>
                        </p>
                        {(isPro || isRtg) && (
                          <span className="inline-block mt-1 text-[10px] font-bold px-1.5 py-0.5 rounded bg-zinc-700 text-zinc-400 uppercase tracking-wide">
                            {isPro ? 'PRO' : 'RTG'}
                          </span>
                        )}
                      </div>
                      <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full flex items-center gap-1 ${rec.badge}`}>
                        <span className={`w-1.5 h-1.5 rounded-full ${rec.dot}`} />
                        {rec.label}
                      </span>
                    </div>

                    {isSimple ? (
                      /* Comms / Referral — simplified: Funded $ + Investors only */
                      <div className="grid grid-cols-2 gap-1.5">
                        <div>
                          <p className="text-[10px] uppercase tracking-wide mb-0.5" style={{ color: '#8EACC8' }}>Funded $</p>
                          <p className="text-xs font-semibold text-white">{fmt2(ch.fundedDollars)}</p>
                        </div>
                        <div>
                          <p className="text-[10px] uppercase tracking-wide mb-0.5" style={{ color: '#8EACC8' }}>Funded Investors</p>
                          <p className="text-xs font-semibold text-white">{fmtInt(ch.funded)}</p>
                        </div>
                      </div>
                    ) : (
                      /* Paid / Other — full metrics */
                      <>
                        <div className="grid grid-cols-2 gap-1.5">
                          {/* Spend */}
                          <div>
                            <p className="text-[10px] uppercase tracking-wide mb-0.5" style={{ color: '#8EACC8' }}>Spend</p>
                            <p className="text-xs font-semibold text-white">{fmt2(ch.spend)}</p>
                          </div>

                          {/* Funded ROAS */}
                          <div>
                            <p className="text-[10px] uppercase tracking-wide mb-0.5" style={{ color: '#8EACC8' }}>Funded ROAS</p>
                            <p className="text-xs font-semibold" style={{ color: ch.roas >= 150 ? '#22C55E' : ch.roas < 50 ? '#EF4444' : '#F59E0B' }}>
                              {fmtPct(ch.roas)}
                            </p>
                          </div>

                          {/* Funded $ */}
                          <div>
                            <p className="text-[10px] uppercase tracking-wide mb-0.5" style={{ color: '#8EACC8' }}>Funded $</p>
                            <p className="text-xs font-semibold text-white">{fmt2(ch.fundedDollars)}</p>
                          </div>

                          {/* Cost per Funded */}
                          <div>
                            <p className="text-[10px] uppercase tracking-wide mb-0.5" style={{ color: '#8EACC8' }}>Cost per Funded</p>
                            <p className="text-xs font-semibold text-white">{ch.cpFunded > 0 ? fmt2(ch.cpFunded) : '—'}</p>
                          </div>
                        </div>

                        {/* Pixel metrics — show for any channel with non-zero Funded $ (Pixel) data */}
                        {ch.pixelFundedDollars > 0 && (
                          <div className="mt-1.5 pt-1.5 border-t border-zinc-800 grid grid-cols-2 gap-1.5">
                            <div>
                              <p className="text-[10px] uppercase tracking-wide mb-0.5" style={{ color: '#8EACC8' }}>Funded $ (Pixel)</p>
                              <p className="text-xs font-semibold text-white">{fmt2(ch.pixelFundedDollars)}</p>
                            </div>
                            <div>
                              <p className="text-[10px] uppercase tracking-wide mb-0.5" style={{ color: '#8EACC8' }}>ROAS (Pixel)</p>
                              <p className="text-xs font-semibold" style={{ color: ch.pixelRoas > 200 ? '#22C55E' : ch.pixelRoas < 50 ? '#EF4444' : '#F59E0B' }}>
                                {fmtPct(ch.pixelRoas)}
                              </p>
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
