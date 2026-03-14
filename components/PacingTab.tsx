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

function deltaColor(pct: number, invertColors = false): string {
  if (invertColors) {
    if (pct <= -5) return 'text-emerald-400';
    if (pct >= 5)  return 'text-red-400';
    return 'text-amber-400';
  }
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

// Parse M/D/YY dates from the sheet
function parseSheetDate(d: string): Date | null {
  const m = d.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/);
  if (!m) return null;
  return new Date(2000 + parseInt(m[3]), parseInt(m[1]) - 1, parseInt(m[2]));
}

function filterByDateRange(rows: SheetRow[], range: string, start: string, end: string): SheetRow[] {
  const today = new Date(); today.setHours(23, 59, 59, 999);
  let cutoff: Date;
  if (range === 'last_7d') { cutoff = new Date(today); cutoff.setDate(today.getDate() - 7); }
  else if (range === 'last_14d') { cutoff = new Date(today); cutoff.setDate(today.getDate() - 14); }
  else if (range === 'custom' && start && end) {
    const s = new Date(start); const e = new Date(end); e.setHours(23, 59, 59, 999);
    return rows.filter(r => { const d = parseSheetDate(r.date); return d && d >= s && d <= e; });
  } else { cutoff = new Date(today); cutoff.setDate(today.getDate() - 30); }
  return rows.filter(r => { const d = parseSheetDate(r.date); return d && d >= cutoff && d <= today; });
}

interface SummaryCard {
  label: string;
  actual: number;
  target: number;
  pct: number;
  fmt: (n: number) => string;
  invertColors?: boolean;
}

