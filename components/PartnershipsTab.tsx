'use client';

import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { PartnershipRow, PartnershipVariant } from '@/lib/sheets';
import type { ContentAnalysisRow } from '@/app/api/content-analysis/route';
import { safeExternalUrl } from '@/lib/safe-url';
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

interface PartnershipsTabProps {
  dateRange?: string;
  customStart?: string;
  customEnd?: string;
  accountId?: string;
  accountName?: string;
  onOpenPublisherInDIS?: (publisher: string) => void;
}

function fmtC(n: number) { return '$' + Math.round(n).toLocaleString('en-US'); }
function fmtP(n: number) { return n.toFixed(0) + '%'; }
function fmtN(n: number) { return Math.round(n).toLocaleString('en-US'); }

function parseRowDate(dateStr: string): Date | null {
  if (!dateStr) return null;
  const parts = dateStr.split('/');
  if (parts.length < 2) return null;
  let yr = 2026;
  if (parts.length === 3) {
    const y = parseInt(parts[2]);
    yr = y > 100 ? y : 2000 + y;
  }
  return new Date(yr, parseInt(parts[0]) - 1, parseInt(parts[1]));
}

function resolveRange(dateRange: string, customStart: string, customEnd: string): { start: string; end: string } {
  const today = new Date();
  const toISO = (d: Date) => d.toISOString().slice(0, 10);
  if (dateRange === 'custom' && customStart && customEnd) return { start: customStart, end: customEnd };
  if (dateRange === 'mtd') {
    return { start: toISO(new Date(today.getFullYear(), today.getMonth(), 1)), end: toISO(today) };
  }
  if (dateRange === 'ytd') {
    return { start: toISO(new Date(today.getFullYear(), 0, 1)), end: toISO(today) };
  }
  const days = dateRange === 'last_7d' ? 7 : dateRange === 'last_14d' ? 14 : 30;
  const cutoff = new Date(today); cutoff.setDate(today.getDate() - days);
  return { start: toISO(cutoff), end: toISO(today) };
}

// Filter by START date only — a placement is included if its send date falls within the selected range,
// capped at today to exclude future scheduled sends that have no actuals yet.
function filterByRange(rows: PartnershipRow[], dateRange: string, customStart: string, customEnd: string): PartnershipRow[] {
  const { start: rs, end: re } = resolveRange(dateRange, customStart, customEnd);
  const todayCap    = new Date(); todayCap.setHours(23, 59, 59, 999);
  const rangeStart  = new Date(rs + 'T00:00:00');
  const configuredEnd = new Date(re + 'T23:59:59');
  // Never include future sends — cap at today regardless of selected end date
  const rangeEnd = configuredEnd < todayCap ? configuredEnd : todayCap;
  return rows.filter(r => {
    const d = parseRowDate(r.date);
    if (!d) return false;
    return d >= rangeStart && d <= rangeEnd;
  });
}

type LogSortCol = 'date' | 'spend' | 'traffic' | 'starts' | 'cpStart' | 'tofu' | 'cpTofu' | 'funded' | 'roas';

// Highlight matching text within a string
function Highlight({ text, query }: { text: string; query: string }) {
  if (!query.trim() || !text) return <>{text}</>;
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`(${escaped})`, 'gi');
  const parts = text.split(regex);
  return (
    <>
      {parts.map((part, i) =>
        regex.test(part)
          ? <mark key={i} className="bg-cyan-900/50 text-cyan-200 rounded-sm px-0.5 not-italic">{part}</mark>
          : part
      )}
    </>
  );
}

function SkeletonCard() {
  return (
    <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5 animate-pulse">
      <div className="h-3 bg-zinc-700 rounded w-1/2 mb-3" />
      <div className="h-7 bg-zinc-700 rounded w-2/3 mb-2" />
      <div className="h-3 bg-zinc-700 rounded w-1/3" />
    </div>
  );
}

// TODO: restore Content Intelligence when headline data is available. The AI agent handles content analysis instead.
// const insightsCache: Record<string, string> = {};

const DEFAULT_COL_WIDTHS: Record<string, number> = { date: 96, publisher: 144, placement: 144, spend: 88, traffic: 80, starts: 72, cpStart: 104, tofu: 88, cpTofu: 104, funded: 88, roas: 80 };

function ptIsWeekly(dateRange: string, customStart: string, customEnd: string): boolean {
  if (dateRange === 'ytd') return true;
  if (dateRange === 'custom' && customStart && customEnd)
    return new Date(customEnd + 'T00:00:00').getTime() - new Date(customStart + 'T00:00:00').getTime() > 30 * 86400000;
  return false;
}

function ptGetMondayKey(d: Date): string {
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  const mon = new Date(d);
  mon.setDate(d.getDate() + diff);
  return mon.toISOString().slice(0, 10);
}

function roasRepoColor(roas: number) {
  if (roas >= 200) return 'text-emerald-400';
  if (roas >= 100) return 'text-amber-400';
  return 'text-red-400';
}

