'use client';

import { useState, useEffect, useRef, useMemo } from 'react';
import Image from 'next/image';
import { Bot, BookOpen, ChevronDown } from 'lucide-react';
import { AppData, ThresholdSettings, DEFAULT_THRESHOLDS } from '@/lib/types';
import { SheetRow, type AccountConfig } from '@/lib/sheets';
import { getKeyDates } from '@/lib/clientDocs';
import { AD_ACCOUNTS } from '@/lib/accounts';
import { parseAPIResponse } from '@/lib/parseData';
import TestTracker from '@/components/TestTracker';
import IvanBot from '@/components/IvanBot';
import ClientHub from '@/components/ClientHub';
import PacingTab from '@/components/PacingTab';
import SnapshotTab, { type SnapshotSavedState } from '@/components/SnapshotTab';
import PartnershipsTab from '@/components/PartnershipsTab';
import DISTab, { type DISView } from '@/components/DISTab';

type NavMode = 'morpheus' | 'dis';
type Tab = 'pacing' | 'partnerships' | 'ivanbot' | 'clienthub';
type PacingSubView = 'cross-channel' | 'meta-ads-tracker' | 'snapshot';

const TABS: { id: Tab; label: string }[] = [
  { id: 'pacing',       label: 'Pacing' },
  { id: 'partnerships', label: 'Partnerships' },
  { id: 'ivanbot',      label: 'Agents' },
  { id: 'clienthub',    label: 'Settings' },
];

const DIS_TABS: { id: DISView; label: string }[] = [
  { id: 'library',         label: 'Publisher Intelligence' },
  { id: 'issuer-match',    label: 'Issuer Match' },
  { id: 'publisher-match', label: 'Publisher Match' },
  { id: 'content-repo',    label: 'Content Repository' },
];

const DATE_OPTIONS = [
  { label: 'Last 7d',  value: 'last_7d'  },
  { label: 'Last 14d', value: 'last_14d' },
  { label: 'Last 30d', value: 'last_30d' },
  { label: 'MTD',      value: 'mtd'      },
  { label: 'YTD',      value: 'ytd'      },
  { label: 'Custom…',  value: 'custom'   },
] as const;

function getDateLabel(range: string, start: string, end: string): string {
  if (range === 'last_7d')  return 'Last 7d';
  if (range === 'last_14d') return 'Last 14d';
  if (range === 'last_30d') return 'Last 30d';
  if (range === 'mtd') {
    const t = new Date();
    return `${t.toLocaleString('default', { month: 'short' })} 1 – ${t.getDate()}`;
  }
  if (range === 'ytd') {
    const t = new Date();
    return `Jan 1 – ${t.toLocaleString('default', { month: 'short' })} ${t.getDate()}`;
  }
  if (range === 'custom' && start && end) {
    const fmt = (s: string) => {
      const d = new Date(s + 'T00:00:00');
      return `${d.toLocaleString('default', { month: 'short' })} ${d.getDate()}`;
    };
    return `${fmt(start)} – ${fmt(end)}`;
  }
  return 'Date Range';
}

interface DateRangePillProps {
  dateRange: string;
  customStart: string;
  customEnd: string;
  setDateRange: (v: string) => void;
  setCustomStart: (v: string) => void;
  setCustomEnd: (v: string) => void;
}

