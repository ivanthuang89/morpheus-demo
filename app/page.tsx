'use client';

import { useState, useEffect, useRef } from 'react';
import Image from 'next/image';
import { Bot, BookOpen } from 'lucide-react';
import { AppData, ThresholdSettings, DEFAULT_THRESHOLDS } from '@/lib/types';
import { SheetRow } from '@/lib/sheets';
import { getKeyDates } from '@/lib/clientDocs';
import { AD_ACCOUNTS } from '@/lib/accounts';
import TestTracker from '@/components/TestTracker';
import IvanBot from '@/components/IvanBot';
import ClientHub from '@/components/ClientHub';
import ActionsQueue from '@/components/ActionsQueue';
import PacingTab from '@/components/PacingTab';
import AlertPanel from '@/components/AlertPanel';

type Tab = 'tracker' | 'pacing' | 'actions' | 'ivanbot' | 'clienthub';

const TABS: { id: Tab; label: string; icon: React.ReactNode }[] = [
  {
    id: 'pacing',
    label: 'Pacing',
    icon: (
      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
      </svg>
    ),
  },
  {
    id: 'tracker',
    label: 'Meta Ads Tracker',
    icon: (
      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
      </svg>
    ),
  },
  {
    id: 'actions',
    label: 'Actions',
    icon: (
      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
      </svg>
    ),
  },
  {
    id: 'ivanbot',
    label: 'Agents',
    icon: <Bot className="w-4 h-4" />,
  },
  {
    id: 'clienthub',
    label: 'Client Hub',
    icon: <BookOpen className="w-4 h-4" />,
  },
];

// ── Date Range Selector (global, rendered in nav bar) ─────────────────────────

const DATE_BUTTONS = [
  { label: '7d',     value: 'last_7d'  },
  { label: '14d',    value: 'last_14d' },
  { label: '30d',    value: 'last_30d' },
  { label: 'MTD',    value: 'mtd'      },
  { label: 'Custom', value: 'custom'   },
] as const;

interface DateRangeSelectorGlobalProps {
  dateRange: string;
  customStart: string;
  customEnd: string;
  setDateRange: (v: string) => void;
  setCustomStart: (v: string) => void;
  setCustomEnd: (v: string) => void;
}

