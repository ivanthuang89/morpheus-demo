'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { AppData } from '@/lib/types';
import { AD_ACCOUNTS } from '@/lib/accounts';
import { StoredDoc, getDocs, saveDocs, StoredLearning, getLearnings, saveLearnings, getKeyDates, saveKeyDates, KeyDates } from '@/lib/clientDocs';

interface ClientHubProps {
  data: AppData;
}

export default function ClientHub({ data }: ClientHubProps) {
  const [selectedAccountId, setSelectedAccountId] = useState(
    data.accountId ?? AD_ACCOUNTS[0].id
  );
  const [docs, setDocs] = useState<StoredDoc[]>([]);
  const [learnings, setLearnings] = useState<StoredLearning[]>([]);
  const [keyDates, setKeyDates] = useState<KeyDates>(() => getKeyDates(data.accountId ?? AD_ACCOUNTS[0].id));
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Follow the loaded account when app data changes
  useEffect(() => {
    if (data.accountId) setSelectedAccountId(data.accountId);
  }, [data.accountId]);

  // Reload docs, learnings, and key dates when account changes
  useEffect(() => {
    setDocs(getDocs(selectedAccountId));
    setLearnings(getLearnings(selectedAccountId));
    setKeyDates(getKeyDates(selectedAccountId));
    setExpandedIds(new Set());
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

  const deleteLearning = (id: string) => {
    const updated = learnings.filter(l => l.id !== id);
    saveLearnings(selectedAccountId, updated);
    setLearnings(updated);
  };

  const toggleExpand = (id: string) => {
    setExpandedIds(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const selectedAccount = AD_ACCOUNTS.find(a => a.id === selectedAccountId);
  const totalChars = docs.reduce((sum, d) => sum + d.text.length, 0);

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
          {docs.length > 0 && (
            <div className="text-right shrink-0">
              <div className="text-xs text-zinc-500">Context loaded</div>
              <div className="text-xs text-zinc-300 font-medium">{docs.length} doc{docs.length !== 1 ? 's' : ''} · {Math.round(totalChars / 1000)}k chars</div>
            </div>
          )}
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
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-6">
        <h3 className="text-sm font-semibold text-white mb-4 flex items-center gap-2">
          <span className="w-2 h-2 bg-amber-400 rounded-full"></span>
          Key Dates
        </h3>
        <div className="space-y-3">
          {([
            { field: 'period1' as keyof KeyDates, label: 'Period 1' },
            { field: 'period2' as keyof KeyDates, label: 'Period 2' },
            { field: 'period3' as keyof KeyDates, label: 'Period 3' },
            { field: 'endDate' as keyof KeyDates, label: 'End Date' },
          ]).map(({ field, label }) => (
            <div key={field} className="flex items-center gap-4">
              <span className="text-sm text-zinc-400 w-20 shrink-0">{label}</span>
              <input
                type="date"
                value={keyDates[field]}
                onChange={e => updateKeyDate(field, e.target.value)}
                className="bg-zinc-800 border border-zinc-600 rounded-lg px-3 py-1.5 text-white text-sm focus:outline-none focus:border-cyan-400 focus:ring-1 focus:ring-cyan-400 [color-scheme:dark]"
              />
            </div>
          ))}
        </div>
      </div>

      {/* Upload area */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-6">
        <h3 className="text-sm font-semibold text-white mb-4 flex items-center gap-2">
          <span className="w-2 h-2 bg-blue-400 rounded-full"></span>
          Upload Documents
        </h3>

        <div
          className={`border-2 border-dashed rounded-xl p-8 text-center cursor-pointer transition-colors ${
            dragOver
              ? 'border-amber-500 bg-amber-950/20'
              : uploading
              ? 'border-zinc-600 bg-zinc-800/30 cursor-default'
              : 'border-zinc-600 hover:border-zinc-500 hover:bg-zinc-800/50'
          }`}
          onDragOver={e => { e.preventDefault(); if (!uploading) setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={e => { e.preventDefault(); setDragOver(false); if (!uploading) handleFiles(e.dataTransfer.files); }}
          onClick={() => { if (!uploading) fileInputRef.current?.click(); }}
        >
          {uploading ? (
            <div className="flex flex-col items-center gap-2">
              <svg className="animate-spin h-8 w-8 text-amber-400" viewBox="0 0 24 24" fill="none">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
              <p className="text-zinc-400 text-sm">Extracting text…</p>
            </div>
          ) : (
            <>
              <svg className="w-10 h-10 text-zinc-500 mx-auto mb-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
              </svg>
              <p className="text-zinc-300 font-medium">Drop PDF or Word files here</p>
              <p className="text-zinc-500 text-sm mt-1">or click to browse &nbsp;·&nbsp; .pdf, .docx</p>
            </>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.docx"
            multiple
            className="hidden"
            onChange={e => { handleFiles(e.target.files); e.target.value = ''; }}
          />
        </div>

        {uploadError && (
          <div className="mt-3 text-red-400 text-sm bg-red-950 border border-red-800 rounded-lg px-4 py-2.5">
            {uploadError}
          </div>
        )}
      </div>

      {/* Learnings */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-6">
        <h3 className="text-sm font-semibold text-white mb-4 flex items-center gap-2">
          <span className="w-2 h-2 bg-cyan-400 rounded-full"></span>
          Knowledge Base
          <span className="text-zinc-500 font-normal text-xs ml-1">{learnings.length} learning{learnings.length !== 1 ? 's' : ''}</span>
        </h3>

        {learnings.length === 0 ? (
          <p className="text-zinc-500 text-sm">
            No learnings saved yet. Use the &quot;Save as Learning&quot; button on any Neo Bot response to build your Knowledge Base.
          </p>
        ) : (
          <div className="space-y-2">
            {[...learnings].reverse().map(l => {
              const isExpanded = expandedIds.has(l.id);
              return (
                <div key={l.id} className="bg-zinc-800 border border-zinc-700 rounded-lg px-4 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-2 min-w-0">
                      <svg className="w-3.5 h-3.5 text-cyan-400 shrink-0" fill="currentColor" viewBox="0 0 24 24">
                        <path d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z" />
                      </svg>
                      <span className="text-xs text-cyan-400 font-medium">{l.agentName}</span>
                      <span className="text-xs text-zinc-500">·</span>
                      <span className="text-xs text-zinc-500">
                        {new Date(l.timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                      </span>
                    </div>
                    <button
                      onClick={() => deleteLearning(l.id)}
                      className="text-zinc-600 hover:text-red-400 transition-colors shrink-0"
                      title="Delete learning"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                      </svg>
                    </button>
                  </div>
                  <p className={`text-zinc-300 text-sm mt-2 leading-relaxed ${isExpanded ? '' : 'line-clamp-3'}`}>
                    {l.text}
                  </p>
                  {l.text.length > 200 && (
                    <button
                      onClick={() => toggleExpand(l.id)}
                      className="text-xs text-zinc-500 hover:text-zinc-300 mt-1.5 transition-colors"
                    >
                      {isExpanded ? 'Show less' : 'Show more'}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Document list */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-6">
        <h3 className="text-sm font-semibold text-white mb-4 flex items-center gap-2">
          <span className="w-2 h-2 bg-green-400 rounded-full"></span>
          {selectedAccount?.name ?? selectedAccountId}
          <span className="text-zinc-500 font-normal text-xs ml-1">{docs.length} document{docs.length !== 1 ? 's' : ''}</span>
        </h3>

        {docs.length === 0 ? (
          <p className="text-zinc-500 text-sm">
            No documents uploaded yet. PDFs and Word docs you upload will be stored in your browser and automatically included as context in Neo Bot chats and Weekly Summaries for this account.
          </p>
        ) : (
          <div className="space-y-2">
            {docs.map(doc => (
              <div key={doc.id} className="flex items-center justify-between bg-zinc-800 border border-zinc-700 rounded-lg px-4 py-3 gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-zinc-700 flex items-center justify-center shrink-0">
                    <svg className="w-4 h-4 text-zinc-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
                    </svg>
                  </div>
                  <div className="min-w-0">
                    <p className="text-white text-sm font-medium truncate">{doc.filename}</p>
                    <p className="text-zinc-500 text-xs">
                      {new Date(doc.uploadedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                      &nbsp;·&nbsp;{Math.round(doc.text.length / 1000)}k chars extracted
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => deleteDoc(doc.id)}
                  className="text-zinc-600 hover:text-red-400 transition-colors shrink-0"
                  title="Delete document"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                  </svg>
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

    </div>
  );
}
