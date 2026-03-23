'use client';

import { useState, useCallback, useRef, useMemo } from 'react';
import { SheetRow } from '@/lib/sheets';

type SnapshotMode = 'wow' | 'mom' | 'custom';
type ChSortKey = 'spendA' | 'spendB' | 'spendDelta' | 'fundedA' | 'fundedB' | 'fundedDelta' | 'roasA' | 'roasB' | 'roasDelta';
type ChannelGroup = 'all' | 'facebook' | 'google' | 'youtube' | 'bing' | 'email' | 'other';
type MetricKey = 'fundedDollars' | 'spend' | 'roas' | 'funded' | 'cpFunded';
type FocusSortKey = 'channel' | 'a' | 'b' | 'delta';

interface ChannelMetric {
  name: string;
  spend: number;
  fundedDollars: number;
  funded: number;
  roas: number;
}

export interface PeriodMetrics {
  totalSpend: number;
  totalFundedDollars: number;
  totalFunded: number;
  totalRoas: number;
  cpFunded: number;
  channels: ChannelMetric[];
}

export interface SnapshotSavedState {
  mode: SnapshotMode;
  aStart: string; aEnd: string;
  bStart: string; bEnd: string;
  mA: PeriodMetrics | null;
  mB: PeriodMetrics | null;
}

interface SnapshotTabProps {
  sheetsData: { daily: SheetRow[]; forecast: SheetRow[] } | null;
  stateRef: React.MutableRefObject<SnapshotSavedState | null>;
}

// ── Date helpers ──────────────────────────────────────────────────────────────

function fmtISO(d: Date): string { return d.toISOString().slice(0, 10); }

const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

function fmtRangeLabel(start: string, end: string): string {
  if (!start || !end) return '';
  const s = new Date(start + 'T00:00:00');
  const e = new Date(end   + 'T00:00:00');
  if (s.getMonth() === e.getMonth()) return `${MONTHS[s.getMonth()]} ${s.getDate()}–${e.getDate()}`;
  return `${MONTHS[s.getMonth()]} ${s.getDate()} – ${MONTHS[e.getMonth()]} ${e.getDate()}`;
}

