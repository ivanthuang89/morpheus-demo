'use client';

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { PartnershipRow } from '@/lib/sheets';

interface PartnershipsTabProps {
  dateRange?: string;
  customStart?: string;
  customEnd?: string;
  accountId?: string;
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
    yr = y > 100 ? y : 2000 + y; // handle both 2-digit (26) and 4-digit (2026) years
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
  const days = dateRange === 'last_7d' ? 7 : dateRange === 'last_14d' ? 14 : 30;
  const cutoff = new Date(today); cutoff.setDate(today.getDate() - days);
  return { start: toISO(cutoff), end: toISO(today) };
}

// Overlap filter: include if placement date range overlaps with [rangeStart, rangeEnd]
function filterByRange(rows: PartnershipRow[], dateRange: string, customStart: string, customEnd: string): PartnershipRow[] {
  const { start: rs, end: re } = resolveRange(dateRange, customStart, customEnd);
  const rangeStart = new Date(rs + 'T00:00:00');
  const rangeEnd   = new Date(re + 'T23:59:59');
  return rows.filter(r => {
    const d    = parseRowDate(r.date);
    const dEnd = r.dateEnd ? parseRowDate(r.dateEnd) : d;
    if (!d) return false;
    const effectiveEnd = dEnd ?? d;
    // Overlap: placement.date <= rangeEnd && placement.dateEnd >= rangeStart
    return d <= rangeEnd && effectiveEnd >= rangeStart;
  });
}

type TrendSortKey = 'publisher' | 'sends' | 'avgRoas';

function truncate(s: string, n = 40) { return s.length > n ? s.slice(0, n) + '…' : s; }

function SkeletonCard() {
  return (
    <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5 animate-pulse">
      <div className="h-3 bg-zinc-700 rounded w-1/2 mb-3" />
      <div className="h-7 bg-zinc-700 rounded w-2/3 mb-2" />
      <div className="h-3 bg-zinc-700 rounded w-1/3" />
    </div>
  );
}

// Per-session cache for AI headline insights
const insightsCache: Record<string, string> = {};

