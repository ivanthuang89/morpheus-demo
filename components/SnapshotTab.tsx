'use client';

import { useState, useCallback, useRef } from 'react';
import { SheetRow } from '@/lib/sheets';

interface SnapshotTabProps {
  sheetsData: { daily: SheetRow[]; forecast: SheetRow[] } | null;
}

interface ChannelMetric {
  name: string;
  spend: number;
  fundedDollars: number;
  funded: number;
  roas: number;
}

interface PeriodMetrics {
  totalSpend: number;
  totalFundedDollars: number;
  totalFunded: number;
  totalRoas: number;
  cpFunded: number;
  channels: ChannelMetric[];
}

function fmtDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function getDefaults() {
  const today = new Date();
  const dow = today.getDay();
  const daysFromMon = dow === 0 ? 6 : dow - 1;
  const monA = new Date(today); monA.setDate(today.getDate() - daysFromMon);
  const monB = new Date(monA); monB.setDate(monA.getDate() - 7);
  const todayM7 = new Date(today); todayM7.setDate(today.getDate() - 7);
  return { aStart: fmtDate(monA), aEnd: fmtDate(today), bStart: fmtDate(monB), bEnd: fmtDate(todayM7) };
}

const DEF = getDefaults();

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
    totalSpend += r.actuals.spend;
    totalFundedDollars += r.actuals.fundedDollars;
    totalFunded += r.actuals.funded;
    for (const [ch, m] of Object.entries(r.channels ?? {})) {
      if (!chMap[ch]) chMap[ch] = { spend: 0, fundedDollars: 0, funded: 0 };
      chMap[ch].spend += m.spend;
      chMap[ch].fundedDollars += m.fundedDollars;
      chMap[ch].funded += m.funded;
    }
  }
  const totalRoas = totalSpend > 0 ? (totalFundedDollars / totalSpend) * 100 : 0;
  const cpFunded = totalFunded > 0 ? totalSpend / totalFunded : 0;
  const channels = Object.entries(chMap)
    .filter(([, d]) => d.spend > 0 || d.fundedDollars > 0)
    .map(([name, d]) => ({ name, spend: d.spend, fundedDollars: d.fundedDollars, funded: d.funded, roas: d.spend > 0 ? (d.fundedDollars / d.spend) * 100 : 0 }))
    .sort((a, b) => b.spend - a.spend);
  return { totalSpend, totalFundedDollars, totalFunded, totalRoas, cpFunded, channels };
}

