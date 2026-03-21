'use client';

import { useState, useEffect, useRef } from 'react';

interface Progress {
  totalRows: number;
  completedRows: number;
  remaining: number;
  hasSheet: boolean;
  creditFailed: number;
}

interface BatchResult {
  processed: number;
  skipped: number;
  errors: string[];
  isDone: boolean;
  remaining: number;
  error?: string;
}

interface LogEntry {
  ts: string;
  message: string;
  type: 'info' | 'success' | 'error' | 'warn';
}

const LS_KEY = 'pdf-auto-run';

export default function PdfAnalysisAdmin() {
  const [progress, setProgress] = useState<Progress | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [autoRun, setAutoRun] = useState(false);
  const [autoFill, setAutoFill] = useState(false);
  const [autoReprocess, setAutoReprocess] = useState(false);
  const [log, setLog] = useState<LogEntry[]>([]);
  const autoRunRef = useRef(false);
  const autoFillRef = useRef(false);
  const autoReprocessRef = useRef(false);
  const logEndRef = useRef<HTMLDivElement>(null);
  // Holds latest handleAutoRun so the auto-resume effect always calls the current version
  const handleAutoRunRef = useRef<() => void>(() => {});

  const addLog = (message: string, type: LogEntry['type'] = 'info') => {
    const ts = new Date().toLocaleTimeString();
    setLog(prev => [...prev.slice(-199), { ts, message, type }]);
  };

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [log]);

  const fetchProgress = async () => {
    try {
      const res = await fetch('/api/pdf-analysis');
      if (res.ok) {
        const data = await res.json();
        setProgress(data);
        return data as Progress;
      }
    } catch {
      addLog('Failed to fetch progress', 'error');
    }
    return null;
  };

  // Initial load + auto-resume from localStorage
  useEffect(() => {
    fetchProgress().finally(() => setLoading(false));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-resume once loading completes
  useEffect(() => {
    if (!loading && typeof window !== 'undefined' && localStorage.getItem(LS_KEY) === 'true') {
      handleAutoRunRef.current();
    }
  }, [loading]);

  const processOne = async (): Promise<BatchResult | null> => {
    try {
      const res = await fetch('/api/pdf-analysis', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      return await res.json() as BatchResult;
    } catch (e) {
      return { processed: 0, skipped: 0, errors: [(e as Error).message], isDone: false, remaining: 0, error: 'Request failed' };
    }
  };

  const handleRunOne = async () => {
    if (running) return;
    setRunning(true);

    const result = await processOne();
    if (!result) { setRunning(false); return; }

    if (result.error) {
      addLog(`Error: ${result.error}`, 'error');
    } else {
      if (result.processed > 0) addLog(`✓ Analyzed ${result.processed} row${result.processed > 1 ? 's' : ''}`, 'success');
      if (result.skipped > 0) addLog(`Skipped ${result.skipped} (no PDF access)`, 'warn');
      for (const e of result.errors) addLog(`  ${e}`, 'error');
      if (result.isDone) addLog('All rows processed — pipeline complete!', 'success');
    }

    await fetchProgress();
    setRunning(false);
  };

  const handleAutoRun = async () => {
    if (autoRunRef.current) {
      autoRunRef.current = false;
      setAutoRun(false);
      localStorage.removeItem(LS_KEY);
      addLog('Auto-run stopped', 'info');
      return;
    }

    autoRunRef.current = true;
    setAutoRun(true);
    localStorage.setItem(LS_KEY, 'true');
    addLog('Auto-run started — processing rows until complete or stopped', 'info');

    let consecutiveFailures = 0;

    while (autoRunRef.current) {
      setRunning(true);

      // First attempt
      let result = await processOne();

      // Retry once on failure (5s delay)
      if (!result || result.error) {
        addLog(`Request failed — retrying in 5s… (${result?.error ?? 'unknown'})`, 'warn');
        await new Promise(r => setTimeout(r, 5_000));
        if (!autoRunRef.current) break;
        result = await processOne();
      }

      // Still failed after both attempts
      if (!result || result.error) {
        consecutiveFailures++;
        setRunning(false);

        if (consecutiveFailures >= 2) {
          // Same row(s) have failed twice — skip them via the skip endpoint so
          // they're marked unavailable in the sheet and won't be retried again
          addLog(`Row stuck after ${consecutiveFailures} consecutive failures — skipping…`, 'warn');
          try {
            const skipRes = await fetch('/api/pdf-analysis/skip?count=2');
            const skipData = await skipRes.json();
            if (skipData.skippedRows?.length) {
              addLog(`Skipped: ${skipData.skippedRows.join(', ')}`, 'warn');
            }
            if (skipData.isDone) {
              addLog('✓ All rows complete!', 'success');
              localStorage.removeItem(LS_KEY);
              break;
            }
          } catch (skipErr) {
            addLog(`Skip failed: ${(skipErr as Error).message}`, 'error');
          }
          consecutiveFailures = 0;
          await fetchProgress();
        } else {
          addLog(`Restarting in 10s… (${result?.error ?? 'unknown'})`, 'warn');
          for (let i = 10; i > 0; i--) {
            if (!autoRunRef.current) break;
            await new Promise(r => setTimeout(r, 1_000));
          }
        }

        if (!autoRunRef.current) break;
        continue;
      }

      // Success — reset failure counter
      consecutiveFailures = 0;

      if (result.processed > 0) addLog(`✓ Analyzed ${result.processed} row${result.processed > 1 ? 's' : ''}`, 'success');
      if (result.skipped > 0) addLog(`Skipped ${result.skipped} (no PDF access)`, 'warn');

      const prog = await fetchProgress();
      setRunning(false);

      if (result.isDone || (prog && prog.remaining === 0)) {
        addLog('✓ All rows complete!', 'success');
        localStorage.removeItem(LS_KEY);
        break;
      }

      // 3s pause between batches
      await new Promise(r => setTimeout(r, 3_000));
    }

    autoRunRef.current = false;
    setAutoRun(false);
    setRunning(false);
  };

  const processReprocessBatch = async (): Promise<BatchResult | null> => {
    try {
      const res = await fetch('/api/pdf-analysis', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'reprocess-failed' }),
      });
      return await res.json() as BatchResult;
    } catch (e) {
      return { processed: 0, skipped: 0, errors: [(e as Error).message], isDone: false, remaining: 0, error: 'Request failed' };
    }
  };

  const handleAutoReprocess = async () => {
    if (autoReprocessRef.current) {
      autoReprocessRef.current = false;
      setAutoReprocess(false);
      addLog('Reprocess stopped', 'info');
      return;
    }
    autoReprocessRef.current = true;
    setAutoReprocess(true);
    addLog('Reprocessing credit-failed rows — 2 rows per batch…', 'info');

    while (autoReprocessRef.current) {
      setRunning(true);
      const result = await processReprocessBatch();
      if (!result || result.error) {
        addLog(`Reprocess halted: ${result?.error ?? 'unknown error'}`, 'error');
        break;
      }

      if (result.processed > 0) addLog(`✓ Reprocessed ${result.processed} row${result.processed > 1 ? 's' : ''}`, 'success');
      if (result.skipped > 0) addLog(`Skipped ${result.skipped} (still failing)`, 'warn');
      for (const e of result.errors) addLog(`  ${e}`, 'error');
      setRunning(false);

      if (result.isDone) {
        addLog('✓ All credit-failed rows reprocessed!', 'success');
        break;
      }

      await new Promise(r => setTimeout(r, 3_000));
    }

    autoReprocessRef.current = false;
    setAutoReprocess(false);
    setRunning(false);
    await fetchProgress();
  };

  // Keep ref current so auto-resume effect can call the latest version
  handleAutoRunRef.current = handleAutoRun;

  const processFillBatch = async (): Promise<BatchResult | null> => {
    try {
      const res = await fetch('/api/pdf-analysis', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'fill-missing' }),
      });
      return await res.json() as BatchResult;
    } catch (e) {
      return { processed: 0, skipped: 0, errors: [(e as Error).message], isDone: false, remaining: 0, error: 'Request failed' };
    }
  };

  const handleAutoFill = async () => {
    if (autoFillRef.current) {
      autoFillRef.current = false;
      setAutoFill(false);
      addLog('Fill stopped', 'info');
      return;
    }
    autoFillRef.current = true;
    setAutoFill(true);
    addLog('Filling missing placement text — 2 rows per batch…', 'info');

    while (autoFillRef.current) {
      setRunning(true);
      const result = await processFillBatch();
      if (!result || result.error) {
        addLog(`Fill halted: ${result?.error ?? 'unknown error'}`, 'error');
        break;
      }

      if (result.processed > 0) addLog(`✓ Filled ${result.processed} row${result.processed > 1 ? 's' : ''}`, 'success');
      if (result.skipped > 0) addLog(`Skipped ${result.skipped} (fetch failed)`, 'warn');
      for (const e of result.errors) addLog(`  ${e}`, 'error');
      setRunning(false);

      if (result.isDone) {
        addLog('✓ All placement text filled!', 'success');
        break;
      }

      await new Promise(r => setTimeout(r, 3_000));
    }

    autoFillRef.current = false;
    setAutoFill(false);
    setRunning(false);
  };

  const pct = progress ? Math.round((progress.completedRows / Math.max(progress.totalRows, 1)) * 100) : 0;

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 p-6">
      <div className="max-w-3xl mx-auto space-y-6">

        {/* Header */}
        <div>
          <h1 className="text-xl font-semibold text-white">PDF Content Analysis Pipeline</h1>
          <p className="text-zinc-500 text-sm mt-1">
            Analyzes newsletter PDFs from the DB | Newsletter sheet and extracts content patterns using Claude.
          </p>
        </div>

        {/* Setup warning */}
        {progress && !progress.hasSheet && (
          <div className="bg-amber-950/40 border border-amber-700 rounded-xl px-4 py-3 text-amber-300 text-sm">
            <strong>Setup required:</strong> Set the <code className="bg-amber-900/40 px-1 rounded">CONTENT_ANALYSIS_SHEET_ID</code> environment variable to a Google Sheet ID. The service account will auto-create a "Content Analysis" tab with the required headers.
          </div>
        )}

        {/* Progress card */}
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <span className="text-sm font-medium text-zinc-300">Progress</span>
              {autoRun && (
                <div className="flex items-center gap-1.5 text-xs text-green-400">
                  <span className="w-2 h-2 rounded-full bg-green-400 animate-pulse" />
                  Auto-run active
                </div>
              )}
            </div>
            <button
              onClick={() => fetchProgress()}
              className="text-xs text-zinc-500 hover:text-zinc-300 transition-colors"
            >
              Refresh
            </button>
          </div>

          {loading ? (
            <div className="text-zinc-500 text-sm">Loading…</div>
          ) : progress ? (
            <>
              <div className="flex items-end gap-3">
                <span className="text-3xl font-semibold text-white tabular-nums">{progress.completedRows.toLocaleString()}</span>
                <span className="text-zinc-500 text-sm pb-1">of {progress.totalRows.toLocaleString()} rows complete ({pct}%)</span>
              </div>

              <div className="w-full h-2 bg-zinc-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-cyan-500 rounded-full transition-all duration-500"
                  style={{ width: `${pct}%` }}
                />
              </div>

              <div className="grid grid-cols-3 gap-3 text-center">
                <div className="bg-zinc-800/60 rounded-lg p-3">
                  <div className="text-lg font-semibold text-white tabular-nums">{progress.totalRows.toLocaleString()}</div>
                  <div className="text-[11px] text-zinc-500 mt-0.5">Total eligible</div>
                </div>
                <div className="bg-zinc-800/60 rounded-lg p-3">
                  <div className="text-lg font-semibold text-cyan-400 tabular-nums">{progress.completedRows.toLocaleString()}</div>
                  <div className="text-[11px] text-zinc-500 mt-0.5">Completed</div>
                </div>
                <div className="bg-zinc-800/60 rounded-lg p-3">
                  <div className="text-lg font-semibold text-amber-400 tabular-nums">{progress.remaining.toLocaleString()}</div>
                  <div className="text-[11px] text-zinc-500 mt-0.5">Remaining</div>
                </div>
              </div>
            </>
          ) : (
            <div className="text-red-400 text-sm">Failed to load progress</div>
          )}
        </div>

        {/* Controls */}
        <div className="flex gap-3">
          <button
            onClick={handleRunOne}
            disabled={running || !progress?.hasSheet || progress?.remaining === 0}
            className="flex items-center gap-2 px-4 py-2.5 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 hover:border-zinc-600 disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm font-medium rounded-xl transition-colors"
          >
            {running && !autoRun ? (
              <>
                <svg className="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                </svg>
                Processing…
              </>
            ) : 'Analyze Next Row'}
          </button>

          <button
            onClick={handleAutoRun}
            disabled={!progress?.hasSheet || (!autoRun && progress?.remaining === 0)}
            className={`flex items-center gap-2 px-4 py-2.5 border text-sm font-medium rounded-xl transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
              autoRun
                ? 'bg-red-900/40 border-red-700 text-red-300 hover:bg-red-900/60'
                : 'bg-cyan-900/20 border-cyan-700 text-cyan-300 hover:bg-cyan-900/40'
            }`}
          >
            {autoRun ? (
              <>
                <span className="w-2 h-2 rounded-full bg-red-400 animate-pulse" />
                Stop Auto-Run
              </>
            ) : (
              <>
                <span className="w-2 h-2 rounded-full bg-cyan-400" />
                Auto-Run Until Complete
              </>
            )}
          </button>
        </div>

        {/* Reprocess credit-failed rows */}
        {progress && progress.creditFailed > 0 && (
          <div className="flex items-center gap-3 pt-1 border-t border-zinc-800">
            <button
              onClick={handleAutoReprocess}
              disabled={!progress?.hasSheet || (running && !autoReprocess)}
              className={`flex items-center gap-2 px-4 py-2.5 border text-sm font-medium rounded-xl transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                autoReprocess
                  ? 'bg-red-900/40 border-red-700 text-red-300 hover:bg-red-900/60'
                  : 'bg-amber-900/20 border-amber-700 text-amber-300 hover:bg-amber-900/40'
              }`}
            >
              {autoReprocess ? (
                <>
                  <span className="w-2 h-2 rounded-full bg-red-400 animate-pulse" />
                  Stop Reprocess
                </>
              ) : (
                `Reprocess ${progress.creditFailed} Credit-Failed Row${progress.creditFailed !== 1 ? 's' : ''}`
              )}
            </button>
            <span className="text-[11px] text-zinc-600">
              {progress.creditFailed} row{progress.creditFailed !== 1 ? 's' : ''} failed due to insufficient credits — re-runs analysis with Claude.
            </span>
          </div>
        )}

        {/* Fill missing placement text */}
        <div className="flex items-center gap-3 pt-1 border-t border-zinc-800">
          <button
            onClick={handleAutoFill}
            disabled={!progress?.hasSheet || (running && !autoFill)}
            className={`flex items-center gap-2 px-4 py-2.5 border text-sm font-medium rounded-xl transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
              autoFill
                ? 'bg-red-900/40 border-red-700 text-red-300 hover:bg-red-900/60'
                : 'bg-zinc-800 border-zinc-700 text-zinc-300 hover:bg-zinc-700'
            }`}
          >
            {autoFill ? (
              <>
                <span className="w-2 h-2 rounded-full bg-red-400 animate-pulse" />
                Stop Fill
              </>
            ) : (
              'Fill Missing Placement Text'
            )}
          </button>
          <span className="text-[11px] text-zinc-600">Backfills column L for rows processed before this field was added.</span>
        </div>

        <p className="text-[11px] text-zinc-600">
          Each API call processes 2 rows. Auto-run loops client-side with 3s pauses, retries once on failure, and auto-restarts
          after 10s if a request fails. Refresh-safe — auto-run resumes automatically after page reload.
          Safe to stop at any time — completed rows are never reprocessed.
        </p>

        {/* Log */}
        {log.length > 0 && (
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
            <div className="px-4 py-2.5 border-b border-zinc-800 flex items-center justify-between">
              <span className="text-xs font-medium text-zinc-400">Log</span>
              <button onClick={() => setLog([])} className="text-[11px] text-zinc-600 hover:text-zinc-400 transition-colors">Clear</button>
            </div>
            <div className="p-3 space-y-1 max-h-64 overflow-y-auto font-mono text-xs">
              {log.map((entry, i) => (
                <div key={i} className={`flex gap-2 ${
                  entry.type === 'success' ? 'text-cyan-400' :
                  entry.type === 'error' ? 'text-red-400' :
                  entry.type === 'warn' ? 'text-amber-400' :
                  'text-zinc-400'
                }`}>
                  <span className="text-zinc-600 shrink-0">{entry.ts}</span>
                  <span>{entry.message}</span>
                </div>
              ))}
              <div ref={logEndRef} />
            </div>
          </div>
        )}

        {/* Notes */}
        <div className="bg-zinc-900/50 border border-zinc-800 rounded-xl px-4 py-3 text-xs text-zinc-500 space-y-1">
          <p><strong className="text-zinc-400">Drive access:</strong> PDFs must be shared with the service account (<code className="text-zinc-400">morpheus-sheets@morpheus-490203.iam.gserviceaccount.com</code>) or accessible via the Drive API. If rows are being skipped, share the Drive folder with this email.</p>
          <p><strong className="text-zinc-400">Results:</strong> Written to the "Content Analysis" tab in the sheet set by <code className="text-zinc-400">CONTENT_ANALYSIS_SHEET_ID</code>. Tab is auto-created if missing.</p>
          <p><strong className="text-zinc-400">Timeouts:</strong> Fetches abort after 45s to stay within Vercel's 60s limit. Timed-out rows are marked unavailable and skipped on future runs.</p>
        </div>
      </div>
    </div>
  );
}
