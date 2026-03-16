'use client';
import { useEffect, useRef, useState } from 'react';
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
  if (range === 'mtd') {
    const firstOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);
    return rows.filter(r => { const d = parseD(r.date); return d && d >= firstOfMonth && d <= today; });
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
  name: string;
  spend: number;
  fundedDollars: number;
  funded: number;
  cpFunded: number;
  roas: number;
  pixelFundedDollars: number;
  pixelRoas: number;
}

function getChannelType(name: string): 'paid' | 'comms' | 'referral' | 'partnerships' | 'other' {
  if (/facebook|meta|google|bing|tiktok|twitter|linkedin|taboola/i.test(name)) return 'paid';
  if (/email|flow|sms/i.test(name)) return 'comms';
  if (/referral|homepage/i.test(name)) return 'referral';
  if (/partnership/i.test(name)) return 'partnerships';
  return 'other';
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

type TypeFilter   = '' | 'paid' | 'comms' | 'referral' | 'partnerships';
type StatusFilter = '' | 'Scale' | 'Monitor' | 'Cut';

const TYPE_CHIPS:   { label: string; value: TypeFilter }[]   = [
  { label: 'All',          value: '' },
  { label: 'Paid',         value: 'paid' },
  { label: 'Comms',        value: 'comms' },
  { label: 'Referral',     value: 'referral' },
  { label: 'Partnerships', value: 'partnerships' },
];
const STATUS_CHIPS: { label: string; value: StatusFilter }[] = [
  { label: 'Scale',   value: 'Scale' },
  { label: 'Monitor', value: 'Monitor' },
  { label: 'Cut',     value: 'Cut' },
];

export default function PacingTab({ dateRange = 'last_30d', customStart = '', customEnd = '' }: PacingTabProps) {
  const [data, setData] = useState<PacingData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [typeFilter,   setTypeFilter]   = useState<TypeFilter>('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('');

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
    if (statusFilter && getChannelRec(ch).label !== statusFilter) return false;
    return true;
  });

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

      {/* 3 Summary cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-zinc-800 border border-zinc-700 rounded-xl p-5">
          <p className="text-xs text-zinc-500 font-medium uppercase tracking-wide mb-3">Total Spend</p>
          <p className="text-2xl font-bold text-white">{fmt2(actualSpend)}</p>
          <p className="text-xs text-zinc-500 mt-1.5">Target: {fmt2(targetSpend)}</p>
          <span className={`inline-block mt-2 text-xs font-semibold px-2 py-0.5 rounded-full ${deltaBg(spendPct)}`}>{deltaLabel(spendPct)}</span>
        </div>
        <div className="bg-zinc-800 border border-zinc-700 rounded-xl p-5">
          <p className="text-xs text-zinc-500 font-medium uppercase tracking-wide mb-3">Funded $</p>
          <p className="text-2xl font-bold text-white">{fmt2(actualFunded)}</p>
          <p className="text-xs text-zinc-500 mt-1.5">Target: {fmt2(targetFunded)}</p>
          <span className={`inline-block mt-2 text-xs font-semibold px-2 py-0.5 rounded-full ${deltaBg(funded$Pct)}`}>{deltaLabel(funded$Pct)}</span>
        </div>
        <div className="bg-zinc-800 border border-zinc-700 rounded-xl p-5">
          <p className="text-xs text-zinc-500 font-medium uppercase tracking-wide mb-3">Funded ROAS</p>
          <p className="text-2xl font-bold text-white">{fmtPct(actualRoas)}</p>
          <p className="text-xs text-zinc-500 mt-1.5">Target: {fmtPct(targetRoas)}</p>
          <span className={`inline-block mt-2 text-xs font-semibold px-2 py-0.5 rounded-full ${deltaBg(roasPct)}`}>{deltaLabel(roasPct)}</span>
        </div>
      </div>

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
                const spendPctOfTotal = actualSpend > 0 ? (ch.spend / actualSpend) * 100 : 0;
                const isPro = /prospecting/i.test(ch.name);
                const isRtg = /retargeting/i.test(ch.name);
                const rec = getChannelRec(ch);
                const type = getChannelType(ch.name);
                const isSimple = type === 'comms' || type === 'referral';

                return (
                  <div key={ch.name} className={`bg-zinc-900 border ${rec.color} rounded-xl p-3`}>
                    {/* Card header */}
                    <div className="flex items-start justify-between mb-2">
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

                    {isSimple ? (
                      /* Comms / Referral — simplified: Funded $ + Investors only */
                      <div className="grid grid-cols-2 gap-1.5">
                        <div>
                          <p className="text-[10px] text-zinc-500 uppercase tracking-wide mb-0.5">Funded $</p>
                          <p className="text-xs font-semibold text-cyan-300">{ch.fundedDollars > 0 ? fmt2(ch.fundedDollars) : '—'}</p>
                        </div>
                        <div>
                          <p className="text-[10px] text-zinc-500 uppercase tracking-wide mb-0.5">Funded Investors</p>
                          <p className="text-xs font-semibold text-zinc-300">{ch.funded > 0 ? fmtInt(ch.funded) : '—'}</p>
                        </div>
                      </div>
                    ) : (
                      /* Paid / Other — full metrics */
                      <>
                        <div className="grid grid-cols-2 gap-1.5">
                          {/* Spend */}
                          <div>
                            <p className="text-[10px] text-zinc-500 uppercase tracking-wide mb-0.5">Spend</p>
                            <p className="text-xs font-semibold text-cyan-300">{fmt2(ch.spend)}</p>
                            <div className="mt-1 h-1 w-full bg-zinc-800 rounded-full overflow-hidden">
                              <div className="h-full bg-cyan-600/50 rounded-full" style={{ width: `${Math.min(spendPctOfTotal, 100)}%` }} />
                            </div>
                            <p className="text-[10px] text-zinc-600 mt-0.5">{spendPctOfTotal.toFixed(0)}% of total</p>
                          </div>

                          {/* Funded ROAS */}
                          <div>
                            <p className="text-[10px] text-zinc-500 uppercase tracking-wide mb-0.5">Funded ROAS</p>
                            <p className={`text-xs font-semibold ${ch.roas > 200 ? 'text-emerald-400' : ch.roas < 50 ? 'text-red-400' : 'text-amber-400'}`}>
                              {ch.roas > 0 ? fmtPct(ch.roas) : '—'}
                            </p>
                          </div>

                          {/* Funded $ */}
                          <div>
                            <p className="text-[10px] text-zinc-500 uppercase tracking-wide mb-0.5">Funded $</p>
                            <p className="text-xs font-semibold text-cyan-300">{ch.fundedDollars > 0 ? fmt2(ch.fundedDollars) : '—'}</p>
                            {ch.funded > 0 && <p className="text-[10px] text-zinc-600 mt-0.5">{fmtInt(ch.funded)} inv</p>}
                          </div>

                          {/* Cost per Funded */}
                          <div>
                            <p className="text-[10px] text-zinc-500 uppercase tracking-wide mb-0.5">Cost per Funded</p>
                            <p className="text-xs font-semibold text-zinc-300">{ch.cpFunded > 0 ? fmt2(ch.cpFunded) : '—'}</p>
                          </div>
                        </div>

                        {/* Pixel metrics — show for any channel with non-zero Funded $ (Pixel) data */}
                        {ch.pixelFundedDollars > 0 && (
                          <div className="mt-1.5 pt-1.5 border-t border-zinc-800 grid grid-cols-2 gap-1.5">
                            <div>
                              <p className="text-[10px] text-zinc-500 uppercase tracking-wide mb-0.5">Funded $ (Pixel)</p>
                              <p className="text-xs font-semibold text-cyan-300">{fmt2(ch.pixelFundedDollars)}</p>
                            </div>
                            <div>
                              <p className="text-[10px] text-zinc-500 uppercase tracking-wide mb-0.5">ROAS (Pixel)</p>
                              <p className={`text-xs font-semibold ${ch.pixelRoas > 200 ? 'text-emerald-400' : ch.pixelRoas < 50 ? 'text-red-400' : 'text-amber-400'}`}>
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
