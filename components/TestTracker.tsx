'use client';

import { useState, useMemo } from 'react';
import { AdSetRow, OutcomeType, ThresholdSettings, AppData, ConceptRollup } from '@/lib/types';
import { computeKPIs, rollupConcepts, outcomeColor, roasColor, cpaColor, formatCurrency, formatROAS, formatPercent } from '@/lib/utils';
import KPICards from './KPICards';
import ThresholdSettingsPanel from './ThresholdSettings';

interface TestTrackerProps {
  data: AppData;
  thresholds: ThresholdSettings;
  onThresholdsChange: (t: ThresholdSettings) => void;
}

type SortKey = keyof AdSetRow | keyof ConceptRollup | '';
type SortDir = 'asc' | 'desc';
type ViewMode = 'adset' | 'concept';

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

  const rows = data.current;
  const prevRows = data.previous;

  const currentKPIs = useMemo(() => computeKPIs(rows), [rows]);
  const previousKPIs = useMemo(() => (prevRows ? computeKPIs(prevRows) : undefined), [prevRows]);

  const concepts = useMemo(() => rollupConcepts(rows, thresholds), [rows, thresholds]);

  const filteredRows = useMemo(() => {
    let filtered = rows;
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
  }, [rows, filterFunnel, filterFormat, filterOutcome, search, sortKey, sortDir]);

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

  const handleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setSortKey(key); setSortDir('desc'); }
  };

  const SortIcon = ({ k }: { k: SortKey }) => {
    if (sortKey !== k) return <span className="text-zinc-600 ml-1">↕</span>;
    return <span className="text-blue-400 ml-1">{sortDir === 'desc' ? '↓' : '↑'}</span>;
  };

  const Th = ({ k, label, right }: { k: SortKey; label: string; right?: boolean }) => (
    <th
      onClick={() => handleSort(k)}
      className={`px-3 py-3 text-xs font-semibold text-zinc-400 uppercase tracking-wide cursor-pointer hover:text-white transition-colors whitespace-nowrap ${right ? 'text-right' : 'text-left'}`}
    >
      {label}<SortIcon k={k} />
    </th>
  );

  if (rows.length === 0) {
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
          </div>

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
          Showing {view === 'adset' ? filteredRows.length : filteredConcepts.length} / {view === 'adset' ? rows.length : concepts.length} {view === 'adset' ? 'ad sets' : 'concepts'}
        </div>
      </div>

      {/* Table */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          {view === 'adset' ? (
            <table className="w-full text-sm">
              <thead className="bg-zinc-800/50 border-b border-zinc-700">
                <tr>
                  <th className="px-3 py-3 w-12"></th>
                  <Th k="adSetName" label="Ad Set Name" />
                  <Th k="funnel" label="Funnel" />
                  <Th k="format" label="Format" />
                  <Th k="spend" label="Spend" right />
                  <Th k="revenue" label="Revenue" right />
                  <Th k="purchases" label="Purch." right />
                  <Th k="roas" label="ROAS" right />
                  <Th k="cpa" label="CPA" right />
                  <Th k="ctr" label="CTR" right />
                  <Th k="outcome" label="Outcome" />
                  <th className="px-3 py-3 text-left text-xs font-semibold text-zinc-400 uppercase tracking-wide">Next Step</th>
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
                    <td className="px-3 py-3 max-w-[200px]">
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
                    <td className="px-3 py-3 max-w-[180px]">
                      <span className="text-xs text-zinc-400" title={row.nextStep}>{row.nextStep}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-zinc-800/50 border-b border-zinc-700">
                <tr>
                  <Th k="concept" label="Concept" />
                  <Th k="funnel" label="Funnel" />
                  <Th k="format" label="Format" />
                  <Th k="adSetCount" label="# Sets" right />
                  <Th k="totalSpend" label="Spend" right />
                  <Th k="totalRevenue" label="Revenue" right />
                  <Th k="totalPurchases" label="Purch." right />
                  <Th k="roas" label="ROAS" right />
                  <Th k="cpa" label="CPA" right />
                  <Th k="avgCtr" label="CTR" right />
                  <Th k="outcome" label="Outcome" />
                  <th className="px-3 py-3 text-left text-xs font-semibold text-zinc-400 uppercase tracking-wide">Next Step</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800">
                {filteredConcepts.map((c, i) => (
                  <tr key={i} className="hover:bg-zinc-800/40 transition-colors">
                    <td className="px-3 py-3 max-w-[200px]">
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
                    <td className="px-3 py-3 max-w-[180px]">
                      <span className="text-xs text-zinc-400">{c.nextStep}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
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
