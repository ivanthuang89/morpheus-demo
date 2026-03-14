'use client';
import { useEffect, useState, useRef } from 'react';
import { SheetRow } from '@/lib/sheets';

interface PacingData {
  daily: SheetRow[];
  forecast: SheetRow[];
}

interface PacingTabProps {
  dateRange?: string;
  customStart?: string;
  customEnd?: string;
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

function deltaColor(pct: number): string {
  if (pct >= 5) return 'text-emerald-400';
  if (pct <= -5) return 'text-red-400';
  return 'text-amber-400';
}

function deltaBg(pct: number): string {
  if (pct >= 5) return 'bg-emerald-950 border border-emerald-700 text-emerald-400';
  if (pct <= -5) return 'bg-red-950 border border-red-800 text-red-400';
  return 'bg-amber-950 border border-amber-700 text-amber-400';
}

function deltaLabel(pct: number): string {
  return (pct >= 0 ? '+' : '') + pct.toFixed(1) + '%';
}

function pctDelta(actual: number, target: number): number {
  if (target === 0) return 0;
  return ((actual - target) / target) * 100;
}

// CHANGE 3: Fix date range filtering — inclusive end date
function filterByDateRange(rows: SheetRow[], range: string, start: string, end: string): SheetRow[] {
  const today = new Date(); today.setHours(23, 59, 59, 999);
  const parseD = (s: string) => {
    const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/);
    return m ? new Date(2000 + parseInt(m[3]), parseInt(m[1]) - 1, parseInt(m[2])) : null;
  };
  if (range === 'custom' && start && end) {
    const s = new Date(start + 'T00:00:00');
    const e = new Date(end + 'T23:59:59');
    return rows.filter(r => { const d = parseD(r.date); return d && d >= s && d <= e; });
  }
  const days = range === 'last_7d' ? 7 : range === 'last_14d' ? 14 : 30;
  const cutoff = new Date(today); cutoff.setDate(today.getDate() - days);
  return rows.filter(r => { const d = parseD(r.date); return d && d >= cutoff && d <= today; });
}

function OnTrackBadge({ pct }: { pct: number }) {
  if (pct >= 5) {
    return (
      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-950 border border-emerald-700 text-emerald-400 text-xs font-semibold">
        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>
        On Track
      </span>
    );
  }
  if (pct >= -5) {
    return (
      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-950 border border-amber-700 text-amber-400 text-xs font-semibold">
        <span className="w-1.5 h-1.5 rounded-full bg-amber-400"></span>
        At Risk
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-red-950 border border-red-800 text-red-400 text-xs font-semibold">
      <span className="w-1.5 h-1.5 rounded-full bg-red-400"></span>
      Behind
    </span>
  );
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

function SkeletonTable() {
  return (
    <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden animate-pulse">
      <div className="h-10 bg-zinc-800 border-b border-zinc-700"></div>
      {[0, 1, 2, 3, 4, 5].map(i => (
        <div key={i} className="h-9 border-b border-zinc-800 bg-zinc-900 flex items-center px-4 gap-4">
          <div className="h-3 bg-zinc-800 rounded w-16"></div>
          <div className="h-3 bg-zinc-800 rounded w-24"></div>
          <div className="h-3 bg-zinc-800 rounded w-20"></div>
        </div>
      ))}
    </div>
  );
}

// CHANGE 6: Scroll sync helper
function useSyncScroll(topRef: React.RefObject<HTMLDivElement | null>, tableRef: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const top = topRef.current;
    const table = tableRef.current;
    if (!top || !table) return;
    let syncing = false;
    const onTop   = () => { if (!syncing) { syncing = true; table.scrollLeft = top.scrollLeft;  syncing = false; } };
    const onTable = () => { if (!syncing) { syncing = true; top.scrollLeft   = table.scrollLeft; syncing = false; } };
    top.addEventListener('scroll', onTop);
    table.addEventListener('scroll', onTable);
    return () => { top.removeEventListener('scroll', onTop); table.removeEventListener('scroll', onTable); };
  });
}

// Module-level cache so tab switches don't re-fetch
let sheetsCache: { daily: SheetRow[]; forecast: SheetRow[] } | null = null;
let sheetsCacheTime = 0;
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