function ArticlePreview({ caRow, headline }: { caRow: ContentAnalysisRow; headline?: string }) {
  const [expanded, setExpanded] = useState(false);
  const text = caRow.placementText ?? '';
  const truncated = text.length > 200 ? text.slice(0, 200) + '…' : text;
  const displayHeadline = headline || caRow.angle || '—';

  return (
    <div className="flex items-start gap-4" onClick={e => { e.stopPropagation(); setExpanded(x => !x); }}>
      <div className="flex-1 min-w-0 cursor-pointer">
        <p className="text-[11px] text-zinc-500 mb-0.5">
          <span className="text-zinc-300 font-medium">{caRow.publisher}</span>
          {caRow.issuer && <><span className="mx-1.5 text-zinc-700">·</span><span>{caRow.issuer}</span></>}
          {caRow.placement && <><span className="mx-1.5 text-zinc-700">·</span><span>{caRow.placement}</span></>}
          {caRow.date && <><span className="mx-1.5 text-zinc-700">·</span><span>{caRow.date}</span></>}
        </p>
        <p className="text-sm font-semibold text-zinc-100 leading-snug">{displayHeadline}</p>
        {text && (
          <div className="mt-1.5">
            <p className="text-xs font-normal text-zinc-400 leading-relaxed">{expanded ? text : truncated}</p>
            {expanded && caRow.pdfUrl && (
              <a
                href={safeExternalUrl(caRow.pdfUrl)}
                target="_blank"
                rel="noopener noreferrer"
                onClick={e => e.stopPropagation()}
                className="inline-flex items-center gap-1 mt-2"
                style={{ fontSize: 11, fontWeight: 700, color: 'white', background: '#00897B', borderRadius: 4, padding: '4px 8px', textDecoration: 'none', transition: 'background 150ms' }}
                onMouseEnter={e => (e.currentTarget.style.background = '#00695C')}
                onMouseLeave={e => (e.currentTarget.style.background = '#00897B')}
              >
                ↗ View PDF
              </a>
            )}
          </div>
        )}
      </div>
      {caRow.roas > 0 ? (
        <span className={`text-sm font-semibold tabular-nums shrink-0 ${roasRepoColor(caRow.roas)}`}>
          {Math.round(caRow.roas)}%
        </span>
      ) : caRow.roasConfirmed ? (
        <span className="text-sm font-semibold tabular-nums shrink-0 text-red-400" title="Ran but no funded investors — 0% ROAS.">0%</span>
      ) : (
        <span className="text-sm font-semibold tabular-nums shrink-0 text-zinc-600" title="No ROAS data available for this send.">—</span>
      )}
    </div>
  );
}

