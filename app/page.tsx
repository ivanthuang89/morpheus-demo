'use client';

import { Sora } from 'next/font/google';
import { useState, useEffect, useRef, useMemo } from 'react';

// Wordmark-only display font — scoped to the header's "morpheus." treatment via
// sora.className, not applied app-wide (body keeps its own Inter stack in globals.css).
const sora = Sora({ subsets: ['latin'], weight: ['300', '700'] });
import Image from 'next/image';
import { Bot, BookOpen, ChevronDown } from 'lucide-react';
import { AppData, ThresholdSettings, DEFAULT_THRESHOLDS } from '@/lib/types';
import { PAID_MEDIA_ENABLED } from '@/lib/flags';
import { SheetRow, type AccountConfig } from '@/lib/sheets';
import { getKeyDates } from '@/lib/clientDocs';
import { AD_ACCOUNTS } from '@/lib/accounts';
import { parseAPIResponse } from '@/lib/parseData';
import TestTracker from '@/components/TestTracker';
import IvanBot from '@/components/IvanBot';
import FloatingDocUpload from '@/components/FloatingDocUpload';
import PacingTab from '@/components/PacingTab';
import SnapshotTab, { type SnapshotSavedState } from '@/components/SnapshotTab';
import PartnershipsTab from '@/components/PartnershipsTab';
import DISTab, { type DISView } from '@/components/DISTab';
import NewBizTab from '@/components/NewBizTab';
import OverviewTab from '@/components/OverviewTab';
import { Button, SearchableSelect, TabGroup } from '@/components/ds';
import { UrlStateProvider, useDeepLink } from '@/lib/urlState';
import { isDemoMode } from '@/lib/demo';

type NavMode = 'morpheus' | 'dis';
type Tab = 'overview' | 'pacing' | 'ivanbot';
type PacingSubView = 'cross-channel' | 'meta-ads-tracker' | 'snapshot';
// Publisher Hub view — DISView plus the Placement Performance tab (moved here from Paid Media,
// no longer inherits its issuer from the Portfolio Overview context) and New Biz (its own
// sibling tab per the New Biz Command Center port spec Part A1 — not nested inside DISTab).
type PubHubView = DISView | 'ad-network' | 'new-biz';

const TABS: { id: Tab; label: string }[] = [
  { id: 'overview',     label: 'Overview' },
  { id: 'pacing',       label: 'Pacing' },
  { id: 'ivanbot',      label: 'Agents' },
];

