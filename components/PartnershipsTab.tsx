'use client';

import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { PartnershipRow, PartnershipVariant } from '@/lib/sheets';
import type { ContentAnalysisRow } from '@/app/api/content-analysis/route';
import { safeExternalUrl } from '@/lib/safe-url';
import { Card, ControlStrip, PageHeader, DataTable, KPITile, Button, Tab, VariantGroup, roasColor } from '@/components/ds';
import type { DataTableColumn, VariantGroupItem } from '@/components/ds';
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

// Reads a Stage 1 design token's resolved value at render time, for the one
// place in this file (the Chart.js config below) that needs an actual color
// string rather than a Tailwind className — Chart.js draws to a <canvas> and
// can't consume classNames or unresolved var() references. The literal here
// is a defensive fallback for the (practically unreachable, since this only
// runs after mount) case getComputedStyle returns nothing — it mirrors the
// token's own value, not a separate style decision.
function cssVar(name: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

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
          ? <mark key={i} className="bg-accent-subtle text-accent rounded-sm px-0.5 not-italic">{part}</mark>
          : part
      )}
    </>
  );
}

function SkeletonCard() {
  return (
    <Card className="animate-pulse">
      <div className="h-3 bg-border-strong rounded w-1/2 mb-3" />
      <div className="h-7 bg-border-strong rounded w-2/3 mb-2" />
      <div className="h-3 bg-border-strong rounded w-1/3" />
    </Card>
  );
}

// TODO: restore Content Intelligence when headline data is available. The AI agent handles content analysis instead.
// const insightsCache: Record<string, string> = {};

// Widths sized for label + inline sort arrow at text-label size without wrapping — several of
// these (traffic/starts/cpStart/tofu/cpTofu/funded) were previously sized for the label alone,
// which pushed the arrow onto its own line once ↕/↑/↓ needed room too.
const DEFAULT_COL_WIDTHS: Record<string, number> = { date: 96, publisher: 144, placement: 144, spend: 96, traffic: 96, starts: 88, cpStart: 128, tofu: 104, cpTofu: 128, funded: 104, roas: 88 };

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

function ArticlePreview({ caRow, headline }: { caRow: ContentAnalysisRow; headline?: string }) {
  const [expanded, setExpanded] = useState(false);
  const text = caRow.placementText ?? '';
  const truncated = text.length > 200 ? text.slice(0, 200) + '…' : text;
  const displayHeadline = headline || caRow.angle || '—';

  return (
    <div className="flex items-start gap-4" onClick={e => { e.stopPropagation(); setExpanded(x => !x); }}>
      <div className="flex-1 min-w-0 cursor-pointer">
        <p className="text-micro text-text-tertiary mb-0.5">
          <span className="text-text-secondary font-medium">{caRow.publisher}</span>
          {caRow.issuer && <><span className="mx-1.5 text-border-strong">·</span><span>{caRow.issuer}</span></>}
          {caRow.placement && <><span className="mx-1.5 text-border-strong">·</span><span>{caRow.placement}</span></>}
          {caRow.date && <><span className="mx-1.5 text-border-strong">·</span><span>{caRow.date}</span></>}
        </p>
        <p className="text-body font-semibold text-text leading-snug">{displayHeadline}</p>
        {text && (
          <div className="mt-1.5">
            <p className="text-body font-normal text-text-secondary leading-relaxed">{expanded ? text : truncated}</p>
            {expanded && caRow.pdfUrl && (
              <a
                href={safeExternalUrl(caRow.pdfUrl)}
                target="_blank"
                rel="noopener noreferrer"
                onClick={e => e.stopPropagation()}
                className="inline-flex items-center gap-1 mt-2 text-micro font-semibold text-white bg-accent hover:bg-accent-hover rounded-[var(--radius-sm)] px-2 py-1 transition-colors"
              >
                ↗ View PDF
              </a>
            )}
          </div>
        )}
      </div>
      {caRow.roas > 0 ? (
        <span className={`text-body font-semibold tabular-nums shrink-0 ${roasColor(caRow.roas)}`}>
          {Math.round(caRow.roas)}%
        </span>
      ) : caRow.roasConfirmed ? (
        <span className="text-body font-semibold tabular-nums shrink-0 text-negative" title="Ran but no funded investors — 0% ROAS.">0%</span>
      ) : (
        <span className="text-body font-semibold tabular-nums shrink-0 text-text-tertiary" title="No ROAS data available for this send.">—</span>
      )}
    </div>
  );
}