export default function PacingTab({ dateRange = 'last_30d', customStart = '', customEnd = '' }: PacingTabProps) {
  const [data, setData] = useState<PacingData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // CHANGE 6: Refs for scroll sync
  const topScrollRef1 = useRef<HTMLDivElement>(null);
  const tableScrollRef1 = useRef<HTMLDivElement>(null);
  const topScrollRef2 = useRef<HTMLDivElement>(null);
  const tableScrollRef2 = useRef<HTMLDivElement>(null);

  useSyncScroll(topScrollRef1, tableScrollRef1);
  useSyncScroll(topScrollRef2, tableScrollRef2);

  useEffect(() => {
    // Use cached data if fresh
    if (sheetsCache && Date.now() - sheetsCacheTime < CACHE_TTL) {
      setData(sheetsCache);
      setLoading(false);
      return;
    }

    fetch('/api/sheets')
      .then(r => r.json())
      .then(d => {
        sheetsCache = d;
        sheetsCacheTime = Date.now();
        setData(d);
        setLoading(false);
      })
      .catch(() => { setError('Failed to load pacing data'); setLoading(false); });
  }, []);

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-white">Pacing</h2>
        </div>
        <SkeletonCards />
        <SkeletonTable />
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

  // All pacing data comes exclusively from the Forecast (Daily) tab:
  //   r.actuals  = columns B-H (actuals)
  //   r.snapshot = columns Q-W (targets/snapshot)
  //   r.forecast = columns I-O (pre-calculated % deltas, already computed in the sheet)
  // Channel breakdown still uses data.daily since only that tab has parsed channel columns.
  const rows = filterByDateRange(data.forecast ?? [], dateRange, customStart, customEnd)
    .filter(r => r.actuals.spend > 0 || r.snapshot.spend > 0);

  // Summary totals
  let actualSpend = 0, targetSpend = 0;
  let actualFunded = 0, targetFunded = 0;

  for (const r of rows) {
    actualSpend  += r.actuals.spend;
    actualFunded += r.actuals.fundedDollars;
    targetSpend  += r.snapshot.spend;
    targetFunded += r.snapshot.fundedDollars;
  }

  // Funded ROAS = fundedDollars / spend (as percentage)
  const actualRoas = actualSpend > 0 ? (actualFunded / actualSpend) * 100 : 0;
  const targetRoas = targetSpend > 0 ? (targetFunded / targetSpend) * 100 : 0;

  const spendPct   = pctDelta(actualSpend, targetSpend);
  const funded$Pct = pctDelta(actualFunded, targetFunded);
  const roasPct    = pctDelta(actualRoas, targetRoas);

  // Channel aggregates come from data.daily (which has parsed channel columns)
  const filteredDaily = filterByDateRange(data.daily ?? [], dateRange, customStart, customEnd);
  const channelData: Record<string, { spend: number; fundedDollars: number; funded: number }> = {};
  for (const r of filteredDaily) {
    for (const [ch, m] of Object.entries(r.channels ?? {})) {
      if (!channelData[ch]) channelData[ch] = { spend: 0, fundedDollars: 0, funded: 0 };
      channelData[ch].spend         += m.spend;
      channelData[ch].fundedDollars += m.fundedDollars;
      channelData[ch].funded        += m.funded;
    }
  }
  const channelList = Object.entries(channelData)
    .filter(([, d]) => d.spend > 0)
    .sort(([, a], [, b]) => b.spend - a.spend)
    .map(([name, d]) => ({
      name,
      spend: d.spend,
      fundedDollars: d.fundedDollars,
      funded: d.funded,
      cpFunded: d.funded > 0 ? d.spend / d.funded : 0,
    }));

  const rangeLabel = dateRange === 'last_7d' ? 'Last 7 Days'
    : dateRange === 'last_14d' ? 'Last 14 Days'
    : dateRange === 'custom' && customStart && customEnd ? `${customStart} — ${customEnd}`
    : 'Last 30 Days';

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <h2 className="text-lg font-semibold text-white">Pacing</h2>
        <OnTrackBadge pct={funded$Pct} />
        {rows.length > 0 && (
          <span className="text-xs text-zinc-500">{rangeLabel} · {rows.length} days with actuals · Most recent: {rows[0].date}</span>
        )}
      </div>

      {/* CHANGE 4: 3 Summary cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {/* Card 1: Total Spend */}
        <div className="bg-zinc-800 border border-zinc-700 rounded-xl p-5">
          <p className="text-xs text-zinc-500 font-medium uppercase tracking-wide mb-3">Total Spend</p>
          <p className="text-2xl font-bold text-white">{fmt2(actualSpend)}</p>
          <p className="text-xs text-zinc-500 mt-1.5">Target: {fmt2(targetSpend)}</p>
          <span className={`inline-block mt-2 text-xs font-semibold px-2 py-0.5 rounded-full ${deltaBg(spendPct)}`}>
            {deltaLabel(spendPct)}
          </span>
        </div>

        {/* Card 2: Funded $ */}
        <div className="bg-zinc-800 border border-zinc-700 rounded-xl p-5">
          <p className="text-xs text-zinc-500 font-medium uppercase tracking-wide mb-3">Funded $</p>
          <p className="text-2xl font-bold text-white">{fmt2(actualFunded)}</p>
          <p className="text-xs text-zinc-500 mt-1.5">Target: {fmt2(targetFunded)}</p>
          <span className={`inline-block mt-2 text-xs font-semibold px-2 py-0.5 rounded-full ${deltaBg(funded$Pct)}`}>
            {deltaLabel(funded$Pct)}
          </span>
        </div>

        {/* Card 3: Funded ROAS */}
        <div className="bg-zinc-800 border border-zinc-700 rounded-xl p-5">
          <p className="text-xs text-zinc-500 font-medium uppercase tracking-wide mb-3">Funded ROAS</p>
          <p className="text-2xl font-bold text-white">{fmtPct(actualRoas)}</p>
          <p className="text-xs text-zinc-500 mt-1.5">Target: {fmtPct(targetRoas)}</p>
          <span className={`inline-block mt-2 text-xs font-semibold px-2 py-0.5 rounded-full ${deltaBg(roasPct)}`}>
            {deltaLabel(roasPct)}
          </span>
        </div>
      </div>

      {/* Daily breakdown table */}
      <div>
        <h3 className="text-sm font-semibold text-zinc-300 mb-2">Daily Breakdown</h3>

        {/* CHANGE 6: Top scrollbar mirror for table 1 */}
        <div
          ref={topScrollRef1}
          className="overflow-x-auto"
          style={{ height: '12px' }}
        >
          <div style={{ minWidth: '1100px', height: '1px' }} />
        </div>

        <div ref={tableScrollRef1} className="overflow-x-auto">
          <div className="bg-zinc-900 border border-zinc-700 rounded-xl" style={{ minWidth: '1100px' }}>
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-zinc-700 bg-zinc-800 text-zinc-400 uppercase text-xs">
                  <th className="text-left px-3 py-2.5 font-medium tracking-wide whitespace-nowrap">Date</th>
                  <th className="text-right px-3 py-2.5 font-medium tracking-wide whitespace-nowrap">Spend</th>
                  <th className="text-right px-3 py-2.5 font-medium tracking-wide whitespace-nowrap">Spend Target</th>
                  <th className="text-right px-3 py-2.5 font-medium tracking-wide whitespace-nowrap">Spend Δ</th>
                  <th className="text-right px-3 py-2.5 font-medium tracking-wide whitespace-nowrap">Funded $</th>
                  <th className="text-right px-3 py-2.5 font-medium tracking-wide whitespace-nowrap">Funded $ Target</th>
                  <th className="text-right px-3 py-2.5 font-medium tracking-wide whitespace-nowrap">Funded Δ</th>
                  <th className="text-right px-3 py-2.5 font-medium tracking-wide whitespace-nowrap">Funded ROAS</th>
                  <th className="text-right px-3 py-2.5 font-medium tracking-wide whitespace-nowrap">ROAS Target</th>
                  <th className="text-right px-3 py-2.5 font-medium tracking-wide whitespace-nowrap">CP Funded</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  // r.forecast = pre-calculated % deltas from columns I-O
                  const spendDelta   = r.forecast.spend;
                  const fundedDelta  = r.forecast.fundedDollars;
                  const fmtDelta     = (n: number) => n === 0 ? '—' : `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`;
                  const rowActualRoas = r.actuals.spend > 0 ? (r.actuals.fundedDollars / r.actuals.spend) * 100 : 0;
                  const rowTargetRoas = r.snapshot.spend > 0 ? (r.snapshot.fundedDollars / r.snapshot.spend) * 100 : 0;
                  const cpFunded      = r.actuals.funded > 0 ? r.actuals.spend / r.actuals.funded : 0;
                  return (
                    <tr
                      key={r.date}
                      className={`border-b border-zinc-800 last:border-0 hover:bg-zinc-800/40 transition-colors ${i % 2 === 0 ? 'bg-zinc-900' : 'bg-zinc-800/40'}`}
                    >
                      <td className="px-3 py-2 text-zinc-300 font-medium whitespace-nowrap">{r.date}</td>
                      <td className="px-3 py-2 text-right text-zinc-200 whitespace-nowrap">{fmt2(r.actuals.spend)}</td>
                      <td className="px-3 py-2 text-right text-zinc-400 whitespace-nowrap">{r.snapshot.spend > 0 ? fmt2(r.snapshot.spend) : '—'}</td>
                      <td className={`px-3 py-2 text-right whitespace-nowrap text-xs font-medium ${deltaColor(spendDelta)}`}>{fmtDelta(spendDelta)}</td>
                      <td className="px-3 py-2 text-right text-zinc-200 whitespace-nowrap">{r.actuals.fundedDollars > 0 ? fmt2(r.actuals.fundedDollars) : '—'}</td>
                      <td className="px-3 py-2 text-right text-zinc-400 whitespace-nowrap">{r.snapshot.fundedDollars > 0 ? fmt2(r.snapshot.fundedDollars) : '—'}</td>
                      <td className={`px-3 py-2 text-right whitespace-nowrap text-xs font-medium ${deltaColor(fundedDelta)}`}>{fmtDelta(fundedDelta)}</td>
                      <td className="px-3 py-2 text-right text-zinc-200 whitespace-nowrap">{rowActualRoas > 0 ? fmtPct(rowActualRoas) : '—'}</td>
                      <td className="px-3 py-2 text-right text-zinc-400 whitespace-nowrap">{rowTargetRoas > 0 ? fmtPct(rowTargetRoas) : '—'}</td>
                      <td className="px-3 py-2 text-right text-zinc-400 whitespace-nowrap">{cpFunded > 0 ? fmt2(cpFunded) : '—'}</td>
                    </tr>
                  );
                })}
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={10} className="px-3 py-6 text-center text-zinc-500">No data available for this date range</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Channel breakdown */}
      {channelList.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold text-zinc-300 mb-2">Channel Breakdown ({rangeLabel})</h3>

          {/* CHANGE 6: Top scrollbar mirror for table 2 */}
          <div
            ref={topScrollRef2}
            className="overflow-x-auto"
            style={{ height: '12px' }}
          >
            <div style={{ minWidth: '700px', height: '1px' }} />
          </div>

          <div ref={tableScrollRef2} className="overflow-x-auto">
            <div className="bg-zinc-900 border border-zinc-700 rounded-xl" style={{ minWidth: '700px' }}>
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-zinc-700 bg-zinc-800 text-zinc-400 uppercase text-xs">
                    <th className="text-left px-3 py-2.5 font-medium tracking-wide">Channel</th>
                    <th className="text-right px-3 py-2.5 font-medium tracking-wide">Spend</th>
                    <th className="text-right px-3 py-2.5 font-medium tracking-wide">Funded $</th>
                    <th className="text-right px-3 py-2.5 font-medium tracking-wide">Funded Investors</th>
                    <th className="text-right px-3 py-2.5 font-medium tracking-wide">Cost per Funded</th>
                  </tr>
                </thead>
                <tbody>
                  {channelList.map((ch, i) => (
                    <tr
                      key={ch.name}
                      className={`border-b border-zinc-800 last:border-0 hover:bg-zinc-800/40 transition-colors ${i % 2 === 0 ? 'bg-zinc-900' : 'bg-zinc-800/40'}`}
                    >
                      <td className="px-3 py-2 text-zinc-300 font-medium">{ch.name}</td>
                      <td className="px-3 py-2 text-right text-zinc-200">{fmt2(ch.spend)}</td>
                      <td className="px-3 py-2 text-right text-zinc-200">{ch.fundedDollars > 0 ? fmt2(ch.fundedDollars) : '—'}</td>
                      <td className="px-3 py-2 text-right text-zinc-400">{ch.funded > 0 ? fmtInt(ch.funded) : '—'}</td>
                      <td className="px-3 py-2 text-right text-zinc-400">{ch.cpFunded > 0 ? fmt2(ch.cpFunded) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
