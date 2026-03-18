'use client';

import { useState, useEffect, useMemo } from 'react';
import type { DisRow } from '@/lib/dis';

// ── Formatting helpers ────────────────────────────────────────────────────────

function fmtCurrency(n: number): string {
  if (n === 0) return '—';
  return '$' + Math.round(n).toLocaleString('en-US');
}

function fmtRoas(n: number): string {
  if (n === 0) return '—';
  return Math.round(n).toLocaleString('en-US') + '%';
}

function fmtInt(n: number): string {
  return n.toLocaleString('en-US');
}

function fmtLift(lift: number | null): { text: string; cls: string } {
  if (lift === null) return { text: '—', cls: 'text-zinc-500' };
  const sign = lift >= 0 ? '+' : '';
  const cls = lift >= 5 ? 'text-emerald-400' : lift <= -5 ? 'text-red-400' : 'text-amber-400';
  return { text: `${sign}${Math.round(lift)}%`, cls };
}

// ── Aggregation types ─────────────────────────────────────────────────────────

interface PublisherStat {
  publisher: string;
  totalSends: number;
  sendsWithConversions: number;
  totalSpend: number;
  totalFundedDollars: number;
  totalFunded: number;
  avgRoas: number;       // totalFundedDollars / totalSpend * 100
  cpa: number;           // totalSpend / totalFunded (where funded > 0)
  bestClient: string;
  finalMonthLift: number | null;
}

interface ClientStat {
  client: string;
  sends: number;
  totalSpend: number;
  totalFundedDollars: number;
  totalFunded: number;
  avgRoas: number;
  cpa: number;
}

const DOW_ORDER = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

// ── Publisher stat aggregation ────────────────────────────────────────────────

function aggregatePublisher(rows: DisRow[]): Omit<PublisherStat, 'publisher' | 'bestClient' | 'finalMonthLift'> {
  const totalSpend = rows.reduce((s, r) => s + r.spend, 0);
  const totalFundedDollars = rows.reduce((s, r) => s + r.fundedDollars, 0);
  const totalFunded = rows.reduce((s, r) => s + r.funded, 0);
  const sendsWithConversions = rows.filter(r => r.funded > 0).length;
  const avgRoas = totalSpend > 0 ? (totalFundedDollars / totalSpend) * 100 : 0;
  const cpa = totalFunded > 0 ? totalSpend / totalFunded : 0;
  return { totalSends: rows.length, sendsWithConversions, totalSpend, totalFundedDollars, totalFunded, avgRoas, cpa };
}

function computeFinalMonthLift(rows: DisRow[]): number | null {
  const fm = rows.filter(r => r.finalMonth && r.spend > 0);
  const reg = rows.filter(r => !r.finalMonth && r.spend > 0);
  if (fm.length === 0 || reg.length === 0) return null;
  const fmSpend = fm.reduce((s, r) => s + r.spend, 0);
  const fmFunded = fm.reduce((s, r) => s + r.fundedDollars, 0);
  const regSpend = reg.reduce((s, r) => s + r.spend, 0);
  const regFunded = reg.reduce((s, r) => s + r.fundedDollars, 0);
  const fmRoas = fmSpend > 0 ? (fmFunded / fmSpend) * 100 : 0;
  const regRoas = regSpend > 0 ? (regFunded / regSpend) * 100 : 0;
  if (regRoas === 0) return null;
  return ((fmRoas - regRoas) / regRoas) * 100;
}

// ── Sort helper ───────────────────────────────────────────────────────────────

type SortKey = 'publisher' | 'totalSends' | 'avgRoas' | 'cpa' | 'totalFundedDollars' | 'totalFunded' | 'bestClient' | 'finalMonthLift';

function sortStats(stats: PublisherStat[], key: SortKey, dir: 'asc' | 'desc'): PublisherStat[] {
  return [...stats].sort((a, b) => {
    let av: string | number, bv: string | number;
    if (key === 'publisher' || key === 'bestClient') {
      av = a[key]; bv = b[key];
    } else if (key === 'finalMonthLift') {
      av = a.finalMonthLift ?? -Infinity; bv = b.finalMonthLift ?? -Infinity;
    } else {
      av = a[key] as number; bv = b[key] as number;
    }
    const cmp = typeof av === 'string' ? av.localeCompare(bv as string) : (av as number) - (bv as number);
    return dir === 'asc' ? cmp : -cmp;
  });
}

