'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { AppData } from '@/lib/types';
import { AD_ACCOUNTS } from '@/lib/accounts';
import { StoredDoc, getDocs, saveDocs, StoredLearning, getLearnings, saveLearnings, getKeyDates, saveKeyDates, KeyDates, getUserPreferences, saveUserPreferences } from '@/lib/clientDocs';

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
  const [userPrefs, setUserPrefs] = useState(() => getUserPreferences(data.accountId ?? AD_ACCOUNTS[0].id));
  const [prefsSaved, setPrefsSaved] = useState(false);
  const prefsSavedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Follow the loaded account when app data changes
  useEffect(() => {
    if (data.accountId) setSelectedAccountId(data.accountId);
  }, [data.accountId]);

  // Reload docs, learnings, key dates, and prefs when account changes
  useEffect(() => {
    setDocs(getDocs(selectedAccountId));
    setLearnings(getLearnings(selectedAccountId));
    setKeyDates(getKeyDates(selectedAccountId));
    setUserPrefs(getUserPreferences(selectedAccountId));
    setExpandedIds(new Set());
  }, [selectedAccountId]);

  const updateKeyDate = (field: keyof KeyDates, value: string) => {
    const updated = { ...keyDates, [field]: value };
    setKeyDates(updated);
    saveKeyDates(selectedAccountId, updated);
  };

  const savePreferences = () => {
    saveUserPreferences(selectedAccountId, userPrefs);
    setPrefsSaved(true);
    if (prefsSavedTimerRef.current) clearTimeout(prefsSavedTimerRef.current);
    prefsSavedTimerRef.current = setTimeout(() => setPrefsSaved(false), 2500);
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

      {/* User Preferences */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl px-4 py-3">
        <div className="flex items-center justify-between mb-2.5">
          <span className="text-xs font-semibold text-white flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 bg-violet-400 rounded-full"></span>
            User Preferences
          </span>
          <div className="flex items-center gap-2">
            {prefsSaved && (
              <span className="text-xs text-green-400 transition-opacity duration-200">Preferences saved</span>
            )}
            <button
              onClick={savePreferences}
              className="text-xs bg-zinc-800 hover:bg-zinc-700 border border-zinc-600 text-zinc-300 px-2.5 py-1 rounded-md transition-colors"
            >
              Save
            </button>
          </div>
        </div>
        <textarea
          value={userPrefs}
          onChange={e => setUserPrefs(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) savePreferences(); }}
          placeholder="Tell the agents how you want them to communicate with you. E.g. 'Keep responses concise and punchy', 'Always give me a bottom line up front', 'Explain things like I'm not a media buyer', 'Use simple language, avoid jargon'"
          rows={3}
          className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2 text-white text-xs leading-relaxed placeholder:text-zinc-600 focus:outline-none focus:border-violet-500 focus:ring-1 focus:ring-violet-500 resize-none"
        />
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


    </div>
  );
}
