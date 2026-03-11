'use client';

import { useState } from 'react';
import { AppData, ThresholdSettings } from '@/lib/types';

interface AIAnalysisProps {
  data: AppData;
  thresholds: ThresholdSettings;
}

function renderMarkdown(text: string): React.ReactNode[] {
  const lines = text.split('\n');
  const elements: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.startsWith('## ')) {
      elements.push(
        <h2 key={i} className="text-xl font-bold text-white mt-6 mb-3 pb-2 border-b border-zinc-700">
          {line.slice(3)}
        </h2>
      );
    } else if (line.startsWith('# ')) {
      elements.push(
        <h1 key={i} className="text-2xl font-bold text-white mt-4 mb-3">
          {line.slice(2)}
        </h1>
      );
    } else if (line.startsWith('### ')) {
      elements.push(
        <h3 key={i} className="text-base font-semibold text-zinc-200 mt-4 mb-2">
          {line.slice(4)}
        </h3>
      );
    } else if (line.startsWith('- ') || line.startsWith('* ')) {
      const bulletLines: string[] = [];
      while (i < lines.length && (lines[i].startsWith('- ') || lines[i].startsWith('* ') || lines[i].startsWith('  '))) {
        bulletLines.push(lines[i]);
        i++;
      }
      elements.push(
        <ul key={i} className="list-none space-y-1.5 my-2">
          {bulletLines.map((bl, bi) => {
            const isNested = bl.startsWith('  ');
            const content = bl.replace(/^[\s\-\*]+/, '');
            return (
              <li key={bi} className={`flex gap-2 text-zinc-300 ${isNested ? 'ml-4' : ''}`}>
                <span className="text-blue-400 mt-1 shrink-0">{isNested ? '◦' : '•'}</span>
                <span dangerouslySetInnerHTML={{ __html: formatInline(content) }} />
              </li>
            );
          })}
        </ul>
      );
      continue;
    } else if (/^\d+\./.test(line)) {
      const numLines: string[] = [];
      while (i < lines.length && (/^\d+\./.test(lines[i]) || lines[i].startsWith('   '))) {
        numLines.push(lines[i]);
        i++;
      }
      elements.push(
        <ol key={i} className="list-none space-y-2 my-2">
          {numLines.map((nl, ni) => {
            const match = nl.match(/^(\d+)\.\s*(.*)/);
            if (!match) return null;
            return (
              <li key={ni} className="flex gap-3 text-zinc-300">
                <span className="text-blue-400 font-bold shrink-0 w-5">{match[1]}.</span>
                <span dangerouslySetInnerHTML={{ __html: formatInline(match[2]) }} />
              </li>
            );
          })}
        </ol>
      );
      continue;
    } else if (line.startsWith('**') && line.endsWith('**')) {
      elements.push(
        <p key={i} className="font-semibold text-zinc-200 mt-3 mb-1">
          {line.slice(2, -2)}
        </p>
      );
    } else if (line.trim() === '') {
      elements.push(<div key={i} className="h-2" />);
    } else {
      elements.push(
        <p key={i} className="text-zinc-300 leading-relaxed"
          dangerouslySetInnerHTML={{ __html: formatInline(line) }}
        />
      );
    }
    i++;
  }

  return elements;
}

function formatInline(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, '<strong class="text-white font-semibold">$1</strong>')
    .replace(/\*(.+?)\*/g, '<em class="text-zinc-200 italic">$1</em>')
    .replace(/`(.+?)`/g, '<code class="bg-zinc-800 text-green-300 px-1 py-0.5 rounded text-xs font-mono">$1</code>');
}

