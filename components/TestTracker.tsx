'use client';

import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { AdSetRow, OutcomeType, ThresholdSettings, AppData, DateRange } from '@/lib/types';
import { computeKPIs, computeOutcome, computeNextStep, outcomeColor, roasColor, cpaColor, formatCurrency, formatROAS, formatPercent, detectFormat } from '@/lib/utils';
import { parseAPIResponse, parseAdName, parseAdSetName, parseConceptName } from '@/lib/parseData';
import { AD_ACCOUNTS } from '@/lib/accounts';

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
  accountId: string;
  dateRange?: string;
  customStart?: string;
  customEnd?: string;
  fetchKey?: number;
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

type SortKey = keyof AdSetRow | keyof AdRow | '';
type SortDir = 'asc' | 'desc';
type ViewMode = 'concept' | 'adset' | 'ad';

interface ConceptGroup {
  conceptName: string;
  spend: number;
  revenue: number;
  roas: number;
  purchases: number;
  cpa: number;
  ctr: number;
  adSetCount: number;
  rows: AdSetRow[];
}

function groupByConcept(rows: AdSetRow[]): ConceptGroup[] {
  const map = new Map<string, { spend: number; revenue: number; purchases: number; ctrSum: number; rows: AdSetRow[] }>();
  for (const r of rows) {
    const key = parseConceptName(r.adSetName);
    if (!map.has(key)) map.set(key, { spend: 0, revenue: 0, purchases: 0, ctrSum: 0, rows: [] });
    const g = map.get(key)!;
    g.spend += r.spend;
    g.revenue += r.revenue;
    g.purchases += r.purchases;
    g.ctrSum += r.ctr;
    g.rows.push(r);
  }
  return Array.from(map.entries()).map(([conceptName, g]) => ({
    conceptName,
    spend: g.spend,
    revenue: g.revenue,
    roas: g.spend > 0 ? g.revenue / g.spend : 0,
    purchases: g.purchases,
    cpa: g.purchases > 0 ? g.spend / g.purchases : 0,
    ctr: g.rows.length > 0 ? g.ctrSum / g.rows.length : 0,
    adSetCount: g.rows.length,
    rows: g.rows,
  }));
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
  adSetName: 280, adName: 280,
  conceptName: 260,
  spend: 100, starts: 90, cpStart: 110, revenue: 100,
  purchases: 100, roas: 100, cpa: 100,
  ctr: 100, impressions: 100, clicks: 100,
  funnel: 90, format: 90, adSetCount: 80,
  campaignName: 140, status: 220,
};
const COL_MIN_W: Record<string, number> = {
  adSetName: 150, adName: 150, conceptName: 150, campaignName: 100,
  status: 120, adSetCount: 60,
};
const colDefW = (k: string) => COL_DEF_W[k] ?? 120;
const colMinW = (k: string) => COL_MIN_W[k] ?? 80;

const ADSET_COL_KEYS    = ['adSetName','funnel','format','spend','starts','cpStart','revenue','roas','cpa','ctr','status'] as const;
const AD_COL_KEYS       = ['adName','adSetName','campaignName','spend','impressions','clicks','revenue','roas','ctr'] as const;
const CONCEPT_COL_KEYS  = ['conceptName','adSetCount','spend','revenue','roas','purchases','cpa','ctr'] as const;

