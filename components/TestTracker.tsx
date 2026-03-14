'use client';

import { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { AdSetRow, OutcomeType, ThresholdSettings, AppData, ConceptRollup, DateRange } from '@/lib/types';
import { computeKPIs, computeOutcome, computeNextStep, rollupConcepts, outcomeColor, roasColor, cpaColor, formatCurrency, formatROAS, formatPercent, detectFormat } from '@/lib/utils';
import { parseAPIResponse, parseAdName, parseAdSetName, parseConceptName } from '@/lib/parseData';
import { AD_ACCOUNTS } from '@/lib/accounts';
import { getKeyDates } from '@/lib/clientDocs';

// ── Export helpers ─────────────────────────────────────────────────────────────

function slugify(s: string) { return s.replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, ''); }

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function toCSV(headers: string[], rows: (string | number)[][]): string {
  const escape = (v: string | number) => {
    const s = String(v);
    return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers, ...rows].map(r => r.map(escape).join(',')).join('\n');
}
import KPICards from './KPICards';
import ThresholdSettingsPanel from './ThresholdSettings';

interface TestTrackerProps {
  data: AppData;
  thresholds: ThresholdSettings;
  onThresholdsChange: (t: ThresholdSettings) => void;
  onDataLoaded: (data: AppData) => void;
}

interface AdRow {
  adName: string;
  adSetName: string;
  campaignName: string;
  spend: number;
  impressions: number;
  clicks: number;
  purchases: number;
  revenue: number;
  roas: number;
  ctr: number;
}

type SortKey = keyof AdSetRow | keyof ConceptRollup | keyof AdRow | 'daysRunning' | 'campaignType' | '';
type SortDir = 'asc' | 'desc';
type ViewMode = 'adset' | 'concept' | 'ad';

// ── Days running ──────────────────────────────────────────────────────────────
// Parse MMDDYY date prefix from the first _ segment (e.g. "022426_...")
function parseDaysRunning(name: string): number | null {
  const prefix = name.split('_')[0] ?? '';
  if (!/^\d{6}$/.test(prefix)) return null;
  const mm = parseInt(prefix.slice(0, 2), 10);
  const dd = parseInt(prefix.slice(2, 4), 10);
  const yy = parseInt(prefix.slice(4, 6), 10);
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
  const date = new Date(2000 + yy, mm - 1, dd);
  if (isNaN(date.getTime())) return null;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.floor((today.getTime() - date.getTime()) / 86400000);
  return diff >= 0 ? diff : null;
}
function daysColor(d: number): string {
  if (d < 14) return 'text-green-400';
  if (d < 30) return 'text-amber-400';
  return 'text-red-400';
}

// ── Campaign type (Milestone vs BAU) ──────────────────────────────────────────
type CampaignType = 'Milestone' | 'BAU' | null;
function detectCampaignType(campaignName: string): CampaignType {
  if (!campaignName) return null;
  const n = campaignName.toUpperCase();
  if (n.includes('BAU')) return 'BAU';
  if (n.includes('MILESTONE') || n.includes('SPI') || n.includes('BONUSSHARES') ||
      n.includes('CLOSING') || n.includes('PERKS')) return 'Milestone';
  return null;
}

const OUTCOME_OPTIONS: OutcomeType[] = [
  'PRO Winner',
  'RTG Winner',
  'Loser - High CPA',
  'Testing - Low Spend',
  'Average / Needs Data',
];

// ── Column resize configuration ────────────────────────────────────────────────
const COL_DEF_W: Record<string, number> = {
  adSetName: 280, concept: 280, adName: 280,
  spend: 100, revenue: 100, totalSpend: 100, totalRevenue: 100,
  purchases: 100, totalPurchases: 100, roas: 100, cpa: 100,
  ctr: 100, avgCtr: 100, impressions: 100, clicks: 100,
  funnel: 90, format: 90, adSetCount: 80,
  campaignName: 140, outcome: 150, nextStep: 200, thumbnail: 48,
  daysRunning: 85, campaignType: 90,
};
const COL_MIN_W: Record<string, number> = {
  adSetName: 150, concept: 150, adName: 150, campaignName: 100,
  outcome: 100, nextStep: 120, thumbnail: 48,
  daysRunning: 70, campaignType: 80,
};
const colDefW = (k: string) => COL_DEF_W[k] ?? 120;
const colMinW = (k: string) => COL_MIN_W[k] ?? 80;

const ADSET_COL_KEYS  = ['thumbnail','adSetName','campaignType','funnel','format','spend','revenue','purchases','roas','cpa','ctr','daysRunning','outcome','nextStep'] as const;
const CONCEPT_COL_KEYS = ['concept','funnel','format','adSetCount','totalSpend','totalRevenue','totalPurchases','roas','cpa','avgCtr','outcome','nextStep'] as const;
const AD_COL_KEYS     = ['adName','adSetName','campaignName','spend','impressions','clicks','purchases','revenue','roas','ctr','daysRunning'] as const;