export default function PartnershipsTab({ dateRange = 'last_30d', customStart = '', customEnd = '' }: PartnershipsTabProps) {
  const [allRows, setAllRows]   = useState<PartnershipRow[]>([]);
  const [loading, setLoading]   = useState(true);
  const [error, setError]       = useState('');
  const [sortDir, setSortDir]   = useState<'asc' | 'desc'>('desc');
  const [insights, setInsights] = useState('');
  const [insLoading, setInsLoading] = useState(false);
  const [trendSort, setTrendSort] = useState<{ key: TrendSortKey; dir: 'desc' | 'asc' }>({ key: 'avgRoas', dir: 'desc' });
  const abortRef  = useRef<AbortController | null>(null);
  const hasFetched = useRef(false);

  // Dual scroll sync
  const topScrollRef = useRef<HTMLDivElement>(null);
  const tableWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const top = topScrollRef.current, tbl = tableWrapRef.current;
    if (!top || !tbl) return;
    let syncing = false;
    const onTbl = () => { if (!syncing) { syncing = true; top.scrollLeft = tbl.scrollLeft; syncing = false; } };
    const onTop = () => { if (!syncing) { syncing = true; tbl.scrollLeft = top.scrollLeft; syncing = false; } };
    tbl.addEventListener('scroll', onTbl);
    top.addEventListener('scroll', onTop);
    return () => { tbl.removeEventListener('scroll', onTbl); top.removeEventListener('scroll', onTop); };
  }, [allRows]);

  // Re-fetch when date range changes; show spinner only on initial load
  useEffect(() => {
    if (!hasFetched.current) {
      setLoading(true);
      hasFetched.current = true;
    }
    setError('');
    fetch('/api/partnerships')
      .then(r => r.json())
      .then(d => { setAllRows(d.data ?? []); setLoading(false); })
      .catch(() => { setError('Failed to load partnerships data'); setLoading(false); });
  }, [dateRange, customStart, customEnd]); // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = useMemo(() =>
    filterByRange(allRows, dateRange, customStart, customEnd),
    [allRows, dateRange, customStart, customEnd]
  );

  const sorted = useMemo(() =>
    [...filtered].sort((a, b) => {
      const da = parseRowDate(a.date)?.getTime() ?? 0;
      const db = parseRowDate(b.date)?.getTime() ?? 0;
      return sortDir === 'desc' ? db - da : da - db;
    }),
    [filtered, sortDir]
  );

  const totalSpend  = filtered.reduce((s, r) => s + r.spend, 0);
  const totalFunded = filtered.reduce((s, r) => s + r.fundedDollars, 0);
  const avgRoas     = filtered.length > 0 ? filtered.reduce((s, r) => s + r.roas, 0) / filtered.length : 0;

  // Publisher trends — uses allRows (all-time data)
  const publisherTrends = useMemo(() => {
    const byPub: Record<string, PartnershipRow[]> = {};
    for (const r of allRows) {
      if (!byPub[r.publisher]) byPub[r.publisher] = [];
      byPub[r.publisher].push(r);
    }
    return Object.entries(byPub)
      .filter(([, sends]) => sends.length >= 2)
      .map(([publisher, sends]) => {
        const chrono = [...sends].sort((a, b) => (parseRowDate(a.date)?.getTime() ?? 0) - (parseRowDate(b.date)?.getTime() ?? 0));
        const avgRoasVal = chrono.reduce((s, r) => s + r.roas, 0) / chrono.length;
        const best  = [...sends].sort((a, b) => b.roas - a.roas)[0];
        const worst = [...sends].sort((a, b) => a.roas - b.roas)[0];
        const firstRoas = chrono[0].roas;
        const lastRoas  = chrono[chrono.length - 1].roas;
        const trend = lastRoas > firstRoas + 5 ? '↑' : lastRoas < firstRoas - 5 ? '↓' : '→';
        return { publisher, sends: sends.length, avgRoas: avgRoasVal, best, worst, trend };
      });
  }, [allRows]);

  const sortedTrends = useMemo(() => {
    const dir = trendSort.dir === 'desc' ? -1 : 1;
    return [...publisherTrends].sort((a, b) => {
      if (trendSort.key === 'publisher') return a.publisher.localeCompare(b.publisher) * dir;
      if (trendSort.key === 'sends') return (a.sends - b.sends) * dir;
      return (a.avgRoas - b.avgRoas) * dir;
    });
  }, [publisherTrends, trendSort]);

  const handleTrendSort = (key: TrendSortKey) => {
    setTrendSort(prev => ({
      key,
      dir: prev.key === key && prev.dir === 'desc' ? 'asc' : 'desc',
    }));
  };

  const trendSortArrow = (key: TrendSortKey) => {
    if (trendSort.key !== key) return <span className="text-zinc-700 ml-0.5">↕</span>;
    return <span className="text-cyan-400 ml-0.5">{trendSort.dir === 'desc' ? '↓' : '↑'}</span>;
  };

  const generateInsights = useCallback(async (force = false) => {
    if (allRows.length === 0) return;
    const cacheKey = allRows.map(r => r.headline).join('|').slice(0, 200);
    if (!force && insightsCache[cacheKey]) { setInsights(insightsCache[cacheKey]); return; }

    if (abortRef.current) abortRef.current.abort();
    abortRef.current = new AbortController();
    setInsLoading(true);
    setInsights('');

    const dataStr = allRows.map(r =>
      `Publisher: ${r.publisher} | Headline: "${r.headline}" | ROAS: ${r.roas.toFixed(0)}% | Spend: $${Math.round(r.spend)} | Funded $: $${Math.round(r.fundedDollars)}`
    ).join('\n');

    try {
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: abortRef.current.signal,
        body: JSON.stringify({
          adSets: [],
          thresholds: {},
          systemPromptOverride: 'You are a performance analyst reviewing newsletter partnership results. Analyze the data provided and identify 3 headline patterns that correlate with strong ROAS (above 100%) vs weak ROAS (below 50%). Focus on themes, angles, urgency, specificity, and framing. Be specific — reference actual headlines from the data. Format your response as exactly three insights, each with: "Pattern: [pattern name]", "Finding: [what worked or didn\'t]", "Example: [actual headline]". Separate each insight with a blank line. No preamble. No markdown symbols.',
          messages: [{ role: 'user', content: dataStr }],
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
  }, [allRows]);

  // Auto-generate insights once data is loaded
  useEffect(() => {
    if (!loading && allRows.length > 0 && !insights && !insLoading) {
      generateInsights(false);
    }
  }, [loading, allRows.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Parse insights into three cards
  const insightCards = useMemo(() => {
    if (!insights) return [];
    const blocks = insights.split(/\n\s*\n/).filter(b => b.trim().length > 0);
    return blocks.slice(0, 3).map(block => {
      const lines = block.trim().split('\n').map(l => l.trim()).filter(Boolean);
      const pattern = lines.find(l => /^pattern:/i.test(l))?.replace(/^pattern:\s*/i, '') ?? lines[0] ?? '';
      const finding = lines.find(l => /^finding:/i.test(l))?.replace(/^finding:\s*/i, '') ?? lines[1] ?? '';
      const example = lines.find(l => /^example:/i.test(l))?.replace(/^example:\s*/i, '') ?? lines[2] ?? '';
      return { pattern, finding, example };
    }).filter(c => c.pattern);
  }, [insights]);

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

      {/* Publisher Trends — sortable table */}
      {sortedTrends.length > 0 && (
        <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-700">
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <span className="w-2 h-2 bg-amber-400 rounded-full" />
              Publisher Trends
            </h3>
            <p className="text-xs text-zinc-500 mt-0.5">Publishers with 2+ sends — all-time data</p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs" style={{ minWidth: '760px' }}>
              <thead>
                <tr className="bg-zinc-800/50 border-b border-zinc-700 text-zinc-400 font-medium">
                  <th
                    onClick={() => handleTrendSort('publisher')}
                    className="text-left px-4 py-2.5 cursor-pointer hover:text-zinc-200 select-none"
                  >
                    Publisher {trendSortArrow('publisher')}
                  </th>
                  <th
                    onClick={() => handleTrendSort('sends')}
                    className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none"
                  >
                    Sends {trendSortArrow('sends')}
                  </th>
                  <th
                    onClick={() => handleTrendSort('avgRoas')}
                    className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none"
                  >
                    Avg ROAS {trendSortArrow('avgRoas')}
                  </th>
                  <th className="text-center px-3 py-2.5">Trend</th>
                  <th className="text-left px-3 py-2.5">Best Headline</th>
                  <th className="text-left px-3 py-2.5">Worst Headline</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800">
                {sortedTrends.map(p => {
                  const roasCls = p.avgRoas >= 100 ? 'text-emerald-400' : p.avgRoas >= 50 ? 'text-amber-400' : 'text-red-400';
                  const trendCls = p.trend === '↑' ? 'text-emerald-400' : p.trend === '↓' ? 'text-red-400' : 'text-zinc-400';
                  return (
                    <tr key={p.publisher} className="hover:bg-zinc-800/40 transition-colors">
                      <td className="px-4 py-2.5 text-zinc-200 font-medium">{p.publisher}</td>
                      <td className="px-3 py-2.5 text-right font-mono text-zinc-300">{p.sends}</td>
                      <td className={`px-3 py-2.5 text-right font-mono font-semibold ${roasCls}`}>{fmtP(p.avgRoas)}</td>
                      <td className={`px-3 py-2.5 text-center font-bold ${trendCls}`}>{p.trend}</td>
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

      {/* Headline Patterns */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <span className="w-2 h-2 bg-violet-400 rounded-full" />
              Headline Patterns
            </h3>
            <p className="text-xs text-zinc-500 mt-0.5">AI pattern recognition across all sends</p>
          </div>
          <button
            onClick={() => generateInsights(true)}
            disabled={insLoading || allRows.length === 0}
            className="text-xs px-3 py-1.5 bg-zinc-700 hover:bg-zinc-600 disabled:opacity-50 text-zinc-300 rounded-lg transition-colors"
          >
            {insLoading ? 'Generating…' : 'Refresh Insights'}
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
              <div key={i} className="bg-zinc-800/60 border border-zinc-700 rounded-xl p-4 space-y-2">
                <div className="text-xs font-semibold text-violet-300">{card.pattern}</div>
                {card.finding && <p className="text-xs text-zinc-300 leading-relaxed">{card.finding}</p>}
                {card.example && (
                  <p className="text-xs text-zinc-500 italic border-l-2 border-zinc-600 pl-2 leading-relaxed">&quot;{card.example}&quot;</p>
                )}
              </div>
            ))}
            {insLoading && (
              <span className="inline-block w-1 h-3.5 bg-violet-400 animate-pulse rounded-sm" />
            )}
          </div>
        ) : allRows.length === 0 ? (
          <p className="text-zinc-600 text-sm">No partnership data available.</p>
        ) : null}
      </div>

      {/* Send Log */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-zinc-700 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-white">Send Log</h3>
            <p className="text-xs text-zinc-500 mt-0.5">{filtered.length} sends in selected period</p>
          </div>
          <button
            onClick={() => setSortDir(d => d === 'desc' ? 'asc' : 'desc')}
            className="text-xs text-zinc-400 hover:text-zinc-200 transition-colors flex items-center gap-1"
          >
            Date {sortDir === 'desc' ? '↓' : '↑'}
          </button>
        </div>

        {/* Top scroll mirror */}
        <div ref={topScrollRef} className="overflow-x-auto overflow-y-hidden bg-zinc-800/30 border-b border-zinc-700/50" style={{ height: '10px' }}>
          <div style={{ width: '1100px', height: '1px' }} />
        </div>

        <div ref={tableWrapRef} className="overflow-x-auto">
          {filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-zinc-500 gap-2">
              <p className="text-sm font-medium">No sends in this date range</p>
              <p className="text-xs">Try a wider date range</p>
            </div>
          ) : (
            <table className="w-full text-xs" style={{ minWidth: '1100px' }}>
              <thead>
                <tr className="bg-zinc-800/50 border-b border-zinc-700 text-zinc-400 font-medium">
                  <th className="text-left px-4 py-2.5 w-24">Date</th>
                  <th className="text-left px-3 py-2.5 w-36">Publisher</th>
                  <th className="text-left px-3 py-2.5 w-36">Placement</th>
                  <th className="text-left px-3 py-2.5">Headline</th>
                  <th className="text-right px-3 py-2.5 w-24">Spend</th>
                  <th className="text-right px-3 py-2.5 w-24">Funded $</th>
                  <th className="text-right px-3 py-2.5 w-20">ROAS</th>
                  <th className="text-center px-3 py-2.5 w-16">Preview</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800">
                {sorted.map((row, i) => {
                  const isStrong = row.roas > 100;
                  const isWeak   = row.spend > 500 && row.roas < 50;
                  const borderCls = isStrong ? 'border-l-2 border-l-emerald-600' : isWeak ? 'border-l-2 border-l-red-700' : '';
                  return (
                    <tr key={i} className={`hover:bg-zinc-800/40 transition-colors ${borderCls}`}>
                      <td className="px-4 py-3 text-zinc-400 whitespace-nowrap">{row.date}</td>
                      <td className="px-3 py-3 text-zinc-200 font-medium truncate max-w-[144px]">{row.publisher}</td>
                      <td className="px-3 py-3 text-zinc-400 truncate max-w-[144px]">{row.placement}</td>
                      <td className="px-3 py-3 text-zinc-200 max-w-xs">
                        <div className="truncate" title={row.headline}>{row.headline}</div>
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-zinc-200">{row.spend > 0 ? fmtC(row.spend) : '—'}</td>
                      <td className="px-3 py-3 text-right font-mono text-zinc-200">{row.fundedDollars > 0 ? fmtC(row.fundedDollars) : '—'}</td>
                      <td className={`px-3 py-3 text-right font-mono font-semibold ${isStrong ? 'text-emerald-400' : isWeak ? 'text-red-400' : 'text-zinc-300'}`}>
                        {row.roas > 0 ? fmtP(row.roas) : '—'}
                      </td>
                      <td className="px-3 py-3 text-center">
                        {row.previewUrl ? (
                          <a
                            href={row.previewUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-xs px-2 py-1 bg-zinc-700 hover:bg-zinc-600 text-zinc-300 rounded transition-colors"
                          >
                            View
                          </a>
                        ) : <span className="text-zinc-700">—</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>

    </div>
  );
}