function fmtFullLabel(start: string, end: string): string {
  if (!start || !end) return '';
  const s = new Date(start + 'T00:00:00');
  const e = new Date(end   + 'T00:00:00');
  const fmt = (d: Date) => `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  return `${fmt(s)} – ${fmt(e)}`;
}

/** 2026 campaign weeks start on Jan 13 (Tuesday), incrementing by 7 days each week. */
function getWoWDates() {
  const today    = new Date();
  const anchor   = new Date(2026, 0, 13);
  const daysSince = Math.floor((today.getTime() - anchor.getTime()) / 86400000);
  const weekNum  = daysSince >= 0 ? Math.floor(daysSince / 7) : 0;
  const curStart = new Date(anchor); curStart.setDate(anchor.getDate() + weekNum * 7);
  const prvStart = new Date(curStart); prvStart.setDate(curStart.getDate() - 7);
  const prvEnd   = new Date(curStart); prvEnd.setDate(curStart.getDate() - 1);
  return { aStart: fmtISO(curStart), aEnd: fmtISO(today), bStart: fmtISO(prvStart), bEnd: fmtISO(prvEnd) };
}

function getMoMDates() {
  const today = new Date();
  const prevMonthLastDay = new Date(today.getFullYear(), today.getMonth(), 0);
  return {
    aStart: fmtISO(new Date(today.getFullYear(), today.getMonth(), 1)),
    aEnd:   fmtISO(today),
    bStart: fmtISO(new Date(today.getFullYear(), today.getMonth() - 1, 1)),
    bEnd:   fmtISO(prevMonthLastDay),
  };
}

function datesForMode(mode: SnapshotMode) {
  if (mode === 'wow') return getWoWDates();
  if (mode === 'mom') return getMoMDates();
  return getWoWDates();
}

// ── Channel group helpers ─────────────────────────────────────────────────────

function classifyChannel(name: string): Exclude<ChannelGroup, 'all'> {
  const n = name.toLowerCase();
  if (n.includes('youtube')) return 'youtube';
  if (n.includes('google')) return 'google';
  if (n.includes('facebook')) return 'facebook';
  if (n.includes('bing')) return 'bing';
  if (n.includes('email') || n.includes('flow') || n.includes('sms')) return 'email';
  return 'other';
}

const GROUP_LABELS: { key: ChannelGroup; label: string }[] = [
  { key: 'all',       label: 'All' },
  { key: 'facebook',  label: 'Facebook' },
  { key: 'google',    label: 'Google' },
  { key: 'youtube',   label: 'YouTube' },
  { key: 'bing',      label: 'Bing' },
  { key: 'email',     label: 'Email' },
  { key: 'other',     label: 'Other' },
];

// ── Metric config ─────────────────────────────────────────────────────────────

const METRIC_PILLS: { key: MetricKey; label: string }[] = [
  { key: 'fundedDollars', label: 'Funded $' },
  { key: 'spend',         label: 'Spend' },
  { key: 'roas',          label: 'ROAS' },
  { key: 'funded',        label: 'Funded Investors' },
  { key: 'cpFunded',      label: 'Cost per Funded' },
];

function getChMetricVal(ch: ChannelMetric, metric: MetricKey): number {
  switch (metric) {
    case 'fundedDollars': return ch.fundedDollars;
    case 'spend':         return ch.spend;
    case 'roas':          return ch.roas;
    case 'funded':        return ch.funded;
    case 'cpFunded':      return ch.funded > 0 ? ch.spend / ch.funded : 0;
  }
}

function fmtMetricVal(val: number, metric: MetricKey): string {
  if (val === 0) return '—';
  switch (metric) {
    case 'fundedDollars': return fmtC(val);
    case 'spend':         return fmtC(val);
    case 'roas':          return fmtP(val);
    case 'funded':        return fmtN(val);
    case 'cpFunded':      return fmtC(val);
  }
}

// ── Data helpers ──────────────────────────────────────────────────────────────

function filterRows(rows: SheetRow[], start: string, end: string): SheetRow[] {
  const s = new Date(start + 'T00:00:00'), e = new Date(end + 'T23:59:59');
  const parse = (str: string) => {
    const m = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/);
    return m ? new Date(2000 + parseInt(m[3]), parseInt(m[1]) - 1, parseInt(m[2])) : null;
  };
  return rows.filter(r => { const d = parse(r.date); return d && d >= s && d <= e; });
}

function computeMetrics(rows: SheetRow[]): PeriodMetrics {
  let totalSpend = 0, totalFundedDollars = 0, totalFunded = 0;
  const chMap: Record<string, { spend: number; fundedDollars: number; funded: number }> = {};
  for (const r of rows) {
    totalSpend        += r.actuals.spend;
    totalFundedDollars += r.actuals.fundedDollars;
    totalFunded       += r.actuals.funded;
    for (const [ch, m] of Object.entries(r.channels ?? {})) {
      if (!chMap[ch]) chMap[ch] = { spend: 0, fundedDollars: 0, funded: 0 };
      chMap[ch].spend         += m.spend;
      chMap[ch].fundedDollars += m.fundedDollars;
      chMap[ch].funded        += m.funded;
    }
  }
  const totalRoas = totalSpend > 0 ? (totalFundedDollars / totalSpend) * 100 : 0;
  const cpFunded  = totalFunded > 0 ? totalSpend / totalFunded : 0;
  const channels  = Object.entries(chMap)
    .filter(([, d]) => d.spend > 0 || d.fundedDollars > 0)
    .map(([name, d]) => ({
      name, spend: d.spend, fundedDollars: d.fundedDollars, funded: d.funded,
      roas: d.spend > 0 ? (d.fundedDollars / d.spend) * 100 : 0,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { totalSpend, totalFundedDollars, totalFunded, totalRoas, cpFunded, channels };
}

// ── Display helpers ───────────────────────────────────────────────────────────

function pctDelta(a: number, b: number) {
  if (b === 0) return a > 0 ? 100 : 0;
  return ((a - b) / b) * 100;
}

function DeltaBadge({ a, b }: { a: number; b: number }) {
  const pct = pctDelta(a, b);
  if (Math.abs(pct) < 0.5) return <span className="text-zinc-600 text-xs">—</span>;
  const cls = pct >= 0 ? 'text-emerald-400' : 'text-red-400';
  return <span className={`text-xs font-medium ${cls}`}>{pct >= 0 ? '+' : ''}{pct.toFixed(1)}%</span>;
}

function fmtC(n: number) { return '$' + Math.round(n).toLocaleString('en-US'); }
function fmtP(n: number) { return n.toFixed(0) + '%'; }
function fmtN(n: number) { return Math.round(n).toLocaleString('en-US'); }

const INPUT_CLS = 'bg-zinc-800 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white text-xs focus:outline-none focus:border-cyan-500 [color-scheme:dark]';
const MODE_BTN  = (active: boolean) =>
  `px-4 py-1.5 text-sm font-medium rounded-lg transition-colors ${active ? 'bg-zinc-700 text-white' : 'text-zinc-500 hover:text-zinc-300'}`;

// ── Component ─────────────────────────────────────────────────────────────────

export default function SnapshotTab({ sheetsData, stateRef }: SnapshotTabProps) {
  const saved = stateRef.current;

  const initMode   = saved?.mode ?? 'wow';
  const initDates  = saved ? { aStart: saved.aStart, aEnd: saved.aEnd, bStart: saved.bStart, bEnd: saved.bEnd }
                           : datesForMode(initMode);

  const [mode,   setMode]   = useState<SnapshotMode>(initMode);
  const [aStart, setAStart] = useState(initDates.aStart);
  const [aEnd,   setAEnd]   = useState(initDates.aEnd);
  const [bStart, setBStart] = useState(initDates.bStart);
  const [bEnd,   setBEnd]   = useState(initDates.bEnd);
  const [mA,     setMA]     = useState<PeriodMetrics | null>(saved?.mA ?? null);
  const [mB,     setMB]     = useState<PeriodMetrics | null>(saved?.mB ?? null);

  // Focused view state
  const [selectedMetric, setSelectedMetric] = useState<MetricKey>('fundedDollars');
  const [focusSort, setFocusSort] = useState<{ key: FocusSortKey; dir: 'asc' | 'desc' }>({ key: 'a', dir: 'desc' });
  const [showAllMetrics, setShowAllMetrics] = useState(false);

  // Full table sort
  const [chSort, setChSort] = useState<{ key: ChSortKey; dir: 'desc' | 'asc' } | null>(null);
  const [channelGroup, setChannelGroup] = useState<ChannelGroup>('all');
  const aEndRef = useRef<HTMLInputElement>(null);
  const bEndRef = useRef<HTMLInputElement>(null);

  const handleModeChange = (m: SnapshotMode) => {
    setMode(m);
    if (m !== 'custom') {
      const d = datesForMode(m);
      setAStart(d.aStart); setAEnd(d.aEnd);
      setBStart(d.bStart); setBEnd(d.bEnd);
    }
  };

  const handleCompare = useCallback(() => {
    if (!sheetsData || !aStart || !aEnd || !bStart || !bEnd) return;
    const metA = computeMetrics(filterRows(sheetsData.daily, aStart, aEnd));
    const metB = computeMetrics(filterRows(sheetsData.daily, bStart, bEnd));
    setMA(metA); setMB(metB);
    stateRef.current = { mode, aStart, aEnd, bStart, bEnd, mA: metA, mB: metB };
  }, [sheetsData, mode, aStart, aEnd, bStart, bEnd, stateRef]);

  // Full table sort helpers
  const handleChSort = (key: ChSortKey) => {
    setChSort(prev => {
      if (!prev || prev.key !== key) return { key, dir: 'desc' };
      if (prev.dir === 'desc') return { key, dir: 'asc' };
      return null;
    });
  };

  const sortArrow = (key: ChSortKey) => {
    if (!chSort || chSort.key !== key) return <span className="text-zinc-700 ml-0.5">↕</span>;
    return <span className="text-cyan-400 ml-0.5">{chSort.dir === 'desc' ? '↓' : '↑'}</span>;
  };

  const focusSortArrow = (key: FocusSortKey) => {
    if (focusSort.key !== key) return <span className="text-zinc-700 ml-0.5">↕</span>;
    return <span className="text-cyan-400 ml-0.5">{focusSort.dir === 'desc' ? '↓' : '↑'}</span>;
  };

  const handleFocusSort = (key: FocusSortKey) => {
    setFocusSort(prev => prev.key === key && prev.dir === 'desc' ? { key, dir: 'asc' } : { key, dir: 'desc' });
  };

  const aLabel = fmtRangeLabel(aStart, aEnd);
  const bLabel = fmtRangeLabel(bStart, bEnd);

  // All unique channel names from both periods
  const allChannelNames = useMemo(() => {
    if (!mA || !mB) return [];
    return Array.from(new Set([...mA.channels.map(c => c.name), ...mB.channels.map(c => c.name)]))
      .sort((a, b) => a.localeCompare(b));
  }, [mA, mB]);

  // Focused view: channels with non-zero value in either period for the selected metric
  const focusRows = useMemo(() => {
    if (!mA || !mB) return [];
    const rows = allChannelNames
      .map(name => {
        const cA = mA.channels.find(c => c.name === name) ?? { name, spend: 0, fundedDollars: 0, funded: 0, roas: 0 };
        const cB = mB.channels.find(c => c.name === name) ?? { name, spend: 0, fundedDollars: 0, funded: 0, roas: 0 };
        const vA = getChMetricVal(cA, selectedMetric);
        const vB = getChMetricVal(cB, selectedMetric);
        return { name, cA, cB, vA, vB, delta: pctDelta(vA, vB) };
      })
      .filter(r => r.vA > 0 || r.vB > 0);

    const dir = focusSort.dir === 'desc' ? -1 : 1;
    return [...rows].sort((a, b) => {
      switch (focusSort.key) {
        case 'channel': return a.name.localeCompare(b.name) * dir;
        case 'a':       return (a.vA - b.vA) * dir;
        case 'b':       return (a.vB - b.vB) * dir;
        case 'delta':   return (a.delta - b.delta) * dir;
      }
    });
  }, [mA, mB, allChannelNames, selectedMetric, focusSort]);

  // Top Movers: channels with >= $500 spend in Period A
  const topMovers = useMemo(() => {
    if (!mA || !mB) return null;
    const eligible = allChannelNames
      .map(name => {
        const cA = mA.channels.find(c => c.name === name) ?? { name, spend: 0, fundedDollars: 0, funded: 0, roas: 0 };
        const cB = mB.channels.find(c => c.name === name) ?? { name, spend: 0, fundedDollars: 0, funded: 0, roas: 0 };
        const vA = getChMetricVal(cA, selectedMetric);
        const vB = getChMetricVal(cB, selectedMetric);
        return { name, vA, vB, delta: pctDelta(vA, vB), spend: cA.spend };
      })
      .filter(r => r.spend >= 500 && (r.vA > 0 || r.vB > 0));

    if (eligible.length === 0) return null;

    const gainer    = [...eligible].sort((a, b) => b.delta - a.delta)[0];
    const decliner  = [...eligible].sort((a, b) => a.delta - b.delta)[0];
    const stable    = [...eligible].sort((a, b) => Math.abs(a.delta) - Math.abs(b.delta))[0];

    return { gainer, decliner, stable };
  }, [mA, mB, allChannelNames, selectedMetric]);

  // Full table helpers
  const filteredChannelNames = useMemo(() => {
    if (channelGroup === 'all') return allChannelNames;
    return allChannelNames.filter(name => classifyChannel(name) === channelGroup);
  }, [allChannelNames, channelGroup]);

  const sortedChannelNames = useMemo(() => {
    if (!chSort || !mA || !mB) return filteredChannelNames;
    const dir = chSort.dir === 'desc' ? -1 : 1;
    return [...filteredChannelNames].sort((nx, ny) => {
      const xA = mA.channels.find(c => c.name === nx) ?? { spend: 0, fundedDollars: 0, roas: 0, name: nx, funded: 0 };
      const xB = mB.channels.find(c => c.name === nx) ?? { spend: 0, fundedDollars: 0, roas: 0, name: nx, funded: 0 };
      const yA = mA.channels.find(c => c.name === ny) ?? { spend: 0, fundedDollars: 0, roas: 0, name: ny, funded: 0 };
      const yB = mB.channels.find(c => c.name === ny) ?? { spend: 0, fundedDollars: 0, roas: 0, name: ny, funded: 0 };
      let vx = 0, vy = 0;
      switch (chSort.key) {
        case 'spendA':      vx = xA.spend;         vy = yA.spend;         break;
        case 'spendB':      vx = xB.spend;         vy = yB.spend;         break;
        case 'spendDelta':  vx = pctDelta(xA.spend, xB.spend); vy = pctDelta(yA.spend, yB.spend); break;
        case 'fundedA':     vx = xA.fundedDollars; vy = yA.fundedDollars; break;
        case 'fundedB':     vx = xB.fundedDollars; vy = yB.fundedDollars; break;
        case 'fundedDelta': vx = pctDelta(xA.fundedDollars, xB.fundedDollars); vy = pctDelta(yA.fundedDollars, yB.fundedDollars); break;
        case 'roasA':       vx = xA.roas;          vy = yA.roas;          break;
        case 'roasB':       vx = xB.roas;          vy = yB.roas;          break;
        case 'roasDelta':   vx = pctDelta(xA.roas, xB.roas); vy = pctDelta(yA.roas, yB.roas); break;
      }
      return (vx - vy) * dir;
    });
  }, [filteredChannelNames, chSort, mA, mB]);

  const groupCounts = useMemo(() => {
    const counts: Partial<Record<ChannelGroup, number>> = { all: allChannelNames.length };
    for (const name of allChannelNames) {
      const g = classifyChannel(name);
      counts[g] = (counts[g] ?? 0) + 1;
    }
    return counts;
  }, [allChannelNames]);

  return (
    <div className="space-y-6">

      {/* ── Controls ── */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5">
        <h2 className="text-base font-semibold text-white flex items-center gap-2">
          <span className="w-2 h-2 bg-cyan-400 rounded-full" />
          Snapshot Comparison
        </h2>
        <p className="text-xs text-zinc-500 mt-0.5 mb-4">Compare performance across two time periods</p>

        <div className="flex items-center gap-1 bg-zinc-800 rounded-lg p-1 w-fit mb-3">
          {(['wow', 'mom', 'custom'] as SnapshotMode[]).map(m => (
            <button key={m} onClick={() => handleModeChange(m)} className={MODE_BTN(mode === m)}>
              {m === 'wow' ? 'WoW' : m === 'mom' ? 'MoM' : 'Custom'}
            </button>
          ))}
        </div>

        {aStart && aEnd && bStart && bEnd && (
          <p className="text-xs text-zinc-500 mb-3">
            Period A: <span className="text-zinc-300">{fmtFullLabel(aStart, aEnd)}</span>
            <span className="mx-2 text-zinc-700">vs</span>
            Period B: <span className="text-zinc-300">{fmtFullLabel(bStart, bEnd)}</span>
          </p>
        )}

        {mode === 'custom' && (
          <div className="flex flex-wrap items-end gap-6 mb-4">
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-zinc-400">Period A</div>
              <div className="flex items-center gap-2">
                <input type="date" value={aStart}
                  onChange={e => { setAStart(e.target.value); if (e.target.value) setTimeout(() => aEndRef.current?.showPicker?.(), 50); }}
                  className={INPUT_CLS} />
                <span className="text-zinc-600 text-xs">to</span>
                <input ref={aEndRef} type="date" value={aEnd}
                  onChange={e => setAEnd(e.target.value)}
                  className={INPUT_CLS} />
              </div>
            </div>
            <div className="text-zinc-600 text-sm pb-1.5">vs</div>
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-zinc-400">Period B</div>
              <div className="flex items-center gap-2">
                <input type="date" value={bStart}
                  onChange={e => { setBStart(e.target.value); if (e.target.value) setTimeout(() => bEndRef.current?.showPicker?.(), 50); }}
                  className={INPUT_CLS} />
                <span className="text-zinc-600 text-xs">to</span>
                <input ref={bEndRef} type="date" value={bEnd}
                  onChange={e => setBEnd(e.target.value)}
                  className={INPUT_CLS} />
              </div>
            </div>
          </div>
        )}

        <div className="flex items-center gap-3 flex-wrap">
          <button
            onClick={handleCompare}
            disabled={!sheetsData || !aStart || !aEnd || !bStart || !bEnd}
            className="px-4 py-1.5 bg-cyan-700 hover:bg-cyan-600 disabled:opacity-50 text-white text-sm font-medium rounded-lg transition-colors"
          >
            Compare
          </button>
          {!sheetsData && <span className="text-xs text-zinc-500">Loading data…</span>}
        </div>
      </div>

      {mA && mB && (
        <>
          {/* ── Summary KPI cards ── */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            {([
              { label: 'Total Spend',      a: fmtC(mA.totalSpend),          b: fmtC(mB.totalSpend),          va: mA.totalSpend,          vb: mB.totalSpend },
              { label: 'Funded $',         a: fmtC(mA.totalFundedDollars),  b: fmtC(mB.totalFundedDollars),  va: mA.totalFundedDollars,  vb: mB.totalFundedDollars },
              { label: 'Funded ROAS',      a: fmtP(mA.totalRoas),           b: fmtP(mB.totalRoas),           va: mA.totalRoas,           vb: mB.totalRoas },
              { label: 'Funded Investors', a: fmtN(mA.totalFunded),         b: fmtN(mB.totalFunded),         va: mA.totalFunded,         vb: mB.totalFunded },
              { label: 'Cost per Funded',
                a: mA.cpFunded > 0 ? fmtC(mA.cpFunded) : '—',
                b: mB.cpFunded > 0 ? fmtC(mB.cpFunded) : '—',
                va: mA.cpFunded, vb: mB.cpFunded },
            ] as const).map(card => (
              <div key={card.label} className="bg-zinc-900 border border-zinc-700 rounded-xl p-4">
                <div className="text-xs text-zinc-500 mb-1.5">{card.label}</div>
                <div className="text-white font-semibold text-base">{card.a}</div>
                <div className="text-zinc-500 text-xs mt-0.5">vs {card.b}</div>
                <div className="mt-1.5"><DeltaBadge a={card.va} b={card.vb} /></div>
              </div>
            ))}
          </div>

          {/* ── Channel Breakdown ── */}
          {allChannelNames.length > 0 && (
            <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">

              {/* Header + metric selector */}
              <div className="px-4 py-3 border-b border-zinc-700">
                <div className="flex items-start justify-between gap-2 flex-wrap">
                  <div>
                    <h3 className="text-sm font-semibold text-white">Channel Breakdown</h3>
                    <p className="text-xs text-zinc-500 mt-0.5">{aLabel} vs {bLabel}</p>
                  </div>
                </div>
                {/* Metric pills */}
                <div className="flex flex-wrap gap-2 mt-3">
                  {METRIC_PILLS.map(pill => (
                    <button
                      key={pill.key}
                      onClick={() => { setSelectedMetric(pill.key); setFocusSort({ key: 'a', dir: 'desc' }); }}
                      className={`px-3 py-1 text-xs font-medium rounded-full transition-colors border ${
                        selectedMetric === pill.key
                          ? 'bg-cyan-600 border-cyan-600 text-white'
                          : 'bg-zinc-800 border-zinc-700 text-zinc-400 hover:text-zinc-200 hover:border-zinc-500'
                      }`}
                    >
                      {pill.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Top Movers */}
              {topMovers && (
                <div className="px-4 py-3 border-b border-zinc-800">
                  <p className="text-xs font-medium text-zinc-500 mb-2">Top Movers</p>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {[
                      { title: 'Biggest Gainer', data: topMovers.gainer, accent: 'text-emerald-400', bg: 'rgba(52,211,153,0.06)', border: 'rgba(52,211,153,0.2)' },
                      { title: 'Biggest Decliner', data: topMovers.decliner, accent: 'text-red-400', bg: 'rgba(248,113,113,0.06)', border: 'rgba(248,113,113,0.2)' },
                      { title: 'Most Consistent', data: topMovers.stable, accent: 'text-zinc-400', bg: 'rgba(113,113,122,0.06)', border: 'rgba(113,113,122,0.2)' },
                    ].map(({ title, data, accent, bg, border }) => (
                      <div key={title} className="rounded-lg px-3 py-2.5" style={{ backgroundColor: bg, border: `1px solid ${border}` }}>
                        <p className="text-[10px] font-medium text-zinc-500 mb-1 uppercase tracking-wide">{title}</p>
                        <p className="text-sm font-semibold text-white truncate">{data.name}</p>
                        <div className="flex items-center gap-2 mt-1">
                          <span className="text-xs text-zinc-300">{fmtMetricVal(data.vA, selectedMetric)}</span>
                          <span className="text-zinc-700 text-xs">vs</span>
                          <span className="text-xs text-zinc-500">{fmtMetricVal(data.vB, selectedMetric)}</span>
                          <span className={`text-xs font-semibold ml-auto ${accent}`}>
                            {data.delta >= 0 ? '+' : ''}{data.delta.toFixed(1)}%
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Focused table */}
              <div className="overflow-x-auto">
                {focusRows.length === 0 ? (
                  <div className="py-10 text-center text-zinc-600 text-sm">No channel data for this metric</div>
                ) : (
                  <table className="w-full text-xs" style={{ minWidth: '480px' }}>
                    <thead>
                      <tr className="bg-zinc-800/50 border-b border-zinc-700 text-zinc-400 font-medium">
                        <th
                          onClick={() => handleFocusSort('channel')}
                          className="text-left px-4 py-2.5 cursor-pointer hover:text-zinc-200 select-none"
                        >
                          Channel {focusSortArrow('channel')}
                        </th>
                        <th
                          onClick={() => handleFocusSort('a')}
                          className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none whitespace-nowrap"
                        >
                          {aLabel} {focusSortArrow('a')}
                        </th>
                        <th
                          onClick={() => handleFocusSort('b')}
                          className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none whitespace-nowrap"
                        >
                          {bLabel} {focusSortArrow('b')}
                        </th>
                        <th
                          onClick={() => handleFocusSort('delta')}
                          className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none"
                        >
                          Δ% {focusSortArrow('delta')}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800">
                      {focusRows.map(row => {
                        const isGain     = row.delta > 10;
                        const isDecliner = row.delta < -10;
                        const rowBg      = isGain ? 'rgba(52,211,153,0.04)' : isDecliner ? 'rgba(248,113,113,0.04)' : 'transparent';
                        const deltaCls   = isGain ? 'text-emerald-400' : isDecliner ? 'text-red-400' : 'text-zinc-600';
                        const deltaStr   = Math.abs(row.delta) < 0.5 ? '—' : `${row.delta >= 0 ? '+' : ''}${row.delta.toFixed(1)}%`;
                        return (
                          <tr key={row.name} style={{ backgroundColor: rowBg }} className="transition-colors hover:brightness-110">
                            <td className="px-4 py-2.5 text-zinc-200 font-medium">{row.name}</td>
                            <td className="px-3 py-2.5 text-right font-mono text-zinc-200">{fmtMetricVal(row.vA, selectedMetric)}</td>
                            <td className="px-3 py-2.5 text-right font-mono text-zinc-500">{fmtMetricVal(row.vB, selectedMetric)}</td>
                            <td className={`px-3 py-2.5 text-right font-medium ${deltaCls}`}>{deltaStr}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>

              {/* Show all metrics toggle */}
              <div className="px-4 py-2.5 border-t border-zinc-800">
                <button
                  onClick={() => setShowAllMetrics(v => !v)}
                  className="text-xs text-zinc-500 hover:text-zinc-300 transition-colors"
                >
                  {showAllMetrics ? 'Hide full table ↑' : 'Show all metrics →'}
                </button>
              </div>

              {/* Full multi-column table */}
              {showAllMetrics && (
                <div className="border-t border-zinc-700">
                  {/* Channel group filter */}
                  <div className="px-4 py-2.5 border-b border-zinc-800 flex flex-wrap gap-1.5">
                    {GROUP_LABELS.map(({ key, label }) => {
                      const count = groupCounts[key] ?? 0;
                      const active = channelGroup === key;
                      const empty  = key !== 'all' && count === 0;
                      return (
                        <button
                          key={key}
                          onClick={() => setChannelGroup(key)}
                          disabled={empty}
                          className={`px-2.5 py-1 text-xs rounded-full transition-colors font-medium ${
                            active ? 'bg-cyan-700 text-white'
                            : empty ? 'bg-zinc-800 text-zinc-700 cursor-default'
                            : 'bg-zinc-800 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-700'
                          }`}
                        >
                          {label}{key !== 'all' && count > 0 ? ` (${count})` : ''}
                        </button>
                      );
                    })}
                  </div>

                  <div className="overflow-x-auto">
                    {sortedChannelNames.length === 0 ? (
                      <div className="py-10 text-center text-zinc-600 text-sm">No channels match this filter</div>
                    ) : (
                      <table className="w-full text-xs" style={{ minWidth: '1000px' }}>
                        <thead>
                          <tr className="bg-zinc-800/50 border-b border-zinc-700 text-zinc-400 font-medium">
                            <th className="text-left px-4 py-2.5 whitespace-nowrap">Channel</th>
                            <th onClick={() => handleChSort('spendA')} className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none whitespace-nowrap">
                              {aLabel} Spend {sortArrow('spendA')}
                            </th>
                            <th onClick={() => handleChSort('spendB')} className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none whitespace-nowrap">
                              {bLabel} Spend {sortArrow('spendB')}
                            </th>
                            <th onClick={() => handleChSort('spendDelta')} className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none">
                              Δ% {sortArrow('spendDelta')}
                            </th>
                            <th onClick={() => handleChSort('fundedA')} className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none whitespace-nowrap">
                              {aLabel} Funded $ {sortArrow('fundedA')}
                            </th>
                            <th onClick={() => handleChSort('fundedB')} className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none whitespace-nowrap">
                              {bLabel} Funded $ {sortArrow('fundedB')}
                            </th>
                            <th onClick={() => handleChSort('fundedDelta')} className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none">
                              Δ% {sortArrow('fundedDelta')}
                            </th>
                            <th onClick={() => handleChSort('roasA')} className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none whitespace-nowrap">
                              {aLabel} ROAS {sortArrow('roasA')}
                            </th>
                            <th onClick={() => handleChSort('roasB')} className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none whitespace-nowrap">
                              {bLabel} ROAS {sortArrow('roasB')}
                            </th>
                            <th onClick={() => handleChSort('roasDelta')} className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none">
                              Δ% {sortArrow('roasDelta')}
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-800">
                          {sortedChannelNames.map(ch => {
                            const cA = mA.channels.find(c => c.name === ch) ?? { name: ch, spend: 0, fundedDollars: 0, funded: 0, roas: 0 };
                            const cB = mB.channels.find(c => c.name === ch) ?? { name: ch, spend: 0, fundedDollars: 0, funded: 0, roas: 0 };
                            return (
                              <tr key={ch} className="hover:bg-zinc-800/40 transition-colors">
                                <td className="px-4 py-2.5 text-zinc-200 font-medium">{ch}</td>
                                <td className="px-3 py-2.5 text-right font-mono text-zinc-200">{cA.spend > 0 ? fmtC(cA.spend) : '—'}</td>
                                <td className="px-3 py-2.5 text-right font-mono text-zinc-500">{cB.spend > 0 ? fmtC(cB.spend) : '—'}</td>
                                <td className="px-3 py-2.5 text-right"><DeltaBadge a={cA.spend} b={cB.spend} /></td>
                                <td className="px-3 py-2.5 text-right font-mono text-zinc-200">{cA.fundedDollars > 0 ? fmtC(cA.fundedDollars) : '—'}</td>
                                <td className="px-3 py-2.5 text-right font-mono text-zinc-500">{cB.fundedDollars > 0 ? fmtC(cB.fundedDollars) : '—'}</td>
                                <td className="px-3 py-2.5 text-right"><DeltaBadge a={cA.fundedDollars} b={cB.fundedDollars} /></td>
                                <td className="px-3 py-2.5 text-right font-mono text-zinc-200">{cA.roas > 0 ? fmtP(cA.roas) : '—'}</td>
                                <td className="px-3 py-2.5 text-right font-mono text-zinc-500">{cB.roas > 0 ? fmtP(cB.roas) : '—'}</td>
                                <td className="px-3 py-2.5 text-right"><DeltaBadge a={cA.roas} b={cB.roas} /></td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}

    </div>
  );
}
