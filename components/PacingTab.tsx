'use client';
import { useEffect, useState } from 'react';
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

interface ChannelEntry {
  name: string; spend: number; fundedDollars: number;
  funded: number; cpFunded: number; roas: number;
}

function getChannelType(name: string): string {
  if (/facebook|google|bing|tiktok|twitter|linkedin|taboola/i.test(name)) return 'paid';
  if (/referral|homepage/i.test(name)) return 'organic';
  if (/email|flow|sms/i.test(name)) return 'email';
  return 'other';
}

function getChannelRec(ch: ChannelEntry) {
  if (ch.funded === 0)
    return { label: 'No Data', color: 'border-zinc-700', badge: 'bg-zinc-800 text-zinc-500', dot: 'bg-zinc-600' };
  if (ch.roas > 200 && ch.cpFunded > 0 && ch.cpFunded < 1500)
    return { label: 'Scale', color: 'border-emerald-800', badge: 'bg-emerald-950 text-emerald-400', dot: 'bg-emerald-400' };
  if (ch.roas < 50 && ch.spend > 500)
    return { label: 'Cut', color: 'border-red-900', badge: 'bg-red-950 text-red-400', dot: 'bg-red-500' };
  return { label: 'Monitor', color: 'border-amber-900/60', badge: 'bg-amber-950 text-amber-400', dot: 'bg-amber-400' };
}

// Module-level cache so tab switches don't re-fetch
let sheetsCache: { daily: SheetRow[]; forecast: SheetRow[] } | null = null;
let sheetsCacheTime = 0;
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