// "Variation A" → "A" — VariantGroup's label pill wants a short form; the raw
// variant_label from Looker ("Variation A"/"Variation B") is too long for it.
function shortVariantLabel(label: string): string {
  const m = label.trim().match(/([A-Za-z0-9])$/);
  return m ? m[1].toUpperCase() : (label.trim() || '?');
}

// Per-variant breakdown for a split-tested (A/B) send. Metrics are apportioned by the
// explore — these rows sum to the parent placement's totals shown on the collapsed row.
// The extra metrics VariantGroup doesn't have dedicated columns for (spend, traffic,
// starts, TOFU $, funded/funded $) go in its subhead line so no data is dropped.
function VariantBreakdown({ variants }: { variants: PartnershipVariant[] }) {
  const confirmed = variants.filter(v => v.roas > 0);
  const maxRoas = confirmed.length > 1 ? Math.max(...confirmed.map(v => v.roas)) : null;
  const winnerCount = maxRoas !== null ? confirmed.filter(v => v.roas === maxRoas).length : 0;

  const items: VariantGroupItem[] = variants.map(v => ({
    id: v.variantRecordId,
    label: shortVariantLabel(v.variantLabel || v.variantRecordId),
    headline: v.headline || '(no headline captured)',
    subhead: `Spend ${fmtC(v.spend)} · Traffic ${v.traffic > 0 ? fmtN(v.traffic) : '—'} · Starts ${v.starts > 0 ? fmtN(v.starts) : '—'} · TOFU ${v.tofuAmount > 0 ? fmtC(v.tofuAmount) : '—'} · Funded ${v.funded > 0 ? fmtN(v.funded) : '—'} (${fmtC(v.fundedDollars)})`,
    roas: v.roas,
    isWinner: winnerCount === 1 && v.roas === maxRoas,
  }));

  return <VariantGroup title={`Split test — ${variants.length} variants`} items={items} />;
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

  // Resolved from design tokens (see cssVar above) — Chart.js draws to canvas
  // and needs real color strings, not classNames.
  const axisColor = cssVar('--color-text-tertiary', '#5E666D');
  const gridColor = cssVar('--color-border', '#262B30');
  const roasLineColor = cssVar('--color-accent', '#3B82F6');
  const spendLineColor = cssVar('--color-neutral-data', '#6B7987');

  const chartData = {
    labels: points.map(p => p.label),
    datasets: [
      { label: 'Funded ROAS %', data: points.map(p => parseFloat(p.roas.toFixed(1))), borderColor: roasLineColor, backgroundColor: roasLineColor, pointBackgroundColor: roasLineColor, tension: 0.3, yAxisID: 'yRoas' },
      { label: 'Spend $', data: points.map(p => Math.round(p.spend)), borderColor: spendLineColor, backgroundColor: spendLineColor, pointBackgroundColor: spendLineColor, tension: 0.3, yAxisID: 'ySpend' },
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
      yRoas: { type: 'linear' as const, position: 'left' as const, ticks: { color: roasLineColor, font: { size: 10 }, callback: (v: unknown) => `${v}%` }, grid: { color: gridColor }, border: { color: gridColor } },
      ySpend: { type: 'linear' as const, position: 'right' as const, ticks: { color: spendLineColor, font: { size: 10 }, callback: (v: unknown) => `$${Number(v).toLocaleString('en-US', { notation: 'compact' })}` }, grid: { drawOnChartArea: false }, border: { color: gridColor } },
    },
  };
  return (
    <Card>
      <div className="mb-3">
        <h4 className="text-section-heading text-text">Ad Network Performance</h4>
        <p className="text-micro text-text-tertiary">{rangeLabel}</p>
      </div>
      <div style={{ height: '220px' }}><Line data={chartData} options={options} /></div>
    </Card>
  );
}

