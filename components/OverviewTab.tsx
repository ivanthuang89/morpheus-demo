'use client';

import { useEffect, useState, useMemo } from 'react';
import type { AccountConfig, SheetRow } from '@/lib/sheets';
import IssuerReportModal from './IssuerReportModal';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface AccountCardState {
  account: AccountConfig;
  status: 'loading' | 'loaded' | 'error';
  errorMessage?: string;
  actualSpend: number;
  targetSpend: number;
  actualFunded: number;
  targetFunded: number;
  actualRoas: number;
  actualFundedCount: number;
}

interface OverviewTabProps {
  accounts: AccountConfig[];
  dateRange: string;
  customStart?: string;
  customEnd?: string;
  onNavigateToAccount: (accountId: string) => void;
}

type SortCol = 'name' | 'spend' | 'targetSpend' | 'vsSpend' | 'funded' | 'targetFunded' | 'vsFunded' | 'roas';
type SortDir = 'asc' | 'desc';

// ── Helpers ───────────────────────────────────────────────────────────────────

const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

function fmtC(n: number) { return '$' + Math.round(n).toLocaleString('en-US'); }
function fmtP(n: number) { return n.toFixed(0) + '%'; }

function getDateLabel(range: string, start: string, end: string): string {
  if (range === 'last_7d')  return 'Last 7d';
  if (range === 'last_14d') return 'Last 14d';
  if (range === 'last_30d') return 'Last 30d';
  if (range === 'mtd') { const t = new Date(); return `${MONTHS[t.getMonth()]} 1 – ${t.getDate()}`; }
  if (range === 'ytd') { const t = new Date(); return `Jan 1 – ${MONTHS[t.getMonth()]} ${t.getDate()}`; }
  if (range === 'custom' && start && end) {
    const fmt = (s: string) => { const d = new Date(s + 'T00:00:00'); return `${MONTHS[d.getMonth()]} ${d.getDate()}`; };
    return `${fmt(start)} – ${fmt(end)}`;
  }
  return 'Current Period';
}

function filterRows(rows: SheetRow[], range: string, start: string, end: string): SheetRow[] {
  const today = new Date(); today.setHours(23, 59, 59, 999);
  const parseD = (s: string) => {
    const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/);
    return m ? new Date(2000 + parseInt(m[3]), parseInt(m[1]) - 1, parseInt(m[2])) : null;
  };
  if (range === 'custom' && start && end) {
    const s = new Date(start + 'T00:00:00'); const e = new Date(end + 'T23:59:59');
    return rows.filter(r => { const d = parseD(r.date); return d && d >= s && d <= e; });
  }
  if (range === 'ytd') {
    const jan1 = new Date(today.getFullYear(), 0, 1);
    return rows.filter(r => { const d = parseD(r.date); return d && d >= jan1 && d <= today; });
  }
  if (range === 'mtd') {
    const first = new Date(today.getFullYear(), today.getMonth(), 1);
    return rows.filter(r => { const d = parseD(r.date); return d && d >= first && d <= today; });
  }
  const days = range === 'last_7d' ? 7 : range === 'last_14d' ? 14 : 30;
  const cutoff = new Date(today); cutoff.setDate(today.getDate() - days);
  return rows.filter(r => { const d = parseD(r.date); return d && d >= cutoff && d <= today; });
}

function computeCardMetrics(data: { daily: SheetRow[]; forecast: SheetRow[] }, range: string, start: string, end: string) {
  const rows = filterRows(data.forecast ?? [], range, start, end)
    .filter(r => r.actuals.spend > 0 || r.snapshot.spend > 0);
  let actualSpend = 0, targetSpend = 0, actualFunded = 0, targetFunded = 0, actualFundedCount = 0;
  for (const r of rows) {
    actualSpend       += r.actuals.spend;
    actualFunded      += r.actuals.fundedDollars;
    actualFundedCount += r.actuals.funded;
    targetSpend       += r.snapshot.spend;
    targetFunded      += r.snapshot.fundedDollars;
  }
  const actualRoas = actualSpend > 0 ? (actualFunded / actualSpend) * 100 : 0;
  return { actualSpend, targetSpend, actualFunded, targetFunded, actualRoas, actualFundedCount };
}

function getDaysRemaining(endDate: string): number | null {
  if (!endDate) return null;
  const end = new Date(endDate + 'T00:00:00');
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return Math.ceil((end.getTime() - today.getTime()) / 86400000);
}

// ── Sub-components ────────────────────────────────────────────────────────────

