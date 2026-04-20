'use client';

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { PartnershipRow } from '@/lib/sheets';
import type { ContentAnalysisRow } from '@/app/api/content-analysis/route';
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

type TrendSortKey = 'publisher' | 'sends' | 'avgRoas';
type LogSortCol   = 'date' | 'spend' | 'funded' | 'roas';

function truncate(s: string, n = 40) { return s.length > n ? s.slice(0, n) + '…' : s; }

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

// Per-session cache keyed by date range + headlines
const insightsCache: Record<string, string> = {};

const DEFAULT_COL_WIDTHS: Record<string, number> = { date: 96, publisher: 144, placement: 144, headline: 192, spend: 96, funded: 96, roas: 80 };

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
        <h4 className="text-sm font-semibold text-white">Partnership Performance</h4>
        <p className="text-xs text-zinc-500">{rangeLabel}</p>
      </div>
      <div style={{ height: '220px' }}><Line data={chartData} options={options} /></div>
    </div>
  );
}

export default function PartnershipsTab({ dateRange = 'last_30d', customStart = '', customEnd = '', accountId = '', onOpenPublisherInDIS }: PartnershipsTabProps) {
  const [allRows, setAllRows]   = useState<PartnershipRow[]>([]);
  const [loading, setLoading]   = useState(true);
  const [error, setError]       = useState('');
  const [insights, setInsights] = useState('');
  const [insLoading, setInsLoading] = useState(false);

  // Publisher Trends sort
  const [trendSort, setTrendSort] = useState<{ key: TrendSortKey; dir: 'desc' | 'asc' }>({ key: 'avgRoas', dir: 'desc' });

  // Send Log state
  const [selectedPublisher, setSelectedPublisher] = useState('all');
  const [logSort, setLogSort] = useState<{ col: LogSortCol; dir: 'desc' | 'asc'; cycle: 1 | 2 } | null>(null);
  const [logSearch, setLogSearch] = useState('');
  // Content Analysis data (from PDF pipeline)
  const [contentRows, setContentRows] = useState<ContentAnalysisRow[]>([]);

  // Digest generator state
  const [digestOpen, setDigestOpen] = useState(false);
  const [digestRange, setDigestRange] = useState<'7d' | '30d' | 'custom'>('7d');
  const [digestStart, setDigestStart] = useState('');
  const [digestEnd, setDigestEnd] = useState('');
  const [digestStatus, setDigestStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [digestHtmlUrl, setDigestHtmlUrl] = useState<string | null>(null);
  const [digestError, setDigestError] = useState('');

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

  // Build lookup map: "date|publisher" → ContentAnalysisRow
  const contentMap = useMemo(() => {
    const map = new Map<string, ContentAnalysisRow>();
    for (const r of contentRows) {
      const key = `${r.date}|${r.publisher}`;
      if (!map.has(key)) map.set(key, r); // first row wins (earliest processed)
    }
    return map;
  }, [contentRows]);

  // Clear stale insights + reset publisher filter + search when date range changes
  useEffect(() => {
    setInsights('');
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
    return base.sort((a, b) => {
      if (logSort.col === 'spend')   return (a.spend - b.spend) * dir;
      if (logSort.col === 'funded')  return (a.fundedDollars - b.fundedDollars) * dir;
      return (a.roas - b.roas) * dir;
    });
  }, [displayRows, logSort]);

  // Apply keyword search across Send Log (including content analysis fields)
  const searchFiltered = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    if (!q) return sorted;
    return sorted.filter(row => {
      const ca = contentMap.get(`${row.date}|${row.publisher}`);
      return (
        row.publisher.toLowerCase().includes(q) ||
        (row.headline ?? '').toLowerCase().includes(q) ||
        (row.placement ?? '').toLowerCase().includes(q) ||
        (ca?.angle ?? '').toLowerCase().includes(q) ||
        (ca?.tone ?? '').toLowerCase().includes(q) ||
        (ca?.placementText ?? '').toLowerCase().includes(q)
      );
    });
  }, [sorted, logSearch, contentMap]);

  const totalSpend  = filtered.reduce((s, r) => s + r.spend, 0);
  const totalFunded = filtered.reduce((s, r) => s + r.fundedDollars, 0);
  const avgRoas     = filtered.length > 0 ? filtered.reduce((s, r) => s + r.roas, 0) / filtered.length : 0;

  // Publisher Trends — filtered to current period
  const publisherTrends = useMemo(() => {
    const byPub: Record<string, PartnershipRow[]> = {};
    for (const r of filtered) {
      if (!byPub[r.publisher]) byPub[r.publisher] = [];
      byPub[r.publisher].push(r);
    }
    return Object.entries(byPub)
      .filter(([, sends]) => sends.length >= 1)
      .map(([publisher, sends]) => {
        const chrono = [...sends].sort((a, b) => (parseRowDate(a.date)?.getTime() ?? 0) - (parseRowDate(b.date)?.getTime() ?? 0));
        const avgRoasVal = chrono.reduce((s, r) => s + r.roas, 0) / chrono.length;
        const best  = [...sends].sort((a, b) => b.roas - a.roas)[0];
        const worst = [...sends].sort((a, b) => a.roas - b.roas)[0];
        const firstRoas = chrono[0].roas;
        const lastRoas  = chrono[chrono.length - 1].roas;
        const trend = chrono.length === 1 ? '→' : lastRoas > firstRoas + 5 ? '↑' : lastRoas < firstRoas - 5 ? '↓' : '→';
        return { publisher, sends: sends.length, avgRoas: avgRoasVal, best, worst, trend };
      });
  }, [filtered]);

  const sortedTrends = useMemo(() => {
    const dir = trendSort.dir === 'desc' ? -1 : 1;
    return [...publisherTrends].sort((a, b) => {
      if (trendSort.key === 'publisher') return a.publisher.localeCompare(b.publisher) * dir;
      if (trendSort.key === 'sends') return (a.sends - b.sends) * dir;
      return (a.avgRoas - b.avgRoas) * dir;
    });
  }, [publisherTrends, trendSort]);

  const handleTrendSort = (key: TrendSortKey) => {
    setTrendSort(prev => ({ key, dir: prev.key === key && prev.dir === 'desc' ? 'asc' : 'desc' }));
  };

  const trendSortArrow = (key: TrendSortKey) => {
    if (trendSort.key !== key) return <span className="text-zinc-700 ml-0.5">↕</span>;
    return <span className="text-cyan-400 ml-0.5">{trendSort.dir === 'desc' ? '↓' : '↑'}</span>;
  };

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

  // Content Intelligence — uses filtered rows + content analysis data when available
  const generateInsights = useCallback(async (force = false) => {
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

  // Auto-generate insights when data is ready and insights are empty
  useEffect(() => {
    if (!loading && filtered.length > 0 && !insights && !insLoading) {
      generateInsights(false);
    }
  }, [loading, filtered.length, insights]); // eslint-disable-line react-hooks/exhaustive-deps

  const insightCards = useMemo(() => {
    if (!insights) return [];
    const blocks = insights.split(/\n\s*\n/).filter(b => b.trim().length > 0);
    return blocks.slice(0, 3).map(block => {
      const lines = block.trim().split('\n').map(l => l.trim()).filter(Boolean);
      const pattern        = lines.find(l => /^pattern:/i.test(l))?.replace(/^pattern:\s*/i, '') ?? lines[0] ?? '';
      const why            = lines.find(l => /^why:/i.test(l))?.replace(/^why:\s*/i, '')
                          ?? lines.find(l => /^what it means:/i.test(l))?.replace(/^what it means:\s*/i, '')
                          ?? lines.find(l => /^finding:/i.test(l))?.replace(/^finding:\s*/i, '')
                          ?? lines[1] ?? '';
      const recommendation = lines.find(l => /^recommendation:/i.test(l))?.replace(/^recommendation:\s*/i, '')
                          ?? lines.find(l => /^example:/i.test(l))?.replace(/^example:\s*/i, '')
                          ?? lines[2] ?? '';
      return { pattern, why, recommendation };
    }).filter(c => c.pattern);
  }, [insights]);

  const handleGenerateDigest = async () => {
    setDigestOpen(false);
    setDigestStatus('loading');
    setDigestError('');
    if (digestHtmlUrl) URL.revokeObjectURL(digestHtmlUrl);
    setDigestHtmlUrl(null);
    try {
      const params = new URLSearchParams({ dateRange: digestRange });
      if (digestRange === 'custom') {
        params.set('startDate', digestStart);
        params.set('endDate', digestEnd);
      }
      const res = await fetch(`/api/digest?${params.toString()}`);
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Failed to generate digest' }));
        setDigestError(err.error ?? 'Failed to generate digest');
        setDigestStatus('error');
        return;
      }
      const html = await res.text();
      const blob = new Blob([html], { type: 'text/html' });
      const url = URL.createObjectURL(blob);
      setDigestHtmlUrl(url);
      setDigestStatus('ready');
    } catch {
      setDigestError('Failed to generate digest. Please try again.');
      setDigestStatus('error');
    }
  };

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
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h2 className="text-lg font-semibold text-white">Partnerships</h2>
          <p className="text-xs text-zinc-500 mt-0.5">Newsletter send performance and trends</p>
        </div>
        <div className="relative">
          <button
            onClick={() => setDigestOpen(o => !o)}
            title="Generate a Partnerships Creative Digest — a printable weekly report with AI-powered performance narratives, angle breakdowns, and creative briefs for each issuer."
            className="flex items-center gap-2 text-xs font-semibold bg-amber-600 hover:bg-amber-500 text-white px-3 py-1.5 rounded-lg transition-colors"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
            </svg>
            Generate Digest
          </button>
          {digestOpen && (
            <div className="absolute right-0 top-9 z-50 bg-zinc-900 border border-zinc-700 rounded-xl p-4 shadow-2xl w-64">
              <p className="text-xs font-semibold text-white mb-3">Creative Intelligence Digest</p>
              <div className="flex gap-1.5 mb-3">
                {(['7d', '30d', 'custom'] as const).map(r => (
                  <button
                    key={r}
                    onClick={() => setDigestRange(r)}
                    className={`flex-1 text-xs px-2 py-2.5 rounded-md transition-colors font-medium text-center whitespace-normal leading-tight min-h-[42px] flex items-center justify-center ${
                      digestRange === r
                        ? 'bg-amber-600 text-white'
                        : 'bg-zinc-800 text-zinc-400 hover:text-zinc-200 border border-zinc-700'
                    }`}
                  >
                    {r === '7d' ? 'Last 7 Days' : r === '30d' ? 'Last 30 Days' : 'Custom Range'}
                  </button>
                ))}
              </div>
              {digestRange === 'custom' && (
                <div className="flex flex-col gap-2 mb-3">
                  <input
                    type="date"
                    value={digestStart}
                    onChange={e => setDigestStart(e.target.value)}
                    className="bg-zinc-800 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-amber-500 [color-scheme:dark] w-full"
                  />
                  <input
                    type="date"
                    value={digestEnd}
                    onChange={e => setDigestEnd(e.target.value)}
                    className="bg-zinc-800 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-amber-500 [color-scheme:dark] w-full"
                  />
                </div>
              )}
              <button
                onClick={handleGenerateDigest}
                disabled={digestRange === 'custom' && (!digestStart || !digestEnd)}
                className="w-full bg-amber-600 hover:bg-amber-500 disabled:bg-zinc-700 disabled:text-zinc-500 text-white text-xs font-semibold py-2 rounded-lg transition-colors"
              >
                Generate Digest
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Digest status banner */}
      {digestStatus !== 'idle' && (
        <div className={`flex items-center justify-between px-4 py-2.5 rounded-xl border text-xs ${
          digestStatus === 'error'
            ? 'bg-red-950/40 border-red-800/50'
            : 'bg-amber-950/40 border-amber-800/50'
        }`}>
          {digestStatus === 'loading' && (
            <div className="flex items-center gap-2">
              <svg className="animate-spin w-3.5 h-3.5 text-amber-400 shrink-0" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
              <span className="text-amber-200">Generating digest… this may take 30–60 seconds.</span>
            </div>
          )}
          {digestStatus === 'ready' && (
            <span className="text-amber-200">Digest ready — opens in a new tab with a print dialog.</span>
          )}
          {digestStatus === 'error' && (
            <span className="text-red-300">{digestError}</span>
          )}
          <div className="flex items-center gap-2 ml-4 shrink-0">
            {digestStatus === 'ready' && digestHtmlUrl && (
              <button
                onClick={() => window.open(digestHtmlUrl, '_blank')}
                className="bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold px-3 py-1.5 rounded-lg transition-colors"
              >
                Open Digest
              </button>
            )}
            {digestStatus !== 'loading' && (
              <button
                onClick={() => { setDigestStatus('idle'); if (digestHtmlUrl) { URL.revokeObjectURL(digestHtmlUrl); setDigestHtmlUrl(null); } }}
                className="text-zinc-500 hover:text-zinc-300 transition-colors"
              >
                Dismiss
              </button>
            )}
          </div>
        </div>
      )}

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

      {/* Summary cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        {[
          { label: 'Total Spend',     value: fmtC(totalSpend) },
          { label: 'Total Funded $',  value: fmtC(totalFunded) },
          { label: 'Average ROAS',    value: fmtP(avgRoas) },
          { label: 'Sends in Period', value: fmtN(filtered.length) },
        ].map(card => (
          <div key={card.label} className="bg-zinc-900 border border-zinc-700 rounded-xl p-5">
            <div className="text-xs text-zinc-500 mb-2">{card.label}</div>
            <div className="text-2xl font-semibold text-white">{card.value}</div>
          </div>
        ))}
      </div>

      {/* Publisher Trends — sortable table, filtered to current period */}
      {sortedTrends.length > 0 && (
        <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-700">
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <span className="w-2 h-2 bg-amber-400 rounded-full" />
              Publisher Trends
            </h3>
            <p className="text-xs text-zinc-500 mt-0.5">All publishers in selected period</p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs" style={{ minWidth: '760px' }}>
              <thead>
                <tr className="bg-zinc-800/50 border-b border-zinc-700 text-zinc-400 font-medium">
                  <th onClick={() => handleTrendSort('publisher')} className="text-left px-4 py-2.5 cursor-pointer hover:text-zinc-200 select-none">
                    Publisher {trendSortArrow('publisher')}
                  </th>
                  <th onClick={() => handleTrendSort('sends')} className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none">
                    Sends {trendSortArrow('sends')}
                  </th>
                  <th onClick={() => handleTrendSort('avgRoas')} className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none">
                    Avg ROAS {trendSortArrow('avgRoas')}
                  </th>
                  <th className="text-left px-3 py-2.5">Best Headline</th>
                  <th className="text-left px-3 py-2.5">Worst Headline</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800">
                {sortedTrends.map(p => {
                  const roasCls  = p.avgRoas >= 100 ? 'text-emerald-400' : p.avgRoas >= 50 ? 'text-amber-400' : 'text-red-400';
                  const canNav = !!onOpenPublisherInDIS;
                  return (
                    <tr
                      key={p.publisher}
                      className={`hover:bg-zinc-800/40 transition-colors group ${canNav ? 'cursor-pointer' : ''}`}
                      onClick={() => canNav && onOpenPublisherInDIS(p.publisher)}
                    >
                      <td className="px-4 py-2.5 text-zinc-200 font-medium">
                        {p.publisher}
                        {canNav && (
                          <span className="text-zinc-600 text-xs ml-1.5 opacity-0 group-hover:opacity-100 transition-opacity">→ View in Newsletter Library</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-zinc-300">{p.sends}</td>
                      <td className={`px-3 py-2.5 text-right font-mono font-semibold ${roasCls}`}>{fmtP(p.avgRoas)}</td>
                      <td className="px-3 py-2.5 text-zinc-300 max-w-[200px]">
                        <span title={p.best.headline} className="truncate block">{truncate(p.best.headline)}</span>
                        <span className="text-zinc-600 text-xs">({fmtP(p.best.roas)})</span>
                      </td>
                      <td className="px-3 py-2.5 text-zinc-500 max-w-[200px]">
                        {p.worst.headline !== p.best.headline ? (
                          <>
                            <span title={p.worst.headline} className="truncate block">{truncate(p.worst.headline)}</span>
                            <span className="text-zinc-600 text-xs">({fmtP(p.worst.roas)})</span>
                          </>
                        ) : <span className="text-zinc-700">—</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Content Intelligence */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <span className="w-2 h-2 bg-violet-400 rounded-full" />
              Content Intelligence
            </h3>
            <p className="text-xs text-zinc-500 mt-0.5">
              {(() => {
                const enriched = filtered.filter(r => contentMap.get(`${r.date}|${r.publisher}`)?.placementText).length;
                if (enriched >= 10) return `AI analysis across ${enriched} sends with full placement data`;
                return enriched > 0
                  ? `Full content analysis coming soon — showing headline patterns for now (${enriched} of ${filtered.length} sends analyzed)`
                  : 'AI pattern recognition across sends in selected period';
              })()}
            </p>
          </div>
          <button
            onClick={() => generateInsights(true)}
            disabled={insLoading || filtered.length === 0}
            className="text-xs px-3 py-1.5 bg-zinc-700 hover:bg-zinc-600 disabled:opacity-50 text-zinc-300 rounded-lg transition-colors"
          >
            {insLoading ? 'Generating…' : 'Refresh Content Intelligence'}
          </button>
        </div>

        {insLoading && insightCards.length === 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {[0,1,2].map(i => (
              <div key={i} className="bg-zinc-800 border border-zinc-700 rounded-xl p-4 animate-pulse space-y-2">
                <div className="h-3 bg-zinc-700 rounded w-1/2" />
                <div className="h-3 bg-zinc-700 rounded w-full" />
                <div className="h-3 bg-zinc-700 rounded w-3/4" />
              </div>
            ))}
          </div>
        ) : insightCards.length > 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {insightCards.map((card, i) => (
              <div key={i} className="bg-zinc-800/60 border border-zinc-700 rounded-xl p-4 space-y-2.5">
                <div className="text-xs font-semibold text-violet-300">{card.pattern}</div>
                {card.why && (
                  <p className="text-xs text-zinc-300 leading-relaxed">{card.why}</p>
                )}
                {card.recommendation && (
                  <div className="flex gap-1.5 pt-0.5">
                    <span className="text-[11px] text-cyan-500 font-medium shrink-0 mt-px">→</span>
                    <p className="text-[11px] text-cyan-400 leading-relaxed">{card.recommendation}</p>
                  </div>
                )}
              </div>
            ))}
            {insLoading && (
              <span className="inline-block w-1 h-3.5 bg-violet-400 animate-pulse rounded-sm" />
            )}
          </div>
        ) : filtered.length === 0 ? (
          <p className="text-zinc-600 text-sm">No partnership data in this date range.</p>
        ) : null}
      </div>

      {/* Send Log */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">
        {/* Header + Publisher filter + search */}
        <div className="px-4 py-3 border-b border-zinc-700 space-y-2.5">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div>
              <h3 className="text-sm font-semibold text-white">Send Log</h3>
              <p className="text-xs text-zinc-500 mt-0.5">
                {logSearch.trim()
                  ? `Showing ${searchFiltered.length} of ${displayRows.length} sends`
                  : `${displayRows.length} sends${selectedPublisher !== 'all' ? ` · ${selectedPublisher}` : ' in selected period'}`}
              </p>
            </div>
            {publishersInPeriod.length > 1 && (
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
          {/* Keyword search */}
          <div className="relative">
            <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-zinc-500 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
            <input
              type="text"
              value={logSearch}
              onChange={e => setLogSearch(e.target.value)}
              placeholder="Search copy, angles, publishers…"
              className="w-full bg-zinc-800 border border-zinc-700 rounded-lg pl-8 pr-8 py-1.5 text-xs text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-cyan-500"
            />
            {logSearch && (
              <button
                onClick={() => setLogSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300 transition-colors text-sm leading-none"
              >×</button>
            )}
          </div>
        </div>

        {/* Top scroll mirror */}
        <div ref={topScrollRef} className="overflow-x-auto overflow-y-hidden bg-zinc-800/30 border-b border-zinc-700/50" style={{ height: '10px' }}>
          <div style={{ width: '760px', height: '1px' }} />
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
            <table className="w-full text-xs" style={{ minWidth: '760px', tableLayout: 'fixed' }}>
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
                  <th style={{ width: colWidths.headline, position: 'relative' }} className="text-left px-3 py-2.5 select-none">Headline
                    <div onMouseDown={e => startResize('headline', e)} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-cyan-500/30 z-10" />
                  </th>
                  <th onClick={() => handleLogSort('spend')} style={{ width: colWidths.spend, position: 'relative' }} className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none">
                    Spend {logSortArrow('spend')}
                    <div onMouseDown={e => { e.stopPropagation(); startResize('spend', e); }} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-cyan-500/30 z-10" />
                  </th>
                  <th onClick={() => handleLogSort('funded')} style={{ width: colWidths.funded, position: 'relative' }} className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none">
                    Funded $ {logSortArrow('funded')}
                    <div onMouseDown={e => { e.stopPropagation(); startResize('funded', e); }} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-cyan-500/30 z-10" />
                  </th>
                  <th onClick={() => handleLogSort('roas')} style={{ width: colWidths.roas, position: 'relative' }} className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none">
                    ROAS {logSortArrow('roas')}
                    <div onMouseDown={e => { e.stopPropagation(); startResize('roas', e); }} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-cyan-500/30 z-10" />
                  </th>
                  <th style={{ width: 32 }} className="px-2 py-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800">
                {searchFiltered.map((row, i) => {
                  if (i === 0) console.log('[PartnershipsTab] Send Log first row:', JSON.stringify({ date: row.date, publisher: row.publisher, spend: row.spend, fundedDollars: row.fundedDollars, roas: row.roas }));
                  const roas = row.spend > 0 ? Math.round((row.fundedDollars / row.spend) * 100) : 0;
                  const isStrong = roas >= 100;
                  return (
                    <tr
                      key={i}
                      className={`hover:bg-zinc-800/40 transition-colors align-top group ${row.previewUrl ? 'cursor-pointer' : ''}`}
                      onClick={() => { if (row.previewUrl) window.open(row.previewUrl, '_blank', 'noopener,noreferrer'); }}
                    >
                      <td className="px-4 py-3 text-zinc-400 whitespace-nowrap overflow-hidden text-ellipsis">{row.date}</td>
                      <td className="px-3 py-3 text-zinc-200 font-medium overflow-hidden">
                        <div className="truncate"><Highlight text={row.publisher} query={logSearch} /></div>
                      </td>
                      <td className="px-3 py-3 text-zinc-400 overflow-hidden">
                        <div className="truncate"><Highlight text={row.placement} query={logSearch} /></div>
                      </td>
                      <td className="px-3 py-3 text-zinc-200 overflow-hidden">
                        <div className="truncate" title={row.headline}><Highlight text={row.headline} query={logSearch} /></div>
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-zinc-200">{fmtC(row.spend)}</td>
                      <td className="px-3 py-3 text-right font-mono text-zinc-200">{fmtC(row.fundedDollars)}</td>
                      <td className={`px-3 py-3 text-right font-mono font-semibold ${isStrong ? 'text-emerald-400' : 'text-red-400'}`}>
                        {fmtP(roas)}
                      </td>
                      <td className="px-2 py-3 text-right">
                        {row.previewUrl && (
                          <svg className="w-3.5 h-3.5 text-zinc-500 opacity-0 group-hover:opacity-100 transition-opacity ml-auto" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                            <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                            <polyline points="15 3 21 3 21 9" />
                            <line x1="10" y1="14" x2="21" y2="3" />
                          </svg>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Bottom scroll mirror */}
        <div ref={botScrollRef} className="overflow-x-auto overflow-y-hidden bg-zinc-800/30 border-t border-zinc-700/50" style={{ height: '10px' }}>
          <div style={{ width: '760px', height: '1px' }} />
        </div>
      </div>

    </div>
  );
}