// Per-variant breakdown for a split-tested (A/B) send. Metrics are apportioned by the
// explore — these rows sum to the parent placement's totals shown on the collapsed row.
function VariantBreakdown({ variants }: { variants: PartnershipVariant[] }) {
  const roasClr = (roas: number) => roas >= 150 ? '#22C55E' : roas >= 100 ? '#F59E0B' : '#EF4444';
  return (
    <div>
      <p className="text-[11px] font-medium text-violet-300 uppercase tracking-wide mb-2">
        Split test — {variants.length} variants
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-zinc-500 border-b border-zinc-800">
              <th className="text-left py-1.5 pr-3 font-medium">Variant</th>
              <th className="text-left py-1.5 pr-3 font-medium">Headline</th>
              <th className="text-right py-1.5 pr-3 font-medium">Spend</th>
              <th className="text-right py-1.5 pr-3 font-medium">Traffic</th>
              <th className="text-right py-1.5 pr-3 font-medium">Starts</th>
              <th className="text-right py-1.5 pr-3 font-medium">TOFU $</th>
              <th className="text-right py-1.5 pr-3 font-medium">Funded</th>
              <th className="text-right py-1.5 pr-3 font-medium">Funded $</th>
              <th className="text-right py-1.5 font-medium">ROAS</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800/60">
            {variants.map(v => (
              <tr key={v.variantRecordId}>
                <td className="py-1.5 pr-3 text-zinc-300 font-medium whitespace-nowrap">{v.variantLabel || v.variantRecordId}</td>
                <td className="py-1.5 pr-3 text-zinc-400 max-w-[280px] truncate" title={v.headline}>{v.headline || '—'}</td>
                <td className="py-1.5 pr-3 text-right font-mono text-zinc-300">{fmtC(v.spend)}</td>
                <td className="py-1.5 pr-3 text-right font-mono text-zinc-400">{v.traffic > 0 ? fmtN(v.traffic) : '—'}</td>
                <td className="py-1.5 pr-3 text-right font-mono text-zinc-400">{v.starts > 0 ? fmtN(v.starts) : '—'}</td>
                <td className="py-1.5 pr-3 text-right font-mono text-zinc-400">{v.tofuAmount > 0 ? fmtC(v.tofuAmount) : '—'}</td>
                <td className="py-1.5 pr-3 text-right font-mono text-zinc-400">{v.funded > 0 ? fmtN(v.funded) : '—'}</td>
                <td className="py-1.5 pr-3 text-right font-mono text-zinc-300">{fmtC(v.fundedDollars)}</td>
                <td className="py-1.5 text-right font-mono font-semibold" style={{ color: roasClr(v.roas) }}>{fmtP(v.roas)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function PartnershipsTrendChart({ rows, dateRange, customStart, customEnd, rangeLabel }: {
  rows: PartnershipRow[];
  dateRange: string;
  customStart: string;
  customEnd: string;
  rangeLabel: string;
}) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);

  const points = useMemo(() => {
    const weekly = ptIsWeekly(dateRange, customStart, customEnd);
    const map = new Map<string, { spend: number; fundedDollars: number }>();
    for (const r of rows) {
      const parts = r.date.split('/');
      if (parts.length < 2) continue;
      const yr = parts.length === 3 ? (parseInt(parts[2]) > 100 ? parseInt(parts[2]) : 2000 + parseInt(parts[2])) : 2026;
      const d = new Date(yr, parseInt(parts[0]) - 1, parseInt(parts[1]));
      if (isNaN(d.getTime())) continue;
      const key = weekly ? ptGetMondayKey(d) : d.toISOString().slice(0, 10);
      if (!map.has(key)) map.set(key, { spend: 0, fundedDollars: 0 });
      const e = map.get(key)!;
      e.spend += r.spend;
      e.fundedDollars += r.fundedDollars;
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, d]) => ({
        label: new Date(key + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
        spend: d.spend,
        roas: d.spend > 0 ? (d.fundedDollars / d.spend) * 100 : 0,
      }));
  }, [rows, dateRange]);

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
        <h4 className="text-sm font-semibold text-white">Ad Network Performance</h4>
        <p className="text-xs text-zinc-500">{rangeLabel}</p>
      </div>
      <div style={{ height: '220px' }}><Line data={chartData} options={options} /></div>
    </div>
  );
}

export default function PartnershipsTab({ dateRange = 'last_30d', customStart = '', customEnd = '', accountId = '', accountName = '', onOpenPublisherInDIS }: PartnershipsTabProps) {
  const [allRows, setAllRows]   = useState<PartnershipRow[]>([]);
  const [loading, setLoading]   = useState(true);
  const [error, setError]       = useState('');

  // TODO: restore Content Intelligence when headline data is available. The AI agent handles content analysis instead.
  // const [insights, setInsights] = useState('');
  // const [insLoading, setInsLoading] = useState(false);

  // TODO: restore digest generation — parked for later.
  // const [digestOpen, setDigestOpen] = useState(false);
  // const [digestRange, setDigestRange] = useState<'7d' | '30d' | 'custom'>('7d');
  // const [digestStart, setDigestStart] = useState('');
  // const [digestEnd, setDigestEnd] = useState('');
  // const [digestStatus, setDigestStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  // const [digestHtmlUrl, setDigestHtmlUrl] = useState<string | null>(null);
  // const [digestError, setDigestError] = useState('');

  // Send Log state
  const [selectedPublisher, setSelectedPublisher] = useState('all');
  const [logSort, setLogSort] = useState<{ col: LogSortCol; dir: 'desc' | 'asc'; cycle: 1 | 2 } | null>(null);
  const [logSearch, setLogSearch] = useState('');
  const [expandedRowKey, setExpandedRowKey] = useState<string | null>(null);
  const [groupByPublisher, setGroupByPublisher] = useState(false);
  // Content Analysis data (from PDF pipeline)
  const [contentRows, setContentRows] = useState<ContentAnalysisRow[]>([]);

  // Resizable column widths (persisted to localStorage)
  const [colWidths, setColWidths] = useState<Record<string, number>>(() => {
    if (typeof window === 'undefined') return DEFAULT_COL_WIDTHS;
    try { const s = localStorage.getItem('sendlog_col_widths'); return s ? { ...DEFAULT_COL_WIDTHS, ...JSON.parse(s) } : DEFAULT_COL_WIDTHS; }
    catch { return DEFAULT_COL_WIDTHS; }
  });
  const resizeRef = useRef<{ col: string; startX: number; startW: number } | null>(null);

  const abortRef   = useRef<AbortController | null>(null);
  const hasFetched = useRef(false);

  // Triple scroll sync: top mirror ↔ table ↔ bottom mirror
  const topScrollRef = useRef<HTMLDivElement>(null);
  const tableWrapRef = useRef<HTMLDivElement>(null);
  const botScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const top = topScrollRef.current, tbl = tableWrapRef.current, bot = botScrollRef.current;
    if (!top || !tbl) return;
    let syncing = false;
    const syncAll = (sl: number) => {
      if (syncing) return; syncing = true;
      top.scrollLeft = sl; tbl.scrollLeft = sl;
      if (bot) bot.scrollLeft = sl;
      syncing = false;
    };
    const onTop = () => syncAll(top.scrollLeft);
    const onTbl = () => syncAll(tbl.scrollLeft);
    const onBot = bot ? () => syncAll(bot.scrollLeft) : null;
    top.addEventListener('scroll', onTop);
    tbl.addEventListener('scroll', onTbl);
    if (bot && onBot) bot.addEventListener('scroll', onBot);
    return () => {
      top.removeEventListener('scroll', onTop);
      tbl.removeEventListener('scroll', onTbl);
      if (bot && onBot) bot.removeEventListener('scroll', onBot);
    };
  }, [allRows]);

  // Re-fetch when date range changes; spinner only on initial load
  useEffect(() => {
    if (!hasFetched.current) { setLoading(true); hasFetched.current = true; }
    setError('');
    fetch(`/api/partnerships?accountId=${encodeURIComponent(accountId ?? '')}`)
      .then(r => r.json())
      .then(d => { setAllRows(d.data ?? []); setLoading(false); })
      .catch(() => { setError('Failed to load partnerships data'); setLoading(false); });
  }, [dateRange, customStart, customEnd, accountId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fetch Content Analysis data once on mount
  useEffect(() => {
    fetch('/api/content-analysis')
      .then(r => r.json())
      .then(d => setContentRows(d.rows ?? []))
      .catch(() => {/* non-critical, fail silently */});
  }, []);

  // Parse any date string to ISO YYYY-MM-DD for cross-format matching
  const toIsoDate = (s: string): string => {
    if (!s) return '';
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
    if (m) {
      const yr = m[3].length === 2 ? 2000 + parseInt(m[3]) : parseInt(m[3]);
      return `${yr}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
    }
    const d = new Date(s);
    return isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
  };

  // Build lookup map: "isoDate|publisher_lower|placement_lower|issuer_lower" → ContentAnalysisRow
  // Issuer is included to prevent cross-issuer bleed when multiple issuers share the same
  // publisher/placement on the same date.
  const issuerLower = accountName.trim().toLowerCase();
  const contentMap = useMemo(() => {
    const map = new Map<string, ContentAnalysisRow>();
    for (const r of contentRows) {
      const key = `${toIsoDate(r.date)}|${r.publisher.toLowerCase()}|${r.placement.toLowerCase()}|${r.issuer.toLowerCase()}`;
      if (!map.has(key)) map.set(key, r);
    }
    return map;
  }, [contentRows]); // eslint-disable-line react-hooks/exhaustive-deps

  // Helper: look up a PartnershipRow in the content map, matching on issuer via fuzzy substring
  const lookupCaRow = (row: PartnershipRow): ContentAnalysisRow | null => {
    if (!issuerLower) return null;
    // Try exact issuer match first, then substring both ways
    const base = `${toIsoDate(row.date)}|${row.publisher.toLowerCase()}|${row.placement.toLowerCase()}`;
    for (const [key, val] of contentMap) {
      if (!key.startsWith(base + '|')) continue;
      const caIssuer = val.issuer.toLowerCase();
      if (caIssuer === issuerLower || caIssuer.includes(issuerLower) || issuerLower.includes(caIssuer)) {
        return val;
      }
    }
    return null;
  };


  // Reset publisher filter + search when date range changes
  useEffect(() => {
    setSelectedPublisher('all');
    setLogSearch('');
    if (abortRef.current) { abortRef.current.abort(); abortRef.current = null; }
  }, [dateRange, customStart, customEnd]);

  // Date-filtered rows
  const filtered = useMemo(() =>
    filterByRange(allRows, dateRange, customStart, customEnd),
    [allRows, dateRange, customStart, customEnd]
  );

  // Publisher filter options from filtered rows
  const publishersInPeriod = useMemo(() =>
    Array.from(new Set(filtered.map(r => r.publisher))).sort(),
    [filtered]
  );

  // Apply publisher filter
  const displayRows = useMemo(() =>
    selectedPublisher === 'all' ? filtered : filtered.filter(r => r.publisher === selectedPublisher),
    [filtered, selectedPublisher]
  );

  // Sort Send Log — null = date desc (default)
  const sorted = useMemo(() => {
    const base = [...displayRows];
    const dateMs = (r: PartnershipRow) => parseRowDate(r.date)?.getTime() ?? 0;
    if (!logSort || logSort.col === 'date') {
      const dir = logSort?.dir === 'asc' ? 1 : -1; // default desc (newest first)
      return base.sort((a, b) => (dateMs(a) - dateMs(b)) * dir);
    }
    const dir = logSort.dir === 'desc' ? -1 : 1;
    const cpVal = (spend: number, count: number | undefined) =>
      (count && count > 0) ? spend / count : (dir < 0 ? Infinity : -Infinity);
    return base.sort((a, b) => {
      if (logSort.col === 'spend')   return (a.spend - b.spend) * dir;
      if (logSort.col === 'traffic') return ((a.traffic ?? 0) - (b.traffic ?? 0)) * dir;
      if (logSort.col === 'starts')  return ((a.starts ?? 0) - (b.starts ?? 0)) * dir;
      if (logSort.col === 'cpStart') return (cpVal(a.spend, a.starts) - cpVal(b.spend, b.starts)) * dir;
      if (logSort.col === 'tofu')    return ((a.tofuAmount ?? 0) - (b.tofuAmount ?? 0)) * dir;
      if (logSort.col === 'cpTofu')  return (cpVal(a.spend, a.tofuCount) - cpVal(b.spend, b.tofuCount)) * dir;
      if (logSort.col === 'funded')  return (a.fundedDollars - b.fundedDollars) * dir;
      return (a.roas - b.roas) * dir;
    });
  }, [displayRows, logSort]);

  // Apply keyword search across Send Log (including content analysis fields)
  const searchFiltered = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    if (!q) return sorted;
    return sorted.filter(row => {
      const ca = lookupCaRow(row);
      return (
        row.publisher.toLowerCase().includes(q) ||
        (row.placement ?? '').toLowerCase().includes(q) ||
        (ca?.angle ?? '').toLowerCase().includes(q) ||
        (ca?.tone ?? '').toLowerCase().includes(q) ||
        (ca?.placementText ?? '').toLowerCase().includes(q)
      );
    });
  }, [sorted, logSearch, contentMap, issuerLower]); // eslint-disable-line react-hooks/exhaustive-deps

  // KPI totals from filtered rows
  const totalSpend      = filtered.reduce((s, r) => s + r.spend, 0);
  const totalFunded     = filtered.reduce((s, r) => s + r.fundedDollars, 0);
  const totalTraffic    = filtered.reduce((s, r) => s + (r.traffic ?? 0), 0);
  const totalStarts     = filtered.reduce((s, r) => s + (r.starts ?? 0), 0);
  const totalTofuAmount = filtered.reduce((s, r) => s + (r.tofuAmount ?? 0), 0);
  const totalFundedCount = filtered.reduce((s, r) => s + (r.funded ?? 0), 0);
  const overallRoas     = totalSpend > 0 ? (totalFunded / totalSpend) * 100 : 0;

  // Publisher aggregates — used for grouped Send Log view and Top Publishers sidebar
  const publisherAggregates = useMemo(() => {
    const map = new Map<string, { sends: number; spend: number; fundedDollars: number; starts: number; traffic: number }>();
    for (const r of filtered) {
      if (!map.has(r.publisher)) map.set(r.publisher, { sends: 0, spend: 0, fundedDollars: 0, starts: 0, traffic: 0 });
      const p = map.get(r.publisher)!;
      p.sends++; p.spend += r.spend; p.fundedDollars += r.fundedDollars;
      p.starts += r.starts ?? 0; p.traffic += r.traffic ?? 0;
    }
    return Array.from(map.entries()).map(([publisher, d]) => ({
      publisher,
      sends: d.sends,
      spend: d.spend,
      fundedDollars: d.fundedDollars,
      starts: d.starts,
      traffic: d.traffic,
      avgRoas: d.spend > 0 ? (d.fundedDollars / d.spend) * 100 : 0,
    }));
  }, [filtered]);


  // Send Log sort — date: asc→desc→reset; metrics: desc→asc→reset
  const handleLogSort = (col: LogSortCol) => {
    setLogSort(prev => {
      if (col === 'date') {
        if (!prev || prev.col !== 'date') return { col: 'date', dir: 'asc', cycle: 1 };
        if (prev.cycle === 1) return { col: 'date', dir: 'desc', cycle: 2 };
        return null;
      }
      if (!prev || prev.col !== col) return { col, dir: 'desc', cycle: 1 };
      if (prev.cycle === 1) return { col, dir: 'asc', cycle: 2 };
      return null;
    });
  };

  const logSortArrow = (col: LogSortCol) => {
    // Date column: when null (default) show ↓ since default is date desc
    if (col === 'date') {
      if (!logSort || logSort.col !== 'date') return <span className="text-zinc-500 ml-0.5">↓</span>;
      return <span className="text-cyan-400 ml-0.5">{logSort.dir === 'asc' ? '↑' : '↓'}</span>;
    }
    if (!logSort || logSort.col !== col) return <span className="text-zinc-700 ml-0.5">↕</span>;
    return <span className="text-cyan-400 ml-0.5">{logSort.dir === 'desc' ? '↓' : '↑'}</span>;
  };

  function startResize(col: string, e: React.MouseEvent) {
    e.preventDefault();
    resizeRef.current = { col, startX: e.clientX, startW: colWidths[col] ?? 100 };
    const onMove = (ev: MouseEvent) => {
      if (!resizeRef.current) return;
      const { col: c, startX, startW } = resizeRef.current;
      const newW = Math.max(48, startW + (ev.clientX - startX));
      setColWidths(prev => { const next = { ...prev, [c]: newW }; localStorage.setItem('sendlog_col_widths', JSON.stringify(next)); return next; });
    };
    const onUp = () => { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp); resizeRef.current = null; };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }

  // TODO: restore Content Intelligence when headline data is available. The AI agent handles content analysis instead.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const generateInsights = useCallback(async (force = false) => { void force; /* commented out */ }, []);
  /*
  const _generateInsights_DISABLED = useCallback(async (force = false) => {
    if (filtered.length === 0) return;
    const cacheKey = `${dateRange}|${customStart}|${customEnd}|${filtered.map(r => r.headline).join('|').slice(0, 200)}`;
    if (!force && insightsCache[cacheKey]) { setInsights(insightsCache[cacheKey]); return; }

    if (abortRef.current) abortRef.current.abort();
    abortRef.current = new AbortController();
    setInsLoading(true);
    setInsights('');

    // Check how many filtered rows have content analysis data with placement text
    const enrichedRows = filtered.filter(r => {
      const ca = contentMap.get(`${r.date}|${r.publisher}`);
      return ca?.placementText && ca.placementText.trim().length > 0;
    });
    const useRichPrompt = enrichedRows.length >= 10;

    let dataStr: string;
    let systemPrompt: string;

    if (useRichPrompt) {
      dataStr = filtered.map(r => {
        const ca = contentMap.get(`${r.date}|${r.publisher}`);
        const base = `Publisher: ${r.publisher} | Headline: "${r.headline}" | ROAS: ${r.roas.toFixed(0)}% | Spend: $${Math.round(r.spend).toLocaleString('en-US')} | Funded $: $${Math.round(r.fundedDollars).toLocaleString('en-US')}`;
        if (!ca) return base;
        return `${base} | Angle: ${ca.angle} | Tone: ${ca.tone} | Placement Text: ${ca.placementText.slice(0, 300)}`;
      }).join('\n\n');
      systemPrompt = `Analyze these newsletter partnership results including full placement text, content angles, tones, and ROAS data. Identify 3 distinct content intelligence insights that would help a partnerships team brief future placements. For each insight cover: the pattern observed, why it works or doesn't, and a specific actionable recommendation. Reference actual angles, tones, and ROAS figures. No markdown, no hashtags, no preamble.

Return exactly 3 insights in this format for each:
Pattern: [one sentence describing the content pattern observed]
Why: [one sentence on why this approach works or doesn't based on the data]
Recommendation: [one specific actionable recommendation for future placements]

Rules: No markdown. No hashtags. No preamble. Each insight must be different. Reference specific ROAS numbers, tones, or angle types from the data.`;
    } else {
      dataStr = filtered.map(r =>
        `Publisher: ${r.publisher} | Headline: "${r.headline}" | ROAS: ${r.roas.toFixed(0)}% | Spend: $${Math.round(r.spend).toLocaleString('en-US')} | Funded $: $${Math.round(r.fundedDollars).toLocaleString('en-US')}`
      ).join('\n');
      systemPrompt = `Analyze these newsletter partnership results and identify 3 distinct headline patterns that explain performance differences. Each pattern must be different — do not repeat the same theme, publisher, or angle across cards. Focus on what makes headlines work or fail: specificity, urgency, curiosity, celebrity/authority, dollar figures, future vs present framing, question vs statement format.

Return exactly 3 patterns in this format for each:
Pattern: [one sentence describing the pattern]
Why: [one sentence on why it works or doesn't]
Recommendation: [one specific actionable recommendation]

Rules: No markdown. No hashtags. No preamble. Each pattern must reference a different headline. Patterns must be actionable — a media buyer should be able to use them to brief a future placement.`;
    }

    try {
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: abortRef.current.signal,
        body: JSON.stringify({
          adSets: [],
          thresholds: {},
          systemPromptOverride: systemPrompt,
          messages: [{ role: 'user', content: dataStr }],
          _useRichPrompt: useRichPrompt, // carried through for cache key awareness
        }),
      });
      const reader = res.body?.getReader();
      if (!reader) throw new Error('No body');
      const dec = new TextDecoder();
      let acc = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        acc += dec.decode(value, { stream: true });
        setInsights(acc);
      }
      insightsCache[cacheKey] = acc;
    } catch (err) {
      if ((err as Error).name !== 'AbortError') setInsights('Unable to generate insights.');
    } finally { setInsLoading(false); }
  }, [filtered, dateRange, customStart, customEnd, contentMap]); // eslint-disable-line react-hooks/exhaustive-deps
  */

  // TODO: restore digest generation — parked for later.
  // const handleGenerateDigest = async () => { ... };

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {[0,1,2,3].map(i => <SkeletonCard key={i} />)}
        </div>
        <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-6 animate-pulse space-y-3">
          {[0,1,2].map(i => <div key={i} className="h-4 bg-zinc-700 rounded w-full" />)}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-red-950 border border-red-700 rounded-xl px-4 py-3 text-red-300 text-sm">{error}</div>
    );
  }

  return (
    <div className="space-y-6">

      {/* Header */}
      <div>
        <h2 className="text-lg font-semibold text-white">Placement Performance</h2>
        <p className="text-xs text-zinc-500 mt-0.5">Send performance and trends across all placements</p>
      </div>

      {/* Partnership Performance chart */}
      {filtered.length >= 2 && (() => {
        const today = new Date();
        const mtdLabel = `${today.getMonth() + 1}/1 — ${today.getMonth() + 1}/${today.getDate()}`;
        const rangeLabel = dateRange === 'last_7d' ? 'Last 7 Days'
          : dateRange === 'last_14d' ? 'Last 14 Days'
          : dateRange === 'mtd' ? `MTD (${mtdLabel})`
          : dateRange === 'ytd' ? `YTD ${today.getFullYear()}`
          : dateRange === 'custom' && customStart && customEnd ? `${customStart} — ${customEnd}`
          : 'Last 30 Days';
        return (
          <PartnershipsTrendChart
            rows={filtered}
            dateRange={dateRange}
            customStart={customStart ?? ''}
            customEnd={customEnd ?? ''}
            rangeLabel={rangeLabel}
          />
        );
      })()}

      {/* KPI cards — six Looker metrics in two rows matching Pacing tab style */}
      {(() => {
        const valFS = (s: string): number => s.length > 10 ? 22 : s.length > 7 ? 26 : 30;
        const lbl: React.CSSProperties = { fontSize: 11, color: '#8EACC8', fontWeight: 500, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 8 };
        const card = 'bg-zinc-800 border border-zinc-700 rounded-xl p-4 text-center flex flex-col items-center justify-center';
        const roasColor = overallRoas >= 150 ? '#22C55E' : overallRoas >= 100 ? '#F59E0B' : '#EF4444';
        return (
          <div className="space-y-2">
            <div className="grid grid-cols-3 gap-2">
              {(() => { const v = fmtN(totalTraffic); return (
                <div className={card}><p style={lbl}>Traffic</p><p style={{ fontSize: valFS(v), fontWeight: 700, color: '#fff', lineHeight: 1.1 }}>{v}</p></div>
              ); })()}
              {(() => { const v = fmtN(totalStarts); return (
                <div className={card}><p style={lbl}>Starts</p><p style={{ fontSize: valFS(v), fontWeight: 700, color: '#fff', lineHeight: 1.1 }}>{v}</p></div>
              ); })()}
              {(() => { const v = totalTofuAmount > 0 ? fmtC(totalTofuAmount) : '—'; return (
                <div className={card}><p style={lbl}>TOFU $</p><p style={{ fontSize: valFS(v), fontWeight: 700, color: '#fff', lineHeight: 1.1 }}>{v}</p></div>
              ); })()}
            </div>
            <div className="grid grid-cols-3 gap-2">
              {(() => { const v = fmtC(totalFunded); return (
                <div className={card}><p style={lbl}>Funded $</p><p style={{ fontSize: valFS(v), fontWeight: 700, color: '#fff', lineHeight: 1.1 }}>{v}</p></div>
              ); })()}
              {(() => { const v = fmtC(totalSpend); return (
                <div className={card}><p style={lbl}>Total Spend</p><p style={{ fontSize: valFS(v), fontWeight: 700, color: '#fff', lineHeight: 1.1 }}>{v}</p></div>
              ); })()}
              {(() => { const v = fmtP(overallRoas); return (
                <div className={card}><p style={lbl}>ROAS</p><p style={{ fontSize: valFS(v), fontWeight: 700, color: roasColor, lineHeight: 1.1 }}>{v}</p></div>
              ); })()}
            </div>
            <div className="grid grid-cols-3 gap-2">
              {(() => { const v = fmtN(totalFundedCount); return (
                <div className={`${card} col-span-3`}><p style={lbl}>Total # of Funded Investments</p><p style={{ fontSize: valFS(v), fontWeight: 700, color: '#fff', lineHeight: 1.1 }}>{v}</p></div>
              ); })()}
            </div>
          </div>
        );
      })()}


      {/* TODO: restore Content Intelligence when headline data is available. The AI agent handles content analysis instead. */}

      {/* Send Log */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">
        {/* Header + controls */}
        <div className="px-4 py-3 border-b border-zinc-700 space-y-2.5">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div>
              <h3 className="text-sm font-semibold text-white">Send Log</h3>
              <p className="text-xs text-zinc-500 mt-0.5">
                {groupByPublisher
                  ? `${publisherAggregates.length} publishers in selected period`
                  : logSearch.trim()
                    ? `Showing ${searchFiltered.length} of ${displayRows.length} sends`
                    : `${displayRows.length} sends${selectedPublisher !== 'all' ? ` · ${selectedPublisher}` : ' in selected period'}`}
              </p>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {/* Group by Publisher toggle */}
              <button
                onClick={() => setGroupByPublisher(g => !g)}
                className={`text-xs px-3 py-1.5 rounded-lg border transition-colors font-medium ${groupByPublisher ? 'bg-cyan-900/60 border-cyan-700 text-cyan-300' : 'bg-zinc-800 border-zinc-700 text-zinc-400 hover:text-zinc-200'}`}
              >
                Group by Publisher
              </button>
              {!groupByPublisher && publishersInPeriod.length > 1 && (
                <select
                  value={selectedPublisher}
                  onChange={e => setSelectedPublisher(e.target.value)}
                  className="bg-zinc-800 border border-zinc-600 rounded-lg px-2.5 py-1.5 text-xs text-zinc-300 focus:outline-none focus:border-cyan-400 cursor-pointer"
                >
                  <option value="all">All Publishers</option>
                  {publishersInPeriod.map(p => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </select>
              )}
            </div>
          </div>
          {/* Keyword search — only shown in individual row mode */}
          {!groupByPublisher && (
            <div className="relative">
              <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-zinc-500 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
              </svg>
              <input
                type="text"
                value={logSearch}
                onChange={e => setLogSearch(e.target.value)}
                placeholder="Search placements, publishers…"
                className="w-full bg-zinc-800 border border-zinc-700 rounded-lg pl-8 pr-8 py-1.5 text-xs text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-cyan-500"
              />
              {logSearch && (
                <button
                  onClick={() => setLogSearch('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300 transition-colors text-sm leading-none"
                >×</button>
              )}
            </div>
          )}
        </div>

        {groupByPublisher ? (
          /* Grouped: publisher-level aggregates */
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-zinc-800/50 border-b border-zinc-700 text-zinc-400 font-medium">
                  <th className="text-left px-4 py-2.5">Publisher</th>
                  <th className="text-right px-3 py-2.5">Sends</th>
                  <th className="text-right px-3 py-2.5">Spend</th>
                  <th className="text-right px-3 py-2.5">Avg ROAS</th>
                  <th className="text-right px-3 py-2.5">Funded $</th>
                  <th className="text-right px-3 py-2.5">Starts</th>
                  <th className="text-right px-3 py-2.5">Traffic</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800">
                {[...publisherAggregates].sort((a, b) => b.avgRoas - a.avgRoas).map(p => {
                  const roasClr = p.avgRoas >= 150 ? '#22C55E' : p.avgRoas >= 100 ? '#F59E0B' : '#EF4444';
                  const canNav = !!onOpenPublisherInDIS;
                  return (
                    <tr
                      key={p.publisher}
                      className={`hover:bg-zinc-800/40 transition-colors group ${canNav ? 'cursor-pointer' : ''}`}
                      onClick={() => canNav && onOpenPublisherInDIS(p.publisher)}
                    >
                      <td className="px-4 py-2.5 text-zinc-200 font-medium">
                        {p.publisher}
                        {canNav && <span className="text-zinc-600 ml-1.5 opacity-0 group-hover:opacity-100 transition-opacity">→ View in Newsletter Library</span>}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-zinc-300">{p.sends}</td>
                      <td className="px-3 py-2.5 text-right font-mono text-zinc-300">{fmtC(p.spend)}</td>
                      <td className="px-3 py-2.5 text-right font-mono font-semibold" style={{ color: roasClr }}>{fmtP(p.avgRoas)}</td>
                      <td className="px-3 py-2.5 text-right font-mono text-zinc-300">{fmtC(p.fundedDollars)}</td>
                      <td className="px-3 py-2.5 text-right font-mono text-zinc-400">{p.starts > 0 ? fmtN(p.starts) : '—'}</td>
                      <td className="px-3 py-2.5 text-right font-mono text-zinc-400">{p.traffic > 0 ? fmtN(p.traffic) : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <>
            {/* Top scroll mirror */}
            <div ref={topScrollRef} className="overflow-x-auto overflow-y-hidden bg-zinc-800/30 border-b border-zinc-700/50" style={{ height: '10px' }}>
              <div style={{ width: '1100px', height: '1px' }} />
            </div>

            <div ref={tableWrapRef} className="overflow-x-auto">
              {displayRows.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-16 text-zinc-500 gap-2">
                  <p className="text-sm font-medium">No sends in this date range</p>
                  <p className="text-xs">Try a wider date range</p>
                </div>
              ) : searchFiltered.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-16 text-zinc-500 gap-2">
                  <p className="text-sm font-medium">No sends match &ldquo;{logSearch}&rdquo;</p>
                  <button onClick={() => setLogSearch('')} className="text-xs text-cyan-500 hover:text-cyan-400">Clear search</button>
                </div>
              ) : (
                <table className="w-full text-xs" style={{ minWidth: '1100px', tableLayout: 'fixed' }}>
                  <thead>
                    <tr className="bg-zinc-800/50 border-b border-zinc-700 text-zinc-400 font-medium">
                      <th onClick={() => handleLogSort('date')} style={{ width: colWidths.date, position: 'relative' }} className="text-left px-4 py-2.5 cursor-pointer hover:text-zinc-200 select-none">
                        Date {logSortArrow('date')}
                        <div onMouseDown={e => startResize('date', e)} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-cyan-500/30 z-10" />
                      </th>
                      <th style={{ width: colWidths.publisher, position: 'relative' }} className="text-left px-3 py-2.5 select-none">Publisher
                        <div onMouseDown={e => startResize('publisher', e)} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-cyan-500/30 z-10" />
                      </th>
                      <th style={{ width: colWidths.placement, position: 'relative' }} className="text-left px-3 py-2.5 select-none">Placement
                        <div onMouseDown={e => startResize('placement', e)} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-cyan-500/30 z-10" />
                      </th>
                      <th onClick={() => handleLogSort('spend')} style={{ width: colWidths.spend, position: 'relative' }} className="text-center px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none">
                        Spend {logSortArrow('spend')}
                        <div onMouseDown={e => { e.stopPropagation(); startResize('spend', e); }} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-cyan-500/30 z-10" />
                      </th>
                      <th onClick={() => handleLogSort('traffic')} style={{ width: colWidths.traffic, position: 'relative' }} className="text-center px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none">
                        Traffic {logSortArrow('traffic')}
                        <div onMouseDown={e => { e.stopPropagation(); startResize('traffic', e); }} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-cyan-500/30 z-10" />
                      </th>
                      <th onClick={() => handleLogSort('starts')} style={{ width: colWidths.starts, position: 'relative' }} className="text-center px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none">
                        Starts {logSortArrow('starts')}
                        <div onMouseDown={e => { e.stopPropagation(); startResize('starts', e); }} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-cyan-500/30 z-10" />
                      </th>
                      <th onClick={() => handleLogSort('cpStart')} style={{ width: colWidths.cpStart, position: 'relative' }} className="text-center px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none">
                        Cost/Start {logSortArrow('cpStart')}
                        <div onMouseDown={e => { e.stopPropagation(); startResize('cpStart', e); }} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-cyan-500/30 z-10" />
                      </th>
                      <th onClick={() => handleLogSort('tofu')} style={{ width: colWidths.tofu, position: 'relative' }} className="text-center px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none">
                        TOFU $ {logSortArrow('tofu')}
                        <div onMouseDown={e => { e.stopPropagation(); startResize('tofu', e); }} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-cyan-500/30 z-10" />
                      </th>
                      <th onClick={() => handleLogSort('cpTofu')} style={{ width: colWidths.cpTofu, position: 'relative' }} className="text-center px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none">
                        Cost/TOFU {logSortArrow('cpTofu')}
                        <div onMouseDown={e => { e.stopPropagation(); startResize('cpTofu', e); }} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-cyan-500/30 z-10" />
                      </th>
                      <th onClick={() => handleLogSort('funded')} style={{ width: colWidths.funded, position: 'relative' }} className="text-center px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none">
                        Funded $ {logSortArrow('funded')}
                        <div onMouseDown={e => { e.stopPropagation(); startResize('funded', e); }} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-cyan-500/30 z-10" />
                      </th>
                      <th onClick={() => handleLogSort('roas')} style={{ width: colWidths.roas, position: 'relative' }} className="text-center px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none">
                        ROAS {logSortArrow('roas')}
                        <div onMouseDown={e => { e.stopPropagation(); startResize('roas', e); }} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-cyan-500/30 z-10" />
                      </th>
                      <th style={{ width: 32 }} className="px-2 py-2.5" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800">
                    {searchFiltered.map((row, i) => {
                      const rowKey = `${row.date}|${row.publisher}|${row.placement}|${i}`;
                      const isOpen = expandedRowKey === rowKey;
                      const roas = row.spend > 0 ? Math.round((row.fundedDollars / row.spend) * 100) : 0;
                      const roasClr = roas >= 150 ? '#22C55E' : roas >= 100 ? '#F59E0B' : '#EF4444';

                      // Match content repo article (issuer-scoped to prevent cross-issuer bleed)
                      const caRow = lookupCaRow(row);

                      return (
                        <React.Fragment key={rowKey}>
                          <tr
                            className={`transition-colors align-middle cursor-pointer group ${isOpen ? 'bg-zinc-800/50' : 'hover:bg-zinc-800/40'}`}
                            onClick={() => setExpandedRowKey(isOpen ? null : rowKey)}
                          >
                            <td className="px-4 py-3 text-zinc-400 whitespace-nowrap overflow-hidden text-ellipsis">{row.date}</td>
                            <td className="px-3 py-3 text-zinc-200 font-medium overflow-hidden">
                              <div className="truncate"><Highlight text={row.publisher} query={logSearch} /></div>
                            </td>
                            <td className="px-3 py-3 text-zinc-400 overflow-hidden">
                              <div className="truncate flex items-center gap-1.5">
                                <Highlight text={row.placement} query={logSearch} />
                                {row.variants && row.variants.length > 1 && (
                                  <span
                                    className="shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-violet-500/15 text-violet-300 border border-violet-500/30"
                                    title={`Split-tested — ${row.variants.length} variants`}
                                  >
                                    {row.variants.length === 2 ? 'A/B' : `${row.variants.length}V`}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-3 py-3 text-center font-mono text-zinc-200">{fmtC(row.spend)}</td>
                            <td className="px-3 py-3 text-center font-mono text-zinc-300">{(row.traffic ?? 0) > 0 ? fmtN(row.traffic!) : '—'}</td>
                            <td className="px-3 py-3 text-center font-mono text-zinc-300">{(row.starts ?? 0) > 0 ? fmtN(row.starts!) : '—'}</td>
                            <td className="px-3 py-3 text-center font-mono text-zinc-300">{(row.starts ?? 0) > 0 ? fmtC(row.spend / row.starts!) : '—'}</td>
                            <td className="px-3 py-3 text-center font-mono text-zinc-300">{(row.tofuAmount ?? 0) > 0 ? fmtC(row.tofuAmount!) : '—'}</td>
                            <td className="px-3 py-3 text-center font-mono text-zinc-300">{(row.tofuCount ?? 0) > 0 ? fmtC(row.spend / row.tofuCount!) : '—'}</td>
                            <td className="px-3 py-3 text-center font-mono text-zinc-200">{fmtC(row.fundedDollars)}</td>
                            <td className="px-3 py-3 text-center font-mono font-semibold" style={{ color: roasClr }}>{fmtP(roas)}</td>
                            <td className="px-2 py-3 text-right">
                              <span className={`text-zinc-500 transition-colors text-base leading-none ${isOpen ? 'text-zinc-300' : 'opacity-0 group-hover:opacity-100'}`}>
                                {isOpen ? '▲' : '▼'}
                              </span>
                            </td>
                          </tr>
                          {isOpen && (
                            <tr className="border-b border-zinc-800">
                              <td colSpan={12} className="p-0">
                                <div className="px-5 py-4 space-y-4" style={{ backgroundColor: '#0f1a24' }}>
                                  {row.variants && row.variants.length > 1 && (
                                    <VariantBreakdown variants={row.variants} />
                                  )}
                                  {caRow ? (
                                    <ArticlePreview caRow={caRow} headline={row.headline} />
                                  ) : (
                                    <p className="text-sm text-zinc-500 italic">Article Not Available</p>
                                  )}
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            {/* Bottom scroll mirror */}
            <div ref={botScrollRef} className="overflow-x-auto overflow-y-hidden bg-zinc-800/30 border-t border-zinc-700/50" style={{ height: '10px' }}>
              <div style={{ width: '1100px', height: '1px' }} />
            </div>
          </>
        )}
      </div>


    </div>
  );
}
