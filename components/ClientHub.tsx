'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { AppData, ThresholdSettings, DEFAULT_THRESHOLDS } from '@/lib/types';
import { AD_ACCOUNTS } from '@/lib/accounts';
import { StoredDoc, getDocs, saveDocs, getKeyDates, saveKeyDates, KeyDates, getClientContext, getLearnings } from '@/lib/clientDocs';

function renderMd(text: string): string {
  return text
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
    .split('\n\n')
    .map(p => `<p class="mb-1 last:mb-0">${p.replace(/\n/g, '<br>')}</p>`)
    .join('');
}

interface ClientHubProps {
  data: AppData;
  thresholds?: ThresholdSettings;
  dateRange?: string;
  customStart?: string;
  customEnd?: string;
  reportText?: string;
  onReportTextChange?: (text: string) => void;
}

export default function ClientHub({ data, thresholds = DEFAULT_THRESHOLDS, dateRange = 'last_30d', customStart = '', customEnd = '', reportText: reportTextProp, onReportTextChange }: ClientHubProps) {
  const [selectedAccountId, setSelectedAccountId] = useState(
    data.accountId ?? AD_ACCOUNTS[0].id
  );
  const [docs, setDocs] = useState<StoredDoc[]>([]);
  const [keyDates, setKeyDates] = useState<KeyDates>(() => getKeyDates(data.accountId ?? AD_ACCOUNTS[0].id));
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Report state
  const [reportText, setReportTextLocal] = useState(reportTextProp ?? '');
  const setReportText = useCallback((t: string) => {
    setReportTextLocal(t);
    onReportTextChange?.(t);
  }, [onReportTextChange]);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState('');
  const [reportCopied, setReportCopied] = useState(false);
  const reportAbortRef = useRef<AbortController | null>(null);

  // Follow the loaded account when app data changes
  useEffect(() => {
    if (data.accountId) setSelectedAccountId(data.accountId);
  }, [data.accountId]);

  // Reload docs, learnings, key dates, and prefs when account changes
  useEffect(() => {
    setDocs(getDocs(selectedAccountId));
    setKeyDates(getKeyDates(selectedAccountId));
  }, [selectedAccountId]);

  const updateKeyDate = (field: keyof KeyDates, value: string) => {
    const updated = { ...keyDates, [field]: value };
    setKeyDates(updated);
    saveKeyDates(selectedAccountId, updated);
  };


  const processFile = useCallback(async (file: File) => {
    const ext = file.name.split('.').pop()?.toLowerCase();
    if (!ext || !['pdf', 'docx'].includes(ext)) {
      setUploadError('Only PDF (.pdf) and Word (.docx) files are supported.');
      return;
    }

    setUploading(true);
    setUploadError('');

    try {
      let text = '';

      if (ext === 'docx') {
        const mammoth = await import('mammoth');
        const arrayBuffer = await file.arrayBuffer();
        const result = await mammoth.extractRawText({ arrayBuffer });
        text = result.value;
      } else {
        const pdfjsLib = await import('pdfjs-dist');
        pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
        const arrayBuffer = await file.arrayBuffer();
        const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer) }).promise;
        const pages: string[] = [];
        for (let i = 1; i <= pdf.numPages; i++) {
          const page = await pdf.getPage(i);
          const content = await page.getTextContent();
          pages.push(
            content.items
              .map((item) => ('str' in item ? (item as { str: string }).str : ''))
              .join(' ')
          );
        }
        text = pages.join('\n');
      }

      if (!text.trim()) {
        setUploadError('No text could be extracted from this file.');
        return;
      }

      const newDoc: StoredDoc = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2)}`,
        filename: file.name,
        text: text.slice(0, 50000), // cap at 50k chars
        uploadedAt: new Date().toISOString(),
      };

      const updated = [...getDocs(selectedAccountId), newDoc];
      saveDocs(selectedAccountId, updated);
      setDocs(updated);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to extract file content.');
    } finally {
      setUploading(false);
    }
  }, [selectedAccountId]);

  const handleFiles = useCallback((files: FileList | null) => {
    if (!files || files.length === 0) return;
    // Process sequentially so uploading state is accurate
    const run = async () => {
      for (const file of Array.from(files)) {
        await processFile(file);
      }
    };
    run();
  }, [processFile]);

  const deleteDoc = (id: string) => {
    const updated = docs.filter(d => d.id !== id);
    saveDocs(selectedAccountId, updated);
    setDocs(updated);
  };

  const generateReport = useCallback(async () => {
    if (reportLoading) { reportAbortRef.current?.abort(); return; }
    setReportText(''); setReportError(''); setReportCopied(false); setReportLoading(true);
    reportAbortRef.current = new AbortController();
    try {
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: reportAbortRef.current.signal,
        body: JSON.stringify({
          adSets: data.current,
          thresholds,
          messages: [{ role: 'user', content: 'Generate a client-facing performance report for this account.' }],
          reportMode: true,
          accountName: data.accountName ?? '',
          dateLabel: data.dateLabel,
          dateRange: dateRange ?? 'last_30d',
          customStart,
          customEnd,
          clientContext: selectedAccountId ? getClientContext(selectedAccountId) : undefined,
          accountId: selectedAccountId,
          keyDates: selectedAccountId ? getKeyDates(selectedAccountId) : undefined,
          learnings: selectedAccountId ? getLearnings(selectedAccountId) : undefined,
        }),
      });
      if (!res.ok) { const j = await res.json(); throw new Error(j.error ?? `Request failed ${res.status}`); }
      const reader = res.body?.getReader();
      if (!reader) throw new Error('No response body');
      const decoder = new TextDecoder();
      let acc = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        acc += decoder.decode(value, { stream: true });
        setReportText(acc);
      }
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      setReportError(err instanceof Error ? err.message : 'Something went wrong');
    } finally { setReportLoading(false); }
  }, [data.current, thresholds, selectedAccountId, dateRange, customStart, customEnd, reportLoading]);

  const copyReport = async () => {
    await navigator.clipboard.writeText(reportText);
    setReportCopied(true);
    setTimeout(() => setReportCopied(false), 2000);
  };

  return (
    <div className="space-y-6">

      {/* Header card */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-6">
        <div className="flex items-start justify-between gap-4 mb-5">
          <div>
            <h2 className="text-lg font-semibold text-white flex items-center gap-2">
              <span className="w-2 h-2 bg-amber-400 rounded-full"></span>
              Client Hub
            </h2>
            <p className="text-sm text-zinc-500 mt-0.5">
              Upload strategy briefs, creative decks, and brand docs. Their content is injected as context into every AI analysis for this account.
            </p>
          </div>
        </div>

        <div>
          <label htmlFor="hub-account" className="block text-sm text-zinc-400 mb-1.5">Ad Account</label>
          <select
            id="hub-account"
            value={selectedAccountId}
            onChange={e => setSelectedAccountId(e.target.value)}
            className="bg-zinc-800 border border-zinc-600 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-cyan-400 focus:ring-1 focus:ring-cyan-400 cursor-pointer"
          >
            {AD_ACCOUNTS.map(a => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </select>
        </div>
      </div>

      {/* Key Dates */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl px-4 py-3">
        <div className="flex items-center gap-5 flex-wrap">
          <span className="text-xs font-semibold text-white flex items-center gap-1.5 shrink-0">
            <span className="w-1.5 h-1.5 bg-amber-400 rounded-full"></span>
            Key Dates
          </span>
          {([
            { field: 'period1' as keyof KeyDates, label: 'Period 1' },
            { field: 'period2' as keyof KeyDates, label: 'Period 2' },
            { field: 'period3' as keyof KeyDates, label: 'Period 3' },
            { field: 'endDate' as keyof KeyDates, label: 'End Date' },
          ]).map(({ field, label }) => (
            <div key={field} className="flex items-center gap-2">
              <span className="text-xs text-zinc-500 shrink-0">{label}</span>
              <input
                type="date"
                value={keyDates[field]}
                onChange={e => updateKeyDate(field, e.target.value)}
                className="bg-zinc-800 border border-zinc-700 rounded-md px-2 py-1 text-white text-xs focus:outline-none focus:border-cyan-400 focus:ring-1 focus:ring-cyan-400 [color-scheme:dark] w-[130px]"
              />
            </div>
          ))}
        </div>
      </div>

      {/* Upload area */}
      <div
        className={`bg-zinc-900 border rounded-xl px-4 py-3 transition-colors ${dragOver ? 'border-cyan-500 bg-cyan-950/10' : 'border-zinc-700'}`}
        onDragOver={e => { e.preventDefault(); if (!uploading) setDragOver(true); }}
        onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false); }}
        onDrop={e => { e.preventDefault(); setDragOver(false); if (!uploading) handleFiles(e.dataTransfer.files); }}
      >
        <div className="flex items-center gap-3">
          <span className="text-xs font-semibold text-white flex items-center gap-1.5 shrink-0">
            <span className="w-1.5 h-1.5 bg-blue-400 rounded-full"></span>
            Documents
          </span>
          {uploading ? (
            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <svg className="animate-spin h-3.5 w-3.5 text-amber-400 shrink-0" viewBox="0 0 24 24" fill="none">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
              Extracting…
            </div>
          ) : (
            <div className="flex items-center gap-2 text-xs text-zinc-500">
              <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
              </svg>
              <span>Upload PDF or Word files</span>
            </div>
          )}
          <button
            onClick={() => { if (!uploading) fileInputRef.current?.click(); }}
            disabled={uploading}
            className="ml-auto text-xs bg-zinc-800 hover:bg-zinc-700 border border-zinc-600 text-zinc-300 px-2.5 py-1 rounded-md transition-colors disabled:opacity-50 shrink-0"
          >
            Browse
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.docx"
            multiple
            className="hidden"
            onChange={e => { handleFiles(e.target.files); e.target.value = ''; }}
          />
        </div>

        {docs.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mt-2.5">
            {docs.map(doc => (
              <span key={doc.id} className="inline-flex items-center gap-1.5 bg-zinc-800 border border-zinc-700 text-zinc-300 text-xs rounded-full pl-2.5 pr-1.5 py-0.5">
                <span className="truncate max-w-[180px]">{doc.filename}</span>
                <button
                  onClick={() => deleteDoc(doc.id)}
                  className="text-zinc-500 hover:text-red-400 transition-colors shrink-0"
                  title="Remove"
                >
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </span>
            ))}
          </div>
        )}

        {uploadError && (
          <div className="mt-2 text-red-400 text-xs bg-red-950/50 border border-red-800 rounded-md px-3 py-1.5">
            {uploadError}
          </div>
        )}
      </div>

      {/* Client Report */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-white flex items-center gap-2">
              <span className="w-2 h-2 bg-violet-400 rounded-full"></span>
              Client Report
            </h2>
            <p className="text-xs text-zinc-500 mt-0.5">
              {data.accountName ? `${data.accountName} · ` : ''}AI-generated performance narrative
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {reportText && !reportLoading && (
              <button
                onClick={copyReport}
                className={`text-xs px-3 py-1.5 rounded-lg font-medium transition-all ${reportCopied ? 'bg-green-700 text-green-100' : 'bg-zinc-700 hover:bg-zinc-600 text-zinc-300'}`}
              >
                {reportCopied ? 'Copied!' : 'Copy'}
              </button>
            )}
            <button
              onClick={generateReport}
              className={`text-xs px-3 py-1.5 rounded-lg font-medium transition-colors ${
                reportLoading ? 'bg-red-700 hover:bg-red-600 text-white' : 'bg-violet-600 hover:bg-violet-500 text-white'
              }`}
            >
              {reportLoading ? 'Stop' : reportText ? 'Regenerate' : 'Generate Report'}
            </button>
          </div>
        </div>

        <div className="bg-zinc-950 border border-zinc-800 rounded-xl p-4 min-h-[160px]">
          {reportError && <p className="text-red-400 text-xs">{reportError}</p>}
          {!reportText && !reportLoading && !reportError && (
            <p className="text-zinc-600 text-xs">
              Generate a client-facing performance narrative ready to copy into an email or deck.
            </p>
          )}
          {(reportText || reportLoading) && (
            <div className="text-xs text-zinc-200 leading-relaxed">
              <div dangerouslySetInnerHTML={{ __html: renderMd(reportText) }} />
              {reportLoading && (
                <span className="inline-block w-1 h-3.5 bg-violet-400 ml-0.5 animate-pulse rounded-sm align-text-bottom" />
              )}
            </div>
          )}
        </div>
      </div>

    </div>
  );
}