function SummaryCardComponent({ card }: { card: SummaryCard }) {
  const color = deltaColor(card.pct, card.invertColors);
  return (
    <div className="bg-zinc-800 border border-zinc-700 rounded-xl p-4">
      <p className="text-xs text-zinc-500 font-medium uppercase tracking-wide mb-2">{card.label}</p>
      <p className="text-xl font-semibold text-white">{card.fmt(card.actual)}</p>
      <p className="text-xs text-zinc-500 mt-1">Target: {card.fmt(card.target)}</p>
      <p className={`text-sm font-medium mt-1 ${color}`}>{deltaLabel(card.pct)}</p>
    </div>
  );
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
    <div className="grid grid-cols-2 lg:grid-cols-3 gap-4">
      {[0, 1, 2, 3, 4, 5].map(i => (
        <div key={i} className="bg-zinc-800 border border-zinc-700 rounded-xl p-4 animate-pulse">
          <div className="h-3 bg-zinc-700 rounded w-2/3 mb-3"></div>
          <div className="h-6 bg-zinc-700 rounded w-3/4 mb-2"></div>
          <div className="h-3 bg-zinc-700 rounded w-1/2 mb-2"></div>
          <div className="h-4 bg-zinc-700 rounded w-1/3"></div>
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

export default function PacingTab({ dateRange = 'last_30d', customStart = '', customEnd = '' }: PacingTabProps) {
  const [data, setData] = useState<PacingData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    fetch('/api/sheets')
      .then(r => r.json())
      .then(d => { setData(d); setLoading(false); })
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

  // Filter by selected date range, then keep only rows with actuals
  const allFiltered = filterByDateRange(data.daily, dateRange, customStart, customEnd);
  const rows = allFiltered.filter(r => r.actuals.spend > 0 || r.actuals.fundedDollars > 0);

  // Aggregates for summary cards
  const sumActualSpend        = rows.reduce((s, r) => s + r.actuals.spend, 0);
  const sumSnapshotSpend      = rows.reduce((s, r) => s + r.snapshot.spend, 0);
  const sumActualFunded$      = rows.reduce((s, r) => s + r.actuals.fundedDollars, 0);
  const sumSnapshotFunded$    = rows.reduce((s, r) => s + r.snapshot.fundedDollars, 0);
  const sumActualTofu         = rows.reduce((s, r) => s + r.actuals.tofu, 0);
  const sumSnapshotTofu       = rows.reduce((s, r) => s + r.snapshot.tofu, 0);
  const sumActualFundedAccts  = rows.reduce((s, r) => s + r.actuals.funded, 0);
  const sumSnapshotFundedAccts= rows.reduce((s, r) => s + r.snapshot.funded, 0);
  const sumActualTofuDollars  = rows.reduce((s, r) => s + r.actuals.tofuDollars, 0);
  const sumSnapshotTofuDollars= rows.reduce((s, r) => s + r.snapshot.tofuDollars, 0);

  const cpFundedActual   = sumActualFundedAccts   > 0 ? sumActualSpend   / sumActualFundedAccts   : 0;
  const cpFundedSnapshot = sumSnapshotFundedAccts > 0 ? sumSnapshotSpend / sumSnapshotFundedAccts : 0;

  const spendPct        = pctDelta(sumActualSpend,        sumSnapshotSpend);
  const funded$Pct      = pctDelta(sumActualFunded$,      sumSnapshotFunded$);
  const tofuPct         = pctDelta(sumActualTofu,         sumSnapshotTofu);
  const cpFundedRawPct  = pctDelta(cpFundedActual,        cpFundedSnapshot);
  const fundedAcctsPct  = pctDelta(sumActualFundedAccts,  sumSnapshotFundedAccts);
  const tofuDollarsPct  = pctDelta(sumActualTofuDollars,  sumSnapshotTofuDollars);

  const cards: SummaryCard[] = [
    { label: 'Total Spend',       actual: sumActualSpend,        target: sumSnapshotSpend,        pct: spendPct,        fmt: fmt2 },
    { label: 'Funded $',          actual: sumActualFunded$,      target: sumSnapshotFunded$,      pct: funded$Pct,      fmt: fmt2 },
    { label: 'TOFU',              actual: sumActualTofu,         target: sumSnapshotTofu,         pct: tofuPct,         fmt: fmtInt },
    { label: 'Cost per Funded',   actual: cpFundedActual,        target: cpFundedSnapshot,        pct: cpFundedRawPct,  fmt: fmt2,  invertColors: true },
    { label: 'Funded Accounts',   actual: sumActualFundedAccts,  target: sumSnapshotFundedAccts,  pct: fundedAcctsPct,  fmt: fmtInt },
    { label: 'TOFU $',            actual: sumActualTofuDollars,  target: sumSnapshotTofuDollars,  pct: tofuDollarsPct,  fmt: fmt2 },
  ];

  // Channel aggregates (filtered date range)
  const channelData: Record<string, { spend: number; fundedDollars: number; funded: number }> = {};
  for (const r of rows) {
    for (const [ch, m] of Object.entries(r.channels ?? {})) {
      if (!channelData[ch]) channelData[ch] = { spend: 0, fundedDollars: 0, funded: 0 };
      channelData[ch].spend        += m.spend;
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

      {/* Summary cards — 6 cards in 2/3 grid */}
      <div className="grid grid-cols-2 lg:grid-cols-3 gap-4">
        {cards.map(c => <SummaryCardComponent key={c.label} card={c} />)}
      </div>

      {/* Daily breakdown table */}
      <div>
        <h3 className="text-sm font-semibold text-zinc-300 mb-2">Daily Breakdown</h3>
        <div className="overflow-x-auto">
          <div className="bg-zinc-900 border border-zinc-700 rounded-xl min-w-[900px]">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-zinc-700 bg-zinc-800 text-zinc-400 uppercase text-xs">
                  <th className="text-left px-3 py-2.5 font-medium tracking-wide">Date</th>
                  <th className="text-right px-3 py-2.5 font-medium tracking-wide">Spend</th>
                  <th className="text-right px-3 py-2.5 font-medium tracking-wide">Spend Target</th>
                  <th className="text-right px-3 py-2.5 font-medium tracking-wide">Funded $</th>
                  <th className="text-right px-3 py-2.5 font-medium tracking-wide">Funded $ Target</th>
                  <th className="text-right px-3 py-2.5 font-medium tracking-wide">TOFU</th>
                  <th className="text-right px-3 py-2.5 font-medium tracking-wide">TOFU Target</th>
                  <th className="text-right px-3 py-2.5 font-medium tracking-wide">CP Funded</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const cpFunded = r.actuals.funded > 0 ? r.actuals.spend / r.actuals.funded : 0;
                  return (
                    <tr
                      key={r.date}
                      className={`border-b border-zinc-800 last:border-0 hover:bg-zinc-800/40 transition-colors ${i % 2 === 0 ? 'bg-zinc-900' : 'bg-zinc-800/40'}`}
                    >
                      <td className="px-3 py-2 text-zinc-300 font-medium whitespace-nowrap">{r.date}</td>
                      <td className="px-3 py-2 text-right text-zinc-200">{fmt2(r.actuals.spend)}</td>
                      <td className="px-3 py-2 text-right text-zinc-400">{fmt2(r.snapshot.spend)}</td>
                      <td className="px-3 py-2 text-right text-zinc-200">{r.actuals.fundedDollars > 0 ? fmt2(r.actuals.fundedDollars) : '—'}</td>
                      <td className="px-3 py-2 text-right text-zinc-400">{r.snapshot.fundedDollars > 0 ? fmt2(r.snapshot.fundedDollars) : '—'}</td>
                      <td className="px-3 py-2 text-right text-zinc-200">{r.actuals.tofu > 0 ? fmtInt(r.actuals.tofu) : '—'}</td>
                      <td className="px-3 py-2 text-right text-zinc-400">{r.snapshot.tofu > 0 ? fmtInt(r.snapshot.tofu) : '—'}</td>
                      <td className="px-3 py-2 text-right text-zinc-400">{cpFunded > 0 ? fmt2(cpFunded) : '—'}</td>
                    </tr>
                  );
                })}
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={8} className="px-3 py-6 text-center text-zinc-500">No data available for this date range</td>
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
          <div className="overflow-x-auto">
            <div className="bg-zinc-900 border border-zinc-700 rounded-xl min-w-[600px]">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-zinc-700 bg-zinc-800 text-zinc-400 uppercase text-xs">
                    <th className="text-left px-3 py-2.5 font-medium tracking-wide">Channel</th>
                    <th className="text-right px-3 py-2.5 font-medium tracking-wide">Spend</th>
                    <th className="text-right px-3 py-2.5 font-medium tracking-wide">Funded $</th>
                    <th className="text-right px-3 py-2.5 font-medium tracking-wide">Funded Accts</th>
                    <th className="text-right px-3 py-2.5 font-medium tracking-wide">CP Funded</th>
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