// ── Day-of-week mini bar chart ────────────────────────────────────────────────

function DowBars({ rows }: { rows: DisRow[] }) {
  const dowData = useMemo(() => {
    return DOW_ORDER.map(day => {
      const dayRows = rows.filter(r => r.dayOfWeek === day && r.spend > 0);
      if (dayRows.length === 0) return { day, roas: 0, sends: 0 };
      const spend = dayRows.reduce((s, r) => s + r.spend, 0);
      const funded = dayRows.reduce((s, r) => s + r.fundedDollars, 0);
      return { day, roas: spend > 0 ? (funded / spend) * 100 : 0, sends: dayRows.length };
    });
  }, [rows]);

  const maxRoas = Math.max(...dowData.map(d => d.roas), 1);

  return (
    <div className="flex items-end gap-1.5 h-20">
      {dowData.map(d => {
        const h = d.roas > 0 ? Math.max(4, (d.roas / maxRoas) * 64) : 0;
        const isTop = d.roas === maxRoas && d.roas > 0;
        return (
          <div key={d.day} className="flex flex-col items-center gap-1 flex-1">
            <div className="relative flex items-end" style={{ height: 64 }}>
              <div
                className={`w-full rounded-sm transition-all ${isTop ? 'bg-cyan-500' : 'bg-zinc-600'}`}
                style={{ height: h }}
                title={`${d.day}: ${fmtRoas(d.roas)} (${d.sends} sends)`}
              />
            </div>
            <span className="text-[9px] text-zinc-500 leading-none">{d.day.slice(0, 2)}</span>
            {d.roas > 0 && <span className="text-[9px] text-zinc-400 leading-none">{Math.round(d.roas)}%</span>}
          </div>
        );
      })}
    </div>
  );
}

// ── Sort header cell ──────────────────────────────────────────────────────────

function Th({ label, col, sortKey, sortDir, onSort }: {
  label: string; col: SortKey; sortKey: SortKey; sortDir: 'asc' | 'desc';
  onSort: (k: SortKey) => void;
}) {
  const active = sortKey === col;
  return (
    <th
      onClick={() => onSort(col)}
      className="px-3 py-2.5 text-left text-xs font-medium text-zinc-400 hover:text-zinc-200 cursor-pointer select-none whitespace-nowrap"
    >
      <span className="flex items-center gap-1">
        {label}
        <span className={`text-[10px] ${active ? 'text-cyan-400' : 'text-zinc-600'}`}>
          {active ? (sortDir === 'desc' ? '↓' : '↑') : '↕'}
        </span>
      </span>
    </th>
  );
}

// ── Publisher detail panel ────────────────────────────────────────────────────