export default function TestTracker({ data, thresholds, onThresholdsChange, onDataLoaded }: TestTrackerProps) {
  // ── Toolbar / fetch state ────────────────────────────────────────────────
  const [selectedAccountId, setSelectedAccountId] = useState(data.accountId ?? AD_ACCOUNTS[0].id);
  const [dateRange, setDateRange] = useState<DateRange>({ type: 'last_30d' });
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [fetchLoading, setFetchLoading] = useState(false);
  const [fetchError, setFetchError] = useState('');
  const [toastVisible, setToastVisible] = useState(false);
  const [toastMsg, setToastMsg] = useState('');
  const [lastFetched, setLastFetched] = useState<Date | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const exportRef = useRef<HTMLDivElement>(null);

  // Close export dropdown on outside click
  useEffect(() => {
    if (!exportOpen) return;
    const handler = (e: MouseEvent) => {
      if (exportRef.current && !exportRef.current.contains(e.target as Node)) setExportOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [exportOpen]);

  // ── Table state ──────────────────────────────────────────────────────────
  const [view, setView] = useState<ViewMode>('adset');
  const [filterFunnel, setFilterFunnel] = useState<string>('All');
  const [filterFormat, setFilterFormat] = useState<string>('All');
  const [filterOutcome, setFilterOutcome] = useState<string>('All');
  const [filterAdSetName, setFilterAdSetName] = useState<string>('All');
  const [filterCampaign, setFilterCampaign] = useState<string>('All');
  const [filterConceptName, setFilterConceptName] = useState<string>('All');
  const [filterAdName, setFilterAdName] = useState<string>('All');
  const [filterAdCampaign, setFilterAdCampaign] = useState<string>('All');
  const [filterCampaignType, setFilterCampaignType] = useState<string>('All');
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('spend');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const [adRows, setAdRows] = useState<AdRow[]>([]);
  const [adViewPreset, setAdViewPreset] = useState('last_14d');
  const [adViewLoading, setAdViewLoading] = useState(false);
  const [adViewError, setAdViewError] = useState('');

  // ── Column resize ────────────────────────────────────────────────────────
  const [colWidths, setColWidths] = useState<Record<string, Record<string, number>>>({});
  const colWidthsRef = useRef<Record<string, Record<string, number>>>({});
  const dragColRef = useRef<{ key: string; view: string; startX: number; startW: number; minW: number } | null>(null);

  useEffect(() => {
    const saved: Record<string, Record<string, number>> = {};
    for (const v of ['adset', 'concept', 'ad']) {
      try { const r = localStorage.getItem(`columnWidths:${v}`); if (r) saved[v] = JSON.parse(r); } catch { /* ignore */ }
    }
    if (Object.keys(saved).length) { colWidthsRef.current = saved; setColWidths(saved); }
  }, []);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const d = dragColRef.current;
      if (!d) return;
      const newW = Math.max(d.minW, d.startW + e.clientX - d.startX);
      const next = { ...colWidthsRef.current, [d.view]: { ...(colWidthsRef.current[d.view] ?? {}), [d.key]: newW } };
      colWidthsRef.current = next;
      setColWidths({ ...next });
      try { localStorage.setItem(`columnWidths:${d.view}`, JSON.stringify(next[d.view])); } catch { /* ignore */ }
    };
    const onUp = () => { if (dragColRef.current) { document.body.style.cursor = ''; dragColRef.current = null; } };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    return () => { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp); };
  }, []);

  const cw = (viewKey: string, colKey: string) => colWidths[viewKey]?.[colKey] ?? colDefW(colKey);

  const startColDrag = (viewKey: string, colKey: string, e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation();
    document.body.style.cursor = 'col-resize';
    dragColRef.current = { key: colKey, view: viewKey, startX: e.clientX, startW: colWidthsRef.current[viewKey]?.[colKey] ?? colDefW(colKey), minW: colMinW(colKey) };
  };

  const resetColWidths = (viewKey: string) => {
    const next = { ...colWidthsRef.current };
    delete next[viewKey];
    colWidthsRef.current = next;
    setColWidths({ ...next });
    try { localStorage.removeItem(`columnWidths:${viewKey}`); } catch { /* ignore */ }
  };

  const tableW = (viewKey: string, keys: readonly string[]) => keys.reduce((sum, k) => sum + cw(viewKey, k), 0);
  const hasCustomWidths = (viewKey: string) => !!(colWidths[viewKey] && Object.keys(colWidths[viewKey]).length > 0);

  const rows = data.current;
  const prevRows = data.previous;

  // Recompute outcome + nextStep live whenever thresholds change
  const liveRows = useMemo(() => rows.map(r => {
    const outcome = computeOutcome(r, thresholds);
    return { ...r, outcome, nextStep: computeNextStep(outcome, r.format) };
  }), [rows, thresholds]);

  const currentKPIs = useMemo(() => computeKPIs(liveRows), [liveRows]);
  const previousKPIs = useMemo(() => (prevRows ? computeKPIs(prevRows) : undefined), [prevRows]);

  const concepts = useMemo(() => rollupConcepts(liveRows, thresholds), [liveRows, thresholds]);

  // ── Dynamic filter options ────────────────────────────────────────────────
  const adSetNameOptions = useMemo(() =>
    ['All', ...Array.from(new Set(liveRows.map(r => parseAdSetName(r.adSetName)))).sort()], [liveRows]);
  const campaignOptions = useMemo(() =>
    ['All', ...Array.from(new Set(liveRows.map(r => r.campaignName).filter(Boolean))).sort()], [liveRows]);
  const conceptNameOptions = useMemo(() =>
    ['All', ...Array.from(new Set(concepts.map(c => c.concept))).sort()], [concepts]);
  const adNameOptions = useMemo(() =>
    ['All', ...Array.from(new Set(adRows.map(r => parseAdName(r.adName)).filter(Boolean))).sort()], [adRows]);
  const adCampaignOptions = useMemo(() =>
    ['All', ...Array.from(new Set(adRows.map(r => r.campaignName).filter(Boolean))).sort()], [adRows]);

  const hasActiveFilters =
    filterFunnel !== 'All' || filterFormat !== 'All' || filterOutcome !== 'All' ||
    filterAdSetName !== 'All' || filterCampaign !== 'All' || filterConceptName !== 'All' ||
    filterAdName !== 'All' || filterAdCampaign !== 'All' || filterCampaignType !== 'All' || !!search;

  const clearFilters = () => {
    setFilterFunnel('All'); setFilterFormat('All'); setFilterOutcome('All');
    setFilterAdSetName('All'); setFilterCampaign('All'); setFilterConceptName('All');
    setFilterAdName('All'); setFilterAdCampaign('All'); setFilterCampaignType('All'); setSearch('');
  };

  const switchView = (newView: ViewMode) => {
    if (newView === view) return;
    setView(newView);
    clearFilters();
  };

  const filteredRows = useMemo(() => {
    let filtered = liveRows;
    if (filterFunnel !== 'All') filtered = filtered.filter(r => r.funnel === filterFunnel);
    if (filterFormat !== 'All') filtered = filtered.filter(r => r.format === filterFormat);
    if (filterOutcome !== 'All') filtered = filtered.filter(r => r.outcome === filterOutcome);
    if (filterAdSetName !== 'All') filtered = filtered.filter(r => parseAdSetName(r.adSetName) === filterAdSetName);
    if (filterCampaign !== 'All') filtered = filtered.filter(r => r.campaignName === filterCampaign);
    if (filterCampaignType !== 'All') filtered = filtered.filter(r => detectCampaignType(r.campaignName) === filterCampaignType);
    if (search) {
      const s = search.toLowerCase();
      filtered = filtered.filter(r =>
        r.adSetName.toLowerCase().includes(s) || r.campaignName.toLowerCase().includes(s)
      );
    }
    return [...filtered].sort((a, b) => {
      if (sortKey === 'daysRunning') {
        const da = parseDaysRunning(a.adSetName) ?? -1;
        const db = parseDaysRunning(b.adSetName) ?? -1;
        return sortDir === 'desc' ? db - da : da - db;
      }
      const ak = (a as unknown as Record<string, unknown>)[sortKey as string] ?? 0;
      const bk = (b as unknown as Record<string, unknown>)[sortKey as string] ?? 0;
      const cmp = typeof ak === 'string' ? ak.localeCompare(bk as string) : (ak as number) - (bk as number);
      return sortDir === 'desc' ? -cmp : cmp;
    });
  }, [liveRows, filterFunnel, filterFormat, filterOutcome, filterAdSetName, filterCampaign, filterCampaignType, search, sortKey, sortDir]);

  const filteredConcepts = useMemo(() => {
    let filtered = concepts;
    if (filterFormat !== 'All') filtered = filtered.filter(r => r.format === filterFormat);
    if (filterOutcome !== 'All') filtered = filtered.filter(r => r.outcome === filterOutcome);
    if (filterConceptName !== 'All') filtered = filtered.filter(r => r.concept === filterConceptName);
    if (search) {
      const s = search.toLowerCase();
      filtered = filtered.filter(r => r.concept.toLowerCase().includes(s));
    }
    return [...filtered].sort((a, b) => {
      const ak = (a as unknown as Record<string, unknown>)[sortKey as string] ?? 0;
      const bk = (b as unknown as Record<string, unknown>)[sortKey as string] ?? 0;
      const cmp = typeof ak === 'string' ? ak.localeCompare(bk as string) : (ak as number) - (bk as number);
      return sortDir === 'desc' ? -cmp : cmp;
    });
  }, [concepts, filterFormat, filterOutcome, filterConceptName, search, sortKey, sortDir]);

  const fetchAdView = useCallback(async (preset: string) => {
    setAdViewLoading(true);
    setAdViewError('');
    try {
      const res = await fetch(`/api/meta?level=ad&date_preset=${preset}`);
      const json = await res.json();
      if (!res.ok || json.error) throw new Error(json.error ?? `API error ${res.status}`);
      const parsed: AdRow[] = (json.data ?? [])
        .filter((r: Record<string, unknown>) => r['Ad name'])
        .map((r: Record<string, unknown>) => {
          const spend = r['Amount spent (USD)'] as number;
          const revenue = r['Website purchases conversion value'] as number;
          return {
            adName: r['Ad name'] as string,
            adSetName: r['Ad set name'] as string,
            campaignName: r['Campaign name'] as string,
            spend,
            impressions: r['Impressions'] as number,
            clicks: r['Link clicks'] as number,
            purchases: r['Purchases'] as number,
            revenue,
            roas: spend > 0 ? revenue / spend : 0,
            ctr: r['Unique CTR (link click-through rate)'] as number,
          };
        });
      setAdRows(parsed);
    } catch (err) {
      setAdViewError(err instanceof Error ? err.message : 'Failed to load ad data');
    } finally {
      setAdViewLoading(false);
    }
  }, []);

  useEffect(() => {
    if (view === 'ad' && adRows.length === 0 && !adViewLoading) {
      fetchAdView(adViewPreset);
    }
  }, [view]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Main data fetch ──────────────────────────────────────────────────────

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setToastVisible(true);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastVisible(false), 3000);
  }, []);

  const fetchData = useCallback(async (accountId: string, range: DateRange, start: string, end: string) => {
    setFetchLoading(true);
    setFetchError('');
    try {
      const params = new URLSearchParams();
      params.set('account_id', accountId);
      if (range.type === 'custom' && start && end) {
        params.set('since', start);
        params.set('until', end);
      } else {
        params.set('date_preset', range.type);
      }
      const res = await fetch(`/api/meta?${params.toString()}`);
      if (!res.ok) throw new Error(`API returned ${res.status}: ${res.statusText}`);
      const json = await res.json();
      const rows = parseAPIResponse(json, thresholds);
      if (rows.length === 0) {
        setFetchError('No ad sets returned for this account and date range.');
      } else {
        const account = AD_ACCOUNTS.find(a => a.id === accountId);
        const dateLabel =
          range.type === 'last_7d'  ? 'the last 7 days' :
          range.type === 'last_14d' ? 'the last 14 days' :
          range.type === 'last_30d' ? 'the last 30 days' :
          (start && end) ? `${start} to ${end}` : 'the selected period';
        onDataLoaded({
          current: rows,
          loadedAt: new Date().toISOString(),
          source: 'api',
          accountName: account?.name,
          accountId,
          dateLabel,
        });
        setLastFetched(new Date());
        showToast(`Loaded ${rows.length} ad sets.`);
      }
    } catch (err) {
      setFetchError(err instanceof Error ? err.message : 'Failed to fetch data');
    } finally {
      setFetchLoading(false);
    }
  }, [thresholds, onDataLoaded, showToast]);

  // Auto-fetch on mount and when account or date range changes
  useEffect(() => {
    if (dateRange.type === 'custom' && (!customStart || !customEnd)) return;
    fetchData(selectedAccountId, dateRange, customStart, customEnd);
  }, [selectedAccountId, dateRange.type, customStart, customEnd]); // eslint-disable-line react-hooks/exhaustive-deps

  const filteredAdRows = useMemo(() => {
    let filtered = adRows;
    if (filterAdName !== 'All') filtered = filtered.filter(r => parseAdName(r.adName) === filterAdName);
    if (filterAdCampaign !== 'All') filtered = filtered.filter(r => r.campaignName === filterAdCampaign);
    if (search) {
      const s = search.toLowerCase();
      filtered = filtered.filter(r =>
        r.adName.toLowerCase().includes(s) ||
        r.adSetName.toLowerCase().includes(s) ||
        r.campaignName.toLowerCase().includes(s)
      );
    }
    return [...filtered].sort((a, b) => {
      if (sortKey === 'daysRunning') {
        const da = parseDaysRunning(a.adName) ?? -1;
        const db = parseDaysRunning(b.adName) ?? -1;
        return sortDir === 'desc' ? db - da : da - db;
      }
      const ak = (a as unknown as Record<string, unknown>)[sortKey as string] ?? 0;
      const bk = (b as unknown as Record<string, unknown>)[sortKey as string] ?? 0;
      const cmp = typeof ak === 'string' ? ak.localeCompare(bk as string) : (ak as number) - (bk as number);
      return sortDir === 'desc' ? -cmp : cmp;
    });
  }, [adRows, filterAdName, filterAdCampaign, search, sortKey, sortDir]);

  // ── Export ────────────────────────────────────────────────────────────────

  const exportData = useCallback(async (format: 'csv' | 'xlsx') => {
    setExportOpen(false);
    const accountName = slugify(AD_ACCOUNTS.find(a => a.id === selectedAccountId)?.name ?? selectedAccountId);
    const rangePart = dateRange.type === 'custom' ? `${customStart}_${customEnd}` : dateRange.type.replace('last_', '');
    const datePart = new Date().toISOString().slice(0, 10);
    const viewLabel = view === 'adset' ? 'adset' : view === 'concept' ? 'concept' : 'ad';
    const baseName = `morpheus_${accountName}_${rangePart}_${viewLabel}_${datePart}`;

    let headers: string[];
    let rowData: (string | number)[][];

    if (view === 'adset') {
      headers = ['Ad Set Name', 'Campaign', 'Funnel', 'Format', 'Spend', 'Revenue', 'ROAS %', 'Purchases', 'CPA', 'CTR %', 'Outcome', 'Next Step'];
      rowData = filteredRows.map(r => [
        r.adSetName, r.campaignName, r.funnel, r.format,
        r.spend, r.revenue, parseFloat((r.roas * 100).toFixed(0)),
        r.purchases, r.cpa > 0 ? parseFloat(r.cpa.toFixed(2)) : 0,
        parseFloat((r.ctr * 100).toFixed(4)),
        r.outcome, r.nextStep,
      ]);
    } else if (view === 'concept') {
      headers = ['Concept', 'Funnel', 'Format', '# Ad Sets', 'Spend', 'Revenue', 'ROAS %', 'Purchases', 'CPA', 'Avg CTR %', 'Outcome', 'Next Step'];
      rowData = filteredConcepts.map(c => [
        c.concept, c.funnel, c.format, c.adSetCount,
        c.totalSpend, c.totalRevenue, parseFloat((c.roas * 100).toFixed(0)),
        c.totalPurchases, c.cpa > 0 ? parseFloat(c.cpa.toFixed(2)) : 0,
        parseFloat((c.avgCtr * 100).toFixed(4)),
        c.outcome, c.nextStep,
      ]);
    } else {
      headers = ['Ad Name', 'Ad Set', 'Campaign', 'Spend', 'Impressions', 'Clicks', 'Purchases', 'Revenue', 'ROAS %', 'CTR %'];
      rowData = filteredAdRows.map(r => [
        r.adName, r.adSetName, r.campaignName,
        r.spend, r.impressions, r.clicks, r.purchases, r.revenue,
        parseFloat((r.roas * 100).toFixed(0)),
        parseFloat((r.ctr * 100).toFixed(4)),
      ]);
    }

    if (format === 'csv') {
      const csv = toCSV(headers, rowData);
      downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8;' }), `${baseName}.csv`);
    } else {
      const XLSX = (await import('xlsx')).default;
      const ws = XLSX.utils.aoa_to_sheet([headers, ...rowData]);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, viewLabel);
      XLSX.writeFile(wb, `${baseName}.xlsx`);
    }
  }, [view, filteredRows, filteredConcepts, filteredAdRows, selectedAccountId, dateRange, customStart, customEnd]);

  const handleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setSortKey(key); setSortDir('desc'); }
  };

  const SortIcon = ({ k }: { k: SortKey }) => {
    if (sortKey !== k) return <span className="text-zinc-600 ml-1">↕</span>;
    return <span className="text-cyan-400 ml-1">{sortDir === 'desc' ? '↓' : '↑'}</span>;
  };

  // Drag handle — always-visible 2px bar on right edge, brightens to cyan on hover
  const dh = (viewKey: string, colKey: string) => (
    <div
      className="absolute right-0 top-0 bottom-0 w-4 flex items-center justify-center cursor-col-resize z-10 group/dh"
      onMouseDown={(e) => startColDrag(viewKey, colKey, e)}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="w-0.5 h-5 rounded-full bg-zinc-600 group-hover/dh:bg-cyan-400 transition-colors duration-150" />
    </div>
  );

  // Colgroup — one <col> per column using current widths
  const colgroupEl = (viewKey: string, keys: readonly string[]) => (
    <colgroup>{keys.map(k => <col key={k} style={{ width: `${cw(viewKey, k)}px` }} />)}</colgroup>
  );

  const Th = ({ k, label, right, viewKey }: { k: SortKey; label: string; right?: boolean; viewKey: string }) => (
    <th
      onClick={() => handleSort(k)}
      className={`px-3 py-3 text-xs font-semibold text-zinc-400 uppercase tracking-wide cursor-pointer hover:text-white transition-colors whitespace-nowrap relative ${right ? 'text-right' : 'text-left'}`}
    >
      {label}<SortIcon k={k} />
      {dh(viewKey, k as string)}
    </th>
  );

  const toolbar = (
    <>
      {/* Toast */}
      <div className={`fixed top-6 left-1/2 -translate-x-1/2 z-[9999] transition-all duration-300 ${toastVisible ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-2 pointer-events-none'}`}>
        <div className="flex items-center gap-2 bg-zinc-800 border border-green-600 text-green-300 text-sm font-medium px-4 py-2.5 rounded-xl shadow-xl">
          <svg className="w-4 h-4 text-green-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
          {toastMsg}
        </div>
      </div>

      {/* Toolbar */}
      <div className="bg-zinc-900/95 backdrop-blur-sm border border-zinc-700 rounded-xl px-4 py-3 flex flex-wrap items-center gap-3 sticky top-[105px] z-30">
        {/* Account selector */}
        <select
          value={selectedAccountId}
          onChange={e => setSelectedAccountId(e.target.value)}
          className="bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-1.5 text-white text-sm focus:outline-none focus:border-cyan-400 cursor-pointer"
        >
          {AD_ACCOUNTS.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>

        {/* Key date countdown */}
        {(() => {
          const kd = getKeyDates(selectedAccountId);
          const entries: { label: string; value: string }[] = [
            { label: 'Period 1', value: kd.period1 },
            { label: 'Period 2', value: kd.period2 },
            { label: 'Period 3', value: kd.period3 },
            { label: 'End Date', value: kd.endDate },
          ];
          const today = new Date(); today.setHours(0, 0, 0, 0);
          const hasAny = entries.some(e => e.value);
          if (!hasAny) return null;
          const upcoming = entries.find(e => {
            if (!e.value) return false;
            const d = new Date(e.value + 'T00:00:00');
            return d.getTime() >= today.getTime();
          });
          if (!upcoming) {
            return (
              <span className="flex items-center gap-1.5 text-xs text-zinc-500 bg-zinc-800 border border-zinc-700 rounded-full px-3 py-1">
                ⏱ Closed
              </span>
            );
          }
          const close = new Date(upcoming.value + 'T00:00:00');
          const days = Math.ceil((close.getTime() - today.getTime()) / 86400000);
          const color = days <= 3
            ? 'text-red-300 bg-red-950/50 border-red-700'
            : days <= 7
            ? 'text-amber-300 bg-amber-950/50 border-amber-700'
            : 'text-cyan-300 bg-cyan-950/50 border-cyan-700';
          return (
            <span className={`flex items-center gap-1.5 text-xs font-medium border rounded-full px-3 py-1 ${color}`}>
              ⏱ {upcoming.label} — {days}d
            </span>
          );
        })()}

        {/* Date range buttons */}
        <div className="flex bg-zinc-800 rounded-lg p-0.5 gap-0.5">
          {(['last_7d', 'last_14d', 'last_30d', 'custom'] as const).map(type => (
            <button
              key={type}
              onMouseDown={e => e.preventDefault()}
              onClick={() => setDateRange({ type })}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                dateRange.type === type ? 'bg-cyan-700/50 text-cyan-300 border border-cyan-700' : 'text-zinc-400 hover:text-white'
              }`}
            >
              {type === 'last_7d' ? '7d' : type === 'last_14d' ? '14d' : type === 'last_30d' ? '30d' : 'Custom'}
            </button>
          ))}
        </div>

        {/* Custom date inputs */}
        {dateRange.type === 'custom' && (
          <div className="flex items-center gap-2">
            <input type="date" value={customStart} onChange={e => setCustomStart(e.target.value)}
              className="bg-zinc-800 border border-zinc-700 rounded-lg px-2 py-1.5 text-white text-xs focus:outline-none focus:border-cyan-400"
              style={{ colorScheme: 'dark' }} />
            <span className="text-zinc-500 text-xs">→</span>
            <input type="date" value={customEnd} onChange={e => setCustomEnd(e.target.value)}
              className="bg-zinc-800 border border-zinc-700 rounded-lg px-2 py-1.5 text-white text-xs focus:outline-none focus:border-cyan-400"
              style={{ colorScheme: 'dark' }} />
          </div>
        )}

        {/* Spacer */}
        <div className="flex-1" />

        {/* Status */}
        {rows.length > 0 && !fetchLoading && (
          <div className="flex items-center gap-1.5 text-sm">
            <div className="w-2 h-2 bg-green-400 rounded-full animate-pulse" />
            <span className="text-zinc-400 text-xs">{rows.length} ad sets</span>
            {lastFetched && (
              <span className="text-zinc-600 text-xs hidden sm:inline">· {lastFetched.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
            )}
          </div>
        )}
        {fetchLoading && (
          <span className="text-xs text-zinc-500">Fetching…</span>
        )}

        {/* Export button */}
        <div className="relative" ref={exportRef}>
          <button
            onMouseDown={e => e.preventDefault()}
            onClick={() => setExportOpen(o => !o)}
            title="Export data"
            className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-200 hover:bg-zinc-700 transition-colors"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
            </svg>
          </button>
          {exportOpen && (
            <div className="absolute right-0 top-full mt-1 z-30 bg-zinc-800 border border-zinc-700 rounded-xl shadow-xl overflow-hidden min-w-[180px]">
              <button
                onClick={() => exportData('csv')}
                className="w-full text-left px-4 py-2.5 text-sm text-zinc-200 hover:bg-zinc-700 flex items-center gap-2 transition-colors"
              >
                <svg className="w-4 h-4 text-zinc-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                </svg>
                Export as CSV
              </button>
              <button
                onClick={() => exportData('xlsx')}
                className="w-full text-left px-4 py-2.5 text-sm text-zinc-200 hover:bg-zinc-700 flex items-center gap-2 transition-colors border-t border-zinc-700"
              >
                <svg className="w-4 h-4 text-green-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 10h18M3 14h18m-9-4v8m-7 0h14a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z" />
                </svg>
                Export as Excel (.xlsx)
              </button>
            </div>
          )}
        </div>

        {/* Refresh button */}
        <button
          onMouseDown={e => e.preventDefault()}
          onClick={() => fetchData(selectedAccountId, dateRange, customStart, customEnd)}
          disabled={fetchLoading || (dateRange.type === 'custom' && (!customStart || !customEnd))}
          title="Refresh data"
          className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-200 hover:bg-zinc-700 disabled:opacity-40 transition-colors"
        >
          <svg className={`w-4 h-4 ${fetchLoading ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
        </button>
      </div>

      {/* Fetch error */}
      {fetchError && (
        <div className="bg-red-950 border border-red-700 rounded-xl px-4 py-3 text-red-300 text-sm">
          {fetchError}
        </div>
      )}
    </>
  );

  if (fetchLoading && liveRows.length === 0) {
    return (
      <div className="space-y-5">
        {toolbar}
        <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-8">
          <div className="space-y-3">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="flex gap-3 items-center py-1">
                <div className="skeleton h-4 flex-[3]" />
                <div className="skeleton h-4 flex-[2]" />
                <div className="skeleton h-4 w-16" />
                <div className="skeleton h-4 w-16" />
                <div className="skeleton h-4 w-12" />
                <div className="skeleton h-4 w-20" />
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (!fetchLoading && liveRows.length === 0) {
    return (
      <div className="space-y-5">
        {toolbar}
        <div className="flex flex-col items-center justify-center py-20 text-zinc-500">
          <svg className="w-16 h-16 mb-4 opacity-30" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
          </svg>
          <p className="text-lg font-medium">No data found</p>
          <p className="text-sm mt-1">Try a different account or date range.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {toolbar}
      <KPICards current={currentKPIs} previous={previousKPIs} />
      <WinnersLosersPanel rows={liveRows} />

      {/* Threshold Settings */}
      <ThresholdSettingsPanel thresholds={thresholds} onChange={onThresholdsChange} />

      {/* Controls */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-4 space-y-3">
        {/* View toggle */}
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex bg-zinc-800 rounded-lg p-1 gap-1">
            <button
              onClick={() => switchView('adset')}
              className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${view === 'adset' ? 'bg-zinc-600 text-white' : 'text-zinc-400 hover:text-white'}`}
            >
              Ad Set View
            </button>
            <button
              onClick={() => switchView('concept')}
              className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${view === 'concept' ? 'bg-zinc-600 text-white' : 'text-zinc-400 hover:text-white'}`}
            >
              Concept Rollup
            </button>
            <button
              onClick={() => switchView('ad')}
              className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${view === 'ad' ? 'bg-zinc-600 text-white' : 'text-zinc-400 hover:text-white'}`}
            >
              Ad View
            </button>
          </div>
          {view === 'ad' && (
            <div className="flex items-center gap-2 ml-2">
              <select
                value={adViewPreset}
                onChange={e => { setAdViewPreset(e.target.value); setAdRows([]); }}
                className="bg-zinc-800 border border-zinc-600 rounded-lg px-2 py-1 text-white text-sm focus:outline-none focus:border-cyan-400 cursor-pointer"
              >
                <option value="last_7d">Last 7 days</option>
                <option value="last_14d">Last 14 days</option>
                <option value="last_30d">Last 30 days</option>
              </select>
              <button
                onClick={() => { setAdRows([]); fetchAdView(adViewPreset); }}
                className="px-2 py-1 bg-zinc-700 hover:bg-zinc-600 text-zinc-300 rounded-lg text-sm transition-colors"
              >
                Refresh
              </button>
            </div>
          )}

          <div className="flex-1 min-w-[200px]">
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search ad sets..."
              className="w-full bg-zinc-800 border border-zinc-600 rounded-lg px-3 py-1.5 text-white text-sm focus:outline-none focus:border-cyan-400"
            />
          </div>
        </div>

        {/* View-specific contextual filters */}
        <div className="flex gap-2 flex-wrap items-center">
          {view === 'adset' && (<>
            <FilterSelect label="Funnel" value={filterFunnel} onChange={setFilterFunnel}
              options={['All', 'PRO', 'RTG', 'Unknown']} />
            <FilterSelect label="Format" value={filterFormat} onChange={setFilterFormat}
              options={['All', 'Video', 'Static', 'Mixed', 'Unknown']} />
            <FilterSelect label="Outcome" value={filterOutcome} onChange={setFilterOutcome}
              options={['All', ...OUTCOME_OPTIONS]} />
            <SearchableSelect label="Ad Set" value={filterAdSetName} onChange={setFilterAdSetName}
              options={adSetNameOptions} />
            <SearchableSelect label="Campaign" value={filterCampaign} onChange={setFilterCampaign}
              options={campaignOptions} />
            <FilterSelect label="Type" value={filterCampaignType} onChange={setFilterCampaignType}
              options={['All', 'Milestone', 'BAU']} />
          </>)}
          {view === 'concept' && (<>
            <FilterSelect label="Format" value={filterFormat} onChange={setFilterFormat}
              options={['All', 'Video', 'Static', 'Mixed', 'Unknown']} />
            <FilterSelect label="Outcome" value={filterOutcome} onChange={setFilterOutcome}
              options={['All', ...OUTCOME_OPTIONS]} />
            <SearchableSelect label="Concept" value={filterConceptName} onChange={setFilterConceptName}
              options={conceptNameOptions} />
          </>)}
          {view === 'ad' && (<>
            <SearchableSelect label="Ad Name" value={filterAdName} onChange={setFilterAdName}
              options={adNameOptions} />
            <SearchableSelect label="Campaign" value={filterAdCampaign} onChange={setFilterAdCampaign}
              options={adCampaignOptions} />
          </>)}
        </div>

        <div className="flex items-center justify-between">
          <div className="text-xs text-zinc-500">
            {view === 'ad'
              ? (adViewLoading ? 'Loading ads…' : `Showing ${filteredAdRows.length} / ${adRows.length} ads`)
              : `Showing ${view === 'adset' ? filteredRows.length : filteredConcepts.length} / ${view === 'adset' ? liveRows.length : concepts.length} ${view === 'adset' ? 'ad sets' : 'concepts'}`}
          </div>
          <div className="flex items-center gap-3">
            {hasCustomWidths(view) && (
              <button
                onClick={() => resetColWidths(view)}
                title="Reset column widths"
                className="text-xs text-zinc-500 hover:text-zinc-300 transition-colors flex items-center gap-1"
              >
                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                </svg>
                Reset columns
              </button>
            )}
            {hasActiveFilters && (
              <button onClick={clearFilters} className="text-xs text-cyan-400 hover:text-cyan-300 transition-colors">
                Clear filters
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          {view === 'ad' ? (
            adViewLoading ? (
              <div className="p-4 space-y-2">
                {Array.from({ length: 8 }).map((_, i) => (
                  <div key={i} className="flex gap-3 items-center py-2">
                    <div className="skeleton h-4 flex-[3]" />
                    <div className="skeleton h-4 flex-[2]" />
                    <div className="skeleton h-4 flex-[2]" />
                    <div className="skeleton h-4 w-16" />
                    <div className="skeleton h-4 w-16" />
                    <div className="skeleton h-4 w-12" />
                    <div className="skeleton h-4 w-12" />
                    <div className="skeleton h-4 w-16" />
                    <div className="skeleton h-4 w-14" />
                    <div className="skeleton h-4 w-12" />
                  </div>
                ))}
              </div>
            ) : adViewError ? (
              <div className="flex items-center justify-center py-16 text-red-400 text-sm">{adViewError}</div>
            ) : filteredAdRows.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16 text-zinc-500 gap-3">
                <svg className="w-10 h-10 opacity-30" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9.172 16.172a4 4 0 015.656 0M9 10h.01M15 10h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
                <p className="text-sm font-medium">No ads found for this date range</p>
                <p className="text-xs">Try a different date preset or refresh.</p>
              </div>
            ) : (
              <table style={{ tableLayout: 'fixed', width: `${tableW('ad', AD_COL_KEYS)}px` }} className="text-sm animate-fade-in">
                {colgroupEl('ad', AD_COL_KEYS)}
                <thead className="bg-zinc-800/50 border-b border-zinc-700">
                  <tr>
                    <Th k="adName" label="Ad Name" viewKey="ad" />
                    <Th k="adSetName" label="Ad Set" viewKey="ad" />
                    <Th k="campaignName" label="Campaign" viewKey="ad" />
                    <Th k="spend" label="Spend" right viewKey="ad" />
                    <Th k="impressions" label="Impr." right viewKey="ad" />
                    <Th k="clicks" label="Clicks" right viewKey="ad" />
                    <Th k="purchases" label="Purch." right viewKey="ad" />
                    <Th k="revenue" label="Revenue" right viewKey="ad" />
                    <Th k="roas" label="ROAS" right viewKey="ad" />
                    <Th k="ctr" label="CTR" right viewKey="ad" />
                    <Th k="daysRunning" label="Days" right viewKey="ad" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800">
                  {filteredAdRows.map((row, i) => (
                    <tr key={i} className="hover:bg-zinc-800/40 transition-colors">
                      <td className="px-3 py-3 overflow-hidden">
                        <div className="text-white font-medium text-xs leading-tight truncate" title={row.adName ?? ''}>{parseAdName(row.adName ?? '')}</div>
                        <div className="text-zinc-500 text-[11px] leading-tight truncate mt-0.5">
                          {[parseConceptName(row.adSetName), detectFormat(row.adSetName) !== 'Unknown' ? detectFormat(row.adSetName) : ''].filter(Boolean).join(' · ')}
                        </div>
                      </td>
                      <td className="px-3 py-3 overflow-hidden">
                        <div className="text-zinc-300 text-xs truncate" title={row.adSetName}>{parseAdSetName(row.adSetName)}</div>
                      </td>
                      <td className="px-3 py-3 overflow-hidden">
                        <div className="text-zinc-500 text-xs truncate" title={row.campaignName}>{row.campaignName}</div>
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-zinc-200">{formatCurrency(row.spend)}</td>
                      <td className="px-3 py-3 text-right text-zinc-300">{row.impressions.toLocaleString()}</td>
                      <td className="px-3 py-3 text-right text-zinc-300">{row.clicks.toLocaleString()}</td>
                      <td className="px-3 py-3 text-right text-zinc-200">{row.purchases}</td>
                      <td className="px-3 py-3 text-right font-mono text-zinc-200">{formatCurrency(row.revenue)}</td>
                      <td className={`px-3 py-3 text-right font-mono font-semibold ${row.roas >= 1.5 ? 'text-green-400' : row.roas > 0 ? 'text-yellow-400' : 'text-zinc-500'}`}>{formatROAS(row.roas)}</td>
                      <td className="px-3 py-3 text-right text-zinc-300">{formatPercent(row.ctr)}</td>
                      <td className="px-3 py-3 text-right">
                        {(() => {
                          const d = parseDaysRunning(row.adName);
                          if (d === null) return <span className="text-zinc-600 text-xs">—</span>;
                          return <span className={`text-xs font-mono ${daysColor(d)}`}>{d}d</span>;
                        })()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          ) : view === 'adset' ? (
            filteredRows.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16 text-zinc-500 gap-3">
                <svg className="w-10 h-10 opacity-30" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9.172 16.172a4 4 0 015.656 0M9 10h.01M15 10h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
                <p className="text-sm font-medium">No ad sets match your filters</p>
                <p className="text-xs">Try adjusting the search or filter options.</p>
              </div>
            ) : (
            <table style={{ tableLayout: 'fixed', width: `${tableW('adset', ADSET_COL_KEYS)}px` }} className="text-sm animate-fade-in">
              {colgroupEl('adset', ADSET_COL_KEYS)}
              <thead className="bg-zinc-800/50 border-b border-zinc-700">
                <tr>
                  <th className="px-3 py-3 relative">{dh('adset', 'thumbnail')}</th>
                  <Th k="adSetName" label="Ad Set Name" viewKey="adset" />
                  <Th k="campaignType" label="Type" viewKey="adset" />
                  <Th k="funnel" label="Funnel" viewKey="adset" />
                  <Th k="format" label="Format" viewKey="adset" />
                  <Th k="spend" label="Spend" right viewKey="adset" />
                  <Th k="revenue" label="Revenue" right viewKey="adset" />
                  <Th k="purchases" label="Purch." right viewKey="adset" />
                  <Th k="roas" label="ROAS" right viewKey="adset" />
                  <Th k="cpa" label="CPA" right viewKey="adset" />
                  <Th k="ctr" label="CTR" right viewKey="adset" />
                  <Th k="daysRunning" label="Days" right viewKey="adset" />
                  <Th k="outcome" label="Outcome" viewKey="adset" />
                  <th className="px-3 py-3 text-left text-xs font-semibold text-zinc-400 uppercase tracking-wide relative">
                    Next Step{dh('adset', 'nextStep')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800">
                {filteredRows.map(row => (
                  <tr key={row.id} className="hover:bg-zinc-800/40 transition-colors">
                    <td className="px-2 py-2 w-12">
                      {row.thumbnail_url ? (
                        <img
                          src={row.thumbnail_url}
                          alt=""
                          className="w-10 h-10 rounded object-cover bg-zinc-800"
                        />
                      ) : (
                        <div className="w-10 h-10 rounded bg-zinc-800 flex items-center justify-center">
                          <svg className="w-4 h-4 text-zinc-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                          </svg>
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-3 overflow-hidden">
                      <div className="text-white font-medium text-xs leading-tight truncate" title={row.adSetName}>{parseAdSetName(row.adSetName)}</div>
                      <div className="text-zinc-500 text-[11px] leading-tight truncate mt-0.5">{parseConceptName(row.adSetName)}{row.format !== 'Unknown' ? ` · ${row.format}` : ''}</div>
                    </td>
                    <td className="px-3 py-3">
                      {(() => {
                        const ct = detectCampaignType(row.campaignName);
                        if (!ct) return <span className="text-zinc-600 text-xs">—</span>;
                        return (
                          <span className={`text-xs font-medium px-2 py-0.5 rounded-full whitespace-nowrap ${ct === 'Milestone' ? 'bg-amber-900/50 text-amber-300 border border-amber-700/50' : 'bg-zinc-800 text-zinc-400 border border-zinc-700'}`}>
                            {ct}
                          </span>
                        );
                      })()}
                    </td>
                    <td className="px-3 py-3">
                      <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${row.funnel === 'PRO' ? 'bg-blue-900 text-blue-300' : row.funnel === 'RTG' ? 'bg-purple-900 text-purple-300' : 'bg-zinc-800 text-zinc-400'}`}>
                        {row.funnel}
                      </span>
                    </td>
                    <td className="px-3 py-3">
                      <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${row.format === 'Video' ? 'bg-orange-900 text-orange-300' : row.format === 'Static' ? 'bg-teal-900 text-teal-300' : row.format === 'Mixed' ? 'bg-violet-900 text-violet-300' : 'bg-zinc-800 text-zinc-400'}`}>
                        {row.format}
                      </span>
                    </td>
                    <td className={`px-3 py-3 text-right font-mono text-zinc-200`}>{formatCurrency(row.spend)}</td>
                    <td className={`px-3 py-3 text-right font-mono text-zinc-200`}>{formatCurrency(row.revenue)}</td>
                    <td className="px-3 py-3 text-right text-zinc-200">{row.purchases}</td>
                    <td className={`px-3 py-3 text-right font-mono font-semibold ${roasColor(row.roas, row.funnel, thresholds)}`}>{formatROAS(row.roas)}</td>
                    <td className={`px-3 py-3 text-right font-mono ${cpaColor(row.cpa, row.funnel, thresholds)}`}>{row.cpa > 0 ? formatCurrency(row.cpa) : '—'}</td>
                    <td className="px-3 py-3 text-right text-zinc-300">{formatPercent(row.ctr)}</td>
                    <td className="px-3 py-3 text-right">
                      {(() => {
                        const d = parseDaysRunning(row.adSetName);
                        if (d === null) return <span className="text-zinc-600 text-xs">—</span>;
                        return <span className={`text-xs font-mono ${daysColor(d)}`}>{d}d</span>;
                      })()}
                    </td>
                    <td className="px-3 py-3">
                      <span className={`text-xs font-medium px-2 py-1 rounded-full whitespace-nowrap ${outcomeColor(row.outcome)}`}>
                        {row.outcome}
                      </span>
                    </td>
                    <td className="px-3 py-3 overflow-hidden">
                      <span className="text-xs text-zinc-400 truncate block" title={row.nextStep}>{row.nextStep}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            )
          ) : (
            filteredConcepts.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16 text-zinc-500 gap-3">
                <svg className="w-10 h-10 opacity-30" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9.172 16.172a4 4 0 015.656 0M9 10h.01M15 10h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
                <p className="text-sm font-medium">No concepts match your filters</p>
                <p className="text-xs">Try adjusting the search or filter options.</p>
              </div>
            ) : (
            <table style={{ tableLayout: 'fixed', width: `${tableW('concept', CONCEPT_COL_KEYS)}px` }} className="text-sm animate-fade-in">
              {colgroupEl('concept', CONCEPT_COL_KEYS)}
              <thead className="bg-zinc-800/50 border-b border-zinc-700">
                <tr>
                  <Th k="concept" label="Concept" viewKey="concept" />
                  <Th k="funnel" label="Funnel" viewKey="concept" />
                  <Th k="format" label="Format" viewKey="concept" />
                  <Th k="adSetCount" label="# Sets" right viewKey="concept" />
                  <Th k="totalSpend" label="Spend" right viewKey="concept" />
                  <Th k="totalRevenue" label="Revenue" right viewKey="concept" />
                  <Th k="totalPurchases" label="Purch." right viewKey="concept" />
                  <Th k="roas" label="ROAS" right viewKey="concept" />
                  <Th k="cpa" label="CPA" right viewKey="concept" />
                  <Th k="avgCtr" label="CTR" right viewKey="concept" />
                  <Th k="outcome" label="Outcome" viewKey="concept" />
                  <th className="px-3 py-3 text-left text-xs font-semibold text-zinc-400 uppercase tracking-wide relative">
                    Next Step{dh('concept', 'nextStep')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800">
                {filteredConcepts.map((c, i) => (
                  <tr key={i} className="hover:bg-zinc-800/40 transition-colors">
                    <td className="px-3 py-3 overflow-hidden">
                      <div className="text-white font-medium text-xs leading-tight truncate" title={c.concept}>{c.concept}</div>
                      {c.format !== 'Unknown' && <div className="text-zinc-500 text-[11px] leading-tight truncate mt-0.5">{c.format}</div>}
                    </td>
                    <td className="px-3 py-3">
                      <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${c.funnel === 'PRO' ? 'bg-blue-900 text-blue-300' : c.funnel === 'RTG' ? 'bg-purple-900 text-purple-300' : 'bg-zinc-800 text-zinc-400'}`}>
                        {c.funnel}
                      </span>
                    </td>
                    <td className="px-3 py-3">
                      <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${c.format === 'Video' ? 'bg-orange-900 text-orange-300' : c.format === 'Static' ? 'bg-teal-900 text-teal-300' : c.format === 'Mixed' ? 'bg-violet-900 text-violet-300' : 'bg-zinc-800 text-zinc-400'}`}>
                        {c.format}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-right text-zinc-400">{c.adSetCount}</td>
                    <td className="px-3 py-3 text-right font-mono text-zinc-200">{formatCurrency(c.totalSpend)}</td>
                    <td className="px-3 py-3 text-right font-mono text-zinc-200">{formatCurrency(c.totalRevenue)}</td>
                    <td className="px-3 py-3 text-right text-zinc-200">{c.totalPurchases}</td>
                    <td className={`px-3 py-3 text-right font-mono font-semibold ${roasColor(c.roas, c.funnel, thresholds)}`}>{formatROAS(c.roas)}</td>
                    <td className={`px-3 py-3 text-right font-mono ${cpaColor(c.cpa, c.funnel, thresholds)}`}>{c.cpa > 0 ? formatCurrency(c.cpa) : '—'}</td>
                    <td className="px-3 py-3 text-right text-zinc-300">{formatPercent(c.avgCtr)}</td>
                    <td className="px-3 py-3">
                      <span className={`text-xs font-medium px-2 py-1 rounded-full whitespace-nowrap ${outcomeColor(c.outcome)}`}>
                        {c.outcome}
                      </span>
                    </td>
                    <td className="px-3 py-3 overflow-hidden">
                      <span className="text-xs text-zinc-400 truncate block">{c.nextStep}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            )
          )}
        </div>
      </div>
    </div>
  );
}

function WinnerCard({ row }: { row: AdSetRow }) {
  const isAd = !!row.adName;
  const line1 = isAd ? parseAdName(row.adName!) : parseConceptName(row.adSetName);
  const fmtSuffix = row.format !== 'Unknown' ? ` · ${row.format}` : '';
  const line2 = isAd
    ? (row.format !== 'Unknown' ? row.format : undefined)
    : `${parseAdSetName(row.adSetName)}${fmtSuffix}`;
  return (
    <div className="bg-green-950/30 border border-green-700/40 rounded-xl px-3 py-2.5">
      <div className="flex items-start justify-between gap-2 mb-1">
        <div className="flex-1 min-w-0">
          <p className="text-white text-xs font-semibold leading-snug line-clamp-2" title={line1}>{line1}</p>
          {line2 && <p className="text-zinc-500 text-[11px] truncate mt-0.5" title={line2}>{line2}</p>}
        </div>
        <span className="text-base font-bold text-green-400 leading-none shrink-0">{formatROAS(row.roas)}</span>
      </div>
      <div className="flex items-center gap-1.5 flex-wrap mt-1">
        <span className={`text-xs font-medium px-1.5 py-0.5 rounded-full ${outcomeColor(row.outcome)}`}>{row.outcome}</span>
        <span className="text-xs text-zinc-500">
          {row.purchases > 0 ? `${row.purchases} purchases · ` : ''}{formatCurrency(row.spend)} spent{row.revenue > 0 ? ` · ${formatCurrency(row.revenue)} revenue` : ''}
        </span>
      </div>
    </div>
  );
}

function LoserCard({ row }: { row: AdSetRow }) {
  const isAd = !!row.adName;
  const line1 = isAd ? parseAdName(row.adName!) : parseConceptName(row.adSetName);
  const fmtSuffix = row.format !== 'Unknown' ? ` · ${row.format}` : '';
  const line2 = isAd
    ? (row.format !== 'Unknown' ? row.format : undefined)
    : `${parseAdSetName(row.adSetName)}${fmtSuffix}`;
  return (
    <div className="bg-red-950/30 border border-red-700/40 rounded-xl px-3 py-2.5">
      <div className="flex items-start justify-between gap-2 mb-1">
        <div className="flex-1 min-w-0">
          <p className="text-white text-xs font-semibold leading-snug line-clamp-2" title={line1}>{line1}</p>
          {line2 && <p className="text-zinc-500 text-[11px] truncate mt-0.5" title={line2}>{line2}</p>}
        </div>
        <span className="text-base font-bold text-red-400 leading-none shrink-0">{formatROAS(row.roas)}</span>
      </div>
      <div className="flex items-center gap-1.5 flex-wrap mt-1">
        <span className={`text-xs font-medium px-1.5 py-0.5 rounded-full ${outcomeColor(row.outcome)}`}>{row.outcome}</span>
        <span className="text-xs text-zinc-500">
          {formatCurrency(row.spend)} spent{row.revenue > 0 ? ` · ${formatCurrency(row.revenue)} revenue` : ''}{row.cpa > 0 ? ` · ${formatCurrency(row.cpa)} CPA` : ''}
        </span>
      </div>
    </div>
  );
}

function WinnersLosersPanel({ rows }: { rows: AdSetRow[] }) {
  const winners = rows
    .filter(r => r.outcome === 'PRO Winner' || r.outcome === 'RTG Winner')
    .sort((a, b) => b.roas - a.roas)
    .slice(0, 5);
  const losers = rows
    .filter(r => r.outcome === 'Loser - High CPA')
    .sort((a, b) => b.spend - a.spend)
    .slice(0, 5);
  if (winners.length === 0 && losers.length === 0) return null;
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
      {winners.length > 0 && (
        <div>
          <h3 className="text-xs font-semibold text-zinc-400 uppercase tracking-wide mb-3 flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-green-400 inline-block"></span>Top Winners
          </h3>
          <div className="space-y-2">{winners.map(row => <WinnerCard key={row.id} row={row} />)}</div>
        </div>
      )}
      {losers.length > 0 && (
        <div>
          <h3 className="text-xs font-semibold text-zinc-400 uppercase tracking-wide mb-3 flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-red-400 inline-block"></span>Top Losers
          </h3>
          <div className="space-y-2">{losers.map(row => <LoserCard key={row.id} row={row} />)}</div>
        </div>
      )}
    </div>
  );
}

function SearchableSelect({ label, value, onChange, options }: {
  label: string; value: string; onChange: (v: string) => void; options: string[];
}) {
  const listId = `sl-${label.replace(/\s+/g, '-')}`;
  return (
    <div className="flex items-center gap-2">
      <span className="text-xs text-zinc-500">{label}:</span>
      <div className="relative">
        <input
          type="text"
          list={listId}
          value={value === 'All' ? '' : value}
          onChange={e => onChange(e.target.value || 'All')}
          onBlur={e => { if (!options.includes(e.target.value)) onChange('All'); }}
          placeholder={`All`}
          className="bg-zinc-800 border border-zinc-600 rounded-lg px-2 py-1 text-white text-sm focus:outline-none focus:border-cyan-400 w-[160px] placeholder:text-zinc-500"
        />
        <datalist id={listId}>
          {options.filter(o => o !== 'All').map(o => <option key={o} value={o} />)}
        </datalist>
      </div>
    </div>
  );
}

function FilterSelect({ label, value, onChange, options }: {
  label: string; value: string; onChange: (v: string) => void; options: string[];
}) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-xs text-zinc-500">{label}:</span>
      <select
        value={value}
        onChange={e => onChange(e.target.value)}
        className="bg-zinc-800 border border-zinc-600 rounded-lg px-2 py-1 text-white text-sm focus:outline-none focus:border-cyan-400 cursor-pointer"
      >
        {options.map(o => (
          <option key={o} value={o}>{o}</option>
        ))}
      </select>
    </div>
  );
}
