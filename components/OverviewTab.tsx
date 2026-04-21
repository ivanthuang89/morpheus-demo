'use client';

import { useEffect, useState, useMemo } from 'react';
import type { AccountConfig, SheetRow } from '@/lib/sheets';

// ── Types ─────────────────────────────────────────────────────────────────────

interface AccountCardState {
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

type SortCol = 'name' | 'spend' | 'funded' | 'investors' | 'roas' | 'vsTarget' | 'daysLeft';
type SortDir = 'asc' | 'desc';
type StatusFilter = '' | 'Scale' | 'Monitor' | 'Cut';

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

function getStatus(roas: number, spend: number): StatusFilter {
  if (spend === 0) return '';
  if (roas >= 150) return 'Scale';
  if (roas < 100)  return 'Cut';
  return 'Monitor';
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
    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full" style={{ backgroundColor: bg, border: `1px solid ${border}`, color }}>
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
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('');

  useEffect(() => {
    setCards(accounts.map(a => ({ account: a, status: 'loading', actualSpend: 0, targetSpend: 0, actualFunded: 0, targetFunded: 0, actualRoas: 0, actualFundedCount: 0 })));

    Promise.all(accounts.map(account =>
      fetch(`/api/sheets?accountId=${account.id}`)
        .then(async r => {
          const json = await r.json();
          if (!r.ok) { const msg = [json?.error, json?.details].filter(Boolean).join(' — '); throw new Error(msg || `HTTP ${r.status}`); }
          return json;
        })
        .then((data: { daily: SheetRow[]; forecast: SheetRow[] }) => ({
          id: account.id, status: 'loaded' as const,
          ...computeCardMetrics(data, dateRange, customStart, customEnd),
        }))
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
    const totalInvestors    = loaded.reduce((s, c) => s + c.actualFundedCount, 0);
    const blendedRoas       = totalSpend > 0 ? (totalFunded / totalSpend) * 100 : 0;
    const targetSpend       = loaded.reduce((s, c) => s + c.targetSpend, 0);
    const targetFunded      = loaded.reduce((s, c) => s + c.targetFunded, 0);
    return { totalSpend, totalFunded, totalInvestors, blendedRoas, targetSpend, targetFunded };
  }, [loaded]);

  // Health counts
  const healthCounts = useMemo(() => {
    const scale   = loaded.filter(c => getStatus(c.actualRoas, c.actualSpend) === 'Scale').length;
    const monitor = loaded.filter(c => getStatus(c.actualRoas, c.actualSpend) === 'Monitor').length;
    const cut     = loaded.filter(c => getStatus(c.actualRoas, c.actualSpend) === 'Cut').length;
    return { scale, monitor, cut };
  }, [loaded]);

  // Sorted + filtered rows
  const tableRows = useMemo(() => {
    let rows = [...cards];
    if (statusFilter) rows = rows.filter(c => getStatus(c.actualRoas, c.actualSpend) === statusFilter);

    rows.sort((a, b) => {
      const dir = sortDir === 'asc' ? 1 : -1;
      if (sortCol === 'name')      return a.account.name.localeCompare(b.account.name) * dir;
      if (sortCol === 'spend')     return (a.actualSpend - b.actualSpend) * dir;
      if (sortCol === 'funded')    return (a.actualFunded - b.actualFunded) * dir;
      if (sortCol === 'investors') return (a.actualFundedCount - b.actualFundedCount) * dir;
      if (sortCol === 'roas')      return (a.actualRoas - b.actualRoas) * dir;
      if (sortCol === 'vsTarget') {
        const pctA = a.targetFunded > 0 ? (a.actualFunded - a.targetFunded) / a.targetFunded : -Infinity;
        const pctB = b.targetFunded > 0 ? (b.actualFunded - b.targetFunded) / b.targetFunded : -Infinity;
        return (pctA - pctB) * dir;
      }
      if (sortCol === 'daysLeft') {
        const dA = getDaysRemaining(a.account.keyDates?.endDate ?? '') ?? Infinity;
        const dB = getDaysRemaining(b.account.keyDates?.endDate ?? '') ?? Infinity;
        return (dA - dB) * dir;
      }
      return 0;
    });
    return rows;
  }, [cards, sortCol, sortDir, statusFilter]);

  const handleSort = (col: SortCol) => {
    if (col === sortCol) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setSortCol(col); setSortDir('desc'); }
  };

  const toggleStatusFilter = (s: StatusFilter) => setStatusFilter(prev => prev === s ? '' : s);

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

  const thStyle: React.CSSProperties = { fontSize: 11, color: '#8899aa', fontWeight: 500, padding: '8px 16px', textAlign: 'left', cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap' };
  const thRStyle: React.CSSProperties = { ...thStyle, textAlign: 'right' };
  const tdStyle: React.CSSProperties = { fontSize: 12, color: '#cbd5e1', padding: '10px 16px', borderBottom: '1px solid #1a2d3d' };
  const tdRStyle: React.CSSProperties = { ...tdStyle, textAlign: 'right', fontFamily: 'ui-monospace, monospace' };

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
        {[
          { label: 'Total Spend',       value: fmtC(totals.totalSpend),     target: totals.targetSpend,  actual: totals.totalSpend,  color: '#e2e8f0' },
          { label: 'Total Funded $',    value: fmtC(totals.totalFunded),    target: totals.targetFunded, actual: totals.totalFunded, color: '#e2e8f0' },
          { label: 'Blended ROAS',      value: totals.totalSpend > 0 ? fmtP(totals.blendedRoas) : '—', target: 0, actual: 0, color: roasColor(totals.blendedRoas, totals.totalSpend) },
          { label: 'Funded Investors',  value: Math.round(totals.totalInvestors).toLocaleString('en-US'), target: 0, actual: 0, color: '#e2e8f0' },
        ].map(({ label, value, target, actual, color }) => (
          <div key={label} className="bg-zinc-900 border border-zinc-800 rounded-xl px-4 py-3.5">
            <p className="text-[10px] uppercase tracking-wide mb-1" style={{ color: '#8899aa' }}>{label}</p>
            <p className="text-xl font-bold" style={{ color }}>{value}</p>
            {target > 0 && (
              <div className="flex items-center gap-1.5 mt-1">
                <span className="text-[10px]" style={{ color: '#8899aa' }}>vs target</span>
                <DeltaPill actual={actual} target={target} />
              </div>
            )}
          </div>
        ))}
      </div>

      {/* SECTION 2 — Portfolio Health Strip */}
      {loaded.length > 0 && (
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[10px] uppercase tracking-wide mr-1" style={{ color: '#8899aa' }}>Filter:</span>
          {([
            { label: 'Scale',   count: healthCounts.scale,   value: 'Scale' as StatusFilter,   bg: 'rgba(34,197,94,0.12)',   border: 'rgba(34,197,94,0.35)',   color: '#22C55E' },
            { label: 'Monitor', count: healthCounts.monitor, value: 'Monitor' as StatusFilter, bg: 'rgba(245,158,11,0.12)',  border: 'rgba(245,158,11,0.35)',  color: '#F59E0B' },
            { label: 'Cut',     count: healthCounts.cut,     value: 'Cut' as StatusFilter,     bg: 'rgba(239,68,68,0.12)',   border: 'rgba(239,68,68,0.35)',   color: '#EF4444' },
          ] as const).map(({ label, count, value, bg, border, color }) => {
            const active = statusFilter === value;
            return (
              <button
                key={label}
                onClick={() => toggleStatusFilter(value)}
                className="text-xs font-semibold px-3 py-1 rounded-full transition-all"
                style={{
                  backgroundColor: active ? bg : 'rgba(255,255,255,0.03)',
                  border: `1px solid ${active ? border : '#2d3748'}`,
                  color: active ? color : '#8899aa',
                }}
              >
                {label} <span className="ml-1 font-bold">{count}</span>
              </button>
            );
          })}
          {statusFilter && (
            <button onClick={() => setStatusFilter('')} className="text-[10px] px-2 py-1 rounded-full" style={{ color: '#8899aa', border: '1px solid #2d3748' }}>
              Clear
            </button>
          )}
        </div>
      )}

      {/* SECTION 3 — Accounts Table */}
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
        <table className="w-full">
          <thead style={{ borderBottom: '1px solid #1a2d3d', background: 'rgba(0,0,0,0.2)' }}>
            <tr>
              <th style={thStyle}    onClick={() => handleSort('name')}>Account <SortArrow col="name"      sortCol={sortCol} sortDir={sortDir} /></th>
              <th style={thRStyle}   onClick={() => handleSort('spend')}>Spend <SortArrow col="spend"       sortCol={sortCol} sortDir={sortDir} /></th>
              <th style={thRStyle}   onClick={() => handleSort('funded')}>Funded $ <SortArrow col="funded"  sortCol={sortCol} sortDir={sortDir} /></th>
              <th style={thRStyle}   onClick={() => handleSort('investors')}>Investors <SortArrow col="investors" sortCol={sortCol} sortDir={sortDir} /></th>
              <th style={thRStyle}   onClick={() => handleSort('roas')}>ROAS <SortArrow col="roas"         sortCol={sortCol} sortDir={sortDir} /></th>
              <th style={thRStyle}   onClick={() => handleSort('vsTarget')}>vs Target <SortArrow col="vsTarget" sortCol={sortCol} sortDir={sortDir} /></th>
              <th style={{ ...thStyle, textAlign: 'center' }}>Status</th>
              <th style={thRStyle}   onClick={() => handleSort('daysLeft')}>Days Left <SortArrow col="daysLeft" sortCol={sortCol} sortDir={sortDir} /></th>
            </tr>
          </thead>
          <tbody>
            {tableRows.map((card, i) => {
              const { account, status, actualSpend, actualFunded, actualFundedCount, actualRoas, targetFunded } = card;
              const rowStatus = status === 'loaded' ? getStatus(actualRoas, actualSpend) : null;
              const days = getDaysRemaining(account.keyDates?.endDate ?? '');
              const rowBg = i % 2 === 1 ? 'rgba(255,255,255,0.015)' : 'transparent';

              const statusPill = rowStatus ? {
                Scale:   { bg: 'rgba(34,197,94,0.12)',  border: 'rgba(34,197,94,0.35)',  color: '#22C55E' },
                Monitor: { bg: 'rgba(245,158,11,0.12)', border: 'rgba(245,158,11,0.35)', color: '#F59E0B' },
                Cut:     { bg: 'rgba(239,68,68,0.12)',  border: 'rgba(239,68,68,0.35)',  color: '#EF4444' },
              }[rowStatus] : null;

              return (
                <tr
                  key={account.id}
                  onClick={() => onNavigateToAccount(account.id)}
                  className="cursor-pointer hover:bg-cyan-900/10 transition-colors"
                  style={{ background: rowBg }}
                >
                  <td style={tdStyle}>
                    <span className="font-medium text-white hover:text-cyan-400 transition-colors">{account.name}</span>
                    {status === 'loading' && <span className="ml-2 text-[10px] animate-pulse" style={{ color: '#8899aa' }}>loading…</span>}
                    {status === 'error'   && <span className="ml-2 text-[10px]" style={{ color: '#EF4444' }}>error</span>}
                  </td>
                  <td style={tdRStyle}>{status === 'loaded' ? fmtC(actualSpend) : '—'}</td>
                  <td style={tdRStyle}>{status === 'loaded' ? fmtC(actualFunded) : '—'}</td>
                  <td style={tdRStyle}>{status === 'loaded' && actualFundedCount > 0 ? Math.round(actualFundedCount).toLocaleString('en-US') : '—'}</td>
                  <td style={{ ...tdRStyle, color: status === 'loaded' ? roasColor(actualRoas, actualSpend) : '#8899aa', fontWeight: 600 }}>
                    {status === 'loaded' && actualSpend > 0 ? fmtP(actualRoas) : '—'}
                  </td>
                  <td style={{ ...tdRStyle }}>
                    {status === 'loaded' && targetFunded > 0
                      ? <DeltaPill actual={actualFunded} target={targetFunded} />
                      : <span style={{ color: '#4a5568' }}>—</span>}
                  </td>
                  <td style={{ ...tdStyle, textAlign: 'center' }}>
                    {statusPill ? (
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full" style={{ backgroundColor: statusPill.bg, border: `1px solid ${statusPill.border}`, color: statusPill.color }}>
                        {rowStatus}
                      </span>
                    ) : <span style={{ color: '#4a5568' }}>—</span>}
                  </td>
                  <td style={tdRStyle}>
                    {days === null ? <span style={{ color: '#4a5568' }}>—</span>
                      : days < 0 ? <span style={{ color: '#8899aa' }}>Ended</span>
                      : <span style={{ color: days <= 7 ? '#EF4444' : days <= 14 ? '#F59E0B' : '#00B4D8' }}>{days}d</span>}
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