function DateRangePill({ dateRange, customStart, customEnd, setDateRange, setCustomStart, setCustomEnd }: DateRangePillProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const endDateRef   = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  const handleSelect = (value: string) => {
    setDateRange(value);
    if (value !== 'custom') setOpen(false);
  };

  const handleStartChange = (v: string) => {
    setCustomStart(v);
    if (v) setTimeout(() => endDateRef.current?.showPicker?.(), 50);
  };

  const handleEndChange = (v: string) => {
    setCustomEnd(v);
    if (customStart && v) setOpen(false);
  };

  const label = getDateLabel(dateRange, customStart, customEnd);

  return (
    <div className="relative" ref={containerRef}>
      <button
        onClick={() => setOpen(o => !o)}
        onMouseDown={e => e.preventDefault()}
        className={`flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
          open
            ? 'bg-zinc-700 border-zinc-600 text-zinc-200'
            : 'bg-zinc-800 border-zinc-700 text-zinc-300 hover:border-zinc-600 hover:text-zinc-100'
        }`}
      >
        {label}
        <ChevronDown className={`w-3 h-3 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-1.5 z-50 bg-zinc-900 border border-zinc-700 rounded-xl shadow-2xl overflow-hidden min-w-[140px]">
          {DATE_OPTIONS.map(opt => (
            <button
              key={opt.value}
              onClick={() => handleSelect(opt.value)}
              className={`w-full text-left px-3 py-2 text-xs transition-colors ${
                dateRange === opt.value
                  ? 'bg-cyan-900/60 text-cyan-300'
                  : 'text-zinc-300 hover:bg-zinc-800'
              }`}
            >
              {opt.label}
            </button>
          ))}
          {dateRange === 'custom' && (
            <div className="px-3 pb-3 pt-1 border-t border-zinc-700 space-y-1.5">
              <input
                type="date"
                value={customStart}
                onChange={e => handleStartChange(e.target.value)}
                className="w-full bg-zinc-800 border border-zinc-700 rounded px-2 py-1 text-xs text-white focus:outline-none focus:border-cyan-500"
                style={{ colorScheme: 'dark' }}
              />
              <input
                ref={endDateRef}
                type="date"
                value={customEnd}
                onChange={e => handleEndChange(e.target.value)}
                className="w-full bg-zinc-800 border border-zinc-700 rounded px-2 py-1 text-xs text-white focus:outline-none focus:border-cyan-500"
                style={{ colorScheme: 'dark' }}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function KeyDateCountdown({ accountId }: { accountId: string }) {
  const kd = getKeyDates(accountId);
  const entries = [
    { label: 'Period 1', value: kd.period1 },
    { label: 'Period 2', value: kd.period2 },
    { label: 'Period 3', value: kd.period3 },
    { label: 'End Date', value: kd.endDate },
  ];
  const today = new Date(); today.setHours(0, 0, 0, 0);
  if (!entries.some(e => e.value)) return null;
  const upcoming = entries.find(e => e.value && new Date(e.value + 'T00:00:00').getTime() >= today.getTime());
  if (!upcoming) return null; // hide "Closed" — not useful in the nav
  const days = Math.ceil((new Date(upcoming.value + 'T00:00:00').getTime() - today.getTime()) / 86400000);
  const color = days <= 3 ? 'text-red-300 bg-red-950/50 border-red-700'
    : days <= 7 ? 'text-amber-300 bg-amber-950/50 border-amber-700'
    : 'text-cyan-300 bg-cyan-950/50 border-cyan-700';
  return (
    <span className={`hidden sm:flex items-center gap-1 text-xs font-medium border rounded-lg px-2 py-1 ${color}`}>
      ⏱ {upcoming.label} — {days}d
    </span>
  );
}

export default function Home() {
  const [navMode, setNavMode] = useState<NavMode>('morpheus');
  const [disView, setDisView] = useState<DISView>('library');
  const [activeTab, setActiveTab] = useState<Tab>('pacing');
  const [pacingSubView, setPacingSubView] = useState<PacingSubView>('cross-channel');
  const [appData, setAppData] = useState<AppData>({ current: [] });
  const [thresholds, setThresholds] = useState<ThresholdSettings>(DEFAULT_THRESHOLDS);
  const [metaLoading, setMetaLoading] = useState(false);
  const snapshotStateRef = useRef<SnapshotSavedState | null>(null);

  // ── Dynamic accounts — start with hardcoded, replace when sheet loads ────────
  const [accounts, setAccounts] = useState<AccountConfig[]>(AD_ACCOUNTS);
  useEffect(() => {
    fetch('/api/accounts')
      .then(r => r.ok ? r.json() : null)
      .then((data: AccountConfig[] | null) => { if (data && data.length > 0) setAccounts(data); })
      .catch(() => {}); // silent fallback — hardcoded accounts remain
  }, []);

  // ── Global account selector ────────────────────────────────────────────────
  const [selectedAccountId, setSelectedAccountId] = useState<string>(AD_ACCOUNTS[0].id);

  const handleAccountChange = (accountId: string) => {
    setSelectedAccountId(accountId);
    const account = accounts.find(a => a.id === accountId);
    setAppData(prev => ({ ...prev, current: [], accountId, accountName: account?.name ?? '' }));
    setFetchKey(k => k + 1);
  };

  // ── Global date range state ────────────────────────────────────────────────
  const [dateRange, setDateRange] = useState<string>('mtd');
  const [customStart, setCustomStart] = useState<string>('');
  const [customEnd, setCustomEnd] = useState<string>('');
  const [fetchKey, setFetchKey] = useState(0);

  // ── Sheets data for AlertPanel ─────────────────────────────────────────────
  const [sheetsData, setSheetsData] = useState<{ daily: SheetRow[]; forecast: SheetRow[] } | null>(null);

  useEffect(() => {
    fetch(`/api/sheets?accountId=${selectedAccountId}`).then(r => r.json()).then(setSheetsData).catch(() => {});
  }, [selectedAccountId]);

  // ── Auto-load Meta Ads data on mount and date/account changes ──────────────
  useEffect(() => {
    if (dateRange === 'custom' && (!customStart || !customEnd)) return;
    let cancelled = false;
    const load = async () => {
      setMetaLoading(true);
      try {
        const params = new URLSearchParams();
        params.set('account_id', selectedAccountId);
        if (dateRange === 'custom' && customStart && customEnd) {
          params.set('since', customStart);
          params.set('until', customEnd);
        } else if (dateRange === 'mtd') {
          const t = new Date();
          const mm = String(t.getMonth() + 1).padStart(2, '0');
          const dd = String(t.getDate()).padStart(2, '0');
          params.set('since', `${t.getFullYear()}-${mm}-01`);
          params.set('until', `${t.getFullYear()}-${mm}-${dd}`);
        } else if (dateRange === 'ytd') {
          const t = new Date();
          const mm = String(t.getMonth() + 1).padStart(2, '0');
          const dd = String(t.getDate()).padStart(2, '0');
          params.set('since', `${t.getFullYear()}-01-01`);
          params.set('until', `${t.getFullYear()}-${mm}-${dd}`);
        } else {
          params.set('date_preset', dateRange);
        }
        const res = await fetch(`/api/meta?${params.toString()}`);
        if (cancelled || !res.ok) return;
        const json = await res.json();
        if (cancelled) return;
        const rows = parseAPIResponse(json, thresholds);
        if (rows.length > 0 && !cancelled) {
          const account = accounts.find(a => a.id === selectedAccountId);
          setAppData({
            current: rows,
            loadedAt: new Date().toISOString(),
            source: 'api',
            accountName: account?.name,
            accountId: selectedAccountId,
          });
        }
      } catch { /* silent — background load */ } finally {
        if (!cancelled) setMetaLoading(false);
      }
    };
    load();
    return () => { cancelled = true; };
  }, [selectedAccountId, fetchKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSetDateRange = (v: string) => {
    setDateRange(v);
    if (v !== 'custom') setFetchKey(k => k + 1);
  };

  const handleSetCustomStart = (v: string) => {
    setCustomStart(v);
    if (v && customEnd) setFetchKey(k => k + 1);
  };

  const handleSetCustomEnd = (v: string) => {
    setCustomEnd(v);
    if (customStart && v) setFetchKey(k => k + 1);
  };

  const dealHealthScore = useMemo(() => {
    if (!sheetsData) return null;
    const parseD = (s: string) => {
      const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/);
      return m ? new Date(2000 + parseInt(m[3]), parseInt(m[1]) - 1, parseInt(m[2])) : null;
    };
    const today = new Date(); today.setHours(23, 59, 59, 999);
    let rows: typeof sheetsData.forecast;
    if (dateRange === 'custom' && customStart && customEnd) {
      const s = new Date(customStart + 'T00:00:00'), e = new Date(customEnd + 'T23:59:59');
      rows = sheetsData.forecast.filter(r => { const d = parseD(r.date); return d && d >= s && d <= e; });
    } else if (dateRange === 'mtd') {
      const first = new Date(today.getFullYear(), today.getMonth(), 1);
      rows = sheetsData.forecast.filter(r => { const d = parseD(r.date); return d && d >= first && d <= today; });
    } else if (dateRange === 'ytd') {
      const first = new Date(today.getFullYear(), 0, 1);
      rows = sheetsData.forecast.filter(r => { const d = parseD(r.date); return d && d >= first && d <= today; });
    } else {
      const days = dateRange === 'last_7d' ? 7 : dateRange === 'last_14d' ? 14 : 30;
      const cutoff = new Date(today); cutoff.setDate(today.getDate() - days);
      rows = sheetsData.forecast.filter(r => { const d = parseD(r.date); return d && d >= cutoff && d <= today; });
    }
    const active = rows.filter(r => r.actuals.spend > 0 || r.snapshot.spend > 0);
    if (active.length === 0) return null;
    let actualSpend = 0, targetSpend = 0, actualFunded = 0, targetFunded = 0;
    for (const r of active) {
      actualSpend += r.actuals.spend; actualFunded += r.actuals.fundedDollars;
      targetSpend += r.snapshot.spend; targetFunded += r.snapshot.fundedDollars;
    }
    if (targetFunded === 0) return null;
    const actualRoas = actualSpend > 0 ? (actualFunded / actualSpend) * 100 : 0;
    const fundedScore = Math.min(50, (actualFunded / targetFunded) * 50);
    const roasScore = Math.min(30, (actualRoas / 200) * 30);
    const spendDiff = targetSpend > 0 ? Math.abs((actualSpend - targetSpend) / targetSpend) * 100 : 100;
    const spendScore = spendDiff <= 10 ? 20 : spendDiff <= 25 ? 10 : 0;
    const score = Math.min(100, Math.round(fundedScore + roasScore + spendScore));
    return { score, fundedScore, roasScore, spendScore, actualFunded, targetFunded, actualRoas, actualSpend, targetSpend, spendDiff };
  }, [sheetsData, dateRange, customStart, customEnd]);

  return (
    <div className="min-h-screen bg-zinc-950">
      {/* ── Single nav bar ────────────────────────────────────────────── */}
      <header className="border-b border-zinc-800 bg-zinc-950/95 backdrop-blur-md sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6">
          <div className="flex items-center h-14 gap-6">

            {/* Left: Logo */}
            <div className="flex items-center gap-2.5 shrink-0">
              <Image src="/logo.png" alt="morpheus" width={28} height={28} className="rounded-lg" />
              <span className="text-white text-base tracking-tight" style={{ fontFamily: "'Graduate', serif" }}>morpheus</span>
            </div>

            {/* Mode switcher — visually separated from logo and tabs */}
            <div className="flex items-center shrink-0 self-stretch">
              <div className="w-px bg-zinc-800 self-stretch mx-3" />
              <div className="flex items-center gap-1.5 bg-zinc-900 border border-zinc-700 rounded-xl p-1.5">
                <button
                  onClick={() => setNavMode('morpheus')}
                  onMouseDown={e => e.preventDefault()}
                  className={`px-4 py-2 text-xs font-bold rounded-lg transition-all ${
                    navMode === 'morpheus'
                      ? 'bg-cyan-500 text-zinc-950 shadow'
                      : 'bg-zinc-800 text-zinc-500 hover:text-zinc-300'
                  }`}
                >
                  morpheus
                </button>
                <button
                  onClick={() => setNavMode('dis')}
                  onMouseDown={e => e.preventDefault()}
                  className={`px-4 py-2 text-xs font-bold rounded-lg transition-all ${
                    navMode === 'dis'
                      ? 'bg-amber-500 text-zinc-950 shadow'
                      : 'bg-zinc-800 text-zinc-500 hover:text-zinc-300'
                  }`}
                >
                  DIS
                </button>
              </div>
              <div className="w-px bg-zinc-800 self-stretch mx-3" />
            </div>

            {/* Center: Tabs — morpheus or DIS */}
            <nav className="flex-1 flex items-center">
              <div className="flex items-center">
                {navMode === 'morpheus' ? (
                  TABS.map(tab => (
                    <button
                      key={tab.id}
                      onClick={() => setActiveTab(tab.id)}
                      onMouseDown={e => e.preventDefault()}
                      className={`px-3 py-1.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                        activeTab === tab.id
                          ? 'text-white bg-zinc-800'
                          : 'text-zinc-500 hover:text-zinc-300'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))
                ) : (
                  DIS_TABS.map(tab => (
                    <button
                      key={tab.id}
                      onClick={() => setDisView(tab.id)}
                      onMouseDown={e => e.preventDefault()}
                      className={`px-3 py-1.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                        disView === tab.id
                          ? 'text-white bg-zinc-800'
                          : 'text-zinc-500 hover:text-zinc-300'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))
                )}
              </div>
            </nav>

            {/* Right: Controls — hidden in DIS mode */}
            <div className="flex items-center gap-1.5 shrink-0">
              {navMode === 'morpheus' && (
                <>
                  {/* Account selector */}
                  <select
                    value={selectedAccountId}
                    onChange={e => handleAccountChange(e.target.value)}
                    className="bg-zinc-800 border border-zinc-700 rounded-lg px-2.5 py-1 text-zinc-300 text-xs focus:outline-none focus:border-cyan-500 cursor-pointer"
                  >
                    {accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>

                  {/* Date range pill */}
                  <DateRangePill
                    dateRange={dateRange}
                    customStart={customStart}
                    customEnd={customEnd}
                    setDateRange={handleSetDateRange}
                    setCustomStart={handleSetCustomStart}
                    setCustomEnd={handleSetCustomEnd}
                  />

                  {/* Meta data loading indicator */}
                  {metaLoading && (
                    <span className="hidden sm:flex items-center gap-1 text-xs text-zinc-500">
                      <svg className="animate-spin w-2.5 h-2.5 shrink-0" fill="none" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                      </svg>
                      Loading…
                    </span>
                  )}
                  {!metaLoading && appData.current.length > 0 && (
                    <span className="hidden sm:flex text-xs text-zinc-600">{appData.current.length} ad sets</span>
                  )}

                  {/* Deal Health Score */}
                  {dealHealthScore !== null && (
                    <div className="relative group hidden sm:flex">
                      <span className={`flex items-center gap-1 text-xs font-medium border rounded-lg px-2 py-1 cursor-default ${
                        dealHealthScore.score >= 80 ? 'text-green-300 bg-green-950/50 border-green-700' :
                        dealHealthScore.score >= 50 ? 'text-amber-300 bg-amber-950/50 border-amber-700' :
                        'text-red-300 bg-red-950/50 border-red-700'
                      }`}>
                        Health: {dealHealthScore.score}
                      </span>
                      <div className="absolute right-0 top-full mt-2 z-50 invisible group-hover:visible opacity-0 group-hover:opacity-100 transition-opacity duration-150 bg-zinc-900 border border-zinc-700 rounded-xl shadow-2xl p-3 min-w-[260px] text-xs pointer-events-none">
                        <div className="text-zinc-200 font-semibold mb-2.5">Deal Health Score: {dealHealthScore.score}/100</div>
                        <div className="space-y-2">
                          <div>
                            <div className="flex justify-between items-center">
                              <span className="text-zinc-400">Funded $ vs Target</span>
                              <span className="text-cyan-300 font-medium">{Math.round(dealHealthScore.fundedScore)}/50</span>
                            </div>
                            <div className="text-zinc-500 text-[10px] mt-0.5">${Math.round(dealHealthScore.actualFunded / 1000)}k of ${Math.round(dealHealthScore.targetFunded / 1000)}k target</div>
                          </div>
                          <div>
                            <div className="flex justify-between items-center">
                              <span className="text-zinc-400">Funded ROAS vs Benchmark</span>
                              <span className="text-cyan-300 font-medium">{Math.round(dealHealthScore.roasScore)}/30</span>
                            </div>
                            <div className="text-zinc-500 text-[10px] mt-0.5">{Math.round(dealHealthScore.actualRoas)}% vs 200% benchmark</div>
                          </div>
                          <div>
                            <div className="flex justify-between items-center">
                              <span className="text-zinc-400">Spend Efficiency</span>
                              <span className="text-cyan-300 font-medium">{dealHealthScore.spendScore}/20</span>
                            </div>
                            <div className="text-zinc-500 text-[10px] mt-0.5">
                              {dealHealthScore.spendDiff <= 25
                                ? `within ${Math.round(dealHealthScore.spendDiff)}% of target`
                                : `${Math.round(dealHealthScore.spendDiff)}% from target`}
                            </div>
                          </div>
                          <div className="border-t border-zinc-700 pt-2 flex justify-between items-center">
                            <span className="text-zinc-300 font-medium">Total</span>
                            <span className="text-zinc-100 font-semibold">{dealHealthScore.score}/100</span>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Key date countdown */}
                  <KeyDateCountdown accountId={selectedAccountId} />

                </>
              )}
            </div>

          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6">

        {/* DIS mode */}
        {navMode === 'dis' && (
          <DISTab view={disView} onViewChange={setDisView} />
        )}

        {/* morpheus mode */}
        {navMode === 'morpheus' && activeTab === 'pacing' && (
          <>
            {/* Pacing sub-nav */}
            <div className="flex items-center gap-1 mb-5 bg-zinc-900 border border-zinc-800 rounded-xl p-1 w-fit">
              <button
                onClick={() => setPacingSubView('cross-channel')}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                  pacingSubView === 'cross-channel'
                    ? 'bg-zinc-700 text-white'
                    : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                Cross-Channel
              </button>
              <button
                onClick={() => setPacingSubView('meta-ads-tracker')}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                  pacingSubView === 'meta-ads-tracker'
                    ? 'bg-zinc-700 text-white'
                    : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                Meta Ads Tracker
              </button>
              <button
                onClick={() => setPacingSubView('snapshot')}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                  pacingSubView === 'snapshot'
                    ? 'bg-zinc-700 text-white'
                    : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                Snapshot
              </button>
            </div>
            {pacingSubView === 'cross-channel' && (
              <PacingTab
                dateRange={dateRange}
                customStart={customStart}
                customEnd={customEnd}
                accountId={selectedAccountId}
                accountName={appData.accountName ?? AD_ACCOUNTS.find(a => a.id === selectedAccountId)?.name ?? ''}
              />
            )}
            {pacingSubView === 'meta-ads-tracker' && (
              <TestTracker
                data={appData}
                thresholds={thresholds}
                onThresholdsChange={setThresholds}
                onDataLoaded={setAppData}
                accountId={selectedAccountId}
                dateRange={dateRange}
                customStart={customStart}
                customEnd={customEnd}
                fetchKey={fetchKey}
              />
            )}
            {/* Snapshot always mounted so state is preserved across sub-view switches */}
            <div className={pacingSubView === 'snapshot' ? '' : 'hidden'}>
              <SnapshotTab sheetsData={sheetsData} stateRef={snapshotStateRef} />
            </div>
          </>
        )}
        {navMode === 'morpheus' && activeTab === 'partnerships' && (
          <PartnershipsTab
            dateRange={dateRange}
            customStart={customStart}
            customEnd={customEnd}
            accountId={selectedAccountId}
          />
        )}
        {navMode === 'morpheus' && activeTab === 'ivanbot' && (
          <IvanBot
            data={appData}
            thresholds={thresholds}
            dateRange={dateRange}
            customStart={customStart}
            customEnd={customEnd}
          />
        )}
        {navMode === 'morpheus' && activeTab === 'clienthub' && (
          <ClientHub
            data={appData}
            accounts={accounts}
          />
        )}
      </main>

      {/* Footer */}
      <footer className="border-t border-zinc-800 mt-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 flex items-center justify-between text-xs text-zinc-600">
          <span>morpheus — Powered by DealMaker</span>
          <span>Powered by Claude AI</span>
        </div>
      </footer>
    </div>
  );
}