function DeltaPill({ actual, target }: { actual: number; target: number }) {
  if (target === 0) return <span style={{ color: '#8EACC8' }}>—</span>;
  const pct = ((actual - target) / target) * 100;
  if (Math.abs(pct) < 0.5) return <span style={{ color: '#8EACC8' }}>—</span>;
  const bg = pct >= 0 ? 'rgba(34,197,94,0.12)' : 'rgba(239,68,68,0.12)';
  const border = pct >= 0 ? 'rgba(34,197,94,0.35)' : 'rgba(239,68,68,0.35)';
  const color = pct >= 0 ? '#22C55E' : '#EF4444';
  return (
    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-md" style={{ backgroundColor: bg, border: `1px solid ${border}`, color }}>
      {pct >= 0 ? '+' : ''}{pct.toFixed(1)}%
    </span>
  );
}

function SortArrow({ col, sortCol, sortDir }: { col: SortCol; sortCol: SortCol; sortDir: SortDir }) {
  if (col !== sortCol) return <span style={{ color: '#4a5568' }}> ↕</span>;
  return <span style={{ color: '#00B4D8' }}> {sortDir === 'asc' ? '↑' : '↓'}</span>;
}

// ── Main component ────────────────────────────────────────────────────────────

export default function OverviewTab({ accounts, dateRange, customStart = '', customEnd = '', onNavigateToAccount }: OverviewTabProps) {
  const [cards, setCards] = useState<AccountCardState[]>(() =>
    accounts.map(a => ({ account: a, status: 'loading', actualSpend: 0, targetSpend: 0, actualFunded: 0, targetFunded: 0, actualRoas: 0, actualFundedCount: 0 }))
  );
  const [sortCol, setSortCol] = useState<SortCol>('roas');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const [reportCard, setReportCard] = useState<AccountCardState | null>(null);
  const [dailyRowsMap, setDailyRowsMap] = useState<Record<string, SheetRow[]>>({});
  useEffect(() => {
    setCards(accounts.map(a => ({ account: a, status: 'loading', actualSpend: 0, targetSpend: 0, actualFunded: 0, targetFunded: 0, actualRoas: 0, actualFundedCount: 0 })));

    Promise.all(accounts.map(account =>
      fetch(`/api/sheets?accountId=${account.id}`)
        .then(async r => {
          const json = await r.json();
          if (!r.ok) { const msg = [json?.error, json?.details].filter(Boolean).join(' — '); throw new Error(msg || `HTTP ${r.status}`); }
          return json;
        })
        .then((data: { daily: SheetRow[]; forecast: SheetRow[] }) => {
          setDailyRowsMap(prev => ({ ...prev, [account.id]: data.daily ?? [] }));
          return {
            id: account.id, status: 'loaded' as const,
            ...computeCardMetrics(data, dateRange, customStart, customEnd),
          };
        })
        .catch((err: unknown) => ({ id: account.id, status: 'error' as const, errorMessage: err instanceof Error ? err.message : String(err) }))
    )).then(results => {
      setCards(prev => prev.map(c => {
        const result = results.find(r => r.id === c.account.id);
        if (!result) return c;
        if (result.status === 'error') return { ...c, status: 'error', errorMessage: (result as { errorMessage?: string }).errorMessage };
        return { ...c, ...result, status: 'loaded' };
      }));
    });
  }, [accounts, dateRange, customStart, customEnd]); // eslint-disable-line react-hooks/exhaustive-deps

  const loaded = useMemo(() => cards.filter(c => c.status === 'loaded'), [cards]);

  // Portfolio totals
  const totals = useMemo(() => {
    const totalSpend        = loaded.reduce((s, c) => s + c.actualSpend, 0);
    const totalFunded       = loaded.reduce((s, c) => s + c.actualFunded, 0);
    const blendedRoas       = totalSpend > 0 ? (totalFunded / totalSpend) * 100 : 0;
    const targetSpend       = loaded.reduce((s, c) => s + c.targetSpend, 0);
    const targetFunded      = loaded.reduce((s, c) => s + c.targetFunded, 0);
    return { totalSpend, totalFunded, blendedRoas, targetSpend, targetFunded };
  }, [loaded]);

  // Sorted + filtered rows
  const tableRows = useMemo(() => {
    const rows = [...cards];

    rows.sort((a, b) => {
      const dir = sortDir === 'asc' ? 1 : -1;
      if (sortCol === 'name')        return a.account.name.localeCompare(b.account.name) * dir;
      if (sortCol === 'spend')       return (a.actualSpend - b.actualSpend) * dir;
      if (sortCol === 'targetSpend') return (a.targetSpend - b.targetSpend) * dir;
      if (sortCol === 'vsSpend') {
        const pA = a.targetSpend > 0 ? (a.actualSpend - a.targetSpend) / a.targetSpend : -Infinity;
        const pB = b.targetSpend > 0 ? (b.actualSpend - b.targetSpend) / b.targetSpend : -Infinity;
        return (pA - pB) * dir;
      }
      if (sortCol === 'funded')        return (a.actualFunded - b.actualFunded) * dir;
      if (sortCol === 'targetFunded')  return (a.targetFunded - b.targetFunded) * dir;
      if (sortCol === 'vsFunded') {
        const pA = a.targetFunded > 0 ? (a.actualFunded - a.targetFunded) / a.targetFunded : -Infinity;
        const pB = b.targetFunded > 0 ? (b.actualFunded - b.targetFunded) / b.targetFunded : -Infinity;
        return (pA - pB) * dir;
      }
      if (sortCol === 'roas') return (a.actualRoas - b.actualRoas) * dir;
      return 0;
    });
    return rows;
  }, [cards, sortCol, sortDir]);

  const handleSort = (col: SortCol) => {
    if (col === sortCol) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setSortCol(col); setSortDir('desc'); }
  };

  const dateLabel = getDateLabel(dateRange, customStart, customEnd);
  const allLoading = cards.every(c => c.status === 'loading');

  if (accounts.length === 0) {
    return (
      <div className="flex items-center justify-center py-20">
        <p className="text-sm text-zinc-500 text-center max-w-sm">No active accounts configured.</p>
      </div>
    );
  }

  // ── ROAS color
  const roasColor = (roas: number, spend: number) => {
    if (spend === 0) return '#8EACC8';
    return roas >= 150 ? '#22C55E' : roas >= 100 ? '#F59E0B' : '#EF4444';
  };

  const thStyle: React.CSSProperties = { fontSize: 10, color: '#8899aa', fontWeight: 500, padding: '8px 16px', textAlign: 'left', cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap', textTransform: 'uppercase', letterSpacing: '0.07em' };
  const thCStyle: React.CSSProperties = { ...thStyle, textAlign: 'center' };
  const tdStyle: React.CSSProperties = { fontSize: 12, color: '#cbd5e1', padding: '8px 16px', borderBottom: '1px solid rgba(255,255,255,0.05)' };
  const tdCStyle: React.CSSProperties = { ...tdStyle, textAlign: 'center', fontFamily: 'ui-monospace, monospace' };

  return (
    <div className="space-y-5">

      {/* Header */}
      <div>
        <h2 className="text-lg font-semibold text-white">Portfolio Overview</h2>
        <p className="text-xs mt-0.5" style={{ color: '#8899aa' }}>
          {accounts.length} accounts · {dateLabel}
          {allLoading && <span className="ml-2 animate-pulse">Loading…</span>}
        </p>
      </div>

      {/* SECTION 1 — Portfolio Summary Bar */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {(() => {
          const costPerFunded = totals.totalFunded > 0 ? totals.totalSpend / totals.totalFunded : null;
          return [
            { label: 'Total Funded $',    value: fmtC(totals.totalFunded),    color: '#e2e8f0' },
            { label: 'Blended ROAS',      value: totals.totalSpend > 0 ? fmtP(totals.blendedRoas) : '—', color: roasColor(totals.blendedRoas, totals.totalSpend) },
            { label: 'Total Spend',       value: fmtC(totals.totalSpend),     color: '#e2e8f0' },
            { label: 'Cost per Funded $', value: costPerFunded !== null ? `$${costPerFunded.toFixed(2)}` : '—', color: '#e2e8f0' },
          ];
        })().map(({ label, value, color }) => (
          <div key={label} className="border rounded-xl px-4 py-4 text-center" style={{ backgroundColor: '#0b1e2d', borderColor: 'rgba(255,255,255,0.05)' }}>
            <p className="text-[10px] uppercase tracking-wider mb-2" style={{ color: '#8899aa' }}>{label}</p>
            <p className="font-bold font-mono" style={{ color, fontSize: 38 }}>{value}</p>
          </div>
        ))}
      </div>

      {reportCard && (
        <IssuerReportModal
          card={reportCard}
          dateLabel={dateLabel}
          dailyRows={dailyRowsMap[reportCard.account.id] ?? []}
          dateRange={dateRange}
          customStart={customStart}
          customEnd={customEnd}
          onClose={() => setReportCard(null)}
        />
      )}

      {/* SECTION 3 — Accounts Table */}
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
        <table className="w-full">
          <thead style={{ borderBottom: '1px solid #1a2d3d', background: 'rgba(0,0,0,0.2)' }}>
            <tr>
              <th style={thStyle}  onClick={() => handleSort('name')}>Account <SortArrow col="name" sortCol={sortCol} sortDir={sortDir} /></th>
              <th style={thCStyle} onClick={() => handleSort('spend')}>Spend <SortArrow col="spend" sortCol={sortCol} sortDir={sortDir} /></th>
              <th style={thCStyle} onClick={() => handleSort('targetSpend')}>Target Spend <SortArrow col="targetSpend" sortCol={sortCol} sortDir={sortDir} /></th>
              <th style={thCStyle} onClick={() => handleSort('vsSpend')}>vs Target <SortArrow col="vsSpend" sortCol={sortCol} sortDir={sortDir} /></th>
              <th style={thCStyle} onClick={() => handleSort('funded')}>Funded $ <SortArrow col="funded" sortCol={sortCol} sortDir={sortDir} /></th>
              <th style={thCStyle} onClick={() => handleSort('targetFunded')}>Target Funded $ <SortArrow col="targetFunded" sortCol={sortCol} sortDir={sortDir} /></th>
              <th style={thCStyle} onClick={() => handleSort('vsFunded')}>vs Target <SortArrow col="vsFunded" sortCol={sortCol} sortDir={sortDir} /></th>
              <th style={thCStyle} onClick={() => handleSort('roas')}>Funded ROAS <SortArrow col="roas" sortCol={sortCol} sortDir={sortDir} /></th>
              <th style={thCStyle}>Report</th>
            </tr>
          </thead>
          <tbody>
            {tableRows.map((card, i) => {
              const { account, status, actualSpend, targetSpend, actualFunded, targetFunded, actualRoas } = card;
              const rowBg = i % 2 === 1 ? '#111f2d' : 'transparent';
              const dash = <span style={{ color: '#4a5568' }}>—</span>;

              return (
                <tr
                  key={account.id}
                  onClick={() => onNavigateToAccount(account.id)}
                  className="cursor-pointer hover:bg-cyan-900/10 transition-colors"
                  style={{ background: rowBg }}
                >
                  <td style={tdStyle}>
                    <span className="font-medium text-white">{account.name}</span>
                    {status === 'loading' && <span className="ml-2 text-[10px] animate-pulse" style={{ color: '#8899aa' }}>loading…</span>}
                    {status === 'error'   && <span className="ml-2 text-[10px]" style={{ color: '#EF4444' }}>error</span>}
                  </td>
                  <td style={tdCStyle}>{status === 'loaded' ? fmtC(actualSpend) : dash}</td>
                  <td style={tdCStyle}>{status === 'loaded' && targetSpend > 0 ? fmtC(targetSpend) : dash}</td>
                  <td style={tdCStyle}>{status === 'loaded' && targetSpend > 0 ? <DeltaPill actual={actualSpend} target={targetSpend} /> : dash}</td>
                  <td style={tdCStyle}>{status === 'loaded' ? fmtC(actualFunded) : dash}</td>
                  <td style={tdCStyle}>{status === 'loaded' && targetFunded > 0 ? fmtC(targetFunded) : dash}</td>
                  <td style={tdCStyle}>{status === 'loaded' && targetFunded > 0 ? <DeltaPill actual={actualFunded} target={targetFunded} /> : dash}</td>
                  <td style={{ ...tdCStyle, color: status === 'loaded' ? roasColor(actualRoas, actualSpend) : '#8899aa', fontWeight: 600 }}>
                    {status === 'loaded' && actualSpend > 0 ? fmtP(actualRoas) : dash}
                  </td>
                  <td style={{ ...tdCStyle }} onClick={e => e.stopPropagation()}>
                    {account.assetTrackerSheetId
                      ? (
                        <button
                          onClick={() => setReportCard(card)}
                          className="text-xs px-2.5 py-1 rounded font-semibold text-white transition-colors"
                          style={{ background: '#0891b2', whiteSpace: 'nowrap' }}
                          onMouseOver={e => (e.currentTarget.style.background = '#0e7490')}
                          onMouseOut={e => (e.currentTarget.style.background = '#0891b2')}
                        >
                          Generate (Pilot)
                        </button>
                      )
                      : dash
                    }
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

    </div>
  );
}