function PublisherDetail({ rows, publisher, onClose }: {
  rows: DisRow[]; publisher: string; onClose: () => void;
}) {
  const agg = useMemo(() => aggregatePublisher(rows), [rows]);
  const fmLift = useMemo(() => computeFinalMonthLift(rows), [rows]);

  const clientStats = useMemo((): ClientStat[] => {
    const map = new Map<string, { spend: number; fundedDollars: number; funded: number; sends: number }>();
    for (const r of rows) {
      if (!r.client) continue;
      if (!map.has(r.client)) map.set(r.client, { spend: 0, fundedDollars: 0, funded: 0, sends: 0 });
      const c = map.get(r.client)!;
      c.spend += r.spend; c.fundedDollars += r.fundedDollars; c.funded += r.funded; c.sends += 1;
    }
    return Array.from(map.entries())
      .map(([client, d]) => ({
        client,
        sends: d.sends,
        totalSpend: d.spend,
        totalFundedDollars: d.fundedDollars,
        totalFunded: d.funded,
        avgRoas: d.spend > 0 ? (d.fundedDollars / d.spend) * 100 : 0,
        cpa: d.funded > 0 ? d.spend / d.funded : 0,
      }))
      .sort((a, b) => b.avgRoas - a.avgRoas);
  }, [rows]);

  const fmRows = rows.filter(r => r.finalMonth && r.spend > 0);
  const regRows = rows.filter(r => !r.finalMonth && r.spend > 0);
  const fmSpend = fmRows.reduce((s, r) => s + r.spend, 0);
  const fmFundedDollars = fmRows.reduce((s, r) => s + r.fundedDollars, 0);
  const regSpend = regRows.reduce((s, r) => s + r.spend, 0);
  const regFundedDollars = regRows.reduce((s, r) => s + r.fundedDollars, 0);
  const fmRoas = fmSpend > 0 ? (fmFundedDollars / fmSpend) * 100 : 0;
  const regRoas = regSpend > 0 ? (regFundedDollars / regSpend) * 100 : 0;

  const top5 = useMemo(() =>
    [...rows].filter(r => r.fundedRoas > 0).sort((a, b) => b.fundedRoas - a.fundedRoas).slice(0, 5),
    [rows]
  );

  const liftFmt = fmtLift(fmLift);

  return (
    <div className="space-y-4">
      {/* Detail header */}
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-semibold text-white">{publisher}</h3>
          <p className="text-xs text-zinc-500 mt-0.5">{agg.totalSends} total sends · {agg.sendsWithConversions} with funded investors</p>
        </div>
        <button
          onClick={onClose}
          className="flex items-center gap-1.5 text-xs text-zinc-400 hover:text-white bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 px-3 py-1.5 rounded-lg transition-colors"
        >
          ← All Publishers
        </button>
      </div>

      {/* 4 stat cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          { label: 'Total Sends', value: fmtInt(agg.totalSends) },
          { label: 'Avg Funded ROAS', value: fmtRoas(agg.avgRoas) },
          { label: 'Avg Cost per Funded', value: agg.cpa > 0 ? fmtCurrency(agg.cpa) : '—' },
          { label: 'Total Funded Investors', value: fmtInt(agg.totalFunded) },
        ].map(s => (
          <div key={s.label} className="bg-zinc-800/60 border border-zinc-700 rounded-xl px-4 py-3">
            <p className="text-xs text-zinc-500">{s.label}</p>
            <p className="text-xl font-semibold text-white mt-1">{s.value}</p>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Client breakdown */}
        <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-800">
            <h4 className="text-sm font-semibold text-white">Performance by Client</h4>
          </div>
          <div className="overflow-auto max-h-64">
            <table className="w-full text-xs">
              <thead className="bg-zinc-900 sticky top-0">
                <tr className="border-b border-zinc-800">
                  <th className="px-3 py-2 text-left font-medium text-zinc-400">Client</th>
                  <th className="px-3 py-2 text-right font-medium text-zinc-400">Sends</th>
                  <th className="px-3 py-2 text-right font-medium text-zinc-400">Avg ROAS</th>
                  <th className="px-3 py-2 text-right font-medium text-zinc-400">Avg CPA</th>
                  <th className="px-3 py-2 text-right font-medium text-zinc-400">Funded $</th>
                </tr>
              </thead>
              <tbody>
                {clientStats.map((c, i) => (
                  <tr key={c.client} className={`border-b border-zinc-800/50 ${i === 0 ? 'bg-cyan-950/20' : ''}`}>
                    <td className="px-3 py-2 text-zinc-200">{c.client}</td>
                    <td className="px-3 py-2 text-right text-zinc-400">{c.sends}</td>
                    <td className={`px-3 py-2 text-right font-medium ${c.avgRoas >= 200 ? 'text-emerald-400' : c.avgRoas >= 100 ? 'text-amber-400' : 'text-zinc-400'}`}>
                      {fmtRoas(c.avgRoas)}
                    </td>
                    <td className="px-3 py-2 text-right text-zinc-400">{c.cpa > 0 ? fmtCurrency(c.cpa) : '—'}</td>
                    <td className="px-3 py-2 text-right text-zinc-300">{fmtCurrency(c.totalFundedDollars)}</td>
                  </tr>
                ))}
                {clientStats.length === 0 && (
                  <tr><td colSpan={5} className="px-3 py-4 text-center text-zinc-600">No data</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Day of Week + Final Month */}
        <div className="space-y-4">
          <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-4">
            <h4 className="text-sm font-semibold text-white mb-3">Day of Week Performance</h4>
            <DowBars rows={rows} />
          </div>

          <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-4">
            <h4 className="text-sm font-semibold text-white mb-3">Final Month Analysis</h4>
            {fmRows.length === 0 && regRows.length === 0 ? (
              <p className="text-xs text-zinc-600">No data available</p>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                <div className="bg-zinc-800/60 rounded-lg p-3">
                  <p className="text-xs text-zinc-500 mb-1">Regular Sends</p>
                  <p className="text-lg font-semibold text-white">{fmtRoas(regRoas)}</p>
                  <p className="text-[11px] text-zinc-600 mt-0.5">{regRows.length} sends</p>
                </div>
                <div className="bg-zinc-800/60 rounded-lg p-3">
                  <p className="text-xs text-zinc-500 mb-1">Final Month</p>
                  <p className="text-lg font-semibold text-white">{fmtRoas(fmRoas)}</p>
                  <p className="text-[11px] text-zinc-600 mt-0.5">{fmRows.length} sends</p>
                </div>
                {fmLift !== null && (
                  <div className="col-span-2 text-center">
                    <span className={`text-xs font-medium ${liftFmt.cls}`}>
                      Final Month lift: {liftFmt.text}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Top 5 placements */}
      {top5.length > 0 && (
        <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-800">
            <h4 className="text-sm font-semibold text-white">Top 5 Placements by Funded ROAS</h4>
          </div>
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-zinc-800">
                <th className="px-3 py-2 text-left font-medium text-zinc-400">Date</th>
                <th className="px-3 py-2 text-left font-medium text-zinc-400">Client</th>
                <th className="px-3 py-2 text-left font-medium text-zinc-400">Placement</th>
                <th className="px-3 py-2 text-right font-medium text-zinc-400">Spend</th>
                <th className="px-3 py-2 text-right font-medium text-zinc-400">Funded $</th>
                <th className="px-3 py-2 text-right font-medium text-zinc-400">ROAS</th>
              </tr>
            </thead>
            <tbody>
              {top5.map((r, i) => (
                <tr key={i} className="border-b border-zinc-800/50">
                  <td className="px-3 py-2 text-zinc-400 whitespace-nowrap">{r.date}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.client}</td>
                  <td className="px-3 py-2 text-zinc-400 max-w-[180px]">
                    <span title={r.placement} className="truncate block">{r.placement}</span>
                  </td>
                  <td className="px-3 py-2 text-right text-zinc-400">{fmtCurrency(r.spend)}</td>
                  <td className="px-3 py-2 text-right text-zinc-300">{fmtCurrency(r.fundedDollars)}</td>
                  <td className="px-3 py-2 text-right font-medium text-emerald-400">{fmtRoas(r.fundedRoas)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ── Main DISTab component ─────────────────────────────────────────────────────

export default function DISTab() {
  const [data, setData] = useState<{ rows: DisRow[]; publishers: string[]; clients: string[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [publisherSearch, setPublisherSearch] = useState('');
  const [selectedClient, setSelectedClient] = useState('');
  const [selectedPublisher, setSelectedPublisher] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>('avgRoas');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  useEffect(() => {
    fetch('/api/dis')
      .then(r => r.json())
      .then(d => { setData(d); setLoading(false); })
      .catch(e => { setError(e.message ?? 'Failed to load'); setLoading(false); });
  }, []);

  // ── Client-filtered rows ───────────────────────────────────────────────────
  const clientFilteredRows = useMemo(() => {
    if (!data) return [];
    return selectedClient ? data.rows.filter(r => r.client === selectedClient) : data.rows;
  }, [data, selectedClient]);

  // ── Summary stats ──────────────────────────────────────────────────────────
  const summary = useMemo(() => {
    const rows = clientFilteredRows;
    const totalSends = rows.length;
    const withConversions = rows.filter(r => r.funded > 0).length;
    const totalSpend = rows.reduce((s, r) => s + r.spend, 0);
    const totalFundedDollars = rows.reduce((s, r) => s + r.fundedDollars, 0);
    const totalFunded = rows.reduce((s, r) => s + r.funded, 0);
    const avgRoas = totalSpend > 0 ? (totalFundedDollars / totalSpend) * 100 : 0;
    const cpa = totalFunded > 0 ? totalSpend / totalFunded : 0;
    return { totalSends, withConversions, avgRoas, cpa, totalFunded, totalFundedDollars };
  }, [clientFilteredRows]);

  // ── Publisher stats ────────────────────────────────────────────────────────
  const publisherStats = useMemo((): PublisherStat[] => {
    const map = new Map<string, DisRow[]>();
    for (const r of clientFilteredRows) {
      if (!r.publisher) continue;
      if (!map.has(r.publisher)) map.set(r.publisher, []);
      map.get(r.publisher)!.push(r);
    }
    return Array.from(map.entries()).map(([publisher, rows]) => {
      const agg = aggregatePublisher(rows);
      // Best client = client with highest avgRoas for this publisher
      const clientMap = new Map<string, { spend: number; funded: number }>();
      for (const r of rows) {
        if (!r.client) continue;
        if (!clientMap.has(r.client)) clientMap.set(r.client, { spend: 0, funded: 0 });
        const c = clientMap.get(r.client)!;
        c.spend += r.spend; c.funded += r.fundedDollars;
      }
      const bestClient = Array.from(clientMap.entries())
        .map(([c, d]) => ({ c, roas: d.spend > 0 ? (d.funded / d.spend) * 100 : 0 }))
        .sort((a, b) => b.roas - a.roas)[0]?.c ?? '—';
      return { publisher, ...agg, bestClient, finalMonthLift: computeFinalMonthLift(rows) };
    });
  }, [clientFilteredRows]);

  // ── Filtered + sorted publisher stats ─────────────────────────────────────
  const displayedStats = useMemo(() => {
    let stats = publisherStats;
    if (publisherSearch.trim()) {
      const q = publisherSearch.toLowerCase();
      stats = stats.filter(p => p.publisher.toLowerCase().includes(q));
    }
    return sortStats(stats, sortKey, sortDir);
  }, [publisherStats, publisherSearch, sortKey, sortDir]);

  // ── Detail rows ────────────────────────────────────────────────────────────
  const detailRows = useMemo(() => {
    if (!selectedPublisher) return [];
    return clientFilteredRows.filter(r => r.publisher === selectedPublisher);
  }, [clientFilteredRows, selectedPublisher]);

  const handleSort = (col: SortKey) => {
    if (col === sortKey) {
      setSortDir(d => d === 'desc' ? 'asc' : 'desc');
    } else {
      setSortKey(col);
      setSortDir('desc');
    }
  };

  // ── Loading / error ────────────────────────────────────────────────────────
  if (loading) {
    return (
      <div className="flex items-center justify-center py-32">
        <div className="flex flex-col items-center gap-3">
          <svg className="animate-spin w-6 h-6 text-cyan-400" fill="none" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
          </svg>
          <p className="text-sm text-zinc-500">Loading publisher data…</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center justify-center py-32">
        <p className="text-sm text-red-400">{error}</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">

      {/* Header */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl px-5 py-4">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <h2 className="text-lg font-semibold text-white flex items-center gap-2">
              <span className="w-2 h-2 bg-amber-400 rounded-full"></span>
              DIS — Dynamic Inventory System
            </h2>
            <p className="text-sm text-zinc-500 mt-0.5">Publisher Intelligence Library</p>
          </div>
          <span className="text-xs text-zinc-600 bg-zinc-800 border border-zinc-700 rounded-lg px-2.5 py-1.5">
            {data?.rows.length.toLocaleString('en-US')} sends · 2021–2024
          </span>
        </div>

        {/* Filters */}
        <div className="flex gap-3 mt-4 flex-wrap">
          <div className="relative flex-1 min-w-[200px]">
            <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-zinc-500 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
            <input
              type="text"
              value={publisherSearch}
              onChange={e => { setPublisherSearch(e.target.value); setSelectedPublisher(null); }}
              placeholder="Search publishers…"
              className="w-full bg-zinc-800 border border-zinc-700 rounded-lg pl-8 pr-3 py-2 text-sm text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-cyan-500"
            />
          </div>
          <select
            value={selectedClient}
            onChange={e => { setSelectedClient(e.target.value); setSelectedPublisher(null); }}
            className="bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-200 focus:outline-none focus:border-cyan-500 cursor-pointer"
          >
            <option value="">All Clients</option>
            {data?.clients.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
          {(publisherSearch || selectedClient) && (
            <button
              onClick={() => { setPublisherSearch(''); setSelectedClient(''); setSelectedPublisher(null); }}
              className="text-xs text-zinc-500 hover:text-zinc-300 bg-zinc-800 border border-zinc-700 px-3 py-2 rounded-lg transition-colors"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {/* Summary stats bar */}
      <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
        {[
          { label: 'Total Sends', value: fmtInt(summary.totalSends) },
          { label: 'Sends w/ Conversions', value: fmtInt(summary.withConversions) },
          { label: 'Avg Funded ROAS', value: fmtRoas(summary.avgRoas) },
          { label: 'Avg Cost per Funded', value: summary.cpa > 0 ? fmtCurrency(summary.cpa) : '—' },
          { label: 'Total Funded Investors', value: fmtInt(summary.totalFunded) },
          { label: 'Total Funded $', value: fmtCurrency(summary.totalFundedDollars) },
        ].map(s => (
          <div key={s.label} className="bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-2.5 text-center">
            <p className="text-[10px] text-zinc-500 leading-tight">{s.label}</p>
            <p className="text-sm font-semibold text-white mt-1">{s.value}</p>
          </div>
        ))}
      </div>

      {/* Publisher detail panel or table */}
      {selectedPublisher ? (
        <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5">
          <PublisherDetail
            rows={detailRows}
            publisher={selectedPublisher}
            onClose={() => setSelectedPublisher(null)}
          />
        </div>
      ) : (
        <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-800 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">
              Publisher Performance
            </h3>
            <span className="text-xs text-zinc-600">{displayedStats.length} publishers</span>
          </div>

          <div className="overflow-auto">
            <table className="w-full">
              <thead className="bg-zinc-900 border-b border-zinc-800">
                <tr>
                  <Th label="Publisher"          col="publisher"        sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                  <Th label="Sends"              col="totalSends"       sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                  <Th label="Avg Funded ROAS"    col="avgRoas"          sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                  <Th label="Avg Cost per Funded" col="cpa"             sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                  <Th label="Total Funded $"     col="totalFundedDollars" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                  <Th label="Funded Investors"   col="totalFunded"      sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                  <Th label="Best Client"        col="bestClient"       sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                  <Th label="FM Lift"            col="finalMonthLift"   sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                </tr>
              </thead>
              <tbody>
                {displayedStats.map(p => {
                  const liftFmt = fmtLift(p.finalMonthLift);
                  return (
                    <tr
                      key={p.publisher}
                      onClick={() => setSelectedPublisher(p.publisher)}
                      className="border-b border-zinc-800/50 hover:bg-zinc-800/40 cursor-pointer transition-colors"
                    >
                      <td className="px-3 py-2.5 text-xs text-zinc-200 font-medium">{p.publisher}</td>
                      <td className="px-3 py-2.5 text-xs text-zinc-400 text-right">{fmtInt(p.totalSends)}</td>
                      <td className={`px-3 py-2.5 text-xs font-medium text-right ${p.avgRoas >= 200 ? 'text-emerald-400' : p.avgRoas >= 100 ? 'text-amber-400' : 'text-zinc-400'}`}>
                        {fmtRoas(p.avgRoas)}
                      </td>
                      <td className="px-3 py-2.5 text-xs text-zinc-400 text-right">{p.cpa > 0 ? fmtCurrency(p.cpa) : '—'}</td>
                      <td className="px-3 py-2.5 text-xs text-zinc-300 text-right">{fmtCurrency(p.totalFundedDollars)}</td>
                      <td className="px-3 py-2.5 text-xs text-zinc-400 text-right">{fmtInt(p.totalFunded)}</td>
                      <td className="px-3 py-2.5 text-xs text-zinc-400 max-w-[140px]">
                        <span className="truncate block">{p.bestClient}</span>
                      </td>
                      <td className={`px-3 py-2.5 text-xs font-medium text-right ${liftFmt.cls}`}>{liftFmt.text}</td>
                    </tr>
                  );
                })}
                {displayedStats.length === 0 && (
                  <tr>
                    <td colSpan={8} className="px-3 py-8 text-center text-xs text-zinc-600">
                      No publishers match your search
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