function pctDelta(a: number, b: number): number {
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

export default function SnapshotTab({ sheetsData }: SnapshotTabProps) {
  const [aStart, setAStart] = useState(DEF.aStart);
  const [aEnd,   setAEnd]   = useState(DEF.aEnd);
  const [bStart, setBStart] = useState(DEF.bStart);
  const [bEnd,   setBEnd]   = useState(DEF.bEnd);

  const [mA, setMA] = useState<PeriodMetrics | null>(null);
  const [mB, setMB] = useState<PeriodMetrics | null>(null);
  const [narrative, setNarrative] = useState('');
  const [narLoading, setNarLoading] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const handleCompare = useCallback(async () => {
    if (!sheetsData || !aStart || !aEnd || !bStart || !bEnd) return;
    const rowsA = filterRows(sheetsData.daily, aStart, aEnd);
    const rowsB = filterRows(sheetsData.daily, bStart, bEnd);
    const metA = computeMetrics(rowsA);
    const metB = computeMetrics(rowsB);
    setMA(metA); setMB(metB);
    setNarrative('');

    if (abortRef.current) abortRef.current.abort();
    abortRef.current = new AbortController();
    setNarLoading(true);

    try {
      const compData = {
        periodA: { start: aStart, end: aEnd, totalSpend: metA.totalSpend, fundedDollars: metA.totalFundedDollars, fundedInvestors: metA.totalFunded, fundedRoas: metA.totalRoas.toFixed(0) + '%', cpFunded: metA.cpFunded.toFixed(0) },
        periodB: { start: bStart, end: bEnd, totalSpend: metB.totalSpend, fundedDollars: metB.totalFundedDollars, fundedInvestors: metB.totalFunded, fundedRoas: metB.totalRoas.toFixed(0) + '%', cpFunded: metB.cpFunded.toFixed(0) },
        topChannelChanges: Array.from(new Set([...metA.channels.map(c => c.name), ...metB.channels.map(c => c.name)])).slice(0, 5).map(ch => {
          const cA = metA.channels.find(c => c.name === ch) ?? { spend: 0, fundedDollars: 0, roas: 0 };
          const cB = metB.channels.find(c => c.name === ch) ?? { spend: 0, fundedDollars: 0, roas: 0 };
          return { channel: ch, spendA: cA.spend, spendB: cB.spend, fundedA: cA.fundedDollars, fundedB: cB.fundedDollars, roasA: cA.roas.toFixed(0) + '%', roasB: cB.roas.toFixed(0) + '%' };
        }),
      };
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: abortRef.current.signal,
        body: JSON.stringify({
          adSets: [],
          thresholds: {},
          systemPromptOverride: 'You are a performance analyst. In 2-3 sentences, summarize the most important performance change between Period A and Period B based on the data. Be specific with numbers. No preamble, no sign-off.',
          messages: [{ role: 'user', content: JSON.stringify(compData, null, 2) }],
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
        setNarrative(acc);
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') setNarrative('Unable to generate insight.');
    } finally { setNarLoading(false); }
  }, [sheetsData, aStart, aEnd, bStart, bEnd]);

  const allChannels = mA && mB
    ? Array.from(new Set([...mA.channels.map(c => c.name), ...mB.channels.map(c => c.name)]))
        .sort((a, b) => {
          const sa = mA.channels.find(c => c.name === a)?.spend ?? 0;
          const sb = mA.channels.find(c => c.name === b)?.spend ?? 0;
          return sb - sa;
        })
    : [];

  return (
    <div className="space-y-6">
      {/* Period selectors */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5">
        <h2 className="text-base font-semibold text-white mb-4 flex items-center gap-2">
          <span className="w-2 h-2 bg-cyan-400 rounded-full" />
          Snapshot Comparison
        </h2>
        <div className="flex flex-wrap items-end gap-6">
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-zinc-400">Period A</div>
            <div className="flex items-center gap-2">
              <input type="date" value={aStart} onChange={e => setAStart(e.target.value)} className={INPUT_CLS} />
              <span className="text-zinc-600 text-xs">to</span>
              <input type="date" value={aEnd}   onChange={e => setAEnd(e.target.value)}   className={INPUT_CLS} />
            </div>
          </div>
          <div className="text-zinc-600 text-sm pb-1.5">vs</div>
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-zinc-400">Period B</div>
            <div className="flex items-center gap-2">
              <input type="date" value={bStart} onChange={e => setBStart(e.target.value)} className={INPUT_CLS} />
              <span className="text-zinc-600 text-xs">to</span>
              <input type="date" value={bEnd}   onChange={e => setBEnd(e.target.value)}   className={INPUT_CLS} />
            </div>
          </div>
          <button
            onClick={handleCompare}
            disabled={!sheetsData || !aStart || !aEnd || !bStart || !bEnd}
            className="px-4 py-2 bg-cyan-700 hover:bg-cyan-600 disabled:opacity-50 text-white text-sm font-medium rounded-lg transition-colors"
          >
            Compare
          </button>
        </div>
        {!sheetsData && <p className="text-xs text-zinc-500 mt-3">Loading sheets data…</p>}
      </div>

      {mA && mB && (
        <>
          {/* Summary cards */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            {([
              { label: 'Total Spend',      a: fmtC(mA.totalSpend),        b: fmtC(mB.totalSpend),        va: mA.totalSpend,        vb: mB.totalSpend },
              { label: 'Funded $',         a: fmtC(mA.totalFundedDollars), b: fmtC(mB.totalFundedDollars), va: mA.totalFundedDollars, vb: mB.totalFundedDollars },
              { label: 'Funded ROAS',      a: fmtP(mA.totalRoas),         b: fmtP(mB.totalRoas),         va: mA.totalRoas,         vb: mB.totalRoas },
              { label: 'Funded Investors', a: fmtN(mA.totalFunded),       b: fmtN(mB.totalFunded),       va: mA.totalFunded,       vb: mB.totalFunded },
              { label: 'Cost per Funded',  a: mA.cpFunded > 0 ? fmtC(mA.cpFunded) : '—', b: mB.cpFunded > 0 ? fmtC(mB.cpFunded) : '—', va: mA.cpFunded, vb: mB.cpFunded },
            ] as const).map(card => (
              <div key={card.label} className="bg-zinc-900 border border-zinc-700 rounded-xl p-4">
                <div className="text-xs text-zinc-500 mb-1.5">{card.label}</div>
                <div className="text-white font-semibold text-base">{card.a}</div>
                <div className="text-zinc-500 text-xs mt-0.5">vs {card.b}</div>
                <div className="mt-1.5"><DeltaBadge a={card.va} b={card.vb} /></div>
              </div>
            ))}
          </div>

          {/* Channel breakdown */}
          {allChannels.length > 0 && (
            <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-zinc-700">
                <h3 className="text-sm font-semibold text-white">Channel Breakdown</h3>
                <p className="text-xs text-zinc-500 mt-0.5">Sorted by Period A spend</p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs" style={{ minWidth: '900px' }}>
                  <thead>
                    <tr className="bg-zinc-800/50 border-b border-zinc-700 text-zinc-400 font-medium">
                      <th className="text-left px-4 py-2.5">Channel</th>
                      <th className="text-right px-3 py-2.5">A Spend</th>
                      <th className="text-right px-3 py-2.5">B Spend</th>
                      <th className="text-right px-3 py-2.5">Δ%</th>
                      <th className="text-right px-3 py-2.5">A Funded $</th>
                      <th className="text-right px-3 py-2.5">B Funded $</th>
                      <th className="text-right px-3 py-2.5">Δ%</th>
                      <th className="text-right px-3 py-2.5">A ROAS</th>
                      <th className="text-right px-3 py-2.5">B ROAS</th>
                      <th className="text-right px-3 py-2.5">Δ%</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800">
                    {allChannels.map(ch => {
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
              </div>
            </div>
          )}

          {/* AI Narrative */}
          <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5">
            <div className="flex items-center gap-2 mb-3">
              <span className="w-1.5 h-1.5 bg-violet-400 rounded-full" />
              <span className="text-sm font-semibold text-white">Key Insight</span>
              {narLoading && <span className="inline-block w-1 h-3.5 bg-violet-400 ml-0.5 animate-pulse rounded-sm" />}
            </div>
            {narrative ? (
              <p className="text-sm text-zinc-200 leading-relaxed">{narrative}</p>
            ) : narLoading ? (
              <p className="text-sm text-zinc-500">Generating insight…</p>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
