'use client';

import { useState, useCallback, useRef, useMemo, useEffect } from 'react';
import { SheetRow } from '@/lib/sheets';

type SnapshotMode = 'wow' | 'mom' | 'custom';
type ComparisonMode = 'previous' | 'custom';

interface ChannelMetric {
  name: string;
  spend: number;
  fundedDollars: number;
  funded: number;
  roas: number;
  tofu: number;
  cpTofu: number;
  cpFunded: number;
  pixelFundedDollars: number;
  pixelFunded: number;         // pixel funded count (total_funded_count_px)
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
  bStart?: string; bEnd?: string;
  mA: PeriodMetrics | null;
  mB: PeriodMetrics | null;
}

interface SnapshotTabProps {
  sheetsData: { daily: SheetRow[]; forecast: SheetRow[] } | null;
  stateRef: React.MutableRefObject<SnapshotSavedState | null>;
}

// ── Channel consolidation ─────────────────────────────────────────────────────

// Strip variant suffixes to derive a canonical group name from any raw channel name.
const STRIP_SUFFIXES = /\s+(Prospecting|Retargeting|Branded|NonBranded)$/i;

function canonicalize(rawName: string): string {
  return rawName.replace(STRIP_SUFFIXES, '').trim();
}

function toChannelMetric(
  name: string,
  d: { spend: number; tofu: number; funded: number; fundedDollars: number; pixelFundedDollars: number; pixelFunded: number },
): ChannelMetric {
  return {
    name,
    spend: d.spend,
    fundedDollars: d.fundedDollars,
    funded: d.funded,
    tofu: d.tofu,
    pixelFundedDollars: d.pixelFundedDollars,
    pixelFunded: d.pixelFunded,
    roas:      d.spend  > 0 ? d.fundedDollars / d.spend        : 0,
    cpTofu:    d.tofu   > 0 ? d.spend / d.tofu                 : 0,
    cpFunded:  d.funded > 0 ? d.spend / d.funded               : 0,
  };
}

// Collapse raw channels into one row per canonical group, recalculating derived metrics.
function buildConsolidatedChannels(rawChannels: ChannelMetric[]): ChannelMetric[] {
  const groups: Record<string, { spend: number; tofu: number; funded: number; fundedDollars: number; pixelFundedDollars: number; pixelFunded: number }> = {};
  for (const ch of rawChannels) {
    const key = canonicalize(ch.name);
    if (!groups[key]) groups[key] = { spend: 0, tofu: 0, funded: 0, fundedDollars: 0, pixelFundedDollars: 0, pixelFunded: 0 };
    groups[key].spend               += ch.spend;
    groups[key].tofu                += ch.tofu;
    groups[key].funded              += ch.funded;
    groups[key].fundedDollars       += ch.fundedDollars;
    groups[key].pixelFundedDollars  += ch.pixelFundedDollars;
    groups[key].pixelFunded         += ch.pixelFunded;
  }
  const result = Object.entries(groups)
    .filter(([, d]) => d.spend > 0 || d.fundedDollars > 0)
    .map(([name, d]) => toChannelMetric(name, d))
    .sort((a, b) => b.spend - a.spend);
  return result;
}

// Return raw channel names that belong to a given canonical group (or all names).
function getRawNamesForDisplay(displayName: string, allRawNames: string[]): string[] {
  if (displayName === 'all') return allRawNames;
  return allRawNames.filter(n => canonicalize(n) === displayName);
}

// Deduplicated sorted list of canonical group names for the dropdown.
function getDropdownOptions(allRawNames: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const name of allRawNames) {
    const display = canonicalize(name);
    if (!seen.has(display)) { seen.add(display); out.push(display); }
  }
  return out.sort((a, b) => a.localeCompare(b));
}

interface TableRow {
  name: string;
  curr: ChannelMetric | null;
  prev: ChannelMetric | null;
  isSubRow?: boolean;
}

function getTableData(
  filter: string,
  currChannels: ChannelMetric[],
  prevChannels: ChannelMetric[],
): { rows: TableRow[]; showSubtotal: boolean } {
  if (filter === 'all') {
    const cc = buildConsolidatedChannels(currChannels);
    const pc = buildConsolidatedChannels(prevChannels);
    const names = new Set([...cc.map(c => c.name), ...pc.map(p => p.name)]);
    const rows: TableRow[] = Array.from(names)
      .sort((a, b) => {
        const sa = cc.find(c => c.name === a)?.spend ?? 0;
        const sb = cc.find(c => c.name === b)?.spend ?? 0;
        return sb - sa;
      })
      .map(name => ({
        name,
        curr: cc.find(c => c.name === name) ?? null,
        prev: pc.find(p => p.name === name) ?? null,
      }));
    return { rows, showSubtotal: false };
  }

  // Group selected: show all raw sub-rows whose canonical name matches + always show subtotal.
  const matchCurr = currChannels.filter(c => canonicalize(c.name) === filter);
  const matchPrev = prevChannels.filter(c => canonicalize(c.name) === filter);
  const names = new Set([...matchCurr.map(c => c.name), ...matchPrev.map(p => p.name)]);
  const rows: TableRow[] = Array.from(names)
    .sort()
    .map(name => ({
      name,
      curr: matchCurr.find(c => c.name === name) ?? null,
      prev: matchPrev.find(p => p.name === name) ?? null,
      isSubRow: true,
    }));
  return { rows, showSubtotal: true };
}

