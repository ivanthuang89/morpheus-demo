'use client';

import { useState, useCallback, useRef, useMemo } from 'react';
import { SheetRow } from '@/lib/sheets';

const SNAPSHOT_REPORT_PERSONA = `You are a senior strategist at DealMaker Reach writing a polished, client-ready performance summary comparing two periods. This will be copied directly into a client communication.

STRICT FORMATTING RULES:
- No hashtags, no markdown, no asterisks, no symbols of any kind
- Section headers are plain text, all caps, followed by a line break
- Bullets for Key Insights and Next Steps only — use a simple dash with a space
- Maximum 300 words total
- Never start a response with the client or account name

Write exactly four sections in this order:

OVERALL SUMMARY
Two sentences only. Total cross-channel spend and funded dollars for Period A vs Period B with percentage changes. One sentence on the trend direction.

KEY INSIGHTS
Three dashes maximum. Each insight must include a specific channel name, dollar amount, and performance metric. Reference the biggest movers between the two periods.

PARTNERSHIPS
Two to three sentences. Reference partnerships channel performance if visible in the channel breakdown, comparing both periods. If no partnerships channel appears, omit this section entirely.

AUDIENCE & CREATIVE INSIGHTS
One to two sentences. Note any channel mix shifts or efficiency trends visible in the comparison.

NEXT STEPS
Three dashes maximum. Each must be specific and actionable, referencing channel names and dollar amounts from the data.

Write for an executive reading this in 60 seconds. Every sentence must contain a specific number. No filler, no hedging.`;

type SnapshotMode = 'wow' | 'mom' | 'custom';
type ChSortKey = 'spendA' | 'spendB' | 'spendDelta' | 'fundedA' | 'fundedB' | 'fundedDelta' | 'roasA' | 'roasB' | 'roasDelta';
type ChannelGroup = 'all' | 'facebook' | 'google' | 'youtube' | 'bing' | 'email' | 'other';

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
  const anchor   = new Date(2026, 0, 13); // Tue Jan 13, 2026
  const daysSince = Math.floor((today.getTime() - anchor.getTime()) / 86400000);
  const weekNum  = daysSince >= 0 ? Math.floor(daysSince / 7) : 0;
  const curStart = new Date(anchor); curStart.setDate(anchor.getDate() + weekNum * 7);
  const prvStart = new Date(curStart); prvStart.setDate(curStart.getDate() - 7);
  const prvEnd   = new Date(curStart); prvEnd.setDate(curStart.getDate() - 1);
  return { aStart: fmtISO(curStart), aEnd: fmtISO(today), bStart: fmtISO(prvStart), bEnd: fmtISO(prvEnd) };
}