export default function AIAnalysis({ data, thresholds }: AIAnalysisProps) {
  const [analysis, setAnalysis] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [apiKey, setApiKey] = useState('');

  const rows = data.current;

  const runAnalysis = async () => {
    if (rows.length === 0) {
      setError('No data loaded. Please load data first.');
      return;
    }

    setLoading(true);
    setError('');
    setAnalysis('');

    try {
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ adSets: rows, thresholds }),
      });

      const json = await res.json();

      if (!res.ok) {
        throw new Error(json.error || `Request failed with status ${res.status}`);
      }

      setAnalysis(json.analysis);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Analysis failed');
    } finally {
      setLoading(false);
    }
  };

  const topBySpend = [...rows].sort((a, b) => b.spend - a.spend).slice(0, 40);
  const winners = rows.filter(r => r.outcome === 'PRO Winner' || r.outcome === 'RTG Winner').length;
  const losers = rows.filter(r => r.outcome === 'Loser - High CPA').length;

  return (
    <div className="space-y-5">
      {/* Info Bar */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-white mb-1">AI Performance Analysis</h2>
            <p className="text-sm text-zinc-400">
              Analyzes your top {Math.min(rows.length, 40)} ad sets (by spend) using Claude AI.
              Requires <code className="bg-zinc-800 text-green-300 px-1 rounded">ANTHROPIC_API_KEY</code> environment variable.
            </p>
          </div>

          <div className="flex gap-3 items-center">
            {rows.length > 0 && (
              <div className="text-right">
                <div className="text-xs text-zinc-500">Data loaded</div>
                <div className="text-sm text-zinc-300">
                  {rows.length} ad sets · <span className="text-green-400">{winners} winners</span> · <span className="text-red-400">{losers} losers</span>
                </div>
              </div>
            )}
            <button
              onClick={runAnalysis}
              disabled={loading || rows.length === 0}
              className="flex items-center gap-2 bg-violet-600 hover:bg-violet-700 disabled:bg-zinc-700 disabled:text-zinc-500 text-white font-semibold py-2.5 px-5 rounded-xl transition-colors whitespace-nowrap"
            >
              {loading ? (
                <>
                  <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24" fill="none">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                  Analyzing...
                </>
              ) : (
                <>
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
                  </svg>
                  Run AI Analysis
                </>
              )}
            </button>
          </div>
        </div>

        {rows.length === 0 && (
          <div className="mt-4 bg-zinc-800 rounded-lg p-3 text-sm text-zinc-400">
            No data loaded. Go to the <span className="text-blue-400">Load Data</span> tab to import your Meta ad set performance data.
          </div>
        )}
      </div>

      {/* Preview of data being sent */}
      {rows.length > 0 && !analysis && !loading && (
        <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5">
          <h3 className="text-sm font-semibold text-zinc-400 mb-3 uppercase tracking-wide">Top 40 Ad Sets to Analyze (by Spend)</h3>
          <div className="space-y-1 max-h-48 overflow-y-auto">
            {topBySpend.map((r, i) => (
              <div key={i} className="flex items-center justify-between text-sm">
                <span className="text-zinc-300 truncate flex-1 mr-4">{i + 1}. {r.adSetName}</span>
                <div className="flex items-center gap-3 shrink-0">
                  <span className="text-zinc-500">${r.spend.toFixed(0)}</span>
                  <span className={`text-xs px-1.5 py-0.5 rounded-full ${
                    r.outcome.includes('Winner') ? 'bg-green-900 text-green-300' :
                    r.outcome.includes('Loser') ? 'bg-red-900 text-red-300' :
                    r.outcome.includes('Testing') ? 'bg-blue-900 text-blue-300' :
                    'bg-zinc-800 text-zinc-400'
                  }`}>{r.outcome.split(' ')[0]}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {error && (
        <div className="bg-red-950 border border-red-700 rounded-xl p-4 text-red-300">
          <span className="font-semibold">Error: </span>{error}
          {error.includes('ANTHROPIC_API_KEY') && (
            <p className="mt-2 text-sm text-red-400">
              Add your Anthropic API key as <code className="bg-red-900 px-1 rounded">ANTHROPIC_API_KEY</code> in your .env.local file or Vercel environment variables.
            </p>
          )}
        </div>
      )}

      {loading && (
        <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-12 flex flex-col items-center gap-4">
          <div className="relative">
            <div className="w-16 h-16 rounded-full border-4 border-zinc-700 border-t-violet-500 animate-spin"></div>
            <div className="absolute inset-0 flex items-center justify-center">
              <svg className="w-6 h-6 text-violet-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
              </svg>
            </div>
          </div>
          <div className="text-center">
            <p className="text-white font-semibold">Analyzing your campaigns...</p>
            <p className="text-zinc-500 text-sm mt-1">Claude is reviewing {Math.min(rows.length, 40)} ad sets</p>
          </div>
        </div>
      )}

      {analysis && (
        <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">
          {/* Header */}
          <div className="bg-gradient-to-r from-violet-950 to-zinc-900 border-b border-zinc-700 px-6 py-4 flex items-center justify-between">
            <div>
              <h2 className="text-lg font-bold text-white">Executive Summary</h2>
              <p className="text-xs text-zinc-500 mt-0.5">
                Generated {new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                {data.loadedAt && ` · Data loaded ${new Date(data.loadedAt).toLocaleDateString()}`}
              </p>
            </div>
            <button
              onClick={() => {
                const blob = new Blob([analysis], { type: 'text/plain' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `miso-analysis-${new Date().toISOString().slice(0, 10)}.txt`;
                a.click();
                URL.revokeObjectURL(url);
              }}
              className="flex items-center gap-1.5 text-sm text-zinc-400 hover:text-white transition-colors bg-zinc-800 hover:bg-zinc-700 px-3 py-1.5 rounded-lg"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
              </svg>
              Export
            </button>
          </div>

          {/* Content */}
          <div className="px-6 py-5 max-w-4xl">
            {renderMarkdown(analysis)}
          </div>
        </div>
      )}
    </div>
  );
}
