'use client';

import { useEffect, useState, useMemo } from 'react';
import type { AccountConfig, SheetRow } from '@/lib/sheets';

// ── Types ─────────────────────────────────────────────────────────────────────

interface AccountCardState {
  account: AccountConfig;
  status: 'loading' | 'loaded' | 'error';
  actualSpend: number;
  targetSpend: number;
  actualFunded: number;   // funded dollars
  targetFunded: number;
  actualRoas: number;
  actualFundedCount: number; // funded investors
}

interface OverviewTabProps {
  accounts: AccountConfig[];
  dateRange: string;
  customStart?: string;
  customEnd?: string;
  onNavigateToAccount: (accountId: string) => void;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

function fmtC(n: number) { return '$' + Math.round(n).toLocaleString('en-US'); }
function fmtP(n: number) { return n.toFixed(0) + '%'; }

function getDateLabel(range: string, start: string, end: string): string {
  if (range === 'last_7d')  return 'Last 7d';
  if (range === 'last_14d') return 'Last 14d';
  if (range === 'last_30d') return 'Last 30d';
  if (range === 'mtd') {
    const t = new Date();
    return `${MONTHS[t.getMonth()]} 1 – ${t.getDate()}`;
  }
  if (range === 'ytd') {
    const t = new Date();
    return `Jan 1 – ${MONTHS[t.getMonth()]} ${t.getDate()}`;
  }
  if (range === 'custom' && start && end) {
    const fmt = (s: string) => {
      const d = new Date(s + 'T00:00:00');
      return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
    };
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
    const s = new Date(start + 'T00:00:00');
    const e = new Date(end   + 'T23:59:59');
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

function sortAccountsByEndDate(accounts: AccountConfig[]): AccountConfig[] {
  return [...accounts].sort((a, b) => {
    const ea = a.keyDates?.endDate || '';
    const eb = b.keyDates?.endDate || '';
    if (!ea && !eb) return 0;
    if (!ea) return 1;
    if (!eb) return -1;
    return ea < eb ? -1 : ea > eb ? 1 : 0;
  });
}

// ── Sub-components ────────────────────────────────────────────────────────────

function SkeletonCard() {
  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-5 animate-pulse">
      <div className="flex items-start justify-between mb-4">
        <div className="h-4 bg-zinc-800 rounded w-2/5" />
        <div className="h-3 bg-zinc-800 rounded w-1/4" />
      </div>
      <div className="grid grid-cols-2 gap-3 mb-4">
        {[0,1,2,3].map(i => (
          <div key={i} className="bg-zinc-800/60 rounded-lg p-3">
            <div className="h-2.5 bg-zinc-700 rounded w-2/3 mb-2" />
            <div className="h-5 bg-zinc-700 rounded w-3/4 mb-1" />
            <div className="h-2.5 bg-zinc-700 rounded w-1/2" />
          </div>
        ))}
      </div>
      <div className="flex justify-end">
        <div className="h-5 bg-zinc-800 rounded-full w-16" />
      </div>
    </div>
  );
}

interface DeltaPillProps { actual: number; target: number; }
function DeltaPill({ actual, target }: DeltaPillProps) {
  if (target === 0) return null;
  const pct = ((actual - target) / target) * 100;
  if (Math.abs(pct) < 0.5) return <span className="text-[10px]" style={{ color: '#8EACC8' }}>—</span>;
  const bg = pct >= 0 ? 'rgba(34,197,94,0.12)' : 'rgba(239,68,68,0.12)';
  const border = pct >= 0 ? 'rgba(34,197,94,0.35)' : 'rgba(239,68,68,0.35)';
  const color = pct >= 0 ? '#22C55E' : '#EF4444';
  return (
    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full" style={{ backgroundColor: bg, border: `1px solid ${border}`, color }}>
      {pct >= 0 ? '+' : ''}{pct.toFixed(1)}%
    </span>
  );
}

function CountdownBadge({ endDate }: { endDate: string }) {
  const days = getDaysRemaining(endDate);
  if (days === null) return null;
  if (days < 0) return <span className="text-xs" style={{ color: '#8EACC8' }}>Ended</span>;
  const color = days <= 7 ? '#EF4444' : days <= 14 ? '#F59E0B' : '#00B4D8';
  return (
    <span className="text-xs font-medium flex items-center gap-1 shrink-0" style={{ color }}>
      <svg className="w-3 h-3 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>
      {days}d left
    </span>
  );
}

function StatusBadge({ actual, target }: { actual: number; target: number }) {
  if (target === 0) return null;
  const pct = actual / target;
  if (pct >= 0.9) return (
    <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full" style={{ backgroundColor: 'rgba(34,197,94,0.15)', border: '1px solid rgba(34,197,94,0.4)', color: '#22C55E' }}>
      On Track
    </span>
  );
  if (pct >= 0.7) return (
    <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full" style={{ backgroundColor: 'rgba(245,158,11,0.15)', border: '1px solid rgba(245,158,11,0.4)', color: '#F59E0B' }}>
      At Risk
    </span>
  );
  return (
    <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full" style={{ backgroundColor: 'rgba(239,68,68,0.15)', border: '1px solid rgba(239,68,68,0.4)', color: '#EF4444' }}>
      Behind
    </span>
  );
}

function AccountCard({ card, onClick }: { card: AccountCardState; onClick: () => void }) {
  const { account, status } = card;

  if (status === 'error') {
    return (
      <div
        onClick={onClick}
        className="bg-zinc-900 border border-zinc-800 hover:border-cyan-800/60 rounded-xl p-5 cursor-pointer transition-all hover:shadow-[0_0_0_1px_rgba(0,180,216,0.15)]"
      >
        <p className="text-sm font-semibold text-white mb-1">{account.name}</p>
        <p className="text-xs text-zinc-600">Data unavailable</p>
      </div>
    );
  }

  const { actualSpend, targetSpend, actualFunded, targetFunded, actualRoas, actualFundedCount } = card;

  return (
    <div
      onClick={onClick}
      className="bg-zinc-900 border border-zinc-800 hover:border-cyan-700/50 rounded-xl p-5 cursor-pointer transition-all hover:shadow-[0_0_0_1px_rgba(0,180,216,0.12)] group"
    >
      {/* Card header */}
      <div className="flex items-start justify-between gap-3 mb-4">
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-2 h-2 rounded-full bg-cyan-400 shrink-0" />
          <p className="text-sm font-semibold text-white truncate">{account.name}</p>
        </div>
        <CountdownBadge endDate={account.keyDates?.endDate ?? ''} />
      </div>

      {/* 2×2 metric grid */}
      <div className="grid grid-cols-2 gap-2.5 mb-4">
        {/* Spend */}
        <div className="bg-zinc-800/50 rounded-lg px-3 py-2.5">
          <p className="text-[10px] uppercase tracking-wide mb-1" style={{ color: '#8EACC8' }}>Spend</p>
          <p className="text-sm font-semibold text-white">{fmtC(actualSpend)}</p>
          {targetSpend > 0 && (
            <div className="flex items-center gap-1.5 mt-1 flex-wrap">
              <span className="text-[10px]" style={{ color: '#8EACC8' }}>Target: {fmtC(targetSpend)}</span>
              <DeltaPill actual={actualSpend} target={targetSpend} />
            </div>
          )}
        </div>

        {/* Funded $ */}
        <div className="bg-zinc-800/50 rounded-lg px-3 py-2.5">
          <p className="text-[10px] uppercase tracking-wide mb-1" style={{ color: '#8EACC8' }}>Funded $</p>
          <p className="text-sm font-semibold text-white">{fmtC(actualFunded)}</p>
          {targetFunded > 0 && (
            <div className="flex items-center gap-1.5 mt-1 flex-wrap">
              <span className="text-[10px]" style={{ color: '#8EACC8' }}>Target: {fmtC(targetFunded)}</span>
              <DeltaPill actual={actualFunded} target={targetFunded} />
            </div>
          )}
        </div>

        {/* Funded ROAS */}
        <div className="bg-zinc-800/50 rounded-lg px-3 py-2.5">
          <p className="text-[10px] uppercase tracking-wide mb-1" style={{ color: '#8EACC8' }}>Funded ROAS</p>
          <p className="text-sm font-semibold" style={{ color: actualSpend === 0 ? '#8EACC8' : actualRoas >= 150 ? '#22C55E' : actualRoas < 50 ? '#EF4444' : '#F59E0B' }}>
            {actualSpend > 0 ? fmtP(actualRoas) : '—'}
          </p>
        </div>

        {/* Funded Investors */}
        <div className="bg-zinc-800/50 rounded-lg px-3 py-2.5">
          <p className="text-[10px] uppercase tracking-wide mb-1" style={{ color: '#8EACC8' }}>Funded Investors</p>
          <p className="text-sm font-semibold text-white">
            {actualFundedCount > 0 ? Math.round(actualFundedCount).toLocaleString('en-US') : '—'}
          </p>
        </div>
      </div>

      {/* Footer: status badge + nav hint */}
      <div className="flex items-center justify-between">
        <span className="text-[10px] text-zinc-700 opacity-0 group-hover:opacity-100 transition-opacity">
          Open Pacing →
        </span>
        <StatusBadge actual={actualFunded} target={targetFunded} />
      </div>
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export default function OverviewTab({ accounts, dateRange, customStart = '', customEnd = '', onNavigateToAccount }: OverviewTabProps) {
  const sortedAccounts = useMemo(() => sortAccountsByEndDate(accounts), [accounts]);

  const [cards, setCards] = useState<AccountCardState[]>(() =>
    sortedAccounts.map(account => ({ account, status: 'loading', actualSpend: 0, targetSpend: 0, actualFunded: 0, targetFunded: 0, actualRoas: 0, actualFundedCount: 0 }))
  );

  // Re-initialise cards when accounts or date range changes
  useEffect(() => {
    const sorted = sortAccountsByEndDate(accounts);
    setCards(sorted.map(account => ({ account, status: 'loading', actualSpend: 0, targetSpend: 0, actualFunded: 0, targetFunded: 0, actualRoas: 0, actualFundedCount: 0 })));

    Promise.all(sorted.map(account =>
      fetch(`/api/sheets?accountId=${account.id}`)
        .then(r => r.ok ? r.json() : Promise.reject(new Error('fetch failed')))
        .then((data: { daily: SheetRow[]; forecast: SheetRow[] }) => ({
          id: account.id,
          status: 'loaded' as const,
          ...computeCardMetrics(data, dateRange, customStart, customEnd),
        }))
        .catch(() => ({ id: account.id, status: 'error' as const }))
    )).then(results => {
      setCards(prev => prev.map(c => {
        const result = results.find(r => r.id === c.account.id);
        if (!result) return c;
        if (result.status === 'error') return { ...c, status: 'error' };
        return { ...c, ...result, status: 'loaded' };
      }));
    });
  }, [accounts, dateRange, customStart, customEnd]); // eslint-disable-line react-hooks/exhaustive-deps

  // Aggregate stats across all loaded accounts
  const totals = useMemo(() => {
    const loaded = cards.filter(c => c.status === 'loaded');
    const totalSpend   = loaded.reduce((s, c) => s + c.actualSpend, 0);
    const totalFunded  = loaded.reduce((s, c) => s + c.actualFunded, 0);
    const totalRoas    = totalSpend > 0 ? (totalFunded / totalSpend) * 100 : 0;
    return { totalSpend, totalFunded, totalRoas, loadedCount: loaded.length };
  }, [cards]);

  const dateLabel = getDateLabel(dateRange, customStart, customEnd);

  if (accounts.length === 0) {
    return (
      <div className="flex items-center justify-center py-20">
        <p className="text-sm text-zinc-500 text-center max-w-sm">
          No active accounts — add accounts to the Master Accounts sheet to get started
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">

      {/* Header */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h2 className="text-lg font-semibold text-white">Overview</h2>
          <p className="text-xs text-zinc-500 mt-0.5">
            Cross-account performance snapshot · {dateLabel}
          </p>
        </div>

        {/* Aggregate stat pills */}
        {totals.loadedCount > 0 && (
          <div className="flex items-center gap-2 flex-wrap">
            <div className="bg-zinc-900 border border-zinc-800 rounded-xl px-4 py-2 flex items-center gap-2">
              <span className="text-[10px] uppercase tracking-wide" style={{ color: '#8EACC8' }}>Total Spend</span>
              <span className="text-sm font-semibold text-white">{fmtC(totals.totalSpend)}</span>
            </div>
            <div className="bg-zinc-900 border border-zinc-800 rounded-xl px-4 py-2 flex items-center gap-2">
              <span className="text-[10px] uppercase tracking-wide" style={{ color: '#8EACC8' }}>Funded $</span>
              <span className="text-sm font-semibold text-white">{fmtC(totals.totalFunded)}</span>
            </div>
            <div className="bg-zinc-900 border border-zinc-800 rounded-xl px-4 py-2 flex items-center gap-2">
              <span className="text-[10px] uppercase tracking-wide" style={{ color: '#8EACC8' }}>Funded ROAS</span>
              <span className="text-sm font-semibold" style={{ color: totals.totalSpend === 0 ? '#8EACC8' : totals.totalRoas >= 150 ? '#22C55E' : totals.totalRoas < 50 ? '#EF4444' : '#F59E0B' }}>
                {totals.totalSpend > 0 ? fmtP(totals.totalRoas) : '—'}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Account cards grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {cards.map(card => (
          card.status === 'loading' ? (
            <SkeletonCard key={card.account.id} />
          ) : (
            <AccountCard
              key={card.account.id}
              card={card}
              onClick={() => onNavigateToAccount(card.account.id)}
            />
          )
        ))}
      </div>

    </div>
  );
}
