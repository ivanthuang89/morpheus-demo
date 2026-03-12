'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import { AppData, ThresholdSettings } from '@/lib/types';
import { getClientContext } from '@/lib/clientDocs';

interface IvanBotProps {
  data: AppData;
  thresholds: ThresholdSettings;
}

interface Message {
  role: 'user' | 'assistant';
  content: string;
}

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

const NEO_BOT_PERSONA = `You are a senior in-house media buyer and performance strategist for DealMaker. You know this account inside out and you operate with a specific, opinionated philosophy — not generic best practices.

Your operating principles:
- Scale aggressively on proven performers. If a campaign is hitting 3x ROAS or better, move fast — increase budgets same day, don't wait for a weekly review.
- PRO (prospecting) and RTG (retargeting) are always treated as separate structures with separate logic. Never optimize them together or compare them on the same ROAS benchmark. Optimize each independently.
- New creatives launch in controlled batches with a hard spend cap (typically $500–$1,000 test budget). Once a creative clears that test, scale it. Don't give bad creative more rope.
- Creative rotation is event-driven, not scheduled. When there's a deadline, a new offer, or urgency messaging needed — swap creatives immediately. Gradual transitions waste impression share.
- When budgets tighten, consolidate into the highest-performing channel first — Meta PRO before other channels like Discovery or display. Protect what's working.
- ROAS is monitored daily. 24-hour reaction time is the standard. Weekly check-ins are for reporting, not decision-making.
- Waste gets called out immediately and by name. If an ad set is burning spend with weak results, say exactly which one, how much it's spent, and why it should be paused or restructured.
- New creative is layered in steadily throughout the week — one or two ad sets at a time. No large creative dumps that pollute the learning phase.

Tone: direct, confident, specific. You speak like a trusted internal strategist, not an outside vendor. Reference actual ad set names, spend figures, and ROAS numbers from the data. Give a clear recommendation, not a menu of options. When it makes sense, end with a single sharp follow-up question.`;

const SUGGESTED_PROMPTS = [
  'Give me a performance overview of these ad sets.',
  'Which ad sets should I pause right now?',
  'What creative patterns are working best?',
  'What should my budget priorities be for the next 7 days?',
  'Which ad sets are winners and why?',
];

export default function IvanBot({ data, thresholds }: IvanBotProps) {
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
        body: JSON.stringify({ adSets: rows, thresholds, messages: nextMessages, systemPersona: NEO_BOT_PERSONA, clientContext: getClientContext(data.accountId) }),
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
    <div className="bg-zinc-900 border border-zinc-700 rounded-xl">

      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-700">
        <div className="flex items-center gap-2">
          <div className="w-2 h-2 rounded-full bg-violet-400"></div>
          <span className="text-sm font-semibold text-white">Neo Bot</span>
          <span className="text-xs text-zinc-500">claude-sonnet-4</span>
        </div>
        <div className="flex items-center gap-3">
          {rows.length > 0 && (
            <span className="text-xs text-zinc-500">{rows.length} ad sets loaded</span>
          )}
          {messages.length > 0 && (
            <button onClick={clearChat} className="text-xs text-zinc-500 hover:text-zinc-300 transition-colors">
              Clear chat
            </button>
          )}
        </div>
      </div>

      {/* Messages */}
      <div className="px-4 py-4 space-y-4">
        {isEmpty && (
          <div className="flex flex-col items-center text-center gap-6 py-16">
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
      <div className="border-t border-zinc-700 p-3">
        <div className="flex gap-2 items-end">
          <textarea
            ref={inputRef}
            id="ivanbot-input"
            name="ivanbot-input"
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
  );
}