function getMoMDates() {
  const today = new Date();
  // Period A: 1st of current month → today
  // Period B: full prior month (1st → last day)
  const prevMonthLastDay = new Date(today.getFullYear(), today.getMonth(), 0); // last day of prior month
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
  return getWoWDates(); // custom keeps whatever is in state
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
    .sort((a, b) => a.name.localeCompare(b.name)); // alphabetical as base order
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

  // Column sort: null = alphabetical, otherwise { key, dir }
  const [chSort, setChSort] = useState<{ key: ChSortKey; dir: 'desc' | 'asc' } | null>(null);
  // Channel group filter
  const [channelGroup, setChannelGroup] = useState<ChannelGroup>('all');
  // Report
  const [report, setReport] = useState('');
  const [reportLoading, setReportLoading] = useState(false);
  const [reportCopied, setReportCopied] = useState(false);
  const reportAbortRef = useRef<AbortController | null>(null);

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

  const handleGenerateReport = useCallback(async () => {
    if (!mA || !mB) return;
    if (reportAbortRef.current) reportAbortRef.current.abort();
    reportAbortRef.current = new AbortController();
    setReport(''); setReportLoading(true); setReportCopied(false);

    const periodALabel = fmtFullLabel(aStart, aEnd);
    const periodBLabel = fmtFullLabel(bStart, bEnd);

    const allCh = Array.from(new Set([...mA.channels.map(c => c.name), ...mB.channels.map(c => c.name)])).sort();
    const channelLines = allCh.map(ch => {
      const cA = mA.channels.find(c => c.name === ch) ?? { spend: 0, fundedDollars: 0, roas: 0, funded: 0 };
      const cB = mB.channels.find(c => c.name === ch) ?? { spend: 0, fundedDollars: 0, roas: 0, funded: 0 };
      const spendDelta  = cB.spend > 0 ? ((cA.spend - cB.spend) / cB.spend * 100).toFixed(1) + '%' : 'N/A';
      const fundedDelta = cB.fundedDollars > 0 ? ((cA.fundedDollars - cB.fundedDollars) / cB.fundedDollars * 100).toFixed(1) + '%' : 'N/A';
      return `  ${ch}: Spend ${fmtC(cA.spend)} vs ${fmtC(cB.spend)} (${spendDelta}) | Funded $ ${fmtC(cA.fundedDollars)} vs ${fmtC(cB.fundedDollars)} (${fundedDelta}) | ROAS ${fmtP(cA.roas)} vs ${fmtP(cB.roas)}`;
    }).join('\n');

    const comparisonContext = `SNAPSHOT COMPARISON DATA:

Period A (${periodALabel}):
Total Spend: ${fmtC(mA.totalSpend)} | Funded $: ${fmtC(mA.totalFundedDollars)} | ROAS: ${fmtP(mA.totalRoas)} | Funded Investors: ${fmtN(mA.totalFunded)} | Cost per Funded: ${mA.cpFunded > 0 ? fmtC(mA.cpFunded) : '—'}

Period B (${periodBLabel}):
Total Spend: ${fmtC(mB.totalSpend)} | Funded $: ${fmtC(mB.totalFundedDollars)} | ROAS: ${fmtP(mB.totalRoas)} | Funded Investors: ${fmtN(mB.totalFunded)} | Cost per Funded: ${mB.cpFunded > 0 ? fmtC(mB.cpFunded) : '—'}

Channel breakdown (Period A vs Period B):
${channelLines}`;

    try {
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: reportAbortRef.current.signal,
        body: JSON.stringify({
          adSets: [],
          thresholds: {},
          systemPromptOverride: `${SNAPSHOT_REPORT_PERSONA}\n\n${comparisonContext}`,
          messages: [{ role: 'user', content: `Generate a client-facing performance report comparing ${periodALabel} (Period A) to ${periodBLabel} (Period B).` }],
        }),
      });
      if (!res.ok) throw new Error(`API error ${res.status}`);
      const reader = res.body?.getReader();
      if (!reader) throw new Error('No response body');
      const dec = new TextDecoder();
      let acc = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        acc += dec.decode(value, { stream: true });
        setReport(acc);
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') setReport('Failed to generate report. Please try again.');
    } finally {
      setReportLoading(false);
    }
  }, [mA, mB, aStart, aEnd, bStart, bEnd]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sort click: first click = desc, second = asc, third = reset
  const handleChSort = (key: ChSortKey) => {
    setChSort(prev => {
      if (!prev || prev.key !== key) return { key, dir: 'desc' };
      if (prev.dir === 'desc') return { key, dir: 'asc' };
      return null; // third click → reset to alphabetical
    });
  };

  const sortArrow = (key: ChSortKey) => {
    if (!chSort || chSort.key !== key) return <span className="text-zinc-700 ml-0.5">↕</span>;
    return <span className="text-cyan-400 ml-0.5">{chSort.dir === 'desc' ? '↓' : '↑'}</span>;
  };

  const aLabel = fmtRangeLabel(aStart, aEnd);
  const bLabel = fmtRangeLabel(bStart, bEnd);

  // All unique channel names (alphabetical) from both periods
  const allChannelNames = useMemo(() => {
    if (!mA || !mB) return [];
    return Array.from(new Set([...mA.channels.map(c => c.name), ...mB.channels.map(c => c.name)]))
      .sort((a, b) => a.localeCompare(b));
  }, [mA, mB]);

  // Filter by channel group
  const filteredChannelNames = useMemo(() => {
    if (channelGroup === 'all') return allChannelNames;
    return allChannelNames.filter(name => classifyChannel(name) === channelGroup);
  }, [allChannelNames, channelGroup]);

  // Sort filtered channels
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

  // Check which groups have channels (to dim empty filter chips)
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
        <h2 className="text-base font-semibold text-white mb-4 flex items-center gap-2">
          <span className="w-2 h-2 bg-cyan-400 rounded-full" />
          Snapshot Comparison
        </h2>

        {/* Mode selector */}
        <div className="flex items-center gap-1 bg-zinc-800 rounded-lg p-1 w-fit mb-3">
          {(['wow', 'mom', 'custom'] as SnapshotMode[]).map(m => (
            <button key={m} onClick={() => handleModeChange(m)} className={MODE_BTN(mode === m)}>
              {m === 'wow' ? 'WoW' : m === 'mom' ? 'MoM' : 'Custom'}
            </button>
          ))}
        </div>

        {/* Resolved range — always visible */}
        {aStart && aEnd && bStart && bEnd && (
          <p className="text-xs text-zinc-500 mb-3">
            Period A: <span className="text-zinc-300">{fmtFullLabel(aStart, aEnd)}</span>
            <span className="mx-2 text-zinc-700">vs</span>
            Period B: <span className="text-zinc-300">{fmtFullLabel(bStart, bEnd)}</span>
          </p>
        )}

        {/* Custom date inputs */}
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

        {/* Compare + Generate Report buttons */}
        <div className="flex items-center gap-3 flex-wrap">
          <button
            onClick={handleCompare}
            disabled={!sheetsData || !aStart || !aEnd || !bStart || !bEnd}
            className="px-4 py-1.5 bg-cyan-700 hover:bg-cyan-600 disabled:opacity-50 text-white text-sm font-medium rounded-lg transition-colors"
          >
            Compare
          </button>
          <div className="relative group/rpt">
            <button
              onClick={handleGenerateReport}
              disabled={!mA || !mB || reportLoading}
              className="px-4 py-1.5 bg-zinc-700 hover:bg-zinc-600 disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm font-medium rounded-lg transition-colors flex items-center gap-2"
            >
              {reportLoading ? (
                <>
                  <svg className="animate-spin w-3.5 h-3.5" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                  Generating…
                </>
              ) : 'Generate Report'}
            </button>
            {!mA && !mB && (
              <span className="absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 z-50 invisible group-hover/rpt:visible opacity-0 group-hover/rpt:opacity-100 transition-opacity duration-150 pointer-events-none whitespace-nowrap bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-[11px] text-zinc-300 shadow-xl">
                Run a comparison first
              </span>
            )}
          </div>
          {!sheetsData && <span className="text-xs text-zinc-500">Loading data…</span>}
        </div>
      </div>

      {mA && mB && (
        <>
          {/* ── Summary cards ── */}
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

          {/* ── Channel breakdown ── */}
          {allChannelNames.length > 0 && (
            <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-zinc-700">
                <h3 className="text-sm font-semibold text-white">Channel Breakdown</h3>
                <p className="text-xs text-zinc-500 mt-0.5">
                  {aLabel} vs {bLabel}
                </p>
              </div>

              {/* Channel group filter chips */}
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
                        active
                          ? 'bg-cyan-700 text-white'
                          : empty
                          ? 'bg-zinc-800 text-zinc-700 cursor-default'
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
                        <th
                          onClick={() => handleChSort('spendA')}
                          className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none whitespace-nowrap"
                        >
                          {aLabel} Spend {sortArrow('spendA')}
                        </th>
                        <th
                          onClick={() => handleChSort('spendB')}
                          className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none whitespace-nowrap"
                        >
                          {bLabel} Spend {sortArrow('spendB')}
                        </th>
                        <th
                          onClick={() => handleChSort('spendDelta')}
                          className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none"
                        >
                          Δ% {sortArrow('spendDelta')}
                        </th>
                        <th
                          onClick={() => handleChSort('fundedA')}
                          className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none whitespace-nowrap"
                        >
                          {aLabel} Funded $ {sortArrow('fundedA')}
                        </th>
                        <th
                          onClick={() => handleChSort('fundedB')}
                          className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none whitespace-nowrap"
                        >
                          {bLabel} Funded $ {sortArrow('fundedB')}
                        </th>
                        <th
                          onClick={() => handleChSort('fundedDelta')}
                          className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none"
                        >
                          Δ% {sortArrow('fundedDelta')}
                        </th>
                        <th
                          onClick={() => handleChSort('roasA')}
                          className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none whitespace-nowrap"
                        >
                          {aLabel} ROAS {sortArrow('roasA')}
                        </th>
                        <th
                          onClick={() => handleChSort('roasB')}
                          className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none whitespace-nowrap"
                        >
                          {bLabel} ROAS {sortArrow('roasB')}
                        </th>
                        <th
                          onClick={() => handleChSort('roasDelta')}
                          className="text-right px-3 py-2.5 cursor-pointer hover:text-zinc-200 select-none"
                        >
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
        </>
      )}

      {/* ── Generated Report panel ── */}
      {(report || reportLoading) && (
        <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-800 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <span className="w-1.5 h-1.5 bg-cyan-400 rounded-full" />
              Client Report
            </h3>
            {!reportLoading && report && (
              <button
                onClick={() => { navigator.clipboard.writeText(report); setReportCopied(true); setTimeout(() => setReportCopied(false), 2000); }}
                className="text-xs text-zinc-400 hover:text-white bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 px-3 py-1 rounded-lg transition-colors"
              >
                {reportCopied ? 'Copied!' : 'Copy'}
              </button>
            )}
          </div>
          <div className="p-5">
            {reportLoading && !report && (
              <div className="flex items-center gap-2">
                <div className="flex gap-1">
                  <span className="w-1.5 h-1.5 bg-cyan-400 rounded-full animate-bounce [animation-delay:0ms]" />
                  <span className="w-1.5 h-1.5 bg-cyan-400 rounded-full animate-bounce [animation-delay:150ms]" />
                  <span className="w-1.5 h-1.5 bg-cyan-400 rounded-full animate-bounce [animation-delay:300ms]" />
                </div>
                <span className="text-xs text-zinc-500">Generating report…</span>
              </div>
            )}
            {report && (
              <pre className="text-sm text-zinc-200 whitespace-pre-wrap font-sans leading-relaxed">
                {report}
                {reportLoading && <span className="inline-block w-0.5 h-4 bg-cyan-400 ml-0.5 animate-pulse align-text-bottom" />}
              </pre>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
