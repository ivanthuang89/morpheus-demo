'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { StoredDoc, getDocs, saveDocs } from '@/lib/clientDocs';

export default function FloatingDocUpload({ accountId }: { accountId: string }) {
  const [open, setOpen] = useState(false);
  const [docs, setDocs] = useState<StoredDoc[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setDocs(getDocs(accountId));
  }, [accountId]);

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    function handler(e: MouseEvent) {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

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
          pages.push(content.items.map((item) => ('str' in item ? (item as { str: string }).str : '')).join(' '));
        }
        text = pages.join('\n');
      }
      if (!text.trim()) { setUploadError('No text could be extracted from this file.'); return; }
      const newDoc: StoredDoc = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2)}`,
        filename: file.name,
        text: text.slice(0, 50000),
        uploadedAt: new Date().toISOString(),
      };
      const updated = [...getDocs(accountId), newDoc];
      saveDocs(accountId, updated);
      setDocs(updated);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to extract file content.');
    } finally {
      setUploading(false);
    }
  }, [accountId]);

  const handleFiles = useCallback((files: FileList | null) => {
    if (!files || files.length === 0) return;
    (async () => { for (const file of Array.from(files)) await processFile(file); })();
  }, [processFile]);

  const deleteDoc = (id: string) => {
    const updated = docs.filter(d => d.id !== id);
    saveDocs(accountId, updated);
    setDocs(updated);
  };

  return (
    <div ref={panelRef} className="fixed bottom-6 right-6 z-50 flex flex-col items-end gap-3">
      {/* Panel */}
      {open && (
        <div
          className={`w-80 bg-zinc-900 border rounded-xl shadow-2xl transition-colors ${dragOver ? 'border-cyan-500' : 'border-zinc-700'}`}
          onDragOver={e => { e.preventDefault(); if (!uploading) setDragOver(true); }}
          onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false); }}
          onDrop={e => { e.preventDefault(); setDragOver(false); if (!uploading) handleFiles(e.dataTransfer.files); }}
        >
          <div className="px-4 py-3 border-b border-zinc-800 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">Client Documents</h3>
            <button onClick={() => setOpen(false)} className="text-zinc-500 hover:text-zinc-300 transition-colors text-lg leading-none">×</button>
          </div>

          <div className="px-4 py-3 space-y-3">
            <div className="flex items-center gap-2">
              {uploading ? (
                <div className="flex items-center gap-2 text-xs text-zinc-400">
                  <svg className="animate-spin h-3.5 w-3.5 text-amber-400 shrink-0" viewBox="0 0 24 24" fill="none">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                  Extracting…
                </div>
              ) : (
                <p className="text-xs text-zinc-500 flex-1">Drop PDF or Word files here, or browse</p>
              )}
              <button
                onClick={() => { if (!uploading) fileInputRef.current?.click(); }}
                disabled={uploading}
                className="text-xs bg-zinc-800 hover:bg-zinc-700 border border-zinc-600 text-zinc-300 px-2.5 py-1 rounded-md transition-colors disabled:opacity-50 shrink-0"
              >
                Browse
              </button>
              <input ref={fileInputRef} type="file" accept=".pdf,.docx" multiple className="hidden" onChange={e => { handleFiles(e.target.files); e.target.value = ''; }} />
            </div>

            {uploadError && (
              <div className="text-red-400 text-xs bg-red-950/50 border border-red-800 rounded-md px-3 py-1.5">{uploadError}</div>
            )}

            {docs.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {docs.map(doc => (
                  <span key={doc.id} className="inline-flex items-center gap-1.5 bg-zinc-800 border border-zinc-700 text-zinc-300 text-xs rounded-full pl-2.5 pr-1.5 py-0.5">
                    <span className="truncate max-w-[160px]">{doc.filename}</span>
                    <button onClick={() => deleteDoc(doc.id)} className="text-zinc-500 hover:text-red-400 transition-colors shrink-0" title="Remove">
                      <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </button>
                  </span>
                ))}
              </div>
            ) : (
              <p className="text-xs text-zinc-600 italic">No documents uploaded yet</p>
            )}
          </div>
        </div>
      )}

      {/* FAB button */}
      <button
        onClick={() => setOpen(o => !o)}
        className="w-12 h-12 rounded-full bg-zinc-800 border border-zinc-600 hover:border-cyan-500 hover:bg-zinc-700 text-zinc-300 hover:text-white shadow-lg transition-all flex items-center justify-center relative"
        title="Client Documents"
      >
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
        </svg>
        {docs.length > 0 && (
          <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-cyan-500 text-[10px] font-bold text-black flex items-center justify-center">
            {docs.length}
          </span>
        )}
      </button>
    </div>
  );
}