// ── Date helpers ──────────────────────────────────────────────────────────────

function fmtISO(d: Date): string { return d.toISOString().slice(0, 10); }

const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

function fmtRangeLabel(start: string, end: string): string {
  if (!start || !end) return '';
  const s = new Date(start + 'T00:00:00');
  const e = new Date(end   + 'T00:00:00');
  return `${s.getMonth() + 1}/${s.getDate()} – ${e.getMonth() + 1}/${e.getDate()}`;
}

function fmtFullLabel(start: string, end: string): string {
  if (!start || !end) return '';
  const s = new Date(start + 'T00:00:00');
  const e = new Date(end   + 'T00:00:00');
  const fmt = (d: Date) => `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  return `${fmt(s)} – ${fmt(e)}`;
}

function getLast7Days(): { aStart: string; aEnd: string } {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const start = new Date(yesterday);
  start.setDate(start.getDate() - 6); // 7 days total, ending yesterday
  return { aStart: fmtISO(start), aEnd: fmtISO(yesterday) };
}

function getMoMDates(): { aStart: string; aEnd: string } {
  const today = new Date();
  return {
    aStart: fmtISO(new Date(today.getFullYear(), today.getMonth(), 1)),
    aEnd:   fmtISO(today),
  };
}

function datesForMode(mode: SnapshotMode): { aStart: string; aEnd: string } {
  if (mode === 'wow') return getLast7Days();
  if (mode === 'mom') return getMoMDates();
  return getLast7Days();
}

function derivePriorPeriod(currentStart: string, currentEnd: string): { priorStart: string; priorEnd: string } {
  const s = new Date(currentStart + 'T00:00:00');
  const e = new Date(currentEnd   + 'T00:00:00');
  const days = Math.round((e.getTime() - s.getTime()) / 86400000);
  const priorEnd = new Date(s);
  priorEnd.setDate(s.getDate() - 1);
  const priorStart = new Date(priorEnd);
  priorStart.setDate(priorEnd.getDate() - days);
  return { priorStart: fmtISO(priorStart), priorEnd: fmtISO(priorEnd) };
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
  const chMap: Record<string, { spend: number; fundedDollars: number; funded: number; tofu: number; pixelFundedDollars: number; pixelFunded: number }> = {};
  for (const r of rows) {
    totalSpend         += r.actuals.spend;
    totalFundedDollars += r.actuals.fundedDollars;
    totalFunded        += r.actuals.funded;
    for (const [ch, m] of Object.entries(r.channels ?? {})) {
      if (!chMap[ch]) chMap[ch] = { spend: 0, fundedDollars: 0, funded: 0, tofu: 0, pixelFundedDollars: 0, pixelFunded: 0 };
      chMap[ch].spend               += m.spend;
      chMap[ch].fundedDollars       += m.fundedDollars;
      chMap[ch].funded              += m.funded;
      chMap[ch].tofu                += m.tofu ?? 0;
      chMap[ch].pixelFundedDollars  += m.pixelFundedDollars ?? 0;
      chMap[ch].pixelFunded         += m.pixelFunded ?? 0;
    }
  }
  const totalRoas = totalSpend > 0 ? (totalFundedDollars / totalSpend) * 100 : 0;
  const cpFunded  = totalFunded > 0 ? totalSpend / totalFunded : 0;
  const channels  = Object.entries(chMap)
    .filter(([, d]) => d.spend > 0 || d.fundedDollars > 0)
    .map(([name, d]) => toChannelMetric(name, d))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { totalSpend, totalFundedDollars, totalFunded, totalRoas, cpFunded, channels };
}

interface AggMetrics {
  spend: number; tofu: number; funded: number; fundedDollars: number;
  cpTofu: number; cpFunded: number; roas: number;
  pixelFundedDollars: number; pixelFunded: number;
  cpPixelFunded: number;
}

function aggregateChannels(channels: ChannelMetric[], names: string[]): AggMetrics {
  let spend = 0, tofu = 0, funded = 0, fundedDollars = 0, pixelFundedDollars = 0, pixelFunded = 0;
  for (const name of names) {
    const ch = channels.find(c => c.name === name);
    if (!ch) continue;
    spend += ch.spend; tofu += ch.tofu; funded += ch.funded;
    fundedDollars += ch.fundedDollars; pixelFundedDollars += ch.pixelFundedDollars;
    pixelFunded += ch.pixelFunded;
  }
  return {
    spend, tofu, funded, fundedDollars, pixelFundedDollars, pixelFunded,
    cpTofu:        tofu        > 0 ? spend / tofu         : 0,
    cpFunded:      funded      > 0 ? spend / funded       : 0,
    roas:          spend       > 0 ? fundedDollars / spend : 0,
    cpPixelFunded: pixelFunded > 0 ? spend / pixelFunded  : 0,
  };
}

// ── Display helpers ───────────────────────────────────────────────────────────

function fmtC(n: number): string    { return '$' + Math.round(n).toLocaleString('en-US'); }
function fmtN(n: number): string    { return Math.round(n).toLocaleString('en-US'); }
function fmtRoas(n: number): string { return n.toFixed(2) + 'x'; }
function fmtPct(n: number): string  { return n.toFixed(0) + '%'; }

function DeltaBadge({ a, b }: { a: number; b: number }) {
  const pct = b === 0 ? (a > 0 ? 100 : 0) : ((a - b) / b) * 100;
  if (Math.abs(pct) < 0.5) return <span className="text-zinc-600 text-xs">—</span>;
  const cls = pct >= 0 ? 'text-emerald-400' : 'text-red-400';
  return <span className={`text-xs font-medium ${cls}`}>{pct >= 0 ? '+' : ''}{pct.toFixed(1)}%</span>;
}

function DeltaCell({ curr, prev, lowerIsBetter }: { curr: number; prev: number; lowerIsBetter?: boolean }) {
  if (prev === 0) return <span className="text-zinc-600 text-xs">—</span>;
  const pct = ((curr - prev) / prev) * 100;
  if (Math.abs(pct) < 0.5) return <span className="text-zinc-600 text-xs">0%</span>;
  const positive = lowerIsBetter ? pct < 0 : pct > 0;
  const cls = positive ? 'text-emerald-400' : 'text-red-400';
  return <span className={`text-xs font-medium ${cls}`}>{pct >= 0 ? '+' : ''}{pct.toFixed(1)}%</span>;
}

const NACell = () => <span className="text-zinc-600 text-xs">N/a</span>;

const INPUT_CLS = 'bg-zinc-800 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white text-xs focus:outline-none focus:border-cyan-500 [color-scheme:dark]';
const MODE_BTN  = (active: boolean) =>
  `px-4 py-1.5 text-sm font-medium rounded-lg transition-colors ${active ? 'bg-zinc-700 text-white' : 'text-zinc-500 hover:text-zinc-300'}`;

// shared table cell classes
const TH      = 'text-center px-2 py-3 text-xs uppercase tracking-wider font-medium text-white';
const TH_DIM  = 'text-center px-2 py-3 text-xs uppercase tracking-wider font-medium text-zinc-400';
const TD_NUM  = 'px-2 py-3 text-center font-mono text-zinc-100 text-xs';
const TD_DLTA = 'px-2 py-3 text-center text-xs';

// ── Component ─────────────────────────────────────────────────────────────────

export default function SnapshotTab({ sheetsData, stateRef }: SnapshotTabProps) {
  const saved = stateRef.current;
  const initMode  = saved?.mode ?? 'wow';
  const initDates = saved ? { aStart: saved.aStart, aEnd: saved.aEnd } : datesForMode(initMode);

  const [mode,           setMode]           = useState<SnapshotMode>(initMode);
  const [comparisonMode, setComparisonMode] = useState<ComparisonMode>('previous');
  const [aStart, setAStart] = useState(initDates.aStart);
  const [aEnd,   setAEnd]   = useState(initDates.aEnd);
  const [bStart, setBStart] = useState(saved?.bStart ?? '');
  const [bEnd,   setBEnd]   = useState(saved?.bEnd   ?? '');
  const [mA,     setMA]     = useState<PeriodMetrics | null>(saved?.mA ?? null);
  const [mB,     setMB]     = useState<PeriodMetrics | null>(saved?.mB ?? null);
  const [channelFilter, setChannelFilter] = useState<string>('all');
  const [usePx, setUsePx] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const aEndRef   = useRef<HTMLInputElement>(null);
  const bEndRef   = useRef<HTMLInputElement>(null);
  const panelRef  = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  // Close panel on click outside
  useEffect(() => {
    if (!panelOpen) return;
    function onMouseDown(e: MouseEvent) {
      const t = e.target as Node;
      if (!panelRef.current?.contains(t) && !triggerRef.current?.contains(t)) {
        setPanelOpen(false);
      }
    }
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, [panelOpen]);

  // Auto-run compare when data first loads (no saved state)
  useEffect(() => {
    if (sheetsData && !mA) {
      handleCompare();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheetsData]);

  const { priorStart, priorEnd } = useMemo(() => {
    if (!aStart || !aEnd) return { priorStart: '', priorEnd: '' };
    return derivePriorPeriod(aStart, aEnd);
  }, [aStart, aEnd]);

  // Effective comparison dates — either auto-derived or custom
  const effPriorStart = comparisonMode === 'custom' ? bStart : priorStart;
  const effPriorEnd   = comparisonMode === 'custom' ? bEnd   : priorEnd;

  const handleModeChange = (m: SnapshotMode) => {
    setMode(m);
    if (m !== 'custom') { const d = datesForMode(m); setAStart(d.aStart); setAEnd(d.aEnd); }
  };

  const handleCompare = useCallback(() => {
    if (!sheetsData || !aStart || !aEnd || !effPriorStart || !effPriorEnd) return;
    const metA = computeMetrics(filterRows(sheetsData.daily, aStart, aEnd));
    const metB = computeMetrics(filterRows(sheetsData.daily, effPriorStart, effPriorEnd));
    // Debug: confirm Looker is returning pixel data for Facebook
    const fbA = metA.channels.find(c => c.name.toLowerCase().includes('facebook'));
    const fbB = metB.channels.find(c => c.name.toLowerCase().includes('facebook'));
    console.log('[SnapshotTab] Facebook pixel debug — current period:', fbA ? { pixelFunded: fbA.pixelFunded, pixelFundedDollars: fbA.pixelFundedDollars, funded: fbA.funded } : 'no Facebook channel found');
    console.log('[SnapshotTab] Facebook pixel debug — prior period:  ', fbB ? { pixelFunded: fbB.pixelFunded, pixelFundedDollars: fbB.pixelFundedDollars, funded: fbB.funded } : 'no Facebook channel found');
    setMA(metA); setMB(metB);
    stateRef.current = { mode, aStart, aEnd, bStart: effPriorStart, bEnd: effPriorEnd, mA: metA, mB: metB };

  }, [sheetsData, mode, aStart, aEnd, effPriorStart, effPriorEnd, stateRef]);

  const handleApply = useCallback(() => {
    handleCompare();
    setPanelOpen(false);
  }, [handleCompare]);

  const allRawNames = useMemo(() => {
    if (!mA) return [] as string[];
    const names = new Set([...mA.channels.map(c => c.name), ...(mB?.channels.map(c => c.name) ?? [])]);
    return Array.from(names);
  }, [mA, mB]);

  const dropdownOptions = useMemo(() => getDropdownOptions(allRawNames), [allRawNames]);

  const { rows: tableRows, showSubtotal } = useMemo((): { rows: TableRow[]; showSubtotal: boolean } => {
    if (!mA || !mB) return { rows: [], showSubtotal: false };
    return getTableData(channelFilter, mA.channels, mB.channels);
  }, [channelFilter, mA, mB]);

  const filterRawNames = useMemo(
    () => getRawNamesForDisplay(channelFilter, allRawNames),
    [channelFilter, allRawNames],
  );

  const currSummary  = useMemo(() => mA ? aggregateChannels(mA.channels, filterRawNames) : null, [mA, filterRawNames]);
  const priorSummary = useMemo(() => mB ? aggregateChannels(mB.channels, filterRawNames) : null, [mB, filterRawNames]);

  const currentLabel = fmtRangeLabel(aStart, aEnd);
  const priorLabel   = fmtRangeLabel(effPriorStart, effPriorEnd);

  return (
    <div className="space-y-6">

      {/* ── Controls ── */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl px-5 py-4">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          {/* Title */}
          <h2 className="text-base font-semibold text-white flex items-center gap-2">
            <span className="w-2 h-2 bg-cyan-400 rounded-full" />
            Snapshot
          </h2>

          {/* Right-side controls */}
          <div className="flex items-center gap-2">

          {/* Tag / Pixel toggle */}
          <div className="flex items-center gap-0.5 bg-zinc-800 border border-zinc-700 rounded-lg p-0.5">
            {(['Tag', 'Pixel'] as const).map(mode => (
              <button
                key={mode}
                onClick={() => setUsePx(mode === 'Pixel')}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${(mode === 'Pixel') === usePx ? 'bg-zinc-700 text-white' : 'text-zinc-500 hover:text-zinc-300'}`}
              >
                {mode}
              </button>
            ))}
          </div>

          {/* Channel dropdown — always visible */}
          <select
            value={channelFilter}
            onChange={e => setChannelFilter(e.target.value)}
            className="bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 rounded-lg px-3 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-cyan-500 transition-colors"
          >
            <option value="all">All Channels</option>
            {dropdownOptions.map(name => (
              <option key={name} value={name}>{name}</option>
            ))}
          </select>

          {/* Compact date trigger + anchored panel */}
          <div className="relative">
            <button
              ref={triggerRef}
              onClick={() => setPanelOpen(v => !v)}
              className="flex items-center gap-1.5 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 rounded-lg px-3 py-1.5 text-xs transition-colors"
            >
              {aStart && aEnd ? (
                <>
                  <span className="text-zinc-200 font-medium">{currentLabel}</span>
                  <span className="text-zinc-500 mx-0.5">vs</span>
                  <span className="text-zinc-400">{effPriorStart && effPriorEnd ? priorLabel : '—'}</span>
                </>
              ) : (
                <span className="text-zinc-400">Select dates</span>
              )}
              <svg className={`w-3 h-3 ml-1 text-zinc-500 transition-transform ${panelOpen ? 'rotate-180' : ''}`} viewBox="0 0 12 12" fill="none">
                <path d="M2 4l4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            </button>

            {/* Dropdown panel */}
            {panelOpen && (
              <div
                ref={panelRef}
                className="absolute right-0 top-full mt-2 z-50 bg-zinc-900 border border-zinc-700 rounded-xl shadow-2xl p-4 w-80"
              >
                {/* Current period */}
                <div className="mb-4">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-medium text-zinc-400 uppercase tracking-wider">Current</span>
                    {/* Preset tabs */}
                    <div className="flex items-center gap-0.5 bg-zinc-800 rounded-md p-0.5">
                      {(['wow', 'mom', 'custom'] as SnapshotMode[]).map(m => (
                        <button
                          key={m}
                          onClick={() => handleModeChange(m)}
                          className={`px-2.5 py-1 text-xs font-medium rounded transition-colors ${mode === m ? 'bg-zinc-700 text-white' : 'text-zinc-500 hover:text-zinc-300'}`}
                        >
                          {m === 'wow' ? 'WoW' : m === 'mom' ? 'MoM' : 'Custom'}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="date"
                      value={aStart}
                      onChange={e => { setAStart(e.target.value); if (e.target.value) setTimeout(() => aEndRef.current?.showPicker?.(), 50); }}
                      className={INPUT_CLS + ' flex-1'}
                    />
                    <span className="text-zinc-600 text-xs">to</span>
                    <input
                      ref={aEndRef}
                      type="date"
                      value={aEnd}
                      onChange={e => setAEnd(e.target.value)}
                      className={INPUT_CLS + ' flex-1'}
                    />
                  </div>
                </div>

                {/* Divider */}
                <div className="border-t border-zinc-800 mb-4" />

                {/* Comparison period */}
                <div className="mb-4">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-medium text-zinc-400 uppercase tracking-wider">Compare to</span>
                    {/* Comparison mode toggle */}
                    <div className="flex items-center gap-0.5 bg-zinc-800 rounded-md p-0.5">
                      {(['previous', 'custom'] as ComparisonMode[]).map(cm => (
                        <button
                          key={cm}
                          onClick={() => setComparisonMode(cm)}
                          className={`px-2.5 py-1 text-xs font-medium rounded transition-colors ${comparisonMode === cm ? 'bg-zinc-700 text-white' : 'text-zinc-500 hover:text-zinc-300'}`}
                        >
                          {cm === 'previous' ? 'Auto' : 'Custom'}
                        </button>
                      ))}
                    </div>
                  </div>

                  {comparisonMode === 'previous' ? (
                    <div className="flex items-center gap-2 px-2.5 py-1.5 bg-zinc-800/60 rounded-lg">
                      <span className="text-zinc-400 text-xs">{effPriorStart && effPriorEnd ? fmtFullLabel(effPriorStart, effPriorEnd) : '—'}</span>
                      <span className="text-zinc-600 text-[10px] ml-auto">previous period</span>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <input
                        type="date"
                        value={bStart}
                        onChange={e => { setBStart(e.target.value); if (e.target.value) setTimeout(() => bEndRef.current?.showPicker?.(), 50); }}
                        className={INPUT_CLS + ' flex-1'}
                      />
                      <span className="text-zinc-600 text-xs">to</span>
                      <input
                        ref={bEndRef}
                        type="date"
                        value={bEnd}
                        onChange={e => setBEnd(e.target.value)}
                        className={INPUT_CLS + ' flex-1'}
                      />
                    </div>
                  )}
                </div>

                {/* Apply */}
                <button
                  onClick={handleApply}
                  disabled={!sheetsData || !aStart || !aEnd || !effPriorStart || !effPriorEnd}
                  className="w-full py-1.5 bg-cyan-700 hover:bg-cyan-600 disabled:opacity-50 text-white text-xs font-medium rounded-lg transition-colors"
                >
                  {!sheetsData ? 'Loading data…' : 'Apply'}
                </button>
              </div>
            )}
          </div>
          </div>{/* end right-side controls */}
        </div>
      </div>

      {mA && mB && currSummary && priorSummary && (
        <>
          {/* ── Period Comparison card ── */}
          <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">
            <div className="px-5 py-3 border-b border-zinc-700">
              <h3 className="text-xs font-medium uppercase tracking-wider text-zinc-500">Period Comparison</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full" style={{ minWidth: '1100px' }}>
                <thead>
                  <tr className="bg-zinc-800/50 border-b border-zinc-700">
                    <th className="text-center px-4 py-3 text-xs uppercase tracking-wider font-medium text-white">Timeframe</th>
                    <th className={TH}>Spend</th>
                    <th className={TH_DIM}>Δ</th>
                    <th className={TH}>TOFU</th>
                    <th className={TH_DIM}>Δ</th>
                    <th className={`${TH} whitespace-nowrap`}>CP TOFU</th>
                    <th className={TH_DIM}>Δ</th>
                    <th className={`${TH} whitespace-nowrap`}>{usePx ? 'Funded (PX)' : 'Funded'}</th>
                    <th className={TH_DIM}>Δ</th>
                    <th className={`${TH} whitespace-nowrap`}>{usePx ? 'CP Funded (PX)' : 'CP Funded'}</th>
                    <th className={TH_DIM}>Δ</th>
                    <th className={`${TH} whitespace-nowrap`}>{usePx ? 'ROAS (PX)' : 'ROAS'}</th>
                    <th className={TH_DIM}>Δ</th>
                    <th className={`${TH} whitespace-nowrap`}>{usePx ? 'Funded $ (PX)' : 'Funded $'}</th>
                    <th className={TH_DIM}>Δ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800">
                  {/* Current period — Δ cells rowSpan=2 so they center between both rows */}
                  <tr className="even:bg-white/[0.02] hover:bg-white/[0.04] transition-colors">
                    <td className="px-4 py-3 text-center font-medium font-sans whitespace-nowrap text-zinc-100 text-xs">{currentLabel}</td>
                    <td className={TD_NUM}>{fmtC(currSummary.spend)}</td>
                    <td className={`${TD_DLTA} align-middle bg-zinc-900`} rowSpan={2}><DeltaCell curr={currSummary.spend} prev={priorSummary.spend} /></td>
                    <td className={TD_NUM}>{currSummary.tofu > 0 ? fmtN(currSummary.tofu) : '—'}</td>
                    <td className={`${TD_DLTA} align-middle bg-zinc-900`} rowSpan={2}><DeltaCell curr={currSummary.tofu} prev={priorSummary.tofu} /></td>
                    <td className={TD_NUM}>{currSummary.cpTofu > 0 ? fmtC(currSummary.cpTofu) : '—'}</td>
                    <td className={`${TD_DLTA} align-middle bg-zinc-900`} rowSpan={2}><DeltaCell curr={currSummary.cpTofu} prev={priorSummary.cpTofu} lowerIsBetter /></td>
                    <td className={TD_NUM}>{usePx ? (currSummary.pixelFunded > 0 ? fmtN(currSummary.pixelFunded) : '—') : (currSummary.funded > 0 ? fmtN(currSummary.funded) : '—')}</td>
                    <td className={`${TD_DLTA} align-middle bg-zinc-900`} rowSpan={2}>{usePx ? <DeltaCell curr={currSummary.pixelFunded} prev={priorSummary.pixelFunded} /> : <DeltaCell curr={currSummary.funded} prev={priorSummary.funded} />}</td>
                    <td className={TD_NUM}>{usePx ? (currSummary.cpPixelFunded > 0 ? fmtC(currSummary.cpPixelFunded) : '—') : (currSummary.cpFunded > 0 ? fmtC(currSummary.cpFunded) : '—')}</td>
                    <td className={`${TD_DLTA} align-middle bg-zinc-900`} rowSpan={2}>{usePx ? <DeltaCell curr={currSummary.cpPixelFunded} prev={priorSummary.cpPixelFunded} lowerIsBetter /> : <DeltaCell curr={currSummary.cpFunded} prev={priorSummary.cpFunded} lowerIsBetter />}</td>
                    <td className={TD_NUM}>{usePx ? (currSummary.spend > 0 && currSummary.pixelFundedDollars > 0 ? fmtRoas(currSummary.pixelFundedDollars / currSummary.spend) : '—') : (currSummary.roas > 0 ? fmtRoas(currSummary.roas) : '—')}</td>
                    <td className={`${TD_DLTA} align-middle bg-zinc-900`} rowSpan={2}>{usePx ? <DeltaCell curr={currSummary.spend > 0 ? currSummary.pixelFundedDollars / currSummary.spend : 0} prev={priorSummary.spend > 0 ? priorSummary.pixelFundedDollars / priorSummary.spend : 0} /> : <DeltaCell curr={currSummary.roas} prev={priorSummary.roas} />}</td>
                    <td className={TD_NUM}>{usePx ? fmtC(currSummary.pixelFundedDollars) : fmtC(currSummary.fundedDollars)}</td>
                    <td className={`${TD_DLTA} align-middle bg-zinc-900`} rowSpan={2}>{usePx ? <DeltaCell curr={currSummary.pixelFundedDollars} prev={priorSummary.pixelFundedDollars} /> : <DeltaCell curr={currSummary.fundedDollars} prev={priorSummary.fundedDollars} />}</td>
                  </tr>
                  {/* Prior period — no Δ cells (rowspanned from above) */}
                  <tr className="even:bg-white/[0.02] hover:bg-white/[0.04] transition-colors">
                    <td className="px-4 py-3 text-center font-medium font-sans whitespace-nowrap text-zinc-400 text-xs">{priorLabel}</td>
                    <td className="px-2 py-3 text-center font-mono text-zinc-400 text-xs">{fmtC(priorSummary.spend)}</td>
                    <td className="px-2 py-3 text-center font-mono text-zinc-400 text-xs">{priorSummary.tofu > 0 ? fmtN(priorSummary.tofu) : '—'}</td>
                    <td className="px-2 py-3 text-center font-mono text-zinc-400 text-xs">{priorSummary.cpTofu > 0 ? fmtC(priorSummary.cpTofu) : '—'}</td>
                    <td className="px-2 py-3 text-center font-mono text-zinc-400 text-xs">{usePx ? (priorSummary.pixelFunded > 0 ? fmtN(priorSummary.pixelFunded) : '—') : (priorSummary.funded > 0 ? fmtN(priorSummary.funded) : '—')}</td>
                    <td className="px-2 py-3 text-center font-mono text-zinc-400 text-xs">{usePx ? (priorSummary.cpPixelFunded > 0 ? fmtC(priorSummary.cpPixelFunded) : '—') : (priorSummary.cpFunded > 0 ? fmtC(priorSummary.cpFunded) : '—')}</td>
                    <td className="px-2 py-3 text-center font-mono text-zinc-400 text-xs">{usePx ? (priorSummary.spend > 0 && priorSummary.pixelFundedDollars > 0 ? fmtRoas(priorSummary.pixelFundedDollars / priorSummary.spend) : '—') : (priorSummary.roas > 0 ? fmtRoas(priorSummary.roas) : '—')}</td>
                    <td className="px-2 py-3 text-center font-mono text-zinc-400 text-xs">{usePx ? fmtC(priorSummary.pixelFundedDollars) : fmtC(priorSummary.fundedDollars)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* ── Channel Breakdown card ── */}
          {dropdownOptions.length > 0 && (
            <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">

              {/* Card header — no dropdown here, controlled by Period Comparison */}
              <div className="px-5 py-3 border-b border-zinc-700">
                <h3 className="text-xs font-medium uppercase tracking-wider text-zinc-500">Channel Breakdown</h3>
              </div>

              {/* Channel table */}
              <div className="overflow-x-auto">
                {tableRows.length === 0 ? (
                  <div className="py-10 text-center text-zinc-600 text-sm">No channel data</div>
                ) : (
                  <table className="w-full" style={{ minWidth: '1100px' }}>
                    <thead>
                      <tr className="bg-zinc-800/50 border-b border-zinc-700">
                        <th className="text-center px-4 py-3 text-xs uppercase tracking-wider font-medium text-white">Channel</th>
                        <th className={TH}>Spend</th>
                        <th className={TH_DIM}>Δ</th>
                        <th className={TH}>TOFU</th>
                        <th className={TH_DIM}>Δ</th>
                        <th className={`${TH} whitespace-nowrap`}>CP TOFU</th>
                        <th className={TH_DIM}>Δ</th>
                        <th className={`${TH} whitespace-nowrap`}>{usePx ? 'Funded (PX)' : 'Funded'}</th>
                        <th className={TH_DIM}>Δ</th>
                        <th className={`${TH} whitespace-nowrap`}>{usePx ? 'CP Funded (PX)' : 'CP Funded'}</th>
                        <th className={TH_DIM}>Δ</th>
                        <th className={`${TH} whitespace-nowrap`}>{usePx ? 'ROAS (PX)' : 'ROAS'}</th>
                        <th className={TH_DIM}>Δ</th>
                        <th className={`${TH} whitespace-nowrap`}>{usePx ? 'Funded $ (PX)' : 'Funded $'}</th>
                        <th className={TH_DIM}>Δ</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800">
                      {tableRows.map(({ name, curr, prev, isSubRow }) => {
                        const hasPrev = prev !== null;
                        return (
                          <tr key={name} className="even:bg-white/[0.02] hover:bg-white/[0.04] transition-colors">
                            <td className={`px-4 py-3 text-center font-medium font-sans whitespace-nowrap ${isSubRow ? 'text-zinc-400 text-xs' : 'text-zinc-100 text-xs'}`}>
                              {name}
                            </td>
                            <td className={TD_NUM}>{curr ? fmtC(curr.spend) : '—'}</td>
                            <td className={TD_DLTA}>{hasPrev ? <DeltaCell curr={curr?.spend ?? 0} prev={prev!.spend} /> : <NACell />}</td>
                            <td className={TD_NUM}>{curr && curr.tofu > 0 ? fmtN(curr.tofu) : '—'}</td>
                            <td className={TD_DLTA}>{hasPrev ? <DeltaCell curr={curr?.tofu ?? 0} prev={prev!.tofu} /> : <NACell />}</td>
                            <td className={TD_NUM}>{curr && curr.cpTofu > 0 ? fmtC(curr.cpTofu) : '—'}</td>
                            <td className={TD_DLTA}>{hasPrev ? <DeltaCell curr={curr?.cpTofu ?? 0} prev={prev!.cpTofu} lowerIsBetter /> : <NACell />}</td>
                            <td className={TD_NUM}>{usePx ? (curr && curr.pixelFunded > 0 ? fmtN(curr.pixelFunded) : '—') : (curr && curr.funded > 0 ? fmtN(curr.funded) : '—')}</td>
                            <td className={TD_DLTA}>{usePx ? (hasPrev ? <DeltaCell curr={curr?.pixelFunded ?? 0} prev={prev!.pixelFunded} /> : <NACell />) : (hasPrev ? <DeltaCell curr={curr?.funded ?? 0} prev={prev!.funded} /> : <NACell />)}</td>
                            <td className={TD_NUM}>{usePx ? (curr && curr.pixelFunded > 0 ? fmtC(curr.spend > 0 && curr.pixelFunded > 0 ? curr.spend / curr.pixelFunded : 0) : '—') : (curr && curr.cpFunded > 0 ? fmtC(curr.cpFunded) : '—')}</td>
                            <td className={TD_DLTA}>{usePx ? (hasPrev && prev!.pixelFunded > 0 ? <DeltaCell curr={curr && curr.pixelFunded > 0 ? curr.spend / curr.pixelFunded : 0} prev={prev!.spend / prev!.pixelFunded} lowerIsBetter /> : <NACell />) : (hasPrev ? <DeltaCell curr={curr?.cpFunded ?? 0} prev={prev!.cpFunded} lowerIsBetter /> : <NACell />)}</td>
                            <td className={TD_NUM}>{usePx ? (curr && curr.spend > 0 && curr.pixelFundedDollars > 0 ? fmtRoas(curr.pixelFundedDollars / curr.spend) : '—') : (curr && curr.roas > 0 ? fmtRoas(curr.roas) : '—')}</td>
                            <td className={TD_DLTA}>{usePx ? (hasPrev && prev!.spend > 0 && curr?.spend ? <DeltaCell curr={curr.spend > 0 ? curr.pixelFundedDollars / curr.spend : 0} prev={prev!.spend > 0 ? prev!.pixelFundedDollars / prev!.spend : 0} /> : <NACell />) : (hasPrev ? <DeltaCell curr={curr?.roas ?? 0} prev={prev!.roas} /> : <NACell />)}</td>
                            <td className={TD_NUM}>{usePx ? (curr ? fmtC(curr.pixelFundedDollars) : '—') : (curr ? fmtC(curr.fundedDollars) : '—')}</td>
                            <td className={TD_DLTA}>{usePx ? (hasPrev ? <DeltaCell curr={curr?.pixelFundedDollars ?? 0} prev={prev!.pixelFundedDollars} /> : <NACell />) : (hasPrev ? <DeltaCell curr={curr?.fundedDollars ?? 0} prev={prev!.fundedDollars} /> : <NACell />)}</td>
                          </tr>
                        );
                      })}
                    </tbody>

                    {/* Total / Subtotal row */}
                    {currSummary && (
                      <tfoot>
                        <tr className="border-t border-zinc-600 bg-zinc-800/30 text-zinc-100 font-semibold text-xs">
                          <td className="px-2 py-3 text-center text-xs uppercase tracking-wider text-zinc-400 font-sans">
                            {showSubtotal ? 'Subtotal' : 'Total'}
                          </td>
                          <td className="px-2 py-3 text-center font-mono">{fmtC(currSummary.spend)}</td>
                          <td className="px-2 py-3 text-center">{priorSummary ? <DeltaCell curr={currSummary.spend} prev={priorSummary.spend} /> : <NACell />}</td>
                          <td className="px-2 py-3 text-center font-mono">{currSummary.tofu > 0 ? fmtN(currSummary.tofu) : '—'}</td>
                          <td className="px-2 py-3 text-center">{priorSummary ? <DeltaCell curr={currSummary.tofu} prev={priorSummary.tofu} /> : <NACell />}</td>
                          <td className="px-2 py-3 text-center font-mono">{currSummary.cpTofu > 0 ? fmtC(currSummary.cpTofu) : '—'}</td>
                          <td className="px-2 py-3 text-center">{priorSummary ? <DeltaCell curr={currSummary.cpTofu} prev={priorSummary.cpTofu} lowerIsBetter /> : <NACell />}</td>
                          <td className="px-2 py-3 text-center font-mono">{usePx ? (currSummary.pixelFunded > 0 ? fmtN(currSummary.pixelFunded) : '—') : (currSummary.funded > 0 ? fmtN(currSummary.funded) : '—')}</td>
                          <td className="px-2 py-3 text-center">{usePx ? (priorSummary ? <DeltaCell curr={currSummary.pixelFunded} prev={priorSummary.pixelFunded} /> : <NACell />) : (priorSummary ? <DeltaCell curr={currSummary.funded} prev={priorSummary.funded} /> : <NACell />)}</td>
                          <td className="px-2 py-3 text-center font-mono">{usePx ? (currSummary.cpPixelFunded > 0 ? fmtC(currSummary.cpPixelFunded) : '—') : (currSummary.cpFunded > 0 ? fmtC(currSummary.cpFunded) : '—')}</td>
                          <td className="px-2 py-3 text-center">{usePx ? (priorSummary ? <DeltaCell curr={currSummary.cpPixelFunded} prev={priorSummary.cpPixelFunded} lowerIsBetter /> : <NACell />) : (priorSummary ? <DeltaCell curr={currSummary.cpFunded} prev={priorSummary.cpFunded} lowerIsBetter /> : <NACell />)}</td>
                          <td className="px-2 py-3 text-center font-mono">{usePx ? (currSummary.spend > 0 && currSummary.pixelFundedDollars > 0 ? fmtRoas(currSummary.pixelFundedDollars / currSummary.spend) : '—') : (currSummary.roas > 0 ? fmtRoas(currSummary.roas) : '—')}</td>
                          <td className="px-2 py-3 text-center">{usePx ? (priorSummary ? <DeltaCell curr={currSummary.spend > 0 ? currSummary.pixelFundedDollars / currSummary.spend : 0} prev={priorSummary.spend > 0 ? priorSummary.pixelFundedDollars / priorSummary.spend : 0} /> : <NACell />) : (priorSummary ? <DeltaCell curr={currSummary.roas} prev={priorSummary.roas} /> : <NACell />)}</td>
                          <td className="px-2 py-3 text-center font-mono">{usePx ? fmtC(currSummary.pixelFundedDollars) : fmtC(currSummary.fundedDollars)}</td>
                          <td className="px-2 py-3 text-center">{usePx ? (priorSummary ? <DeltaCell curr={currSummary.pixelFundedDollars} prev={priorSummary.pixelFundedDollars} /> : <NACell />) : (priorSummary ? <DeltaCell curr={currSummary.fundedDollars} prev={priorSummary.fundedDollars} /> : <NACell />)}</td>
                        </tr>
                      </tfoot>
                    )}
                  </table>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