interface PublisherAggregate {
  publisher: string;
  sends: number;
  spend: number;
  fundedDollars: number;
  starts: number;
  traffic: number;
  avgRoas: number;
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
    })).sort((a, b) => b.avgRoas - a.avgRoas);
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
      if (!logSort || logSort.col !== 'date') return <span className="text-text-tertiary ml-0.5">↓</span>;
      return <span className="text-accent ml-0.5">{logSort.dir === 'asc' ? '↑' : '↓'}</span>;
    }
    if (!logSort || logSort.col !== col) return <span className="text-text-tertiary ml-0.5">↕</span>;
    return <span className="text-accent ml-0.5">{logSort.dir === 'desc' ? '↓' : '↑'}</span>;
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
        <Card className="animate-pulse space-y-3">
          {[0,1,2].map(i => <div key={i} className="h-4 bg-border-strong rounded w-full" />)}
        </Card>
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-negative/10 border border-negative/30 rounded-[var(--radius)] px-4 py-3 text-negative text-body">{error}</div>
    );
  }

  // Grouped-by-publisher table columns
  const canNav = !!onOpenPublisherInDIS;
  const publisherColumns: DataTableColumn<PublisherAggregate>[] = [
    {
      key: 'publisher',
      header: 'Publisher',
      render: p => (
        <span className="flex items-center gap-1.5">
          {p.publisher}
          {canNav && <span className="text-text-tertiary opacity-0 group-hover:opacity-100 transition-opacity">→ View in Newsletter Library</span>}
        </span>
      ),
    },
    { key: 'sends', header: 'Sends', numeric: true, render: p => p.sends },
    { key: 'spend', header: 'Spend', numeric: true, render: p => fmtC(p.spend) },
    { key: 'avgRoas', header: 'Avg ROAS', numeric: true, render: p => <span className={`font-semibold ${roasColor(p.avgRoas)}`}>{fmtP(p.avgRoas)}</span> },
    { key: 'fundedDollars', header: 'Funded $', numeric: true, render: p => fmtC(p.fundedDollars) },
    { key: 'starts', header: 'Starts', numeric: true, render: p => p.starts > 0 ? fmtN(p.starts) : '—' },
    { key: 'traffic', header: 'Traffic', numeric: true, render: p => p.traffic > 0 ? fmtN(p.traffic) : '—' },
  ];

  return (
    <div className="space-y-6">

      {/* Header */}
      <PageHeader title="Placement Performance" subtitle="Send performance and trends across all placements" />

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

      {/* KPI tiles — six Looker metrics in two rows plus one full-width total */}
      <div className="space-y-2">
        <div className="grid grid-cols-3 gap-2">
          <KPITile label="Traffic" value={fmtN(totalTraffic)} />
          <KPITile label="Starts" value={fmtN(totalStarts)} />
          <KPITile label="TOFU $" value={totalTofuAmount > 0 ? fmtC(totalTofuAmount) : '—'} />
        </div>
        <div className="grid grid-cols-3 gap-2">
          <KPITile label="Funded $" value={fmtC(totalFunded)} />
          <KPITile label="Total Spend" value={fmtC(totalSpend)} />
          <KPITile label="ROAS" value={fmtP(overallRoas)} valueClassName={roasColor(overallRoas)} />
        </div>
        <div className="grid grid-cols-3 gap-2">
          <KPITile label="Total # of Funded Investments" value={fmtN(totalFundedCount)} className="col-span-3" />
        </div>
      </div>

      {/* TODO: restore Content Intelligence when headline data is available. The AI agent handles content analysis instead. */}

      {/* Send Log */}
      <div>
        <h3 className="text-section-heading text-text">Send Log</h3>
        <p className="text-micro text-text-tertiary mt-0.5">
          {groupByPublisher
            ? `${publisherAggregates.length} publishers in selected period`
            : logSearch.trim()
              ? `Showing ${searchFiltered.length} of ${displayRows.length} sends`
              : `${displayRows.length} sends${selectedPublisher !== 'all' ? ` · ${selectedPublisher}` : ' in selected period'}`}
        </p>
      </div>

      {/* Send Log controls — one filter row: the group toggle, publisher select
          (individual-row mode), and search (individual-row mode) */}
      <ControlStrip>
        <Tab active={groupByPublisher} onClick={() => setGroupByPublisher(g => !g)}>
          Group by Publisher
        </Tab>
        {!groupByPublisher && publishersInPeriod.length > 1 && (
          <select
            value={selectedPublisher}
            onChange={e => setSelectedPublisher(e.target.value)}
            className="bg-surface-raised border border-border rounded-[var(--radius-sm)] px-2.5 py-1.5 text-body text-text focus:outline-none focus:border-accent cursor-pointer"
          >
            <option value="all">All Publishers</option>
            {publishersInPeriod.map(p => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>
        )}
        {!groupByPublisher && (
          <div className="relative flex-1 min-w-[200px]">
            <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-text-tertiary pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
            <input
              type="text"
              value={logSearch}
              onChange={e => setLogSearch(e.target.value)}
              placeholder="Search placements, publishers…"
              className="w-full bg-surface-raised border border-border rounded-[var(--radius-sm)] pl-8 pr-8 py-1.5 text-body text-text placeholder-text-tertiary focus:outline-none focus:border-accent"
            />
            {logSearch && (
              <button
                onClick={() => setLogSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-tertiary hover:text-text transition-colors text-body leading-none"
              >×</button>
            )}
          </div>
        )}
      </ControlStrip>

      {groupByPublisher ? (
        /* Grouped: publisher-level aggregates */
        <DataTable
          columns={publisherColumns}
          rows={publisherAggregates}
          rowKey={p => p.publisher}
          onRowClick={canNav ? (p => onOpenPublisherInDIS!(p.publisher)) : undefined}
        />
      ) : (
        <Card padding="none">
          <>
            {/* Top scroll mirror */}
            <div ref={topScrollRef} className="overflow-x-auto overflow-y-hidden bg-surface-raised border-b border-border" style={{ height: '10px' }}>
              <div style={{ width: '1100px', height: '1px' }} />
            </div>

            <div ref={tableWrapRef} className="overflow-x-auto">
              {displayRows.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-16 text-text-tertiary gap-2">
                  <p className="text-body font-medium text-text-secondary">No sends in this date range</p>
                  <p className="text-micro">Try a wider date range</p>
                </div>
              ) : searchFiltered.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-16 text-text-tertiary gap-2">
                  <p className="text-body font-medium text-text-secondary">No sends match &ldquo;{logSearch}&rdquo;</p>
                  <Button variant="ghost" className="text-micro" onClick={() => setLogSearch('')}>Clear search</Button>
                </div>
              ) : (
                <table className="w-full text-body" style={{ minWidth: '1100px', tableLayout: 'fixed' }}>
                  <thead>
                    <tr className="bg-surface-raised border-b border-border text-text-secondary font-medium">
                      <th onClick={() => handleLogSort('date')} style={{ width: colWidths.date, position: 'relative' }} className="text-left px-4 py-2.5 text-label uppercase cursor-pointer hover:text-text select-none whitespace-nowrap">
                        <span className="inline-flex items-center whitespace-nowrap">Date {logSortArrow('date')}</span>
                        <div onMouseDown={e => startResize('date', e)} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-accent/30 z-10" />
                      </th>
                      <th style={{ width: colWidths.publisher, position: 'relative' }} className="text-left px-3 py-2.5 text-label uppercase select-none whitespace-nowrap">Publisher
                        <div onMouseDown={e => startResize('publisher', e)} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-accent/30 z-10" />
                      </th>
                      <th style={{ width: colWidths.placement, position: 'relative' }} className="text-left px-3 py-2.5 text-label uppercase select-none whitespace-nowrap" title="Placement name — hover any truncated row value below for the full text">Placement
                        <div onMouseDown={e => startResize('placement', e)} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-accent/30 z-10" />
                      </th>
                      <th onClick={() => handleLogSort('spend')} style={{ width: colWidths.spend, position: 'relative' }} className="text-center px-3 py-2.5 text-label uppercase cursor-pointer hover:text-text select-none whitespace-nowrap">
                        <span className="inline-flex items-center whitespace-nowrap">Spend {logSortArrow('spend')}</span>
                        <div onMouseDown={e => { e.stopPropagation(); startResize('spend', e); }} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-accent/30 z-10" />
                      </th>
                      <th onClick={() => handleLogSort('traffic')} style={{ width: colWidths.traffic, position: 'relative' }} className="text-center px-3 py-2.5 text-label uppercase cursor-pointer hover:text-text select-none whitespace-nowrap">
                        <span className="inline-flex items-center whitespace-nowrap">Traffic {logSortArrow('traffic')}</span>
                        <div onMouseDown={e => { e.stopPropagation(); startResize('traffic', e); }} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-accent/30 z-10" />
                      </th>
                      <th onClick={() => handleLogSort('starts')} style={{ width: colWidths.starts, position: 'relative' }} className="text-center px-3 py-2.5 text-label uppercase cursor-pointer hover:text-text select-none whitespace-nowrap">
                        <span className="inline-flex items-center whitespace-nowrap">Starts {logSortArrow('starts')}</span>
                        <div onMouseDown={e => { e.stopPropagation(); startResize('starts', e); }} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-accent/30 z-10" />
                      </th>
                      <th onClick={() => handleLogSort('cpStart')} style={{ width: colWidths.cpStart, position: 'relative' }} className="text-center px-3 py-2.5 text-label uppercase cursor-pointer hover:text-text select-none whitespace-nowrap">
                        <span className="inline-flex items-center whitespace-nowrap">Cost/Start {logSortArrow('cpStart')}</span>
                        <div onMouseDown={e => { e.stopPropagation(); startResize('cpStart', e); }} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-accent/30 z-10" />
                      </th>
                      <th onClick={() => handleLogSort('tofu')} style={{ width: colWidths.tofu, position: 'relative' }} className="text-center px-3 py-2.5 text-label uppercase cursor-pointer hover:text-text select-none whitespace-nowrap">
                        <span className="inline-flex items-center whitespace-nowrap">TOFU $ {logSortArrow('tofu')}</span>
                        <div onMouseDown={e => { e.stopPropagation(); startResize('tofu', e); }} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-accent/30 z-10" />
                      </th>
                      <th onClick={() => handleLogSort('cpTofu')} style={{ width: colWidths.cpTofu, position: 'relative' }} className="text-center px-3 py-2.5 text-label uppercase cursor-pointer hover:text-text select-none whitespace-nowrap">
                        <span className="inline-flex items-center whitespace-nowrap">Cost/TOFU {logSortArrow('cpTofu')}</span>
                        <div onMouseDown={e => { e.stopPropagation(); startResize('cpTofu', e); }} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-accent/30 z-10" />
                      </th>
                      <th onClick={() => handleLogSort('funded')} style={{ width: colWidths.funded, position: 'relative' }} className="text-center px-3 py-2.5 text-label uppercase cursor-pointer hover:text-text select-none whitespace-nowrap">
                        <span className="inline-flex items-center whitespace-nowrap">Funded $ {logSortArrow('funded')}</span>
                        <div onMouseDown={e => { e.stopPropagation(); startResize('funded', e); }} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-accent/30 z-10" />
                      </th>
                      <th onClick={() => handleLogSort('roas')} style={{ width: colWidths.roas, position: 'relative' }} className="text-center px-3 py-2.5 text-label uppercase cursor-pointer hover:text-text select-none whitespace-nowrap">
                        <span className="inline-flex items-center whitespace-nowrap">ROAS {logSortArrow('roas')}</span>
                        <div onMouseDown={e => { e.stopPropagation(); startResize('roas', e); }} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-accent/30 z-10" />
                      </th>
                      <th style={{ width: 32 }} className="px-2 py-2.5" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {searchFiltered.map((row, i) => {
                      const rowKey = `${row.date}|${row.publisher}|${row.placement}|${i}`;
                      const isOpen = expandedRowKey === rowKey;
                      const roas = row.spend > 0 ? Math.round((row.fundedDollars / row.spend) * 100) : 0;

                      // Match content repo article (issuer-scoped to prevent cross-issuer bleed)
                      const caRow = lookupCaRow(row);

                      return (
                        <React.Fragment key={rowKey}>
                          <tr
                            className={`transition-colors align-middle cursor-pointer group ${isOpen ? 'bg-surface-raised' : 'hover:bg-surface-raised'}`}
                            onClick={() => setExpandedRowKey(isOpen ? null : rowKey)}
                          >
                            <td className="px-4 py-3 text-text-secondary whitespace-nowrap overflow-hidden text-ellipsis">{row.date}</td>
                            <td className="px-3 py-3 text-text font-medium overflow-hidden">
                              <div className="truncate"><Highlight text={row.publisher} query={logSearch} /></div>
                            </td>
                            <td className="px-3 py-3 text-text-secondary overflow-hidden">
                              <div className="truncate flex items-center gap-1.5" title={row.placement}>
                                <Highlight text={row.placement} query={logSearch} />
                                {row.variants && row.variants.length > 1 && (
                                  <span
                                    className="shrink-0 text-micro font-semibold px-1.5 py-0.5 rounded-full bg-accent-subtle text-accent"
                                    title={`Split-tested — ${row.variants.length} variants`}
                                  >
                                    {row.variants.length === 2 ? 'A/B' : `${row.variants.length}V`}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-3 py-3 text-center font-mono tabular-nums text-text">{fmtC(row.spend)}</td>
                            <td className="px-3 py-3 text-center font-mono tabular-nums text-text-secondary">{(row.traffic ?? 0) > 0 ? fmtN(row.traffic!) : '—'}</td>
                            <td className="px-3 py-3 text-center font-mono tabular-nums text-text-secondary">{(row.starts ?? 0) > 0 ? fmtN(row.starts!) : '—'}</td>
                            <td className="px-3 py-3 text-center font-mono tabular-nums text-text-secondary">{(row.starts ?? 0) > 0 ? fmtC(row.spend / row.starts!) : '—'}</td>
                            <td className="px-3 py-3 text-center font-mono tabular-nums text-text-secondary">{(row.tofuAmount ?? 0) > 0 ? fmtC(row.tofuAmount!) : '—'}</td>
                            <td className="px-3 py-3 text-center font-mono tabular-nums text-text-secondary">{(row.tofuCount ?? 0) > 0 ? fmtC(row.spend / row.tofuCount!) : '—'}</td>
                            <td className="px-3 py-3 text-center font-mono tabular-nums text-text">{fmtC(row.fundedDollars)}</td>
                            <td className={`px-3 py-3 text-center font-mono tabular-nums font-semibold ${roasColor(roas)}`}>{fmtP(roas)}</td>
                            <td className="px-2 py-3 text-right">
                              <span className={`text-text-tertiary transition-colors text-body leading-none ${isOpen ? 'text-text-secondary' : 'opacity-0 group-hover:opacity-100'}`}>
                                {isOpen ? '▲' : '▼'}
                              </span>
                            </td>
                          </tr>
                          {isOpen && (
                            <tr className="border-b border-border">
                              <td colSpan={12} className="p-0">
                                <div className="px-5 py-4 space-y-4 bg-surface-raised">
                                  {row.variants && row.variants.length > 1 && (
                                    <VariantBreakdown variants={row.variants} />
                                  )}
                                  {caRow ? (
                                    <ArticlePreview caRow={caRow} headline={row.headline} />
                                  ) : (
                                    <p className="text-body text-text-tertiary italic">Article Not Available</p>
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
            <div ref={botScrollRef} className="overflow-x-auto overflow-y-hidden bg-surface-raised border-t border-border" style={{ height: '10px' }}>
              <div style={{ width: '1100px', height: '1px' }} />
            </div>
          </>
        </Card>
      )}

    </div>
  );
}
