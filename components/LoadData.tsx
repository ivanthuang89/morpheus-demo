'use client';

import { useState, useCallback, useRef, useEffect } from 'react';
import { AppData, DateRange } from '@/lib/types';
import { parseCSVOrTSV, parseAPIResponse } from '@/lib/parseData';
import { DEFAULT_THRESHOLDS, ThresholdSettings } from '@/lib/types';
import { AD_ACCOUNTS } from '@/lib/accounts';

interface LoadDataProps {
  onDataLoaded: (data: AppData) => void;
  thresholds: ThresholdSettings;
}

export default function LoadData({ onDataLoaded, thresholds }: LoadDataProps) {
  const [apiUrl, setApiUrl] = useState('/api/meta');
  const [selectedAccountId, setSelectedAccountId] = useState(AD_ACCOUNTS[0].id);
  const [dateRange, setDateRange] = useState<DateRange>({ type: 'last_7d' });
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [pasteText, setPasteText] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [toastVisible, setToastVisible] = useState(false);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [lastFetched, setLastFetched] = useState<Date | null>(null);
  const [minutesAgo, setMinutesAgo] = useState<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const fetchFromAPIRef = useRef<(() => void) | null>(null);

  const showToast = useCallback((message: string) => {
    setStatus(message);
    setToastVisible(true);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastVisible(false), 3000);
  }, []);

  const processText = useCallback((text: string, source: 'csv' | 'api' = 'csv') => {
    const rows = parseCSVOrTSV(text, thresholds);
    if (rows.length === 0) {
      setError('No valid data found. Make sure the CSV has headers and data rows.');
      return;
    }
    onDataLoaded({ current: rows, loadedAt: new Date().toISOString(), source });
    showToast(`Loaded ${rows.length} ad sets from ${source === 'csv' ? 'file' : 'API'}.`);
    setError('');
  }, [thresholds, onDataLoaded, showToast]);

  const handleFileUpload = useCallback((file: File) => {
    if (!file.name.match(/\.(csv|tsv|txt)$/i)) {
      setError('Please upload a CSV, TSV, or TXT file.');
      return;
    }
    const reader = new FileReader();
    reader.onload = (e) => {
      const text = e.target?.result as string;
      processText(text, 'csv');
    };
    reader.readAsText(file);
  }, [processText]);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files[0];
    if (file) handleFileUpload(file);
  }, [handleFileUpload]);

  const handlePaste = () => {
    if (!pasteText.trim()) {
      setError('Please paste CSV or TSV data first.');
      return;
    }
    processText(pasteText, 'csv');
  };

  const fetchFromAPI = useCallback(async () => {
    if (!apiUrl) { setError('Please enter an API URL.'); return; }
    setLoading(true);
    setError('');
    setStatus('Fetching data...');

    try {
      const params = new URLSearchParams();
      params.set('account_id', selectedAccountId);
      if (dateRange.type === 'custom' && customStart && customEnd) {
        params.set('since', customStart);
        params.set('until', customEnd);
      } else {
        params.set('date_preset', dateRange.type);
      }

      const url = `${apiUrl}${apiUrl.includes('?') ? '&' : '?'}${params.toString()}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`API returned ${res.status}: ${res.statusText}`);

      const json = await res.json();
      const rows = parseAPIResponse(json, thresholds);

      // Parse prior period rows if present
      const priorRows =
        json.prior && Array.isArray(json.prior) && json.prior.length > 0
          ? parseAPIResponse({ data: json.prior }, thresholds)
          : undefined;

      if (rows.length === 0) {
        setError('API returned data but no ad sets could be parsed. Check the API response format.');
      } else {
        const account = AD_ACCOUNTS.find(a => a.id === selectedAccountId);
        const dateLabel =
          dateRange.type === 'last_7d' ? 'the last 7 days' :
          dateRange.type === 'last_14d' ? 'the last 14 days' :
          dateRange.type === 'last_30d' ? 'the last 30 days' :
          (customStart && customEnd) ? `${customStart} to ${customEnd}` : 'the selected period';
        const priorLabel =
          dateRange.type === 'last_7d' ? 'vs prior 7d' :
          dateRange.type === 'last_14d' ? 'vs prior 14d' :
          dateRange.type === 'last_30d' ? 'vs prior 30d' :
          (customStart && customEnd) ? (() => {
            const days = Math.round((new Date(customEnd).getTime() - new Date(customStart).getTime()) / 86400000) + 1;
            return `vs prior ${days}d`;
          })() : 'vs prior period';
        const baseData: AppData = {
          current: rows,
          previous: priorRows?.length ? priorRows : undefined,
          loadedAt: new Date().toISOString(),
          source: 'api',
          accountName: account?.name,
          accountId: selectedAccountId,
          dateLabel,
          priorLabel: priorRows?.length ? priorLabel : undefined,
        };
        onDataLoaded(baseData);
        showToast(`Loaded ${rows.length} ad sets from API.`);
        setLastFetched(new Date());
        setMinutesAgo(0);

        // Lazy-fetch ad-level data without blocking the UI
        const adParams = new URLSearchParams(params);
        adParams.set('level', 'ad');
        const adUrl = `${apiUrl}${apiUrl.includes('?') ? '&' : '?'}${adParams.toString()}`;
        void (async () => {
          try {
            const adRes = await fetch(adUrl);
            if (!adRes.ok) return;
            const adJson = await adRes.json();
            const adRows = parseAPIResponse(adJson, thresholds);
            if (adRows.length > 0) {
              onDataLoaded({ ...baseData, ads: adRows });
            }
          } catch { /* silent — ad data is supplementary */ }
        })();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch from API');
    } finally {
      setLoading(false);
    }
  }, [apiUrl, selectedAccountId, dateRange, customStart, customEnd, thresholds, onDataLoaded, showToast]);

  // Keep ref in sync so the auto-refresh interval always calls the latest version
  useEffect(() => { fetchFromAPIRef.current = fetchFromAPI; }, [fetchFromAPI]);

  // Auto-refresh every 2 hours
  useEffect(() => {
    const interval = setInterval(() => {
      fetchFromAPIRef.current?.();
    }, 2 * 60 * 60 * 1000);
    return () => clearInterval(interval);
  }, []);

  // Update "X minutes ago" every minute
  useEffect(() => {
    if (!lastFetched) return;
    const interval = setInterval(() => {
      setMinutesAgo(Math.floor((Date.now() - lastFetched.getTime()) / 60000));
    }, 60000);
    return () => clearInterval(interval);
  }, [lastFetched]);

  return (
    <div className="space-y-6">
      {/* Toast notification */}
      <div
        className={`fixed top-6 left-1/2 -translate-x-1/2 z-[9999] transition-all duration-300 ${
          toastVisible ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-2 pointer-events-none'
        }`}
      >
        <div className="flex items-center gap-2 bg-zinc-800 border border-green-600 text-green-300 text-sm font-medium px-4 py-2.5 rounded-xl shadow-xl">
          <svg className="w-4 h-4 text-green-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
          {status}
        </div>
      </div>
      {/* API Section */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-6">
        <h2 className="text-lg font-semibold text-white mb-4 flex items-center gap-2">
          <span className="w-2 h-2 bg-blue-400 rounded-full"></span>
          Live API Data
        </h2>

        <div className="space-y-4">
          <div>
            <label htmlFor="account-select" className="block text-sm text-zinc-400 mb-1.5">Ad Account</label>
            <select
              id="account-select"
              name="account-select"
              value={selectedAccountId}
              onChange={e => setSelectedAccountId(e.target.value)}
              className="w-full bg-zinc-800 border border-zinc-600 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-cyan-400 focus:ring-1 focus:ring-cyan-400 cursor-pointer"
            >
              {AD_ACCOUNTS.map(account => (
                <option key={account.id} value={account.id}>{account.name}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-sm text-zinc-400 mb-1.5">Date Range</label>
            <div className="flex gap-2 flex-wrap">
              {(['last_7d', 'last_14d', 'last_30d', 'custom'] as const).map(type => (
                <button
                  key={type}
                  onClick={() => setDateRange({ type })}
                  className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                    dateRange.type === type
                      ? 'bg-blue-600 text-white'
                      : 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-white border border-zinc-600'
                  }`}
                >
                  {type === 'last_7d' ? 'Last 7 Days' : type === 'last_14d' ? 'Last 14 Days' : type === 'last_30d' ? 'Last 30 Days' : 'Custom'}
                </button>
              ))}
            </div>

            <p className="text-xs text-zinc-600 mt-1.5">
              {dateRange.type === 'last_7d' ? 'Comparing vs prior 7 days' :
               dateRange.type === 'last_14d' ? 'Comparing vs prior 14 days' :
               dateRange.type === 'last_30d' ? 'Comparing vs prior 30 days' :
               'Comparing vs equivalent prior period'}
            </p>

            {dateRange.type === 'custom' && (
              <div className="flex gap-3 mt-3">
                <div className="flex-1">
                  <label htmlFor="date-start" className="block text-xs text-zinc-500 mb-1">Start Date</label>
                  <input
                    id="date-start"
                    name="date-start"
                    type="date"
                    value={customStart}
                    onChange={e => setCustomStart(e.target.value)}
                    className="w-full bg-zinc-800 border border-zinc-600 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-cyan-400"
                    style={{ colorScheme: 'dark' }}
                  />
                </div>
                <div className="flex-1">
                  <label htmlFor="date-end" className="block text-xs text-zinc-500 mb-1">End Date</label>
                  <input
                    id="date-end"
                    name="date-end"
                    type="date"
                    value={customEnd}
                    onChange={e => setCustomEnd(e.target.value)}
                    className="w-full bg-zinc-800 border border-zinc-600 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-cyan-400"
                    style={{ colorScheme: 'dark' }}
                  />
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={fetchFromAPI}
              disabled={loading}
              className="flex-1 bg-blue-600 hover:bg-blue-700 disabled:bg-zinc-700 disabled:text-zinc-500 text-white font-medium py-2.5 px-4 rounded-lg transition-colors flex items-center justify-center gap-2"
            >
              {loading ? (
                <>
                  <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24" fill="none">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                  Fetching...
                </>
              ) : (
                <>
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                  </svg>
                  Fetch Live Data
                </>
              )}
            </button>
            {lastFetched && (
              <div className="text-right shrink-0">
                <div className="text-xs text-zinc-500">Last updated</div>
                <div className="text-xs text-zinc-400 font-medium">
                  {minutesAgo === 0 ? 'just now' : `${minutesAgo}m ago`}
                </div>
              </div>
            )}
          </div>
          {lastFetched && (
            <div className="flex items-center gap-1.5 text-xs text-zinc-600">
              <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
              Auto-refreshes every 2 hours
            </div>
          )}
        </div>
      </div>

      {/* Upload Section */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-6">
        <h2 className="text-lg font-semibold text-white mb-4 flex items-center gap-2">
          <span className="w-2 h-2 bg-purple-400 rounded-full"></span>
          Upload CSV / TSV File
        </h2>

        <div
          className={`border-2 border-dashed rounded-xl p-8 text-center cursor-pointer transition-colors ${
            dragOver ? 'border-cyan-400 bg-cyan-950/30' : 'border-zinc-600 hover:border-zinc-500 hover:bg-zinc-800/50'
          }`}
          onDragOver={e => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current?.click()}
        >
          <svg className="w-10 h-10 text-zinc-500 mx-auto mb-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
          </svg>
          <p className="text-zinc-300 font-medium">Drop CSV/TSV file here</p>
          <p className="text-zinc-500 text-sm mt-1">or click to browse</p>
          <input
            ref={fileInputRef}
            id="file-upload"
            name="file-upload"
            type="file"
            accept=".csv,.tsv,.txt"
            className="hidden"
            onChange={e => { const f = e.target.files?.[0]; if (f) handleFileUpload(f); }}
          />
        </div>
      </div>

      {/* Paste Section */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-6">
        <h2 className="text-lg font-semibold text-white mb-4 flex items-center gap-2">
          <span className="w-2 h-2 bg-green-400 rounded-full"></span>
          Paste Raw Data
        </h2>

        <textarea
          id="paste-data"
          name="paste-data"
          value={pasteText}
          onChange={e => setPasteText(e.target.value)}
          placeholder="Paste CSV or TSV data here (including header row)..."
          rows={8}
          className="w-full bg-zinc-800 border border-zinc-600 rounded-lg px-3 py-2 text-white text-sm font-mono focus:outline-none focus:border-cyan-400 focus:ring-1 focus:ring-cyan-400 resize-y"
        />

        <button
          onClick={handlePaste}
          className="mt-3 bg-green-700 hover:bg-green-600 text-white font-medium py-2 px-4 rounded-lg transition-colors text-sm"
        >
          Load Pasted Data
        </button>
      </div>

      {/* Error message */}
      {error && (
        <div className="bg-red-950 border border-red-700 rounded-xl p-4 text-red-300 text-sm">
          <span className="font-semibold">Error: </span>{error}
        </div>
      )}
    </div>
  );
}
