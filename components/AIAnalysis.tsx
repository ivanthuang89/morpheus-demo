'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import { AppData, AdSetRow, ThresholdSettings } from '@/lib/types';
import { formatCurrency, formatROAS, outcomeColor } from '@/lib/utils';

interface AIAnalysisProps {
  data: AppData;
  thresholds: ThresholdSettings;
}

interface Message {
  role: 'user' | 'assistant';
  content: string;
}

// ─── Winners / Losers Panel ───────────────────────────────────────────────────

function winnerReason(row: AdSetRow) {
  const parts = [`${formatROAS(row.roas)} ROAS`];
  if (row.purchases > 0) parts.push(`${row.purchases} purchases`);
  if (row.cpa > 0) parts.push(`${formatCurrency(row.cpa)} CPA`);
  return parts.join(' · ');
}

function loserReason(row: AdSetRow) {
  const parts = [`${formatCurrency(row.spend)} spent`];
  parts.push(`${formatROAS(row.roas)} ROAS`);
  if (row.cpa > 0) parts.push(`${formatCurrency(row.cpa)} CPA`);
  return parts.join(' · ');
}

function WinnersLosersPanel({ rows }: { rows: AdSetRow[] }) {
  const winners = rows
    .filter(r => r.outcome === 'PRO Winner' || r.outcome === 'RTG Winner')
    .sort((a, b) => b.roas - a.roas)
    .slice(0, 3);

  const losers = rows
    .filter(r => r.outcome === 'Loser - High CPA')
    .sort((a, b) => b.spend - a.spend)
    .slice(0, 3);

  if (winners.length === 0 && losers.length === 0) return null;

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      {/* Winners */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-4">
        <h3 className="text-xs font-semibold text-zinc-400 uppercase tracking-wide mb-3 flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-green-400 inline-block"></span>
          Top Winners
        </h3>
        {winners.length === 0 ? (
          <p className="text-zinc-500 text-sm">No winners yet.</p>
        ) : (
          <div className="space-y-3">
            {winners.map(row => (
              <div key={row.id} className="flex flex-col gap-0.5">
                <div className="flex items-center gap-2">
                  <span className={`text-xs font-medium px-2 py-0.5 rounded-full whitespace-nowrap ${outcomeColor(row.outcome)}`}>
                    {row.outcome}
                  </span>
                  <span className="text-white text-sm font-medium truncate" title={row.adSetName}>
                    {row.adSetName}
                  </span>
                </div>
                <p className="text-xs text-zinc-500 ml-1">{winnerReason(row)}</p>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Losers */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-4">
        <h3 className="text-xs font-semibold text-zinc-400 uppercase tracking-wide mb-3 flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-red-400 inline-block"></span>
          Top Losers
        </h3>
        {losers.length === 0 ? (
          <p className="text-zinc-500 text-sm">No confirmed losers.</p>
        ) : (
          <div className="space-y-3">
            {losers.map(row => (
              <div key={row.id} className="flex flex-col gap-0.5">
                <div className="flex items-center gap-2">
                  <span className={`text-xs font-medium px-2 py-0.5 rounded-full whitespace-nowrap ${outcomeColor(row.outcome)}`}>
                    {row.outcome}
                  </span>
                  <span className="text-white text-sm font-medium truncate" title={row.adSetName}>
                    {row.adSetName}
                  </span>
                </div>
                <p className="text-xs text-zinc-500 ml-1">{loserReason(row)}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Morning Brief ────────────────────────────────────────────────────────────

function MorningBriefPanel({ rows, thresholds }: { rows: AdSetRow[]; thresholds: ThresholdSettings }) {
  const [brief, setBrief] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const generate = async () => {
    if (loading) {
      abortRef.current?.abort();
      return;
    }
    setBrief('');
    setError('');
    setCopied(false);
    setLoading(true);
    abortRef.current = new AbortController();

    const top30 = [...rows]
      .sort((a, b) => b.spend - a.spend)
      .slice(0, 30);

    const dataBlock = top30.map(r =>
      `${r.adSetName} (${r.campaignName}): spend $${r.spend.toFixed(0)}, revenue $${r.revenue.toFixed(0)}, ROAS ${r.roas.toFixed(2)}x, ${r.purchases} purchases, CPA ${r.cpa > 0 ? '$' + r.cpa.toFixed(0) : 'N/A'}, outcome: ${r.outcome}`
    ).join('\n');

    const systemPrompt =
      'You are a senior paid media strategist writing a morning performance brief for a client meeting. Be direct, confident, and consultative. Write in clean prose with labeled sections only. No bullet symbols, no markdown, no jargon.';

    const userPrompt =
      `Generate a Morning Brief for today's client meeting. Structure it as:

Account Pulse: 2-3 sentences on overall account health and momentum.

What's Working: Specific creatives and audiences gaining traction with real numbers.

What Needs Attention: Specific issues that need action today.

Today's Recommended Actions: 3-4 sharp, specific moves to make today.

Use the actual ad set names, ROAS figures, and spend data provided. Be specific and direct.

Data:
${dataBlock}`;

    try {
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: abortRef.current.signal,
        body: JSON.stringify({
          adSets: rows,
          thresholds,
          systemPrompt,
          messages: [{ role: 'user', content: userPrompt }],
        }),
      });

      if (!res.ok) {
        const json = await res.json();
        throw new Error(json.error || `Request failed ${res.status}`);
      }

      const reader = res.body?.getReader();
      if (!reader) throw new Error('No response body');
      const decoder = new TextDecoder();
      let accumulated = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        accumulated += decoder.decode(value, { stream: true });
        setBrief(accumulated);
      }
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setLoading(false);
    }
  };

  const copyToClipboard = async () => {
    await navigator.clipboard.writeText(brief);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="bg-zinc-900 border border-amber-500/30 rounded-xl overflow-hidden">
      {/* Header bar */}
      <div className="bg-gradient-to-r from-amber-500/10 to-orange-500/5 border-b border-amber-500/20 px-4 py-3 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-amber-500/20 border border-amber-500/30 flex items-center justify-center">
            <svg className="w-4 h-4 text-amber-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 3v1m0 16v1m8.66-13l-.87.5M4.21 17.5l-.87.5M20.66 17.5l-.87-.5M4.21 6.5l-.87-.5M21 12h-1M4 12H3m15.364-6.364l-.707.707M6.343 17.657l-.707.707M17.657 17.657l-.707-.707M6.343 6.343l-.707-.707" />
            </svg>
          </div>
          <div>
            <div className="text-sm font-semibold text-amber-100">Morning Brief</div>
            <div className="text-xs text-amber-400/60">Client meeting ready</div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {brief && !loading && (
            <button
              onClick={copyToClipboard}
              className={`text-xs px-3 py-1.5 rounded-lg font-medium transition-all ${
                copied
                  ? 'bg-green-700 text-green-100'
                  : 'bg-zinc-700 hover:bg-zinc-600 text-zinc-300'
              }`}
            >
              {copied ? 'Copied!' : 'Copy to clipboard'}
            </button>
          )}
          <button
            onClick={generate}
            className={`text-xs px-3 py-1.5 rounded-lg font-medium transition-colors ${
              loading
                ? 'bg-red-700 hover:bg-red-600 text-white'
                : 'bg-amber-500 hover:bg-amber-400 text-zinc-900'
            }`}
          >
            {loading ? 'Stop' : brief ? 'Regenerate' : 'Generate Brief'}
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="p-4">
        {error && <p className="text-red-400 text-sm">{error}</p>}

        {!brief && !loading && !error && (
          <p className="text-zinc-500 text-sm">
            Generate a morning brief to prep for your client meeting — account pulse, wins, issues, and today&apos;s recommended actions.
          </p>
        )}

        {(brief || loading) && (
          <div className="text-sm text-zinc-100 leading-relaxed whitespace-pre-wrap">
            {brief}
            {loading && (
              <span className="inline-block w-1.5 h-4 bg-amber-400 ml-0.5 animate-pulse rounded-sm align-text-bottom" />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Weekly Narrative Summary ─────────────────────────────────────────────────

function WeeklySummaryPanel({ rows, thresholds }: { rows: AdSetRow[]; thresholds: ThresholdSettings }) {
  const [summary, setSummary] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const abortRef = useRef<AbortController | null>(null);

  const generate = async () => {
    if (loading) {
      abortRef.current?.abort();
      return;
    }
    setSummary('');
    setError('');
    setLoading(true);
    abortRef.current = new AbortController();

    const top20 = [...rows]
      .sort((a, b) => b.spend - a.spend)
      .slice(0, 20);

    const dataBlock = top20.map(r =>
      `${r.adSetName} (${r.campaignName}): spend $${r.spend.toFixed(0)}, revenue $${r.revenue.toFixed(0)}, ROAS ${r.roas.toFixed(2)}x, ${r.purchases} purchases, CPA ${r.cpa > 0 ? '$' + r.cpa.toFixed(0) : 'N/A'}, outcome: ${r.outcome}`
    ).join('\n');

    const systemPrompt =
      'You are a senior strategist at a boutique performance media agency. You know this account deeply. Your voice is confident, direct, and insider — like a smart colleague writing a quick brief, not a consultant writing a report. No asterisks, no markdown, no corporate language. Use plain text only. The two section labels are "Insights:" and "Next Steps:" — nothing else gets a label or header.';

    const userPrompt =
      `Write a weekly performance update for this Meta Ads account using exactly this structure:

Insights:
Write a Campaign Summary of 2-3 sentences covering overall performance, where spend is going, and what the data is signaling at a high level. Then write 2-3 sub-points (plain text, one per line, starting with a dash) on specific creative or audience wins, standout observations, or patterns worth noting. Use real ad set names and ROAS numbers from the data.

Next Steps:
Write 3-5 specific action items (plain text, one per line, starting with a dash) based directly on what the data shows. Be concrete — name the ad sets, state what to do, and say why.

Tone: smart, insider agency voice. No jargon, no corporate language, no symbols other than dashes for list items.

Data:
${dataBlock}`;

    try {
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: abortRef.current.signal,
        body: JSON.stringify({
          adSets: rows,
          thresholds,
          systemPrompt,
          messages: [{ role: 'user', content: userPrompt }],
        }),
      });

      if (!res.ok) {
        const json = await res.json();
        throw new Error(json.error || `Request failed ${res.status}`);
      }

      const reader = res.body?.getReader();
      if (!reader) throw new Error('No response body');
      const decoder = new TextDecoder();
      let accumulated = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        accumulated += decoder.decode(value, { stream: true });
        setSummary(accumulated);
      }
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-4">
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-xs font-semibold text-zinc-400 uppercase tracking-wide flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-violet-400 inline-block"></span>
          Weekly Narrative Summary
        </h3>
        <button
          onClick={generate}
          className={`text-xs px-3 py-1.5 rounded-lg font-medium transition-colors ${
            loading
              ? 'bg-red-700 hover:bg-red-600 text-white'
              : 'bg-violet-600 hover:bg-violet-700 text-white'
          }`}
        >
          {loading ? 'Stop' : summary ? 'Regenerate' : 'Generate Summary'}
        </button>
      </div>

      {error && (
        <p className="text-red-400 text-sm">{error}</p>
      )}

      {!summary && !loading && !error && (
        <p className="text-zinc-500 text-sm">
          Click "Generate Summary" to get a client-ready weekly narrative from Claude.
        </p>
      )}

      {(summary || loading) && (
        <div className="text-sm text-zinc-200 leading-relaxed whitespace-pre-wrap">
          {summary}
          {loading && (
            <span className="inline-block w-1.5 h-4 bg-zinc-400 ml-0.5 animate-pulse rounded-sm align-text-bottom" />
          )}
        </div>
      )}
    </div>
  );
}

// ─── Chat ─────────────────────────────────────────────────────────────────────

function MessageBubble({ message, streaming }: { message: Message; streaming?: boolean }) {
  const isUser = message.role === 'user';
  return (
    <div className={`flex gap-3 ${isUser ? 'justify-end' : 'justify-start'}`}>
      {!isUser && (
        <div className="w-7 h-7 rounded-full bg-gradient-to-br from-violet-500 to-blue-600 flex items-center justify-center shrink-0 mt-0.5">
          <svg className="w-3.5 h-3.5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
          </svg>
        </div>
      )}
      <div className={`max-w-[80%] rounded-2xl px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap ${
        isUser
          ? 'bg-blue-600 text-white rounded-tr-sm'
          : 'bg-zinc-800 text-zinc-200 rounded-tl-sm'
      }`}>
        {message.content}
        {streaming && (
          <span className="inline-block w-1.5 h-4 bg-zinc-400 ml-0.5 animate-pulse rounded-sm align-text-bottom" />
        )}
      </div>
      {isUser && (
        <div className="w-7 h-7 rounded-full bg-zinc-700 flex items-center justify-center shrink-0 mt-0.5">
          <svg className="w-3.5 h-3.5 text-zinc-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
          </svg>
        </div>
      )}
    </div>
  );
}

const SUGGESTED_PROMPTS = [
  'Give me a performance overview of these ad sets.',
  'Which ad sets should I pause right now?',
  'What creative patterns are working best?',
  'What should my budget priorities be for the next 7 days?',
  'Which ad sets are winners and why?',
];

export default function AIAnalysis({ data, thresholds }: AIAnalysisProps) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState('');
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const rows = data.current;

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streaming]);

  const sendMessage = useCallback(async (text: string) => {
    if (!text.trim() || streaming || rows.length === 0) return;

    const userMessage: Message = { role: 'user', content: text.trim() };
    const nextMessages = [...messages, userMessage];
    setMessages(nextMessages);
    setInput('');
    setError('');
    setStreaming(true);

    setMessages(prev => [...prev, { role: 'assistant', content: '' }]);

    abortRef.current = new AbortController();

    try {
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: abortRef.current.signal,
        body: JSON.stringify({
          adSets: rows,
          thresholds,
          messages: nextMessages,
        }),
      });

      if (!res.ok) {
        const json = await res.json();
        throw new Error(json.error || `Request failed with status ${res.status}`);
      }

      const reader = res.body?.getReader();
      if (!reader) throw new Error('No response body');

      const decoder = new TextDecoder();
      let accumulated = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        accumulated += decoder.decode(value, { stream: true });
        setMessages(prev => {
          const updated = [...prev];
          updated[updated.length - 1] = { role: 'assistant', content: accumulated };
          return updated;
        });
      }
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      setError(err instanceof Error ? err.message : 'Something went wrong');
      setMessages(prev => prev.filter((_, i) => !(i === prev.length - 1 && prev[i].content === '')));
    } finally {
      setStreaming(false);
    }
  }, [messages, rows, thresholds, streaming]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage(input);
    }
  };

  const clearChat = () => {
    abortRef.current?.abort();
    setMessages([]);
    setError('');
    setStreaming(false);
  };

  const isEmpty = messages.length === 0;

  return (
    <div className="space-y-4">
      {/* Auto panels — visible when data is loaded */}
      {rows.length > 0 && (
        <>
          <MorningBriefPanel rows={rows} thresholds={thresholds} />
          <WinnersLosersPanel rows={rows} />
          <WeeklySummaryPanel rows={rows} thresholds={thresholds} />
        </>
      )}

      {/* Chat */}
      <div className="flex flex-col h-[calc(100vh-10rem)] max-h-[800px] bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">

        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-700 bg-zinc-900 shrink-0">
          <div className="flex items-center gap-2">
            <div className="w-2 h-2 rounded-full bg-violet-400"></div>
            <span className="text-sm font-semibold text-white">AI Chat</span>
            <span className="text-xs text-zinc-500">claude-sonnet-4</span>
          </div>
          <div className="flex items-center gap-3">
            {rows.length > 0 && (
              <span className="text-xs text-zinc-500">{rows.length} ad sets loaded</span>
            )}
            {messages.length > 0 && (
              <button
                onClick={clearChat}
                className="text-xs text-zinc-500 hover:text-zinc-300 transition-colors"
              >
                Clear chat
              </button>
            )}
          </div>
        </div>

        {/* Messages */}
        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
          {isEmpty && (
            <div className="flex flex-col items-center justify-center h-full text-center gap-6">
              <div>
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-violet-500 to-blue-600 flex items-center justify-center mx-auto mb-3">
                  <svg className="w-6 h-6 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
                  </svg>
                </div>
                <p className="text-white font-semibold">Ask anything about your campaigns</p>
                <p className="text-zinc-500 text-sm mt-1">
                  {rows.length === 0
                    ? 'Load data first from the Load Data tab.'
                    : `Your top ${Math.min(rows.length, 40)} ad sets are loaded as context.`}
                </p>
              </div>

              {rows.length > 0 && (
                <div className="flex flex-wrap gap-2 justify-center max-w-lg">
                  {SUGGESTED_PROMPTS.map(p => (
                    <button
                      key={p}
                      onClick={() => sendMessage(p)}
                      disabled={streaming}
                      className="text-xs bg-zinc-800 hover:bg-zinc-700 border border-zinc-600 hover:border-zinc-500 text-zinc-300 px-3 py-1.5 rounded-full transition-colors"
                    >
                      {p}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {messages.map((msg, i) => (
            <MessageBubble
              key={i}
              message={msg}
              streaming={streaming && i === messages.length - 1 && msg.role === 'assistant'}
            />
          ))}

          {error && (
            <div className="bg-red-950 border border-red-700 rounded-xl px-4 py-3 text-red-300 text-sm">
              {error}
            </div>
          )}

          <div ref={bottomRef} />
        </div>

        {/* Input */}
        <div className="shrink-0 border-t border-zinc-700 p-3 bg-zinc-900">
          <div className="flex gap-2 items-end">
            <textarea
              ref={inputRef}
              id="chat-input"
              name="chat-input"
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={rows.length === 0 ? 'Load data first…' : 'Ask a question… (Enter to send, Shift+Enter for newline)'}
              disabled={rows.length === 0 || streaming}
              rows={1}
              className="flex-1 bg-zinc-800 border border-zinc-600 rounded-xl px-3 py-2.5 text-white text-sm placeholder-zinc-500 focus:outline-none focus:border-violet-500 focus:ring-1 focus:ring-violet-500 resize-none disabled:opacity-50 disabled:cursor-not-allowed"
              style={{ maxHeight: '120px', overflowY: 'auto' }}
              onInput={e => {
                const t = e.currentTarget;
                t.style.height = 'auto';
                t.style.height = `${Math.min(t.scrollHeight, 120)}px`;
              }}
            />
            {streaming ? (
              <button
                onClick={() => abortRef.current?.abort()}
                className="shrink-0 w-9 h-9 bg-red-700 hover:bg-red-600 rounded-xl flex items-center justify-center transition-colors"
                title="Stop"
              >
                <svg className="w-3.5 h-3.5 text-white" fill="currentColor" viewBox="0 0 24 24">
                  <rect x="6" y="6" width="12" height="12" rx="1" />
                </svg>
              </button>
            ) : (
              <button
                onClick={() => sendMessage(input)}
                disabled={!input.trim() || rows.length === 0}
                className="shrink-0 w-9 h-9 bg-violet-600 hover:bg-violet-700 disabled:bg-zinc-700 disabled:text-zinc-500 rounded-xl flex items-center justify-center transition-colors"
                title="Send"
              >
                <svg className="w-4 h-4 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
                </svg>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