function DateRangeSelectorGlobal({
  dateRange, customStart, customEnd,
  setDateRange, setCustomStart, setCustomEnd,
}: DateRangeSelectorGlobalProps) {
  const endDateRef = useRef<HTMLInputElement>(null);

  const handleStartChange = (v: string) => {
    setCustomStart(v);
    if (v) {
      // Small timeout to let React flush the state before focusing
      setTimeout(() => endDateRef.current?.showPicker?.(), 50);
    }
  };

  return (
    <div className="flex items-center gap-1.5">
      {DATE_BUTTONS.map(btn => (
        <button
          key={btn.value}
          onClick={() => setDateRange(btn.value)}
          onMouseDown={e => e.preventDefault()}
          className={`px-2.5 py-1 rounded text-xs font-medium border transition-colors ${
            dateRange === btn.value
              ? 'bg-cyan-900 text-cyan-300 border-cyan-700'
              : 'bg-zinc-800 text-zinc-400 border-zinc-700 hover:text-zinc-200 hover:border-zinc-600'
          }`}
        >
          {btn.label}
        </button>
      ))}
      {dateRange === 'custom' && (
        <div className="flex items-center gap-1.5 ml-1">
          <input
            type="date"
            value={customStart}
            onChange={e => handleStartChange(e.target.value)}
            className="bg-zinc-800 border border-zinc-700 rounded px-2 py-1 text-xs text-white focus:outline-none focus:border-cyan-500"
            style={{ colorScheme: 'dark' }}
          />
          <span className="text-zinc-600 text-xs">—</span>
          <input
            ref={endDateRef}
            type="date"
            value={customEnd}
            onChange={e => setCustomEnd(e.target.value)}
            className="bg-zinc-800 border border-zinc-700 rounded px-2 py-1 text-xs text-white focus:outline-none focus:border-cyan-500"
            style={{ colorScheme: 'dark' }}
          />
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
  if (!upcoming) {
    return (
      <span className="flex items-center gap-1.5 text-xs text-zinc-500 bg-zinc-800 border border-zinc-700 rounded-full px-3 py-1">
        ⏱ Closed
      </span>
    );
  }
  const days = Math.ceil((new Date(upcoming.value + 'T00:00:00').getTime() - today.getTime()) / 86400000);
  const color = days <= 3 ? 'text-red-300 bg-red-950/50 border-red-700'
    : days <= 7 ? 'text-amber-300 bg-amber-950/50 border-amber-700'
    : 'text-cyan-300 bg-cyan-950/50 border-cyan-700';
  return (
    <span className={`flex items-center gap-1.5 text-xs font-medium border rounded-full px-3 py-1 ${color}`}>
      ⏱ {upcoming.label} — {days}d
    </span>
  );
}

export default function Home() {
  const [activeTab, setActiveTab] = useState<Tab>('pacing');
  const [appData, setAppData] = useState<AppData>({ current: [] });
  const [thresholds, setThresholds] = useState<ThresholdSettings>(DEFAULT_THRESHOLDS);

  // ── Global account selector ────────────────────────────────────────────────
  const [selectedAccountId, setSelectedAccountId] = useState<string>(AD_ACCOUNTS[0].id);

  const handleAccountChange = (accountId: string) => {
    setSelectedAccountId(accountId);
    const account = AD_ACCOUNTS.find(a => a.id === accountId);
    // Immediately update context for all tabs; Meta rows cleared until TestTracker re-fetches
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
    fetch('/api/sheets').then(r => r.json()).then(setSheetsData).catch(() => {});
  }, []);

  const handleSetDateRange = (v: string) => {
    setDateRange(v);
    // Only increment fetchKey for non-custom ranges (custom waits for both dates)
    if (v !== 'custom') setFetchKey(k => k + 1);
  };

  const handleSetCustomStart = (v: string) => {
    setCustomStart(v);
    // Trigger re-fetch once both dates are set
    if (v && customEnd) setFetchKey(k => k + 1);
  };

  const handleSetCustomEnd = (v: string) => {
    setCustomEnd(v);
    if (customStart && v) setFetchKey(k => k + 1);
  };

  const dataCount = appData.current.length;

  return (
    <div className="min-h-screen bg-zinc-950">
      {/* Header */}
      <header className="border-b border-zinc-800 bg-zinc-950/80 backdrop-blur-md sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6">
          <div className="flex items-center justify-between h-14">
            {/* Logo */}
            <div className="flex items-center gap-3">
              <Image src="/logo.png" alt="morpheus" width={32} height={32} className="rounded-lg" />
              <div>
                <span className="text-white text-lg tracking-tight" style={{ fontFamily: "'Graduate', serif" }}>morpheus</span>
              </div>
            </div>

            {/* Status */}
            <div className="flex items-center gap-3">
              {dataCount > 0 && (
                <div className="flex items-center gap-1.5">
                  <div className="w-1.5 h-1.5 bg-green-400 rounded-full animate-pulse"></div>
                  <span className="text-xs text-zinc-500 hidden sm:block">{dataCount} ad sets loaded</span>
                  <span className="text-xs text-zinc-500 sm:hidden">{dataCount}</span>
                </div>
              )}
              {appData.loadedAt && (
                <span className="text-xs text-zinc-600 hidden md:block">
                  {new Date(appData.loadedAt).toLocaleTimeString()}
                </span>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* Tab Navigation */}
      <div className="border-b border-zinc-800 bg-zinc-950/80 backdrop-blur-md sticky top-14 z-40">
        <div className="max-w-7xl mx-auto px-4 sm:px-6">
          <div className="flex items-center justify-between">
            <nav className="flex gap-1">
              {TABS.map(tab => (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  onMouseDown={e => e.preventDefault()}
                  className={`flex items-center gap-2 px-4 py-3.5 text-sm font-medium border-b-2 transition-[color,border-color] duration-200 ${
                    activeTab === tab.id
                      ? 'border-cyan-400 text-cyan-400'
                      : 'border-transparent text-zinc-500 hover:text-zinc-300 hover:border-zinc-600'
                  }`}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                  {tab.id === 'tracker' && dataCount > 0 && (
                    <span className="bg-blue-600 text-white text-xs px-1.5 py-0.5 rounded-full">{dataCount}</span>
                  )}
                </button>
              ))}
            </nav>
            {/* Global account selector + date range + key date + alerts */}
            <div className="py-2 flex items-center gap-2">
              {/* Account selector */}
              <select
                value={selectedAccountId}
                onChange={e => handleAccountChange(e.target.value)}
                className="bg-zinc-800 border border-zinc-700 rounded-lg px-2.5 py-1 text-white text-xs focus:outline-none focus:border-cyan-500 cursor-pointer"
              >
                {AD_ACCOUNTS.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
              <div className="w-px h-4 bg-zinc-700" />
              {selectedAccountId && <KeyDateCountdown accountId={selectedAccountId} />}
              <DateRangeSelectorGlobal
                dateRange={dateRange}
                customStart={customStart}
                customEnd={customEnd}
                setDateRange={handleSetDateRange}
                setCustomStart={handleSetCustomStart}
                setCustomEnd={handleSetCustomEnd}
              />
              <AlertPanel
                sheetsData={sheetsData}
                accountId={appData.accountId}
                accountName={appData.accountName}
                dateRange={dateRange}
                customStart={customStart}
                customEnd={customEnd}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6">
        {activeTab === 'tracker' && (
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
        {activeTab === 'pacing' && (
          <PacingTab
            dateRange={dateRange}
            customStart={customStart}
            customEnd={customEnd}
          />
        )}
        {activeTab === 'actions' && (
          <ActionsQueue
            data={appData}
            thresholds={thresholds}
            dateRange={dateRange}
            customStart={customStart}
            customEnd={customEnd}
          />
        )}
        {activeTab === 'ivanbot' && (
          <IvanBot
            data={appData}
            thresholds={thresholds}
            dateRange={dateRange}
            customStart={customStart}
            customEnd={customEnd}
          />
        )}
        {activeTab === 'clienthub' && (
          <ClientHub
            data={appData}
            thresholds={thresholds}
            dateRange={dateRange}
            customStart={customStart}
            customEnd={customEnd}
          />
        )}
      </main>

      {/* Footer */}
      <footer className="border-t border-zinc-800 mt-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 flex items-center justify-between text-xs text-zinc-600">
          <span>morpheus — Meta Paid Media Performance</span>
          <span>Powered by Claude AI</span>
        </div>
      </footer>
    </div>
  );
}
