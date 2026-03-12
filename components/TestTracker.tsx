'use client';

import { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { AdSetRow, OutcomeType, ThresholdSettings, AppData, ConceptRollup } from '@/lib/types';
import { computeKPIs, computeOutcome, computeNextStep, rollupConcepts, outcomeColor, roasColor, cpaColor, formatCurrency, formatROAS, formatPercent } from '@/lib/utils';
import KPICards from './KPICards';
import ThresholdSettingsPanel from './ThresholdSettings';

interface TestTrackerProps {
  data: AppData;
  thresholds: ThresholdSettings;
  onThresholdsChange: (t: ThresholdSettings) => void;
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

type SortKey = keyof AdSetRow | keyof ConceptRollup | keyof AdRow | '';
type SortDir = 'asc' | 'desc';
type ViewMode = 'adset' | 'concept' | 'ad';

const OUTCOME_OPTIONS: OutcomeType[] = [
  'PRO Winner',
  'RTG Winner',
  'Loser - High CPA',
  'Testing - Low Spend',
  'Average / Needs Data',
];

export default function TestTracker({ data, thresholds, onThresholdsChange }: TestTrackerProps) {
  const [view, setView] = useState<ViewMode>('adset');
  const [filterFunnel, setFilterFunnel] = useState<string>('All');
  const [filterFormat, setFilterFormat] = useState<string>('All');
  const [filterOutcome, setFilterOutcome] = useState<string>('All');
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('spend');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const [adRows, setAdRows] = useState<AdRow[]>([]);
  const [adViewPreset, setAdViewPreset] = useState('last_14d');
  const [adViewLoading, setAdViewLoading] = useState(false);
  const [adViewError, setAdViewError] = useState('');
  const [adsetWidths, setAdsetWidths] = useState<number[]>([]);
  const [conceptWidths, setConceptWidths] = useState<number[]>([]);
  const [adWidths, setAdWidths] = useState<number[]>([]);
  const tableRef = useRef<HTMLTableElement>(null);
  const resizeRef = useRef<{ idx: number; startX: number; initWidths: number[]; setWidths: React.Dispatch<React.SetStateAction<number[]>> } | null>(null);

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

  const filteredRows = useMemo(() => {
    let filtered = liveRows;
    if (filterFunnel !== 'All') filtered = filtered.filter(r => r.funnel === filterFunnel);
    if (filterFormat !== 'All') filtered = filtered.filter(r => r.format === filterFormat);
    if (filterOutcome !== 'All') filtered = filtered.filter(r => r.outcome === filterOutcome);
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
  }, [liveRows, filterFunnel, filterFormat, filterOutcome, search, sortKey, sortDir]);

  const filteredConcepts = useMemo(() => {
    let filtered = concepts;
    if (filterFunnel !== 'All') filtered = filtered.filter(r => r.funnel === filterFunnel);
    if (filterFormat !== 'All') filtered = filtered.filter(r => r.format === filterFormat);
    if (filterOutcome !== 'All') filtered = filtered.filter(r => r.outcome === filterOutcome);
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
  }, [concepts, filterFunnel, filterFormat, filterOutcome, search, sortKey, sortDir]);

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

  const startResize = (idx: number, e: React.MouseEvent, setWidths: React.Dispatch<React.SetStateAction<number[]>>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!tableRef.current) return;
    const ths = Array.from(tableRef.current.querySelectorAll(':scope > thead > tr > th')) as HTMLElement[];
    resizeRef.current = { idx, startX: e.clientX, initWidths: ths.map(th => th.offsetWidth), setWidths };
  };

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!resizeRef.current) return;
      const { idx, startX, initWidths, setWidths } = resizeRef.current;
      const delta = e.clientX - startX;
      const minW = 40;
      const maxGrow = idx + 1 < initWidths.length ? initWidths[idx + 1] - minW : 0;
      const clamped = Math.max(-(initWidths[idx] - minW), Math.min(delta, maxGrow));
      const next = [...initWidths];
      next[idx] = initWidths[idx] + clamped;
      if (idx + 1 < next.length) next[idx + 1] = initWidths[idx + 1] - clamped;
      setWidths(next);
    };
    const onUp = () => { resizeRef.current = null; };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    return () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
  }, []);

  const filteredAdRows = useMemo(() => {
    let filtered = adRows;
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
  }, [adRows, search, sortKey, sortDir]);

  const handleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setSortKey(key); setSortDir('desc'); }
  };

  const SortIcon = ({ k }: { k: SortKey }) => {
    if (sortKey !== k) return <span className="text-zinc-600 ml-1">↕</span>;
    return <span className="text-blue-400 ml-1">{sortDir === 'desc' ? '↓' : '↑'}</span>;
  };

  const Th = ({ k, label, right, idx, widths, setWidths }: {
    k: SortKey; label: string; right?: boolean;
    idx: number; widths: number[]; setWidths: React.Dispatch<React.SetStateAction<number[]>>;
  }) => (
    <th
      onClick={() => handleSort(k)}
      style={widths[idx] !== undefined ? { width: widths[idx] } : undefined}
      className={`relative px-3 py-3 text-xs font-semibold text-zinc-400 uppercase tracking-wide cursor-pointer hover:text-white transition-colors whitespace-nowrap select-none ${right ? 'text-right' : 'text-left'}`}
    >
      {label}<SortIcon k={k} />
      <div
        className="absolute inset-y-0 right-0 w-1 cursor-col-resize hover:bg-blue-400/50 transition-colors z-10"
        onMouseDown={e => startResize(idx, e, setWidths)}
      />
    </th>
  );

  if (liveRows.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-zinc-500">
        <svg className="w-16 h-16 mb-4 opacity-30" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
        </svg>
        <p className="text-lg font-medium">No data loaded</p>
        <p className="text-sm mt-1">Load data from the Load Data tab to see your ad set performance.</p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* KPI Cards */}
      <KPICards current={currentKPIs} previous={previousKPIs} />

      {/* Threshold Settings */}
      <ThresholdSettingsPanel thresholds={thresholds} onChange={onThresholdsChange} />

      {/* Controls */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-4 space-y-3">
        {/* View toggle */}
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex bg-zinc-800 rounded-lg p-1 gap-1">
            <button
              onClick={() => setView('adset')}
              className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${view === 'adset' ? 'bg-zinc-600 text-white' : 'text-zinc-400 hover:text-white'}`}
            >
              Ad Set View
            </button>
            <button
              onClick={() => setView('concept')}
              className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${view === 'concept' ? 'bg-zinc-600 text-white' : 'text-zinc-400 hover:text-white'}`}
            >
              Concept Rollup
            </button>
            <button
              onClick={() => setView('ad')}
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
                className="bg-zinc-800 border border-zinc-600 rounded-lg px-2 py-1 text-white text-sm focus:outline-none focus:border-blue-500 cursor-pointer"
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
              className="w-full bg-zinc-800 border border-zinc-600 rounded-lg px-3 py-1.5 text-white text-sm focus:outline-none focus:border-blue-500"
            />
          </div>
        </div>

        {/* Filters */}
        <div className="flex gap-3 flex-wrap">
          <FilterSelect label="Funnel" value={filterFunnel} onChange={setFilterFunnel}
            options={['All', 'PRO', 'RTG', 'Unknown']} />
          <FilterSelect label="Format" value={filterFormat} onChange={setFilterFormat}
            options={['All', 'Video', 'Static', 'Mixed', 'Unknown']} />
          <FilterSelect label="Outcome" value={filterOutcome} onChange={setFilterOutcome}
            options={['All', ...OUTCOME_OPTIONS]} />
        </div>

        <div className="text-xs text-zinc-500">
          {view === 'ad'
            ? (adViewLoading ? 'Loading ads…' : `Showing ${filteredAdRows.length} / ${adRows.length} ads`)
            : `Showing ${view === 'adset' ? filteredRows.length : filteredConcepts.length} / ${view === 'adset' ? liveRows.length : concepts.length} ${view === 'adset' ? 'ad sets' : 'concepts'}`}
        </div>
      </div>

      {/* Table */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">
        <div>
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
              <table ref={tableRef} className="w-full text-sm animate-fade-in" style={{ tableLayout: 'fixed' }}>
                <thead className="bg-zinc-800/50 border-b border-zinc-700">
                  <tr>
                    <Th k="adName" label="Ad Name" idx={0} widths={adWidths} setWidths={setAdWidths} />
                    <Th k="adSetName" label="Ad Set" idx={1} widths={adWidths} setWidths={setAdWidths} />
                    <Th k="campaignName" label="Campaign" idx={2} widths={adWidths} setWidths={setAdWidths} />
                    <Th k="spend" label="Spend" right idx={3} widths={adWidths} setWidths={setAdWidths} />
                    <Th k="impressions" label="Impr." right idx={4} widths={adWidths} setWidths={setAdWidths} />
                    <Th k="clicks" label="Clicks" right idx={5} widths={adWidths} setWidths={setAdWidths} />
                    <Th k="purchases" label="Purch." right idx={6} widths={adWidths} setWidths={setAdWidths} />
                    <Th k="revenue" label="Revenue" right idx={7} widths={adWidths} setWidths={setAdWidths} />
                    <Th k="roas" label="ROAS" right idx={8} widths={adWidths} setWidths={setAdWidths} />
                    <Th k="ctr" label="CTR" right idx={9} widths={adWidths} setWidths={setAdWidths} />
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800">
                  {filteredAdRows.map((row, i) => (
                    <tr key={i} className="hover:bg-zinc-800/40 transition-colors">
                      <td className="px-3 py-3 overflow-hidden">
                        <div className="text-white font-medium truncate" title={row.adName}>{row.adName}</div>
                      </td>
                      <td className="px-3 py-3 overflow-hidden">
                        <div className="text-zinc-300 text-xs truncate" title={row.adSetName}>{row.adSetName}</div>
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
            <table ref={tableRef} className="w-full text-sm animate-fade-in" style={{ tableLayout: 'fixed' }}>
              <thead className="bg-zinc-800/50 border-b border-zinc-700">
                <tr>
                  <th style={adsetWidths[0] !== undefined ? { width: adsetWidths[0] } : { width: 48 }} className="relative px-3 py-3">
                    <div className="absolute inset-y-0 right-0 w-1 cursor-col-resize hover:bg-blue-400/50 transition-colors z-10" onMouseDown={e => startResize(0, e, setAdsetWidths)} />
                  </th>
                  <Th k="adSetName" label="Ad Set Name" idx={1} widths={adsetWidths} setWidths={setAdsetWidths} />
                  <Th k="funnel" label="Funnel" idx={2} widths={adsetWidths} setWidths={setAdsetWidths} />
                  <Th k="format" label="Format" idx={3} widths={adsetWidths} setWidths={setAdsetWidths} />
                  <Th k="spend" label="Spend" right idx={4} widths={adsetWidths} setWidths={setAdsetWidths} />
                  <Th k="revenue" label="Revenue" right idx={5} widths={adsetWidths} setWidths={setAdsetWidths} />
                  <Th k="purchases" label="Purch." right idx={6} widths={adsetWidths} setWidths={setAdsetWidths} />
                  <Th k="roas" label="ROAS" right idx={7} widths={adsetWidths} setWidths={setAdsetWidths} />
                  <Th k="cpa" label="CPA" right idx={8} widths={adsetWidths} setWidths={setAdsetWidths} />
                  <Th k="ctr" label="CTR" right idx={9} widths={adsetWidths} setWidths={setAdsetWidths} />
                  <Th k="outcome" label="Outcome" idx={10} widths={adsetWidths} setWidths={setAdsetWidths} />
                  <th style={adsetWidths[11] !== undefined ? { width: adsetWidths[11] } : undefined} className="relative px-3 py-3 text-left text-xs font-semibold text-zinc-400 uppercase tracking-wide select-none">
                    Next Step
                    <div className="absolute inset-y-0 right-0 w-1 cursor-col-resize hover:bg-blue-400/50 transition-colors z-10" onMouseDown={e => startResize(11, e, setAdsetWidths)} />
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800">
                {filteredRows.map(row => (
                  <tr key={row.id} className="hover:bg-zinc-800/40 transition-colors">
                    <td className="px-2 py-2 overflow-hidden">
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
                      <div className="text-white font-medium truncate" title={row.adSetName}>{row.adSetName}</div>
                      <div className="text-zinc-500 text-xs truncate" title={row.campaignName}>{row.campaignName}</div>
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
            <table ref={tableRef} className="w-full text-sm animate-fade-in" style={{ tableLayout: 'fixed' }}>
              <thead className="bg-zinc-800/50 border-b border-zinc-700">
                <tr>
                  <Th k="concept" label="Concept" idx={0} widths={conceptWidths} setWidths={setConceptWidths} />
                  <Th k="funnel" label="Funnel" idx={1} widths={conceptWidths} setWidths={setConceptWidths} />
                  <Th k="format" label="Format" idx={2} widths={conceptWidths} setWidths={setConceptWidths} />
                  <Th k="adSetCount" label="# Sets" right idx={3} widths={conceptWidths} setWidths={setConceptWidths} />
                  <Th k="totalSpend" label="Spend" right idx={4} widths={conceptWidths} setWidths={setConceptWidths} />
                  <Th k="totalRevenue" label="Revenue" right idx={5} widths={conceptWidths} setWidths={setConceptWidths} />
                  <Th k="totalPurchases" label="Purch." right idx={6} widths={conceptWidths} setWidths={setConceptWidths} />
                  <Th k="roas" label="ROAS" right idx={7} widths={conceptWidths} setWidths={setConceptWidths} />
                  <Th k="cpa" label="CPA" right idx={8} widths={conceptWidths} setWidths={setConceptWidths} />
                  <Th k="avgCtr" label="CTR" right idx={9} widths={conceptWidths} setWidths={setConceptWidths} />
                  <Th k="outcome" label="Outcome" idx={10} widths={conceptWidths} setWidths={setConceptWidths} />
                  <th style={conceptWidths[11] !== undefined ? { width: conceptWidths[11] } : undefined} className="relative px-3 py-3 text-left text-xs font-semibold text-zinc-400 uppercase tracking-wide select-none">
                    Next Step
                    <div className="absolute inset-y-0 right-0 w-1 cursor-col-resize hover:bg-blue-400/50 transition-colors z-10" onMouseDown={e => startResize(11, e, setConceptWidths)} />
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800">
                {filteredConcepts.map((c, i) => (
                  <tr key={i} className="hover:bg-zinc-800/40 transition-colors">
                    <td className="px-3 py-3 overflow-hidden">
                      <div className="text-white font-medium truncate" title={c.concept}>{c.concept}</div>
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

function FilterSelect({ label, value, onChange, options }: {
  label: string; value: string; onChange: (v: string) => void; options: string[];
}) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-xs text-zinc-500">{label}:</span>
      <select
        value={value}
        onChange={e => onChange(e.target.value)}
        className="bg-zinc-800 border border-zinc-600 rounded-lg px-2 py-1 text-white text-sm focus:outline-none focus:border-blue-500 cursor-pointer"
      >
        {options.map(o => (
          <option key={o} value={o}>{o}</option>
        ))}
      </select>
    </div>
  );
}