export default function TestTracker({ data, thresholds, onThresholdsChange, onDataLoaded, accountId: selectedAccountId, dateRange: globalDateRange, customStart: globalCustomStart, customEnd: globalCustomEnd, fetchKey }: TestTrackerProps) {
  // ── Toolbar / fetch state ────────────────────────────────────────────────
  const [dateRange, setDateRange] = useState<DateRange>({ type: (globalDateRange ?? 'last_30d') as DateRange['type'] });
  const [customStart, setCustomStart] = useState(globalCustomStart ?? '');
  const [customEnd, setCustomEnd] = useState(globalCustomEnd ?? '');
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
  const [view, setView] = useState<ViewMode>('concept');
  const [conceptSortKey, setConceptSortKey] = useState('spend');
  const [conceptSortDir, setConceptSortDir] = useState<SortDir>('desc');
  const [expandedConcepts, setExpandedConcepts] = useState<Set<string>>(new Set());
  const [filterFunnel, setFilterFunnel] = useState<string>('All');
  const [filterFormat, setFilterFormat] = useState<string>('All');
  const [filterOutcome, setFilterOutcome] = useState<string>('All');
  const [filterAdSetName, setFilterAdSetName] = useState<string>('All');
  const [filterCampaign, setFilterCampaign] = useState<string>('All');
  const [filterAdName, setFilterAdName] = useState<string>('All');
  const [filterAdCampaign, setFilterAdCampaign] = useState<string>('All');
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('spend');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const [adRows, setAdRows] = useState<AdRow[]>([]);
  const [adViewLoading, setAdViewLoading] = useState(false);
  const [adViewError, setAdViewError] = useState('');

  // ── Column resize ────────────────────────────────────────────────────────
  const [colWidths, setColWidths] = useState<Record<string, Record<string, number>>>({});
  const colWidthsRef = useRef<Record<string, Record<string, number>>>({});
  const dragColRef = useRef<{ key: string; view: string; startX: number; startW: number; minW: number } | null>(null);
  const tableWrapperRef = useRef<HTMLDivElement>(null);
  const topScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const saved: Record<string, Record<string, number>> = {};
    for (const v of ['concept', 'adset', 'ad']) {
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

  // ── Scroll sync — top mirror ↔ table wrapper ────────────────────────────
  useEffect(() => {
    const wrapper = tableWrapperRef.current;
    const top = topScrollRef.current;
    if (!wrapper || !top) return;
    let syncing = false;
    const onWrapper = () => { if (!syncing) { syncing = true; top.scrollLeft = wrapper.scrollLeft; syncing = false; } };
    const onTop    = () => { if (!syncing) { syncing = true; wrapper.scrollLeft = top.scrollLeft; syncing = false; } };
    wrapper.addEventListener('scroll', onWrapper);
    top.addEventListener('scroll', onTop);
    return () => { wrapper.removeEventListener('scroll', onWrapper); top.removeEventListener('scroll', onTop); };
  }, []);

  const rows = data.current;
  const prevRows = data.previous;

  // Recompute outcome + nextStep live whenever thresholds change
  const liveRows = useMemo(() => rows.map(r => {
    const outcome = computeOutcome(r, thresholds);
    return { ...r, outcome, nextStep: computeNextStep(outcome, r.format) };
  }), [rows, thresholds]);

  const currentKPIs = useMemo(() => computeKPIs(liveRows), [liveRows]);
  const previousKPIs = useMemo(() => (prevRows ? computeKPIs(prevRows) : undefined), [prevRows]);

  // ── Dynamic filter options ────────────────────────────────────────────────
  const adSetNameOptions = useMemo(() =>
    ['All', ...Array.from(new Set(liveRows.map(r => parseAdSetName(r.adSetName)))).sort()], [liveRows]);
  const campaignOptions = useMemo(() =>
    ['All', ...Array.from(new Set(liveRows.map(r => r.campaignName).filter(Boolean))).sort()], [liveRows]);
  const adNameOptions = useMemo(() =>
    ['All', ...Array.from(new Set(adRows.map(r => parseAdName(r.adName)).filter(Boolean))).sort()], [adRows]);
  const adCampaignOptions = useMemo(() =>
    ['All', ...Array.from(new Set(adRows.map(r => r.campaignName).filter(Boolean))).sort()], [adRows]);

  const hasActiveFilters =
    filterFunnel !== 'All' || filterFormat !== 'All' || filterOutcome !== 'All' ||
    filterAdSetName !== 'All' || filterCampaign !== 'All' ||
    filterAdName !== 'All' || filterAdCampaign !== 'All' || !!search;

  const clearFilters = () => {
    setFilterFunnel('All'); setFilterFormat('All'); setFilterOutcome('All');
    setFilterAdSetName('All'); setFilterCampaign('All');
    setFilterAdName('All'); setFilterAdCampaign('All'); setSearch('');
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
    if (search) {
      const s = search.toLowerCase();
      filtered = filtered.filter(r =>
        r.adSetName.toLowerCase().includes(s) || r.campaignName.toLowerCase().includes(s)
      );
    }
    return [...filtered].sort((a, b) => {
      const ak = (a as unknown as Record<string, unknown>)[sortKey as string] ?? 0;
      const bk = (b as unknown as Record<string, unknown>)[sortKey as string] ?? 0;
      const cmp = typeof ak === 'string' ? ak.localeCompare(bk as string) : (ak as number) - (bk as number);
      return sortDir === 'desc' ? -cmp : cmp;
    });
  }, [liveRows, filterFunnel, filterFormat, filterOutcome, filterAdSetName, filterCampaign, search, sortKey, sortDir]);

  const fetchAdView = useCallback(async () => {
    setAdViewLoading(true);
    setAdViewError('');
    try {
      const params = new URLSearchParams({ level: 'ad' });
      if (globalDateRange === 'custom' && globalCustomStart && globalCustomEnd) {
        params.set('since', globalCustomStart);
        params.set('until', globalCustomEnd);
      } else if (globalDateRange === 'mtd') {
        const t = new Date();
        const yyyy = t.getFullYear();
        const mm = String(t.getMonth() + 1).padStart(2, '0');
        const dd = String(t.getDate()).padStart(2, '0');
        params.set('since', `${yyyy}-${mm}-01`);
        params.set('until', `${yyyy}-${mm}-${dd}`);
      } else if (globalDateRange === 'ytd') {
        const t = new Date();
        const yyyy = t.getFullYear();
        const mm = String(t.getMonth() + 1).padStart(2, '0');
        const dd = String(t.getDate()).padStart(2, '0');
        params.set('since', `${yyyy}-01-01`);
        params.set('until', `${yyyy}-${mm}-${dd}`);
      } else {
        params.set('date_preset', globalDateRange ?? 'last_14d');
      }
      const res = await fetch(`/api/meta?${params.toString()}`);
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
  }, [globalDateRange, globalCustomStart, globalCustomEnd]);

  useEffect(() => {
    if (view === 'ad' && adRows.length === 0 && !adViewLoading) {
      fetchAdView();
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
    if (!accountId.startsWith('act_')) return; // no Meta account configured for this account
    setFetchLoading(true);
    setFetchError('');
    try {
      const params = new URLSearchParams();
      params.set('account_id', accountId);
      if (range.type === 'custom' && start && end) {
        params.set('since', start);
        params.set('until', end);
      } else if (range.type === 'mtd') {
        const today = new Date();
        const mm = String(today.getMonth() + 1).padStart(2, '0');
        const dd = String(today.getDate()).padStart(2, '0');
        const yyyy = today.getFullYear();
        params.set('since', `${yyyy}-${mm}-01`);
        params.set('until', `${yyyy}-${mm}-${dd}`);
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
          range.type === 'mtd'      ? 'month to date' :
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

  // Sync global date range into local state when it changes from parent
  useEffect(() => {
    if (globalDateRange) {
      const type = globalDateRange as DateRange['type'];
      setDateRange({ type });
    }
  }, [globalDateRange]);

  useEffect(() => {
    if (globalCustomStart !== undefined) setCustomStart(globalCustomStart);
  }, [globalCustomStart]);

  useEffect(() => {
    if (globalCustomEnd !== undefined) setCustomEnd(globalCustomEnd);
  }, [globalCustomEnd]);

  // Re-fetch when fetchKey increments (triggered by global date range changes)
  useEffect(() => {
    if (fetchKey === undefined || fetchKey === 0) return;
    const type = (globalDateRange ?? 'last_30d') as DateRange['type'];
    const start = globalCustomStart ?? '';
    const end = globalCustomEnd ?? '';
    if (type === 'custom' && (!start || !end)) return;
    fetchData(selectedAccountId, { type }, start, end);
    setAdRows([]); // Clear ad rows so they re-fetch with the new date range
  }, [fetchKey]); // eslint-disable-line react-hooks/exhaustive-deps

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
      const ak = (a as unknown as Record<string, unknown>)[sortKey as string] ?? 0;
      const bk = (b as unknown as Record<string, unknown>)[sortKey as string] ?? 0;
      const cmp = typeof ak === 'string' ? ak.localeCompare(bk as string) : (ak as number) - (bk as number);
      return sortDir === 'desc' ? -cmp : cmp;
    });
  }, [adRows, filterAdName, filterAdCampaign, search, sortKey, sortDir]);

  const conceptGroups = useMemo(() => {
    const groups = groupByConcept(liveRows);
    return [...groups].sort((a, b) => {
      const av = (a as unknown as Record<string, unknown>)[conceptSortKey] ?? 0;
      const bv = (b as unknown as Record<string, unknown>)[conceptSortKey] ?? 0;
      const cmp = typeof av === 'string' ? (av as string).localeCompare(bv as string) : (av as number) - (bv as number);
      return conceptSortDir === 'desc' ? -cmp : cmp;
    });
  }, [liveRows, conceptSortKey, conceptSortDir]);

  // ── Export ────────────────────────────────────────────────────────────────

  const exportData = useCallback(async (format: 'csv' | 'xlsx') => {
    setExportOpen(false);
    const accountName = slugify(AD_ACCOUNTS.find(a => a.id === selectedAccountId)?.name ?? selectedAccountId);
    const rangePart = dateRange.type === 'custom' ? `${customStart}_${customEnd}` : dateRange.type.replace('last_', '');
    const datePart = new Date().toISOString().slice(0, 10);
    const viewLabel = view === 'concept' ? 'concept' : view === 'adset' ? 'adset' : 'ad';
    const baseName = `morpheus_${accountName}_${rangePart}_${viewLabel}_${datePart}`;

    let headers: string[];
    let rowData: (string | number)[][];

    if (view === 'concept') {
      headers = ['Concept', 'Ad Sets', 'Spend', 'Revenue', 'ROAS %', 'Purchases', 'CPA', 'CTR %'];
      rowData = conceptGroups.map(g => [
        g.conceptName, g.adSetCount,
        g.spend, g.revenue,
        parseFloat((g.roas * 100).toFixed(0)),
        g.purchases,
        g.cpa > 0 ? parseFloat(g.cpa.toFixed(2)) : 0,
        parseFloat((g.ctr * 100).toFixed(4)),
      ]);
    } else if (view === 'adset') {
      headers = ['Ad Set Name', 'Campaign', 'Funnel', 'Format', 'Spend', 'Revenue', 'ROAS %', 'Purchases', 'CPA', 'CTR %', 'Outcome', 'Next Step'];
      rowData = filteredRows.map(r => [
        r.adSetName, r.campaignName, r.funnel, r.format,
        r.spend, r.revenue, parseFloat((r.roas * 100).toFixed(0)),
        r.purchases, r.cpa > 0 ? parseFloat(r.cpa.toFixed(2)) : 0,
        parseFloat((r.ctr * 100).toFixed(4)),
        r.outcome, r.nextStep,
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
  }, [view, filteredRows, filteredAdRows, selectedAccountId, dateRange, customStart, customEnd]);

  const handleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setSortKey(key); setSortDir('desc'); }
  };

  const SortIcon = ({ k }: { k: SortKey }) => {
    if (sortKey !== k) return <span className="text-zinc-600 ml-1">↕</span>;
    return <span className="text-cyan-400 ml-1">{sortDir === 'desc' ? '↓' : '↑'}</span>;
  };

  const handleConceptSort = (key: string) => {
    if (conceptSortKey === key) setConceptSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setConceptSortKey(key); setConceptSortDir('desc'); }
  };
  const ConceptSortIcon = ({ k }: { k: string }) => {
    if (conceptSortKey !== k) return <span className="text-zinc-600 ml-1">↕</span>;
    return <span className="text-cyan-400 ml-1">{conceptSortDir === 'desc' ? '↓' : '↑'}</span>;
  };

  const ConceptTh = ({ k, label, right, center }: { k: string; label: string; right?: boolean; center?: boolean }) => (
    <th
      onClick={() => handleConceptSort(k)}
      className={`px-3 py-2 text-xs font-semibold text-zinc-400 uppercase tracking-wider cursor-pointer hover:text-white transition-colors whitespace-nowrap relative ${center ? 'text-center' : right ? 'text-right' : 'text-left'}`}
    >
      {label}<ConceptSortIcon k={k} />
      {dh('concept', k)}
    </th>
  );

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

  const Th = ({ k, label, right, center, viewKey }: { k: SortKey; label: string; right?: boolean; center?: boolean; viewKey: string }) => (
    <th
      onClick={() => handleSort(k)}
      className={`px-3 py-2 text-xs font-semibold text-zinc-400 uppercase tracking-wider cursor-pointer hover:text-white transition-colors whitespace-nowrap relative ${center ? 'text-center' : right ? 'text-right' : 'text-left'}`}
    >
      {label}<SortIcon k={k} />
      {dh(viewKey, k as string)}
    </th>
  );

  const toolbar = (
    <>
      {/* Toast */}
      <div className={`fixed top-6 left-1/2 -translate-x-1/2 z-[9999] transition-all duration-300 ${toastVisible ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-2 pointer-events-none'}`}>
        <div className="flex items-center gap-2 bg-zinc-800 border border-green-600 text-emerald-400 text-sm font-medium px-4 py-2.5 rounded-xl shadow-xl">
          <svg className="w-4 h-4 text-emerald-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
          {toastMsg}
        </div>
      </div>

      {/* Toolbar */}
      <div className="bg-zinc-900/95 backdrop-blur-sm border border-zinc-700 rounded-xl px-4 py-3 flex flex-wrap items-center gap-3 sticky top-[58px] z-30">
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
                <svg className="w-4 h-4 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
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

  const currentTableWidth = view === 'concept'
    ? tableW('concept', CONCEPT_COL_KEYS)
    : view === 'adset'
    ? tableW('adset', ADSET_COL_KEYS)
    : tableW('ad', AD_COL_KEYS);

  if (!selectedAccountId.startsWith('act_')) {
    return (
      <div className="flex flex-col items-center justify-center py-24 text-zinc-500 gap-3">
        <p className="text-sm font-medium text-zinc-400">Meta Ads not configured for this account.</p>
        <p className="text-xs">Add a Meta ad account ID to lib/accounts.ts to enable this tab.</p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {toolbar}
      <KPICards current={currentKPIs} previous={previousKPIs} priorLabel={data.priorLabel} />
      <WinnersLosersPanel rows={liveRows} />

      {/* Threshold Settings */}
      <ThresholdSettingsPanel thresholds={thresholds} onChange={onThresholdsChange} />

      {/* Controls */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-4 space-y-3">
        {/* View toggle */}
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex bg-zinc-800 rounded-lg p-1 gap-1">
            <button
              onClick={() => switchView('concept')}
              className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${view === 'concept' ? 'bg-zinc-600 text-white' : 'text-zinc-400 hover:text-white'}`}
            >
              Concept View
            </button>
            <button
              onClick={() => switchView('adset')}
              className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${view === 'adset' ? 'bg-zinc-600 text-white' : 'text-zinc-400 hover:text-white'}`}
            >
              Ad Set View
            </button>
            <button
              onClick={() => switchView('ad')}
              className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${view === 'ad' ? 'bg-zinc-600 text-white' : 'text-zinc-400 hover:text-white'}`}
            >
              Ad View
            </button>
          </div>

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
              : view === 'concept'
              ? `${conceptGroups.length} concepts across ${liveRows.length} ad sets`
              : `Showing ${filteredRows.length} / ${liveRows.length} active ad sets from Meta — all campaigns`}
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
      <div className="rounded-xl border border-zinc-700 overflow-hidden">
        {/* Top scroll mirror — synced with table wrapper below */}
        <div ref={topScrollRef} className="overflow-x-auto overflow-y-hidden bg-zinc-800/30 border-b border-zinc-700/50" style={{ height: '10px' }}>
          <div style={{ width: `${currentTableWidth}px`, height: '1px' }} />
        </div>
        <div ref={tableWrapperRef} className="bg-zinc-900 overflow-x-auto">
          {view === 'concept' ? (
            conceptGroups.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16 text-zinc-500 gap-3">
                <p className="text-sm font-medium">No concepts found</p>
              </div>
            ) : (
              <table style={{ tableLayout: 'fixed', width: '100%', minWidth: `${tableW('concept', CONCEPT_COL_KEYS)}px` }} className="text-sm animate-fade-in">
                {colgroupEl('concept', CONCEPT_COL_KEYS)}
                <thead className="bg-zinc-800/50 border-b border-zinc-700">
                  <tr>
                    <ConceptTh k="conceptName" label="Concept" />
                    <ConceptTh k="adSetCount" label="Ad Sets" center />
                    <ConceptTh k="spend" label="Spend" right />
                    <ConceptTh k="revenue" label="Revenue" right />
                    <ConceptTh k="roas" label="ROAS" right />
                    <ConceptTh k="purchases" label="Purchases" right />
                    <ConceptTh k="cpa" label="CPA" right />
                    <ConceptTh k="ctr" label="CTR" right />
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {conceptGroups.map(g => {
                    const isExpanded = expandedConcepts.has(g.conceptName);
                    return (
                      <React.Fragment key={g.conceptName}>
                        <tr
                          className="even:bg-white/[0.02] hover:bg-white/[0.04] transition-colors cursor-pointer"
                          onClick={() => setExpandedConcepts(prev => {
                            const next = new Set(prev);
                            if (next.has(g.conceptName)) next.delete(g.conceptName);
                            else next.add(g.conceptName);
                            return next;
                          })}
                        >
                          <td className="px-3 py-2 overflow-hidden">
                            <div className="flex items-center gap-1.5">
                              <span className={`text-zinc-500 text-[10px] inline-block transition-transform duration-150 ${isExpanded ? 'rotate-90' : ''}`}>▶</span>
                              <span className="text-white font-medium text-xs truncate">{g.conceptName}</span>
                            </div>
                          </td>
                          <td className="px-3 py-2 text-center text-zinc-400 text-xs">{g.adSetCount}</td>
                          <td className="px-3 py-2 text-right font-mono text-zinc-200 text-xs">{formatCurrency(g.spend)}</td>
                          <td className="px-3 py-2 text-right font-mono text-zinc-200 text-xs">{formatCurrency(g.revenue)}</td>
                          <td className={`px-3 py-2 text-right font-mono font-semibold text-xs ${g.roas >= 1.5 ? 'text-emerald-400' : g.roas > 0 ? 'text-amber-400' : 'text-zinc-500'}`}>{formatROAS(g.roas)}</td>
                          <td className="px-3 py-2 text-right text-zinc-300 text-xs">{g.purchases > 0 ? g.purchases : '—'}</td>
                          <td className="px-3 py-2 text-right font-mono text-zinc-200 text-xs">{g.cpa > 0 ? formatCurrency(g.cpa) : '—'}</td>
                          <td className="px-3 py-2 text-right text-zinc-300 text-xs">{formatPercent(g.ctr)}</td>
                        </tr>
                        {isExpanded && g.rows.map(row => (
                          <tr key={row.id} className="bg-zinc-800/20 hover:bg-white/[0.04] transition-colors">
                            <td className="px-3 py-2 pl-9 overflow-hidden">
                              <div className="text-zinc-300 text-xs truncate">{parseAdSetName(row.adSetName)}</div>
                              <div className="text-zinc-600 text-[11px] truncate mt-0.5">{row.campaignName}</div>
                            </td>
                            <td className="px-3 py-2 text-center">
                              <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-md ${row.funnel === 'PRO' ? 'bg-blue-500/15 text-blue-400 border border-blue-500/20' : row.funnel === 'RTG' ? 'bg-purple-500/15 text-purple-400 border border-purple-500/20' : 'bg-zinc-500/15 text-zinc-400 border border-zinc-500/20'}`}>
                                {row.funnel}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-right font-mono text-zinc-400 text-xs">{formatCurrency(row.spend)}</td>
                            <td className="px-3 py-2 text-right font-mono text-zinc-400 text-xs">{formatCurrency(row.revenue)}</td>
                            <td className={`px-3 py-2 text-right font-mono font-semibold text-xs ${roasColor(row.roas, row.funnel, thresholds)}`}>{formatROAS(row.roas)}</td>
                            <td className="px-3 py-2 text-right text-zinc-500 text-xs">{row.purchases > 0 ? row.purchases : '—'}</td>
                            <td className={`px-3 py-2 text-right font-mono text-xs ${cpaColor(row.cpa, row.funnel, thresholds)}`}>{row.cpa > 0 ? formatCurrency(row.cpa) : '—'}</td>
                            <td className="px-3 py-2 text-right text-zinc-500 text-xs">{formatPercent(row.ctr)}</td>
                          </tr>
                        ))}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            )
          ) : view === 'ad' ? (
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
                    <Th k="spend" label="Spend" center viewKey="ad" />
                    <Th k="impressions" label="Impr." center viewKey="ad" />
                    <Th k="clicks" label="Clicks" center viewKey="ad" />
                    <Th k="revenue" label="Revenue" center viewKey="ad" />
                    <Th k="roas" label="ROAS" center viewKey="ad" />
                    <Th k="ctr" label="CTR" center viewKey="ad" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {filteredAdRows.map((row, i) => (
                    <tr key={i} className="even:bg-white/[0.02] hover:bg-white/[0.04] transition-colors">
                      <td className="px-3 py-2 overflow-hidden">
                        <div className="text-white font-medium text-xs leading-tight truncate" title={row.adName ?? ''}>{parseAdName(row.adName ?? '')}</div>
                        <div className="text-zinc-500 text-[11px] leading-tight truncate mt-0.5">
                          {[parseConceptName(row.adSetName), detectFormat(row.adSetName) !== 'Unknown' ? detectFormat(row.adSetName) : ''].filter(Boolean).join(' · ')}
                        </div>
                      </td>
                      <td className="px-3 py-2 overflow-hidden">
                        <div className="text-zinc-300 text-xs truncate" title={row.adSetName}>{parseAdSetName(row.adSetName)}</div>
                      </td>
                      <td className="px-3 py-2 overflow-hidden">
                        <div className="text-zinc-500 text-xs truncate" title={row.campaignName}>{row.campaignName}</div>
                      </td>
                      <td className="px-3 py-2 text-center font-mono text-zinc-200">{formatCurrency(row.spend)}</td>
                      <td className="px-3 py-2 text-center text-zinc-300">{row.impressions.toLocaleString()}</td>
                      <td className="px-3 py-2 text-center text-zinc-300">{row.clicks.toLocaleString()}</td>
                      <td className="px-3 py-2 text-center font-mono text-zinc-200">{formatCurrency(row.revenue)}</td>
                      <td className={`px-3 py-2 text-center font-mono font-semibold ${row.roas >= 1.5 ? 'text-emerald-400' : row.roas > 0 ? 'text-amber-400' : 'text-zinc-500'}`}>{formatROAS(row.roas)}</td>
                      <td className="px-3 py-2 text-center text-zinc-300">{formatPercent(row.ctr)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          ) : (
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
                  <Th k="adSetName" label="Ad Set Name" viewKey="adset" />
                  <Th k="funnel" label="Funnel" viewKey="adset" />
                  <Th k="format" label="Format" center viewKey="adset" />
                  <Th k="spend" label="Spend" center viewKey="adset" />
                  <Th k="starts" label="Starts" center viewKey="adset" />
                  <th className="px-3 py-2 text-center text-xs font-semibold text-zinc-400 uppercase tracking-wider">Cost/Start</th>
                  <Th k="revenue" label="Revenue" center viewKey="adset" />
                  <Th k="roas" label="ROAS" center viewKey="adset" />
                  <Th k="cpa" label="CPA" center viewKey="adset" />
                  <Th k="ctr" label="CTR" center viewKey="adset" />
                  <th className="px-3 py-2 text-left text-xs font-semibold text-zinc-400 uppercase tracking-wider relative">
                    Status{dh('adset', 'status')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {filteredRows.map(row => (
                  <tr key={row.id} className="even:bg-white/[0.02] hover:bg-white/[0.04] transition-colors">
                    <td className="px-3 py-2 overflow-hidden">
                      <div className="text-white font-medium text-xs leading-tight truncate" title={row.adSetName}>{parseAdSetName(row.adSetName)}</div>
                      <div className="text-zinc-500 text-[11px] leading-tight truncate mt-0.5">{parseConceptName(row.adSetName)}{row.format !== 'Unknown' ? ` · ${row.format}` : ''}</div>
                    </td>
                    <td className="px-3 py-2">
                      <span className={`text-xs font-semibold px-2 py-0.5 rounded-md ${row.funnel === 'PRO' ? 'bg-blue-500/15 text-blue-400 border border-blue-500/20' : row.funnel === 'RTG' ? 'bg-purple-500/15 text-purple-400 border border-purple-500/20' : 'bg-zinc-500/15 text-zinc-400 border border-zinc-500/20'}`}>
                        {row.funnel}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-center">
                      <span className={`text-xs font-semibold px-2 py-0.5 rounded-md ${row.format === 'Video' ? 'bg-amber-500/15 text-amber-400 border border-amber-500/20' : row.format === 'Static' ? 'bg-violet-500/15 text-violet-400 border border-violet-500/20' : row.format === 'Mixed' ? 'bg-amber-500/15 text-amber-400 border border-amber-500/20' : 'bg-zinc-500/15 text-zinc-400 border border-zinc-500/20'}`}>
                        {row.format}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-center font-mono text-zinc-200">{formatCurrency(row.spend)}</td>
                    <td className="px-3 py-2 text-center font-mono text-zinc-200">{row.starts ? row.starts.toLocaleString('en-US') : '—'}</td>
                    <td className="px-3 py-2 text-center font-mono text-zinc-200">{row.starts ? formatCurrency(row.spend / row.starts) : '—'}</td>
                    <td className="px-3 py-2 text-center font-mono text-zinc-200">{formatCurrency(row.revenue)}</td>
                    <td className={`px-3 py-2 text-center font-mono font-semibold ${roasColor(row.roas, row.funnel, thresholds)}`}>{formatROAS(row.roas)}</td>
                    <td className={`px-3 py-2 text-center font-mono ${cpaColor(row.cpa, row.funnel, thresholds)}`}>{row.cpa > 0 ? formatCurrency(row.cpa) : '—'}</td>
                    <td className="px-3 py-2 text-center text-zinc-300">{formatPercent(row.ctr)}</td>
                    <td className="px-3 py-2 overflow-hidden">
                      <span className={`text-xs font-medium whitespace-nowrap ${outcomeColor(row.outcome)}`}>
                        ● {row.outcome}
                      </span>
                      {row.nextStep && <div className="text-zinc-500 text-[11px] leading-tight truncate mt-1" title={row.nextStep}>{row.nextStep}</div>}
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


function ConceptWinnerCard({ g }: { g: ConceptGroup }) {
  return (
    <div className="bg-green-950/30 border border-green-700/40 rounded-xl px-3 py-2.5">
      <div className="flex items-start justify-between gap-2 mb-1">
        <div className="flex-1 min-w-0">
          <p className="text-white text-xs font-semibold leading-snug line-clamp-2">{g.conceptName}</p>
          <p className="text-zinc-500 text-[11px] truncate mt-0.5">{g.adSetCount} ad set{g.adSetCount !== 1 ? 's' : ''}</p>
        </div>
        <span className="text-base font-bold text-emerald-400 leading-none shrink-0">{formatROAS(g.roas)}</span>
      </div>
      <div className="flex items-center gap-1.5 flex-wrap mt-1">
        <span className="text-xs text-zinc-500">
          {g.purchases > 0 ? `${g.purchases} purchases · ` : ''}{formatCurrency(g.spend)} spent{g.revenue > 0 ? ` · ${formatCurrency(g.revenue)} revenue` : ''}
        </span>
      </div>
    </div>
  );
}

function ConceptLoserCard({ g }: { g: ConceptGroup }) {
  return (
    <div className="bg-red-950/30 border border-red-700/40 rounded-xl px-3 py-2.5">
      <div className="flex items-start justify-between gap-2 mb-1">
        <div className="flex-1 min-w-0">
          <p className="text-white text-xs font-semibold leading-snug line-clamp-2">{g.conceptName}</p>
          <p className="text-zinc-500 text-[11px] truncate mt-0.5">{g.adSetCount} ad set{g.adSetCount !== 1 ? 's' : ''}</p>
        </div>
        <span className="text-base font-bold text-red-400 leading-none shrink-0">{formatROAS(g.roas)}</span>
      </div>
      <div className="flex items-center gap-1.5 flex-wrap mt-1">
        <span className="text-xs text-zinc-500">
          {formatCurrency(g.spend)} spent{g.revenue > 0 ? ` · ${formatCurrency(g.revenue)} revenue` : ''}{g.cpa > 0 ? ` · ${formatCurrency(g.cpa)} CPA` : ''}
        </span>
      </div>
    </div>
  );
}

function WinnersLosersPanel({ rows }: { rows: AdSetRow[] }) {
  const concepts = useMemo(() => groupByConcept(rows), [rows]);

  const winners = concepts
    .filter(g => g.spend >= 500)
    .sort((a, b) => b.roas - a.roas)
    .slice(0, 3);

  const losers = concepts
    .filter(g => g.spend >= 500 && g.roas < 1.0 && g.roas > 0)
    .sort((a, b) => b.spend - a.spend)
    .slice(0, 3);

  if (winners.length === 0 && losers.length === 0) return null;
  const bothPresent = winners.length > 0 && losers.length > 0;

  if (bothPresent) {
    return (
      <div className="grid grid-cols-2 gap-4">
        <div>
          <h3 className="text-xs font-semibold text-zinc-400 uppercase tracking-wider mb-3 flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-green-400 inline-block" />Top Concepts
          </h3>
          <div className="space-y-2">{winners.map(g => <ConceptWinnerCard key={g.conceptName} g={g} />)}</div>
        </div>
        <div>
          <h3 className="text-xs font-semibold text-zinc-400 uppercase tracking-wider mb-3 flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-red-400 inline-block" />Underperforming Concepts
          </h3>
          <div className="space-y-2">{losers.map(g => <ConceptLoserCard key={g.conceptName} g={g} />)}</div>
        </div>
      </div>
    );
  }

  const soloWinners = winners.length > 0;
  const cards = soloWinners ? winners : losers;
  const dot   = soloWinners ? 'bg-green-400' : 'bg-red-400';
  const title = soloWinners ? 'Top Concepts' : 'Underperforming Concepts';
  return (
    <div>
      <h3 className="text-xs font-semibold text-zinc-400 uppercase tracking-wider mb-3 flex items-center gap-2">
        <span className={`w-2 h-2 rounded-full ${dot} inline-block`} />{title}
      </h3>
      <div className="grid grid-cols-2 gap-2">
        {soloWinners
          ? cards.map(g => <ConceptWinnerCard key={g.conceptName} g={g} />)
          : cards.map(g => <ConceptLoserCard  key={g.conceptName} g={g} />)}
      </div>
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