const DIS_TABS: { id: PubHubView; label: string }[] = [
  { id: 'library',        label: 'Newsletter Library' },
  { id: 'ad-network',     label: 'Placement Performance' },
  { id: 'content-repo',   label: 'Content Repository' },
  { id: 'agents',         label: 'Planning Agent' },
  { id: 'matchmaker',     label: 'DIS' },
  { id: 'new-biz',        label: 'Pipeline' },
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

// ── Single month grid, shared by both sides of the range calendar ───────────
function MonthGrid({
  year, month, todayIso, draftStart, draftEnd, hoverIso,
  onDayClick, onDayHover,
}: {
  year: number; month: number; todayIso: string;
  draftStart: string | null; draftEnd: string | null; hoverIso: string | null;
  onDayClick: (iso: string) => void;
  onDayHover: (iso: string | null) => void;
}) {
  const toIso = (y: number, m: number, d: number) =>
    `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const firstDow    = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells: (number | null)[] = [
    ...Array(firstDow).fill(null),
    ...Array.from({ length: daysInMonth }, (_, i) => i + 1),
  ];
  // While only the start is picked, preview the range out to whatever day is hovered.
  const previewEnd = draftStart && !draftEnd && hoverIso && hoverIso > draftStart ? hoverIso : null;
  const rangeEnd = draftEnd || previewEnd;

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 1 }}>
      {cells.map((d, i) => {
        if (d === null) return <div key={i} />;
        const iso        = toIso(year, month, d);
        const isEndpoint = iso === draftStart || iso === draftEnd || iso === previewEnd;
        const inRange    = !!(draftStart && rangeEnd && iso > draftStart && iso < rangeEnd);
        const isToday    = iso === todayIso;
        return (
          <button
            key={i}
            onMouseDown={e => e.preventDefault()}
            onMouseEnter={() => onDayHover(iso)}
            onClick={() => onDayClick(iso)}
            style={{
              fontSize: 11,
              padding: '4px 0',
              textAlign: 'center',
              borderRadius: 4,
              border: isToday && !isEndpoint ? '1px solid #1a4a5a' : '1px solid transparent',
              background: isEndpoint ? '#0e7490' : inRange ? '#082f49' : 'transparent',
              color: isEndpoint ? '#f0f9ff' : inRange ? '#7dd3fc' : '#a0b4c4',
              cursor: 'pointer',
            }}
          >
            {d}
          </button>
        );
      })}
    </div>
  );
}

const MONTH_NAMES = ['January','February','March','April','May','June','July','August','September','October','November','December'];

// One calendar pane (header + nav + grid) — used twice, side by side, in RangeCalendar.
function CalendarPane({
  year, month, onNav, ...gridProps
}: {
  year: number; month: number; onNav: (dir: -1 | 1) => void;
} & Omit<Parameters<typeof MonthGrid>[0], 'year' | 'month'>) {
  const navBtn: React.CSSProperties = {
    background: 'none', border: 'none', cursor: 'pointer', color: '#8899aa',
    fontSize: 15, padding: '2px 8px', borderRadius: 4, lineHeight: 1,
  };
  return (
    <div style={{ width: 208 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
        <button style={navBtn} onMouseDown={e => e.preventDefault()} onClick={() => onNav(-1)}>‹</button>
        <span style={{ fontSize: 12, fontWeight: 600, color: '#e2e8f0' }}>{MONTH_NAMES[month]} {year}</span>
        <button style={navBtn} onMouseDown={e => e.preventDefault()} onClick={() => onNav(1)}>›</button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', marginBottom: 3 }}>
        {['S','M','T','W','T','F','S'].map((d, i) => (
          <div key={i} style={{ fontSize: 9, color: '#3d5a6a', textAlign: 'center' }}>{d}</div>
        ))}
      </div>
      <MonthGrid year={year} month={month} {...gridProps} />
    </div>
  );
}

// ── Two-month range calendar — left pane picks the start, right pane picks the
// end (Google Analytics / old Snapshot pattern). Start and end are both freely
// re-pickable: clicking before a completed range starts a new one from scratch.
function RangeCalendar({
  customStart, customEnd, onApply, onClose,
}: {
  customStart: string; customEnd: string;
  onApply: (start: string, end: string) => void;
  onClose: () => void;
}) {
  const today = new Date();
  const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const lastMonth = new Date(today.getFullYear(), today.getMonth() - 1, 1);
  const leftInit  = customStart ? new Date(customStart + 'T00:00:00') : lastMonth;
  const rightInit = customEnd   ? new Date(customEnd   + 'T00:00:00') : today;

  const [leftYear,   setLeftYear]   = useState(leftInit.getFullYear());
  const [leftMonth,  setLeftMonth]  = useState(leftInit.getMonth());
  const [rightYear,  setRightYear]  = useState(rightInit.getFullYear());
  const [rightMonth, setRightMonth] = useState(rightInit.getMonth());
  const [draftStart, setDraftStart] = useState<string | null>(customStart || null);
  const [draftEnd,   setDraftEnd]   = useState<string | null>(customEnd || null);
  const [hoverIso,   setHoverIso]   = useState<string | null>(null);
  const navCooldown = useRef(false);

  const shiftMonth = (
    setYear: (fn: (y: number) => number) => void,
    setMonth: (fn: (m: number) => number) => void,
    dir: -1 | 1,
  ) => {
    // Debounce: ignore rapid double-clicks on nav arrows
    if (navCooldown.current) return;
    navCooldown.current = true;
    setTimeout(() => { navCooldown.current = false; }, 100);
    setMonth(m => {
      const next = m + dir;
      if (next < 0)  { setYear(y => y - 1); return 11; }
      if (next > 11) { setYear(y => y + 1); return 0; }
      return next;
    });
  };

  const handleDayClick = (iso: string) => {
    if (!draftStart || draftEnd) {
      // Nothing picked yet, or a complete range already exists — start over.
      setDraftStart(iso);
      setDraftEnd(null);
    } else if (iso >= draftStart) {
      setDraftEnd(iso);
    } else {
      // Clicked before the current start — treat as the new start.
      setDraftStart(iso);
      setDraftEnd(null);
    }
  };

  const fmt = (iso: string) => {
    const d = new Date(iso + 'T00:00:00');
    return `${d.toLocaleString('default', { month: 'short' })} ${d.getDate()}`;
  };
  const rangeLabel = draftStart && draftEnd ? `${fmt(draftStart)} – ${fmt(draftEnd)}`
    : draftStart ? `${fmt(draftStart)} — click an end date`
    : 'Click a start date';

  const gridProps = { todayIso, draftStart, draftEnd, hoverIso, onDayClick: handleDayClick, onDayHover: setHoverIso };
  const canApply = !!(draftStart && draftEnd);
  const applyBtn: React.CSSProperties = {
    fontSize: 11, padding: '4px 10px', borderRadius: 6, border: 'none',
    background: canApply ? '#0e7490' : '#27272a',
    color: canApply ? '#f0f9ff' : '#5a7a8a',
    cursor: canApply ? 'pointer' : 'default',
  };

  return (
    <div style={{ padding: '10px 12px', borderTop: '1px solid #27272a', userSelect: 'none' }} onMouseLeave={() => setHoverIso(null)}>
      <p style={{ fontSize: 10, color: '#5a7a8a', textAlign: 'center', marginBottom: 8, minHeight: 14 }}>
        {rangeLabel}
      </p>
      <div style={{ display: 'flex', gap: 16 }}>
        <CalendarPane year={leftYear} month={leftMonth} onNav={dir => shiftMonth(setLeftYear, setLeftMonth, dir)} {...gridProps} />
        <CalendarPane year={rightYear} month={rightMonth} onNav={dir => shiftMonth(setRightYear, setRightMonth, dir)} {...gridProps} />
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 10 }}>
        <button
          onMouseDown={e => e.preventDefault()}
          onClick={onClose}
          style={{ fontSize: 11, padding: '4px 10px', borderRadius: 6, border: '1px solid #27272a', background: 'transparent', color: '#a0b4c4', cursor: 'pointer' }}
        >
          Cancel
        </button>
        <button
          onMouseDown={e => e.preventDefault()}
          disabled={!canApply}
          onClick={() => { if (draftStart && draftEnd) onApply(draftStart, draftEnd); }}
          style={applyBtn}
        >
          Apply
        </button>
      </div>
    </div>
  );
}

function DateRangePill({ dateRange, customStart, customEnd, setDateRange, setCustomStart, setCustomEnd }: DateRangePillProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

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
            <RangeCalendar
              customStart={customStart}
              customEnd={customEnd}
              onApply={(start, end) => {
                setCustomStart(start);
                setCustomEnd(end);
                setOpen(false);
              }}
              onClose={() => setOpen(false)}
            />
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

interface HomeInnerProps {
  navMode: NavMode;
  setNavMode: (m: NavMode) => void;
  disView: PubHubView;
  setDisView: (v: PubHubView) => void;
  activeTab: Tab;
  setActiveTab: (t: Tab) => void;
}

// ── Platform Intelligence Panel (demo-only replacement for Meta Ads Tracker) ──
// Shows a realistic ad set breakdown across Meta, Google, and AppLovin using
// static fixture data so the Pacing tab's third sub-view isn't empty in demo mode.

interface PlatformAdSet {
  platform: string; campaign: string; adSet: string;
  spend: number; roas: number; cpa: number; starts: number; funded: number;
  status: 'Scale' | 'Monitor' | 'Cut';
}

const PLATFORM_AD_SETS: PlatformAdSet[] = [
  { platform: 'Meta', campaign: 'Prospecting — Broad', adSet: 'Investors 35-54 | Lookalike 1%', spend: 18420, roas: 812, cpa: 184, starts: 1240, funded: 100, status: 'Scale' },
  { platform: 'Meta', campaign: 'Prospecting — Broad', adSet: 'Finance Interest | 45-65', spend: 14880, roas: 748, cpa: 212, starts: 980, funded: 70, status: 'Scale' },
  { platform: 'Meta', campaign: 'Retargeting — Warm', adSet: 'Page Visitors 30d | All', spend: 9640, roas: 1120, cpa: 128, starts: 820, funded: 75, status: 'Scale' },
  { platform: 'Meta', campaign: 'Retargeting — Warm', adSet: 'Video Viewers 50% | 30d', spend: 7210, roas: 940, cpa: 156, starts: 610, funded: 46, status: 'Monitor' },
  { platform: 'Meta', campaign: 'Prospecting — Broad', adSet: 'Small Biz Owners | 40-60', spend: 6480, roas: 580, cpa: 268, starts: 440, funded: 24, status: 'Monitor' },
  { platform: 'Meta', campaign: 'Prospecting — Interest', adSet: 'Crypto / Stocks | 30-55', spend: 4820, roas: 390, cpa: 388, starts: 310, funded: 12, status: 'Cut' },
  { platform: 'Google', campaign: 'Brand Search', adSet: '[Brand] Exact Match', spend: 3240, roas: 1480, cpa: 94, starts: 480, funded: 34, status: 'Scale' },
  { platform: 'Google', campaign: 'Non-Brand Search', adSet: 'Reg A+ Invest Keywords', spend: 5820, roas: 720, cpa: 198, starts: 560, funded: 29, status: 'Scale' },
  { platform: 'Google', campaign: 'Non-Brand Search', adSet: 'Crowdfunding General', spend: 4410, roas: 510, cpa: 282, starts: 390, funded: 16, status: 'Monitor' },
  { platform: 'Google', campaign: 'Display — Prospecting', adSet: 'Finance Sites Contextual', spend: 2980, roas: 340, cpa: 448, starts: 210, funded: 7, status: 'Cut' },
  { platform: 'AppLovin', campaign: 'Evergreen — All Devices', adSet: 'Finance Apps | iOS', spend: 4120, roas: 680, cpa: 224, starts: 390, funded: 18, status: 'Monitor' },
  { platform: 'AppLovin', campaign: 'Evergreen — All Devices', adSet: 'Investment Apps | Android', spend: 2860, roas: 590, cpa: 258, starts: 280, funded: 11, status: 'Monitor' },
];

function PlatformIntelligencePanel({ accountId, accounts }: { accountId: string; accounts: { id: string; name: string }[] }) {
  const accountName = accounts.find(a => a.id === accountId)?.name ?? 'Demo Issuer';
  const [platform, setPlatform] = React.useState<string>('All');
  const [status, setStatus] = React.useState<string>('All');
  const platforms = ['All', 'Meta', 'Google', 'AppLovin'];
  const statuses = ['All', 'Scale', 'Monitor', 'Cut'];
  const statusColor = (s: string) => s === 'Scale' ? 'text-emerald-400' : s === 'Cut' ? 'text-red-400' : 'text-amber-400';
  const statusBg = (s: string) => s === 'Scale' ? 'bg-emerald-900/40 border-emerald-700/40' : s === 'Cut' ? 'bg-red-900/40 border-red-700/40' : 'bg-amber-900/40 border-amber-700/40';

  const rows = PLATFORM_AD_SETS.filter(r =>
    (platform === 'All' || r.platform === platform) &&
    (status === 'All' || r.status === status)
  );

  const totSpend = rows.reduce((s, r) => s + r.spend, 0);
  const totFunded = rows.reduce((s, r) => s + r.funded, 0);
  const blendedRoas = totSpend > 0 ? rows.reduce((s, r) => s + r.spend * r.roas, 0) / totSpend : 0;

  const fmtC = (n: number) => '$' + Math.round(n).toLocaleString();
  const fmtR = (n: number) => n.toFixed(0) + '%';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-white">Platform Intelligence</h2>
          <p className="text-xs text-zinc-500 mt-0.5">{accountName} · Ad set performance by platform and audience</p>
        </div>
        <div className="flex gap-2">
          <div className="flex gap-1 bg-zinc-900 border border-zinc-800 rounded-lg p-1">
            {platforms.map(p => (
              <button key={p} onClick={() => setPlatform(p)}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors ${platform === p ? 'bg-zinc-700 text-white' : 'text-zinc-500 hover:text-zinc-300'}`}>{p}</button>
            ))}
          </div>
          <div className="flex gap-1 bg-zinc-900 border border-zinc-800 rounded-lg p-1">
            {statuses.map(s => (
              <button key={s} onClick={() => setStatus(s)}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors ${status === s ? 'bg-zinc-700 text-white' : 'text-zinc-500 hover:text-zinc-300'}`}>{s}</button>
            ))}
          </div>
        </div>
      </div>

      {/* KPI rail */}
      <div className="grid grid-cols-3 gap-3">
        {[
          { label: 'Total Spend', value: fmtC(totSpend) },
          { label: 'Blended ROAS', value: fmtR(blendedRoas) },
          { label: 'Funded Investors', value: totFunded.toLocaleString() },
        ].map(k => (
          <div key={k.label} className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
            <p className="text-xs text-zinc-500 mb-1">{k.label}</p>
            <p className="text-2xl font-bold text-white">{k.value}</p>
          </div>
        ))}
      </div>

      {/* Ad set table */}
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-zinc-800">
              <th className="text-left px-4 py-3 text-xs font-semibold text-zinc-500 uppercase tracking-wide">Platform / Ad Set</th>
              <th className="text-right px-4 py-3 text-xs font-semibold text-zinc-500 uppercase tracking-wide">Spend</th>
              <th className="text-right px-4 py-3 text-xs font-semibold text-zinc-500 uppercase tracking-wide">ROAS</th>
              <th className="text-right px-4 py-3 text-xs font-semibold text-zinc-500 uppercase tracking-wide">CPA</th>
              <th className="text-right px-4 py-3 text-xs font-semibold text-zinc-500 uppercase tracking-wide">Funded</th>
              <th className="text-center px-4 py-3 text-xs font-semibold text-zinc-500 uppercase tracking-wide">Rec</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800">
            {rows.map((r, i) => (
              <tr key={i} className="hover:bg-zinc-800/50 transition-colors">
                <td className="px-4 py-3">
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 shrink-0">{r.platform}</span>
                    <div>
                      <p className="text-white font-medium text-xs leading-tight">{r.adSet}</p>
                      <p className="text-zinc-500 text-[11px]">{r.campaign}</p>
                    </div>
                  </div>
                </td>
                <td className="px-4 py-3 text-right text-zinc-300 tabular-nums">{fmtC(r.spend)}</td>
                <td className="px-4 py-3 text-right tabular-nums">
                  <span className={r.roas >= 700 ? 'text-emerald-400' : r.roas >= 500 ? 'text-amber-400' : 'text-red-400'}>{fmtR(r.roas)}</span>
                </td>
                <td className="px-4 py-3 text-right text-zinc-300 tabular-nums">{fmtC(r.cpa)}</td>
                <td className="px-4 py-3 text-right text-zinc-300 tabular-nums">{r.funded}</td>
                <td className="px-4 py-3 text-center">
                  <span className={`text-[10px] font-bold px-2 py-0.5 rounded border ${statusBg(r.status)} ${statusColor(r.status)}`}>{r.status}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && (
          <div className="text-center py-10 text-zinc-600 text-sm">No ad sets match the current filters.</div>
        )}
      </div>
    </div>
  );
}

// Outer wrapper — owns just enough state (navMode/disView/activeTab) to compute which
// URL-state "scope" is active, so it can mount UrlStateProvider as a genuine ancestor of
// HomeInner (which needs to consume it via useUrlState/useDeepLink). Everything else stays in
// HomeInner, unchanged.
export default function Home() {
  const [navMode, setNavMode] = useState<NavMode>('dis');
  const [disView, setDisView] = useState<PubHubView>('library');
  const [activeTab, setActiveTab] = useState<Tab>('overview');
  const activeScope = navMode === 'dis'
    ? (disView === 'ad-network' ? 'placement-performance'
      : disView === 'library' ? 'newsletter'
      : disView === 'content-repo' ? 'content-repo'
      : disView === 'matchmaker' ? 'dis'
      : disView === 'new-biz' ? 'new-biz'
      : null)
    : activeTab === 'pacing' ? 'pacing'
    : null;
  return (
    <UrlStateProvider activeScope={activeScope}>
      <HomeInner navMode={navMode} setNavMode={setNavMode} disView={disView} setDisView={setDisView} activeTab={activeTab} setActiveTab={setActiveTab} />
    </UrlStateProvider>
  );
}

function HomeInner({ navMode, setNavMode, disView, setDisView, activeTab, setActiveTab }: HomeInnerProps) {
  // 'ad-network'/'placement-performance' is deliberately NOT resolved synchronously here,
  // unlike the other tab values — it's the only PubHubView that flips a boolean used to decide
  // which of two SIBLING divs gets CSS-hidden (see the two `disView === 'ad-network'` checks
  // near the render below). That boolean is 'false' on the server (which always renders the
  // 'library' default) — resolving it to 'true' in this lazy initializer would make the
  // client's very first render disagree with the server-rendered HTML on that className, and
  // React's hydration reconciler does not patch attribute-only mismatches like this (logs "This
  // won't be patched up" and leaves the stale server className in the DOM even though internal
  // state is already correct) — verified live: the tab silently stuck on Newsletter Library
  // despite disView actually being 'ad-network'. The other tab values above don't hit this: for
  // them the "is this ad-network" boolean is false on both server and client, so there's no
  // flip to mismatch on. Deferring ad-network/placement-performance to the mount effect below
  // (which calls setDisView after hydration) turns it into a genuine post-mount state
  // transition instead of a hydration diff, which DOES correctly re-render.
  // Always 'library' on the very first render (both server and client) — every non-'library'
  // tab value here is a boolean flip against the server's default for the nav button's own
  // `disView === tab.id` active-class check (see the DIS_TABS nav render below), and React's
  // hydration reconciler does not patch that class of attribute-only mismatch (same "won't be
  // patched up" issue as the ad-network wrapper div bug above). Resolving any tab value here
  // synchronously left the nav bar stuck highlighting
  // "Newsletter Library" while the correct view rendered underneath it, confirmed live for a
  // `?tab=dis-agents` deep link. The mount effect below already handles every tab value as a
  // genuine post-mount state transition, which does correctly re-render — so it's the only
  // place this needs to be resolved now. (disView/setDisView are now owned by the outer Home
  // wrapper and passed down as props — see HomeInnerProps above — so UrlStateProvider can sit
  // between them as a genuine ancestor of this component.)
  // DISTab's own `view` prop only knows about its 4 internal sub-tabs, not 'ad-network'
  // (that one renders as DISTab's sibling, not inside it — see the two CSS-hidden blocks
  // below). DISTab stays mounted even while Placement Performance is active, so it still
  // needs SOME valid view while disView is 'ad-network' — this tracks whichever of its own
  // sub-tabs was last active, so coming back lands where you left off instead of snapping
  // to a hardcoded default.
  // 'new-biz' is the same kind of sibling-of-DISTab case as 'ad-network' — it also isn't one of
  // DISTab's own 4 internal sub-tabs, so it's excluded from this ref the same way.
  const lastDisSubViewRef = useRef<DISView>(disView === 'ad-network' || disView === 'new-biz' ? 'library' : disView);
  if (disView !== 'ad-network' && disView !== 'new-biz') lastDisSubViewRef.current = disView;
  const [disLibraryResetKey, setDisLibraryResetKey] = useState(0);
  const [disInitialPublisher, setDisInitialPublisher] = useState<string | null>(null);
  // activeTab/setActiveTab are now owned by the outer Home wrapper and passed down as props
  // (see HomeInnerProps above) — UrlStateProvider needs navMode/disView/activeTab to compute
  // activeScope, so it has to sit between Home and HomeInner as a genuine ancestor.
  const [pacingSubView, setPacingSubView] = useState<PacingSubView>('cross-channel');
  const [appData, setAppData] = useState<AppData>({ current: [] });
  const [thresholds, setThresholds] = useState<ThresholdSettings>(DEFAULT_THRESHOLDS);
  const [metaLoading, setMetaLoading] = useState(false);
  const snapshotStateRef = useRef<SnapshotSavedState | null>(null);

  // ── Dynamic accounts — start with hardcoded, replace when sheet loads ────────
  const [accounts, setAccounts] = useState<AccountConfig[]>(AD_ACCOUNTS);
  // Top-spending accounts (last 7 days), highest first, per the API's one Looker call —
  // undefined while that's still resolving, [] if it resolved but found nothing (Looker
  // error/no spend at all). Placement Performance's "pick an issuer" empty state uses this
  // to prioritize its quick-select buttons toward accounts with active current spend,
  // falling back to an alphabetical slice while this hasn't resolved yet or came back empty
  // — it is NOT used to auto-select an issuer; landing here always shows the picker.
  const [topSpendAccountIds, setTopSpendAccountIds] = useState<string[] | undefined>(undefined);
  useEffect(() => {
    fetch('/api/accounts', { cache: 'no-store' })
      .then(r => r.ok ? r.json() : null)
      .then((data: { accounts: AccountConfig[]; topSpendAccountIds: string[] } | null) => {
        if (data?.accounts?.length) setAccounts(data.accounts);
        setTopSpendAccountIds(data?.topSpendAccountIds ?? []);
      })
      .catch(() => setTopSpendAccountIds([])); // silent fallback — hardcoded accounts remain
  }, []);

  // ── Global account selector ────────────────────────────────────────────────
  const [selectedAccountId, setSelectedAccountId] = useState<string>(AD_ACCOUNTS[0].id);
  const [accountContextActive, setAccountContextActive] = useState(false);

  // ── Publisher Hub Placement Performance issuer selector — local to the hub, no longer
  // inherited from the Portfolio Overview account context. Set once, the first time the tab
  // is opened, to (in priority order): a URL deep-link (pp_issuer, via the shared UrlState
  // layer — aliases the old bare `issuer` param so the live Frontieras closing link keeps
  // working), or the Portfolio Overview selection if the user arrived with one active.
  // Otherwise stays null deliberately — landing cold shows the "pick an issuer" empty state
  // rather than auto-loading an account the user has no relation to.
  const [hubAccountId, setHubAccountId] = useState<string | null>(null);
  const hubAccountInitialized = useRef(false);
  // pp_issuer holds an issuer NAME, not an id — resolving it needs the accounts list, which
  // loads async (starts as the hardcoded AD_ACCOUNTS fallback, replaced shortly after mount by
  // the real /api/accounts fetch). useDeepLink's own restore effect only ever runs once, which
  // would miss an issuer that's only present in the dynamic list — so this reads its raw
  // `initialValue` directly instead of using the one-shot onRestore callback, and the match
  // effect below retries every time `accounts` changes instead.
  const { initialValue: pendingIssuerName, setValue: setPpIssuerParam } = useDeepLink('pp_issuer', () => {});
  useEffect(() => {
    if (navMode !== 'dis' || disView !== 'ad-network' || hubAccountInitialized.current) return;
    if (accountContextActive) {
      hubAccountInitialized.current = true;
      setHubAccountId(selectedAccountId);
    }
  }, [navMode, disView, accountContextActive, selectedAccountId]); // eslint-disable-line react-hooks/exhaustive-deps
  // Resolve the pp_issuer deep link against the accounts list — re-runs every time `accounts`
  // changes, which is exactly the race this guards against (see comment above). The
  // hubAccountInitialized guard means this always loses to a match that already happened (e.g.
  // Portfolio Overview carryover), and a non-match here simply leaves hubAccountId null — the
  // picker renders by default, no extra fallback needed.
  useEffect(() => {
    if (disView !== 'ad-network' || hubAccountInitialized.current) return;
    if (!pendingIssuerName) return;
    const needle = pendingIssuerName.trim().toLowerCase();
    const found = accounts.find(a => a.name.trim().toLowerCase() === needle)
      ?? accounts.find(a => a.id === pendingIssuerName || a.portalId === pendingIssuerName);
    if (found) {
      hubAccountInitialized.current = true;
      setHubAccountId(found.id);
    }
  }, [accounts, disView, pendingIssuerName]);
  // The dynamic accounts list is windowed to ~6 months of Looker activity, so a deep-linked
  // issuer dormant longer than that (an old shared link) won't be in `accounts` above. Once
  // the dynamic fetch has resolved (topSpendAccountIds no longer undefined) and still hasn't
  // matched, ask the server for an unscoped, name-only Looker lookup and append it to
  // `accounts` if found — same resolution effect above then picks it up on the next pass.
  useEffect(() => {
    if (disView !== 'ad-network' || hubAccountInitialized.current) return;
    if (!pendingIssuerName || topSpendAccountIds === undefined) return;
    const needle = pendingIssuerName.trim().toLowerCase();
    if (accounts.some(a => a.name.trim().toLowerCase() === needle)) return;
    fetch(`/api/accounts?issuer=${encodeURIComponent(pendingIssuerName)}`, { cache: 'no-store' })
      .then(r => r.ok ? r.json() : null)
      .then((data: { accounts: AccountConfig[] } | null) => {
        const extra = data?.accounts?.find(a => a.name.trim().toLowerCase() === needle);
        if (extra) setAccounts(prev => prev.some(a => a.id === extra.id) ? prev : [...prev, extra]);
      })
      .catch(() => {}); // silent — falls through to the "pick an issuer" empty state
  }, [accounts, disView, pendingIssuerName, topSpendAccountIds]);
  // Write pp_issuer whenever the selected issuer changes — this is the ONLY place issuer
  // writes to the URL now; the old mechanism's own write effect no longer touches `issuer`.
  useEffect(() => {
    setPpIssuerParam(accounts.find(a => a.id === hubAccountId)?.name ?? null);
  }, [hubAccountId, accounts]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleAccountChange = (accountId: string) => {
    setSelectedAccountId(accountId);
    const account = accounts.find(a => a.id === accountId);
    setAppData(prev => ({ ...prev, current: [], accountId, accountName: account?.name ?? '' }));
    setFetchKey(k => k + 1);
  };

  const handleNavigateToAccount = (accountId: string) => {
    handleAccountChange(accountId);
    setAccountContextActive(true);
    setActiveTab('pacing');
  };

  const handleBackToOverview = () => {
    setAccountContextActive(false);
    setActiveTab('overview');
  };

  // ── Global date range state ────────────────────────────────────────────────
  const [dateRange, setDateRange] = useState<string>('last_7d');
  const [customStart, setCustomStart] = useState<string>('');
  const [customEnd, setCustomEnd] = useState<string>('');
  const [fetchKey, setFetchKey] = useState(0);

  // ── Shareable URL state ────────────────────────────────────────────────────
  const [urlInitialized, setUrlInitialized] = useState(false);

  // Initialize state from URL on mount (client-only)
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const tab = p.get('tab');
    const account = p.get('account');
    const range = p.get('range');
    const start = p.get('start');
    const end = p.get('end');

    if (tab === 'newsletter' || tab === 'library') { setNavMode('dis'); setDisView('library'); }
    else if (tab === 'dis') { setNavMode('dis'); setDisView('matchmaker'); }
    else if (tab === 'content-repo') { setNavMode('dis'); setDisView('content-repo'); }
    else if (tab === 'dis-agents') { setNavMode('dis'); setDisView('agents'); }
    else if (tab === 'new-biz') { setNavMode('dis'); setDisView('new-biz'); }
    else if (tab === 'ad-network' || tab === 'placement-performance') {
      setNavMode('dis'); setDisView('ad-network');
      // pp_issuer (or its legacy alias ?issuer=<name>) takes priority when present — resolved
      // by the accounts-list-watching effect above, since accounts loads async and a name
      // match can't be trusted against the pre-fetch hardcoded fallback alone. ?account=
      // <id/portalId> stays supported as the older deep-link convention (same one Pacing/
      // Overview read below).
      if (!pendingIssuerName && account) {
        const found = AD_ACCOUNTS.find(a => a.portalId === account || a.id === account);
        if (found) { setHubAccountId(found.id); hubAccountInitialized.current = true; }
      }
    }
    else if (tab && PAID_MEDIA_ENABLED) {
      const tabMap: Record<string, Tab> = { overview: 'overview', pacing: 'pacing', agents: 'ivanbot' };
      const mapped = tabMap[tab];
      if (mapped) { setNavMode('morpheus'); setActiveTab(mapped); setAccountContextActive(mapped !== 'overview'); }
    }
    // When PAID_MEDIA_ENABLED is false, an old Paid Media tab value (or a bare ?account=)
    // falls through here with navMode/disView left at their defaults ('dis'/'library') —
    // lands on Publisher Hub instead of a blank/disabled screen.

    if (account) {
      const found = AD_ACCOUNTS.find(a => a.portalId === account || a.id === account);
      if (found) setSelectedAccountId(found.id);
    }

    if (start && end) { setDateRange('custom'); setCustomStart(start); setCustomEnd(end); }
    else if (range) {
      const valid = ['last_7d', 'last_14d', 'last_30d', 'last_60d', 'last_90d', 'mtd', 'ytd'];
      if (valid.includes(range)) setDateRange(range);
    }

    setUrlInitialized(true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync URL whenever relevant state changes (after init). Only owns tab/account/range/
  // start/end now — every tab's own deep filter params (pp_*/nl_*/cr_*/dis_*/pc_*) write
  // independently via the shared UrlStateProvider layer (lib/urlState.ts); this mechanism
  // used to also own a per-view VIEW_DEEP allowlist for that, but all five tabs have migrated
  // off it, so that whole side of it is retired.
  useEffect(() => {
    if (!urlInitialized) return;

    // Start from the CURRENT address bar and clear only the keys this mechanism itself owns —
    // never rebuild from an empty URLSearchParams. Every UrlStateProvider-owned param writes
    // independently; rebuilding from scratch here would wipe those out on every unrelated
    // change this effect reacts to (e.g. switching the date range, which Placement
    // Performance's own control also drives).
    const params = new URLSearchParams(window.location.search);
    for (const k of ['tab', 'account', 'range', 'start', 'end']) params.delete(k);

    if (navMode === 'dis') {
      // 'placement-performance' is the canonical URL value written from here on; 'ad-network'
      // is still accepted on READ (both mount-time resolvers above) so existing shared links
      // and Slack digest URLs keep working.
      const disTabMap: Record<PubHubView, string> = { library: 'newsletter', matchmaker: 'dis', 'content-repo': 'content-repo', agents: 'dis-agents', 'ad-network': 'placement-performance', 'new-biz': 'new-biz' };
      params.set('tab', disTabMap[disView]);
    } else if (activeTab !== 'overview') {
      const tabUrlMap: Record<Tab, string> = { overview: 'overview', pacing: 'pacing', ivanbot: 'agents' };
      params.set('tab', tabUrlMap[activeTab]);
      const portalId = AD_ACCOUNTS.find(a => a.id === selectedAccountId)?.portalId;
      params.set('account', portalId ?? selectedAccountId);
      if (dateRange === 'custom' && customStart && customEnd) {
        params.set('start', customStart);
        params.set('end', customEnd);
      } else if (dateRange !== 'custom') {
        params.set('range', dateRange);
      }
    }

    const query = params.toString();
    const newPath = query ? `/?${query}` : '/';
    const currentPath = window.location.pathname + window.location.search;
    if (newPath === currentPath) return;
    // Use history.replaceState instead of router.replace: under next 16.2.x,
    // router.replace for a search-only change soft-navs in a way that remounts the page
    // without updating the URL, which resets state to URL-derived defaults and bounces the
    // user back to Newsletter Library. The History API write is a pure URL update.
    window.history.replaceState(null, '', newPath);
  }, [urlInitialized, navMode, activeTab, disView, selectedAccountId, dateRange, customStart, customEnd]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Placement Performance's own date range, via the shared UrlState layer ─────────────────
  // dateRange/customStart/customEnd are the SAME global state Pacing/Overview use — Placement
  // Performance doesn't get a separate copy, it just gets its own URL representation of
  // whatever's currently selected, active only while pp_* is the live scope (see
  // UrlStateProvider's write effect: writing pp_range while on another tab is harmless, since
  // the schema only ever serializes it into the address bar under the placement-performance
  // scope). VALID_RANGES mirrors DateRangePill's own option set.
  const VALID_RANGES = ['last_7d', 'last_14d', 'last_30d', 'last_60d', 'last_90d', 'mtd', 'ytd', 'custom'];
  const { setValue: setPpRangeParam } = useDeepLink('pp_range', raw => { if (VALID_RANGES.includes(raw)) setDateRange(raw); });
  const { setValue: setPpStartParam } = useDeepLink('pp_start', raw => setCustomStart(raw));
  const { setValue: setPpEndParam } = useDeepLink('pp_end', raw => setCustomEnd(raw));
  useEffect(() => {
    setPpRangeParam(dateRange !== 'last_7d' ? dateRange : null);
    setPpStartParam(dateRange === 'custom' && customStart ? customStart : null);
    setPpEndParam(dateRange === 'custom' && customEnd ? customEnd : null);
  }, [dateRange, customStart, customEnd]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Sheets data for AlertPanel ─────────────────────────────────────────────
  // Feeds only SnapshotTab, a Paid Media component — skip the fetch entirely while Paid Media
  // is flagged off (see lib/flags.ts) rather than just not rendering its consumer.
  const [sheetsData, setSheetsData] = useState<{ daily: SheetRow[]; forecast: SheetRow[] } | null>(null);

  useEffect(() => {
    if (!PAID_MEDIA_ENABLED) return;
    fetch(`/api/sheets?accountId=${selectedAccountId}`).then(r => r.json()).then(setSheetsData).catch(() => {});
  }, [selectedAccountId]);

  // ── Auto-load Meta Ads data on mount and date/account changes ──────────────
  // Feeds Paid Media's Overview/Pacing/Agents tabs only — skip entirely while Paid Media is
  // flagged off (see lib/flags.ts), not just hidden, so no Meta fetch fires on page load.
  useEffect(() => {
    if (!PAID_MEDIA_ENABLED) return;
    if (!selectedAccountId.startsWith('act_')) return; // no Meta account configured
    if (dateRange === 'custom' && (!customStart || !customEnd)) return;
    let cancelled = false;
    const load = async () => {
      setMetaLoading(true);
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 5000);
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
        const res = await fetch(`/api/meta?${params.toString()}`, { signal: controller.signal });
        clearTimeout(timeoutId);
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
      } catch { /* silent — background load, times out after 5s */ } finally {
        clearTimeout(timeoutId);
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


  return (
    <div className="min-h-screen bg-zinc-950">
      {/* ── Single nav bar ────────────────────────────────────────────── */}
      <header className="border-b border-zinc-800 bg-zinc-950/95 backdrop-blur-md sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6">
          <div className="flex items-center h-14 gap-6">

            {/* Left: Logo + wordmark. Sora is scoped to just this span/byline (sora.className)
                — the rest of the app keeps its own Inter stack from globals.css. The dot after
                "morpheus" is a manually-sized/positioned span, not a typed "." glyph — Sora's own
                period isn't reliably a tight ~4-5px mark at this size, and this needs pixel
                control over both. Colors live in globals.css (.mp-wordmark-*) so the light-
                background fallback (prefers-color-scheme: light) can override them in one place
                without duplicating the swap here. */}
            <div className="flex items-center gap-2.5 shrink-0">
              <Image src="/logo.png" alt="morpheus" width={28} height={28} className="rounded-lg" />
              <div className="flex flex-col leading-none">
                <span className={`${sora.className} mp-wordmark-text text-base font-bold`} style={{ letterSpacing: '-0.03em' }}>
                  morpheus
                  <span aria-hidden="true" className="mp-wordmark-dot" />
                </span>
                <span className={`${sora.className} mp-wordmark-byline hidden sm:block font-light mt-0.5`} style={{ fontSize: 9 }}>
                  app by Ivan Huang
                </span>
              </div>
            </div>

            {/* Mode switcher — visually separated from logo and tabs. Hidden entirely while
                Paid Media is flagged off (see lib/flags.ts) — Publisher Hub is the only mode,
                so there's nothing to switch between. */}
            {PAID_MEDIA_ENABLED && (
              <div className="flex items-center shrink-0 self-stretch">
                <div className="w-px bg-zinc-800 self-stretch mx-3" />
                <div className="flex items-center gap-1.5 bg-zinc-900 border border-zinc-700 rounded-xl p-1.5">
                  <button
                    onClick={() => setNavMode('dis')}
                    onMouseDown={e => e.preventDefault()}
                    className={`px-5 py-2 text-xs font-bold rounded-lg transition-all whitespace-nowrap ${
                      navMode === 'dis'
                        ? 'bg-amber-500 text-zinc-950 shadow'
                        : 'bg-zinc-800 text-zinc-500 hover:text-zinc-300'
                    }`}
                  >
                    Publisher Hub
                  </button>
                  <button
                    onClick={() => setNavMode('morpheus')}
                    onMouseDown={e => e.preventDefault()}
                    className={`px-5 py-2 text-xs font-bold rounded-lg transition-all whitespace-nowrap ${
                      navMode === 'morpheus'
                        ? 'bg-cyan-500 text-zinc-950 shadow'
                        : 'bg-zinc-800 text-zinc-500 hover:text-zinc-300'
                    }`}
                  >
                    Paid Media
                  </button>
                </div>
                <div className="w-px bg-zinc-800 self-stretch mx-3" />
              </div>
            )}

            {/* Center: Tabs — morpheus or Publisher Hub */}
            <nav className="flex-1 flex items-center min-w-0">
              <div className="flex items-center">
                {PAID_MEDIA_ENABLED && navMode === 'morpheus' ? (
                  TABS.map(tab => {
                    const disabled = tab.id !== 'overview' && !accountContextActive;
                    return (
                    <button
                      key={tab.id}
                      onClick={() => {
                        if (disabled) return;
                        if (tab.id === 'overview') handleBackToOverview();
                        else setActiveTab(tab.id);
                      }}
                      onMouseDown={e => e.preventDefault()}
                      title={disabled ? 'Select an account to continue' : undefined}
                      className={`px-3 py-1.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                        disabled ? 'opacity-40 cursor-not-allowed' : ''
                      } ${
                        activeTab === tab.id && !disabled
                          ? 'text-white bg-zinc-800'
                          : disabled ? 'text-zinc-500' : 'text-zinc-500 hover:text-zinc-300'
                      }`}
                    >
                      {tab.label}
                    </button>
                    );
                  })
                ) : (
                  // Motion system reference: sliding active-tab indicator (--motion-medium) +
                  // fading hover bg on inactive tabs (--motion-fast) — same TabGroup primitive
                  // used across Publisher Hub, so this bar (which Placement Performance is a
                  // destination of) feels identical to every other tab/lens toggle in the app.
                  <TabGroup
                    options={DIS_TABS.map(tab => ({ value: tab.id, label: tab.label }))}
                    value={disView}
                    onChange={id => { setDisView(id); if (id === 'library') setDisLibraryResetKey(k => k + 1); }}
                  />
                )}
              </div>
            </nav>

            {/* Right: Controls — hidden in DIS mode; Placement Performance's date range moved into its own control row */}
            <div className="flex items-center gap-1.5 shrink-0">
              {PAID_MEDIA_ENABLED && navMode === 'morpheus' && (
                <>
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
                  {/* TODO: restore end date display when key dates logic is updated via Looker */}
                  {/* <KeyDateCountdown accountId={selectedAccountId} /> */}

                </>
              )}
            </div>

          </div>
        </div>

        {/* Account context subheader — visible only when an account is selected */}
        {PAID_MEDIA_ENABLED && navMode === 'morpheus' && accountContextActive && (
          <div className="border-t border-zinc-800">
            <div className="max-w-7xl mx-auto px-4 sm:px-6 flex items-center justify-between h-10">
              <div className="flex items-center gap-3">
                <button
                  onClick={handleBackToOverview}
                  onMouseDown={e => e.preventDefault()}
                  className="text-xs transition-colors hover:text-zinc-300"
                  style={{ color: '#8899aa', cursor: 'pointer', background: 'none', border: 'none', padding: 0 }}
                >
                  ← Overview
                </button>
                <div className="w-px h-4 bg-zinc-700" />
                <span style={{ fontSize: 18, fontWeight: 700, color: '#e2e8f0' }}>
                  {accounts.find(a => a.id === selectedAccountId)?.name}
                </span>
              </div>
              <select
                value={selectedAccountId}
                onChange={e => handleAccountChange(e.target.value)}
                className="bg-zinc-800 border border-zinc-700 rounded-lg px-2.5 py-1 text-zinc-300 text-xs focus:outline-none focus:border-cyan-500 cursor-pointer"
              >
                {accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </div>
          </div>
        )}
      </header>

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6">

        {/* DIS mode — kept mounted across ALL Publisher Hub sub-tabs (including while
            Placement Performance is active below) and hidden with CSS instead of
            conditionally unmounted. Unmounting on every tab switch was resetting each
            view's own state (filters, scroll, expanded rows) and re-triggering their
            fetches from scratch on every return visit — see the matching fix inside
            DISTab.tsx for Library/Matchmaker/Content Repository specifically. */}
        {navMode === 'dis' && (
          <div className={(disView === 'ad-network' || disView === 'new-biz') ? 'hidden' : ''}>
            <DISTab
              view={lastDisSubViewRef.current}
              onViewChange={setDisView}
              initialPublisher={disInitialPublisher}
              onInitialPublisherConsumed={() => setDisInitialPublisher(null)}
              libraryResetKey={disLibraryResetKey}
            />
          </div>
        )}

        {/* Placement Performance — moved into Publisher Hub; issuer is chosen locally via the
            dropdown below since this tab no longer inherits it from Portfolio Overview.
            Kept mounted (CSS-hidden) once visited so its own filters/sort survive switching
            to another Publisher Hub tab and back, same reasoning as above. */}
        {navMode === 'dis' && (
          <div className={`space-y-4 ${disView !== 'ad-network' ? 'hidden' : ''}`}>
            <h2 className="text-lg font-semibold text-white">Publisher Hub - Placement Performance</h2>

            {/* Control strip — issuer + date range, styled like the app's other left-aligned
                boxed filter rows (e.g. DISTab's Library/Content Repository filter strips).
                Issuer uses the same SearchableSelect combobox Content Repository's publisher/
                issuer filters use — a native <select>'s open dropdown is OS-drawn chrome that
                can't be themed, which is why it looked visibly different before. The bold
                accent label still marks this as the primary action — it's the one control
                that determines whether this page shows anything at all. commitOnSelectOnly
                keeps hubAccountId (and therefore PartnershipsTab's mount) stable while typing
                to search, only changing once a real pick is made — this is a required single
                selection, not a live filter, so clearing it on every keystroke would remount
                the whole tab mid-search. */}
            <div className="bg-zinc-900 border border-zinc-700 rounded-xl px-5 py-3 flex items-center gap-3 flex-wrap">
              <div className="flex items-center gap-2">
                <label className="text-label font-semibold text-accent uppercase whitespace-nowrap">Issuer</label>
                <SearchableSelect
                  options={accounts.map(a => a.name).sort((a, b) => a.localeCompare(b))}
                  value={accounts.find(a => a.id === hubAccountId)?.name ?? ''}
                  onChange={name => {
                    hubAccountInitialized.current = true;
                    setHubAccountId(accounts.find(a => a.name === name)?.id ?? null);
                  }}
                  placeholder="Search issuers…"
                  commitOnSelectOnly
                  className="min-w-[220px]"
                />
              </div>
              <DateRangePill
                dateRange={dateRange}
                customStart={customStart}
                customEnd={customEnd}
                setDateRange={handleSetDateRange}
                setCustomStart={handleSetCustomStart}
                setCustomEnd={handleSetCustomEnd}
              />
            </div>
            {hubAccountId ? (
              <PartnershipsTab
                dateRange={dateRange}
                customStart={customStart}
                customEnd={customEnd}
                accountId={hubAccountId}
                accountName={accounts.find(a => a.id === hubAccountId)?.name ?? ''}
                onOpenPublisherInDIS={(pub) => {
                  setDisInitialPublisher(pub);
                  setDisView('library');
                }}
              />
            ) : (
              // No auto-load — landing here always shows this picker unless a deep-link or
              // Portfolio Overview carryover already set hubAccountId above. Quick-select
              // buttons prioritize current top spenders once that's resolved; while it's
              // still loading (undefined) or came back empty (Looker error/no spend), fall
              // back to an alphabetical slice rather than showing no suggestions at all.
              (() => {
                const bySpend = (topSpendAccountIds ?? [])
                  .map(id => accounts.find(a => a.id === id))
                  .filter((a): a is AccountConfig => Boolean(a));
                const suggested = bySpend.length > 0
                  ? bySpend
                  : [...accounts].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 8);
                const rankedBySpend = bySpend.length > 0;
                return (
                  <div className="flex flex-col items-center justify-center gap-4 py-16">
                    <p className="text-body text-text-secondary">
                      {rankedBySpend ? 'Pick an issuer to get started — top spenders right now:' : 'Pick an issuer to get started:'}
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-2 max-w-2xl">
                      {suggested.map(a => (
                        <Button
                          key={a.id}
                          variant="secondary"
                          onClick={() => { hubAccountInitialized.current = true; setHubAccountId(a.id); }}
                        >
                          {a.name}
                        </Button>
                      ))}
                    </div>
                  </div>
                );
              })()
            )}
          </div>
        )}

        {/* New Biz — sibling of DISTab (not one of its internal sub-tabs, per the New Biz
            Command Center port spec Part A1). Kept mounted (CSS-hidden) once visited, same
            mount-persistence reasoning as Placement Performance above. */}
        {navMode === 'dis' && (
          <div className={disView !== 'new-biz' ? 'hidden' : ''}>
            <NewBizTab />
          </div>
        )}

        {/* Overview tab */}
        {PAID_MEDIA_ENABLED && navMode === 'morpheus' && activeTab === 'overview' && (
          <OverviewTab
            accounts={accounts}
            dateRange={dateRange}
            customStart={customStart}
            customEnd={customEnd}
            onNavigateToAccount={handleNavigateToAccount}
          />
        )}

        {/* morpheus mode */}
        {PAID_MEDIA_ENABLED && navMode === 'morpheus' && activeTab === 'pacing' && (
          <>
            {/* Pacing sub-nav — Meta Ads Tracker replaced with Platform Intelligence in demo */}
            <div className="flex items-center gap-1 mb-5 bg-zinc-900 border border-zinc-800 rounded-xl p-1 w-fit">
              <button
                onClick={() => setPacingSubView('cross-channel')}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                  pacingSubView === 'cross-channel'
                    ? 'bg-zinc-700 text-white border-l-2 border-[#0d9488]'
                    : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                Cross-Channel
              </button>
              <button
                onClick={() => setPacingSubView('meta-ads-tracker')}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors flex items-center gap-1.5 ${
                  pacingSubView === 'meta-ads-tracker'
                    ? 'bg-zinc-700 text-white border-l-2 border-[#0d9488]'
                    : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                {isDemoMode ? 'Platform Intelligence' : 'Meta Ads Tracker'}
                {!isDemoMode && metaLoading && selectedAccountId.startsWith('act_') && (
                  <svg className="animate-spin w-2.5 h-2.5 shrink-0 text-zinc-400" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                )}
                {!isDemoMode && !metaLoading && appData.current.length > 0 && selectedAccountId.startsWith('act_') && (
                  <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 text-[10px] font-bold rounded-full bg-emerald-900/60 text-emerald-400 border border-emerald-700/50">
                    {appData.current.length}
                  </span>
                )}
              </button>
              <button
                onClick={() => setPacingSubView('snapshot')}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                  pacingSubView === 'snapshot'
                    ? 'bg-zinc-700 text-white border-l-2 border-[#0d9488]'
                    : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                Snapshot
              </button>
            </div>
            <p className="text-xs text-zinc-500 -mt-3 mb-5 px-1">
              {pacingSubView === 'cross-channel' && 'Cross-channel performance vs target'}
              {pacingSubView === 'meta-ads-tracker' && (isDemoMode ? 'Ad set performance by platform and audience — Meta, Google, AppLovin' : 'Ad set performance across all Meta campaigns')}
              {pacingSubView === 'snapshot' && 'Compare performance across two time periods'}
            </p>
            {pacingSubView === 'cross-channel' && (
              <PacingTab
                dateRange={dateRange}
                customStart={customStart}
                customEnd={customEnd}
                accountId={selectedAccountId}
                accountName={appData.accountName ?? AD_ACCOUNTS.find(a => a.id === selectedAccountId)?.name ?? ''}
                onNavigateToPartnerships={() => { setNavMode('dis'); setDisView('ad-network'); }}
              />
            )}
            {pacingSubView === 'meta-ads-tracker' && (
              isDemoMode ? <PlatformIntelligencePanel accountId={selectedAccountId} accounts={accounts} /> : (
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
              )
            )}
            {/* Snapshot always mounted so state is preserved across sub-view switches */}
            <div className={pacingSubView === 'snapshot' ? '' : 'hidden'}>
              <SnapshotTab sheetsData={sheetsData} stateRef={snapshotStateRef} />
            </div>
          </>
        )}
        {PAID_MEDIA_ENABLED && navMode === 'morpheus' && activeTab === 'ivanbot' && (
          <IvanBot
            data={appData}
            thresholds={thresholds}
            dateRange={dateRange}
            customStart={customStart}
            customEnd={customEnd}
          />
        )}
      </main>

      {/* Floating document upload button */}
      {PAID_MEDIA_ENABLED && navMode === 'morpheus' && (
        <FloatingDocUpload accountId={selectedAccountId} />
      )}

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