export default function PacingTab({ dateRange = 'last_30d', customStart = '', customEnd = '' }: PacingTabProps) {
  const [data, setData] = useState<PacingData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [channelSort, setChannelSort] = useState<'spend' | 'roas' | 'funded' | 'cpFunded'>('spend');
  const [channelTypeFilter, setChannelTypeFilter] = useState<Set<string>>(new Set());
  const [channelStatusFilter, setChannelStatusFilter] = useState<Set<string>>(new Set());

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
    .map(([name, d]) => ({
      name,
      spend: d.spend,
      fundedDollars: d.fundedDollars,
      funded: d.funded,
      cpFunded: d.funded > 0 ? d.spend / d.funded : 0,
      roas: d.spend > 0 ? (d.fundedDollars / d.spend) * 100 : 0,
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

      {/* Channel breakdown — card grid */}
      {channelList.length > 0 && (
        <div>
          {/* Header */}
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-zinc-300">Channel Breakdown ({rangeLabel})</h3>
          </div>

          {/* Filter + sort chips */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-3">
            {/* Type filter */}
            <div className="flex items-center gap-1">
              <span className="text-xs text-zinc-500 mr-0.5">Type:</span>
              {(['All', 'Paid', 'Organic', 'Email'] as const).map(t => {
                const key = t.toLowerCase();
                const active = t === 'All' ? channelTypeFilter.size === 0 : channelTypeFilter.has(key);
                return (
                  <button key={t} onClick={() => {
                    if (t === 'All') { setChannelTypeFilter(new Set()); return; }
                    setChannelTypeFilter(prev => {
                      const next = new Set(prev);
                      if (next.has(key)) next.delete(key); else next.add(key);
                      return next;
                    });
                  }} className={`text-xs px-2.5 py-1 rounded-lg border transition-colors ${active ? 'bg-cyan-900/60 border-cyan-700 text-cyan-300' : 'bg-zinc-800 border-zinc-700 text-zinc-500 hover:text-zinc-300'}`}>
                    {t}
                  </button>
                );
              })}
            </div>

            {/* Status filter */}
            <div className="flex items-center gap-1">
              <span className="text-xs text-zinc-500 mr-0.5">Status:</span>
              {(['All', 'Scale', 'Monitor', 'Cut'] as const).map(s => {
                const active = s === 'All' ? channelStatusFilter.size === 0 : channelStatusFilter.has(s);
                return (
                  <button key={s} onClick={() => {
                    if (s === 'All') { setChannelStatusFilter(new Set()); return; }
                    setChannelStatusFilter(prev => {
                      const next = new Set(prev);
                      if (next.has(s)) next.delete(s); else next.add(s);
                      return next;
                    });
                  }} className={`text-xs px-2.5 py-1 rounded-lg border transition-colors ${active ? 'bg-cyan-900/60 border-cyan-700 text-cyan-300' : 'bg-zinc-800 border-zinc-700 text-zinc-500 hover:text-zinc-300'}`}>
                    {s}
                  </button>
                );
              })}
            </div>

            {/* Sort */}
            <div className="flex items-center gap-1">
              <span className="text-xs text-zinc-500 mr-0.5">Sort:</span>
              {(['spend', 'roas', 'funded', 'cpFunded'] as const).map(k => (
                <button key={k} onClick={() => setChannelSort(k)}
                  className={`text-xs px-2.5 py-1 rounded-lg border transition-colors ${channelSort === k ? 'bg-cyan-900/60 border-cyan-700 text-cyan-300' : 'bg-zinc-800 border-zinc-700 text-zinc-500 hover:text-zinc-300'}`}>
                  {k === 'spend' ? 'Spend' : k === 'roas' ? 'ROAS' : k === 'funded' ? 'Funded $' : 'CP Funded'}
                </button>
              ))}
            </div>
          </div>

          {/* Cards grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {[...channelList]
              .filter(ch => {
                const typeOk = channelTypeFilter.size === 0 || channelTypeFilter.has(getChannelType(ch.name));
                const statusOk = channelStatusFilter.size === 0 || channelStatusFilter.has(getChannelRec(ch).label);
                return typeOk && statusOk;
              })
              .sort((a, b) => {
                if (channelSort === 'roas') return b.roas - a.roas;
                if (channelSort === 'funded') return b.fundedDollars - a.fundedDollars;
                if (channelSort === 'cpFunded') return (a.cpFunded || Infinity) - (b.cpFunded || Infinity);
                return b.spend - a.spend;
              })
              .map(ch => {
                const spendPctOfTotal = actualSpend > 0 ? (ch.spend / actualSpend) * 100 : 0;
                const isPro = /prospecting/i.test(ch.name);
                const isRtg = /retargeting/i.test(ch.name);
                const rec = getChannelRec(ch);

                return (
                  <div key={ch.name} className={`bg-zinc-900 border ${rec.color} rounded-xl p-4`}>
                    {/* Card header */}
                    <div className="flex items-start justify-between mb-3">
                      <div>
                        <p className="text-sm font-semibold text-white leading-tight">{ch.name}</p>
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

                    {/* 2×2 metric grid */}
                    <div className="grid grid-cols-2 gap-2">
                      {/* Spend */}
                      <div>
                        <p className="text-[10px] text-zinc-500 uppercase tracking-wide mb-0.5">Spend</p>
                        <p className="text-sm font-semibold text-cyan-300">{fmt2(ch.spend)}</p>
                        <div className="mt-1 h-1 w-full bg-zinc-800 rounded-full overflow-hidden">
                          <div className="h-full bg-cyan-600/50 rounded-full" style={{ width: `${Math.min(spendPctOfTotal, 100)}%` }} />
                        </div>
                        <p className="text-[10px] text-zinc-600 mt-0.5">{spendPctOfTotal.toFixed(0)}% of total</p>
                      </div>

                      {/* Funded ROAS */}
                      <div>
                        <p className="text-[10px] text-zinc-500 uppercase tracking-wide mb-0.5">Funded ROAS</p>
                        <p className={`text-sm font-semibold ${ch.roas > 200 ? 'text-emerald-400' : ch.roas < 50 ? 'text-red-400' : 'text-amber-400'}`}>
                          {ch.roas > 0 ? fmtPct(ch.roas) : '—'}
                        </p>
                      </div>

                      {/* Funded $ */}
                      <div>
                        <p className="text-[10px] text-zinc-500 uppercase tracking-wide mb-0.5">Funded $</p>
                        <p className="text-sm font-semibold text-cyan-300">{ch.fundedDollars > 0 ? fmt2(ch.fundedDollars) : '—'}</p>
                        {ch.funded > 0 && <p className="text-[10px] text-zinc-600 mt-0.5">{fmtInt(ch.funded)} investors</p>}
                      </div>

                      {/* Cost per Funded */}
                      <div>
                        <p className="text-[10px] text-zinc-500 uppercase tracking-wide mb-0.5">Cost per Funded</p>
                        <p className="text-sm font-semibold text-zinc-300">{ch.cpFunded > 0 ? fmt2(ch.cpFunded) : '—'}</p>
                      </div>
                    </div>
                  </div>
                );
              })}
          </div>
        </div>
      )}
    </div>
  );
}
