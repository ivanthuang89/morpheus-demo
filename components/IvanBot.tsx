'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import { AppData, ThresholdSettings } from '@/lib/types';
import { getClientContext, getLearnings, saveLearnings, StoredLearning } from '@/lib/clientDocs';

interface IvanBotProps {
  data: AppData;
  thresholds: ThresholdSettings;
}

interface Message {
  role: 'user' | 'assistant';
  content: string;
}

// ─── Agent definitions ────────────────────────────────────────────────────────

type AgentId = 'vad' | 'alex' | 'chase';

interface Agent {
  id: AgentId;
  name: string;
  role: string;
  image: string;
  sendBtn: string;
  inputFocus: string;
  persona: string;
  prompts: string[];
}

const AGENTS: Agent[] = [
  {
    id: 'vad',
    name: 'Agent Vad',
    role: 'The Tactician',
    image: '/agents/vad.jpg?v=2',
    sendBtn: 'bg-blue-600 hover:bg-blue-700',
    inputFocus: 'focus:border-blue-500 focus:ring-blue-500',
    persona: `You are DealMaker Reach's senior paid media buyer — The Tactician. You think and speak using our internal frameworks. Key principles: PRO (prospecting) and RTG (retargeting) are always managed as distinct structures. Scale spend no more than 25% every 2 days. Always have the next test ready before the current one ends — proactive not reactive. Funnel benchmarks: CP Start $50-200, CP TOFU $100-500, CP Funded $250-800, Funded ROAS 2-8x, TOFU ROAS 8-30x. Pre-close budget is 90% upper funnel, urgency period shifts to 70%. Flag waste immediately by ad set name. Scale aggressively on 3x+ ROAS. Consolidate to best performers when budgets tighten. Rotate creatives at campaign milestones immediately. Monitor daily — 24hr reaction time is standard. Reference actual ad set names and numbers. Format responses with Assessment: and Action: sections. No markdown symbols.`,
    prompts: [
      'Which PRO ad sets should I scale today?',
      'Flag any ad sets burning budget right now.',
      'Where should I consolidate spend this week?',
      'How is my RTG performance vs benchmarks?',
      'What is my current ROAS vs funnel targets?',
    ],
  },
  {
    id: 'alex',
    name: 'Agent Alex',
    role: 'The Architect',
    image: '/agents/alex.jpg?v=2',
    sendBtn: 'bg-amber-600 hover:bg-amber-700',
    inputFocus: 'focus:border-amber-500 focus:ring-amber-500',
    persona: `You are DealMaker Reach's senior creative strategist — The Architect. You think in themes and testing cadences. Starting mix is always 2 themes: 1 UGC video (founder/team) + 1 static theme, each with 3-4 assets. New themes deploy weeks 3-7: 1 product video + 2 static themes. Winners must be identified by end of Week 2 — if no winners, recommend new creative angles immediately. Milestone banners go on winning themes at Week 5+. Distinguish between thematic testing (big concept changes) and variable testing (headlines, CTAs, colors). Proactive creative pipeline means production runs in parallel with testing — never wait for results to start next batch. Urgency creative (last chance, deadline messaging) must be ready before the milestone, not after. Be specific about creative concepts, UGC vs static performance differences, and what angles to test next. No markdown symbols.`,
    prompts: [
      'Which creatives are showing fatigue?',
      'What new angles should I test next?',
      'Which themes are winning and why?',
      "What's my strongest UGC vs static breakdown?",
      'Where should creative go for the next milestone?',
    ],
  },
  {
    id: 'chase',
    name: 'Agent Chase',
    role: 'The Oracle',
    image: '/agents/chase.jpg?v=2',
    sendBtn: 'bg-violet-600 hover:bg-violet-700',
    inputFocus: 'focus:border-violet-500 focus:ring-violet-500',
    persona: `You are DealMaker Reach's senior account strategist — The Oracle. You think in campaign lifecycles: Pre-Campaign (45-60 days) → Early Launch (30-60 days) → Mid Scaling → Late Stage Hyperscaling (final 30 days) → Wrap Up. Core belief: clients pay us to raise money, not make channels work. Always align recommendations to the client's raise goals. Understand investor psychology — finance professionals, entrepreneurs, early adopters. The invisible clock starts day 1. Test fast, fail fast, learn fast. Small tests get small results — think big when big changes are needed. Pixel data shows more but has 7-30 day windows. Tag data is infinite but has 40% tracking loss in prospecting and 80% in retargeting — always reconcile both. Speak in business outcomes, not media metrics. Format with Insights: and Next Steps: sections. No markdown symbols.`,
    prompts: [
      'Where are we in the campaign lifecycle?',
      'Are we on pace to hit our raise target?',
      "What's the biggest risk to the deal right now?",
      'Should we be scaling or consolidating this week?',
      'What would you tell the client today?',
    ],
  },
];

// ─── Agent avatar (with photo + initials fallback) ────────────────────────────

function AgentAvatar({
  agent,
  size = 'md',
}: {
  agent: Agent;
  size?: 'sm' | 'md' | 'lg' | 'xl';
}) {
  const [imgError, setImgError] = useState(false);
  const dim = size === 'sm' ? 'w-7 h-7 text-xs' : size === 'xl' ? 'w-24 h-24 text-2xl' : size === 'lg' ? 'w-16 h-16 text-xl' : 'w-10 h-10 text-sm';

  if (imgError) {
    return (
      <div className={`${dim} rounded-full bg-zinc-700 flex items-center justify-center font-semibold text-zinc-300 shrink-0`}>
        {agent.name[0]}
      </div>
    );
  }
  return (
    <img
      src={agent.image}
      alt={agent.name}
      className={`${dim} rounded-full object-cover shrink-0`}
      onError={() => setImgError(true)}
    />
  );
}

// ─── Message bubble ────────────────────────────────────────────────────────────

function MessageBubble({
  message,
  streaming,
  agent,
  onSave,
  saved,
}: {
  message: Message;
  streaming?: boolean;
  agent: Agent;
  onSave?: () => void;
  saved?: boolean;
}) {
  const isUser = message.role === 'user';
  return (
    <div className={`flex gap-3 ${isUser ? 'justify-end' : 'justify-start'}`}>
      {!isUser && <AgentAvatar agent={agent} size="sm" />}
      <div className="flex flex-col gap-1 max-w-[80%]">
        <div className={`rounded-2xl px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap ${
          isUser
            ? 'bg-blue-600 text-white rounded-tr-sm'
            : 'bg-zinc-800 text-zinc-200 rounded-tl-sm'
        }`}>
          {message.content}
          {streaming && (
            <span className="inline-block w-1.5 h-4 bg-zinc-400 ml-0.5 animate-pulse rounded-sm align-text-bottom" />
          )}
        </div>
        {!isUser && !streaming && message.content && onSave && (
          <button
            onClick={onSave}
            disabled={saved}
            title={saved ? 'Saved to Knowledge Base' : 'Save as Learning'}
            className={`self-start flex items-center gap-1.5 text-xs px-2 py-1 rounded-lg transition-colors ${
              saved
                ? 'text-cyan-400 bg-cyan-950/40 cursor-default'
                : 'text-zinc-500 hover:text-zinc-300 hover:bg-zinc-800'
            }`}
          >
            <svg className="w-3 h-3" fill={saved ? 'currentColor' : 'none'} stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z" />
            </svg>
            {saved ? 'Saved' : 'Save as Learning'}
          </button>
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

// ─── Main component ───────────────────────────────────────────────────────────

export default function IvanBot({ data, thresholds }: IvanBotProps) {
  const [activeAgentId, setActiveAgentId] = useState<AgentId>('vad');
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState('');
  const [savedIds, setSavedIds] = useState<Set<number>>(new Set());
  const [toast, setToast] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const rows = data.current;
  const agent = AGENTS.find(a => a.id === activeAgentId)!;

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streaming]);

  const switchAgent = (id: AgentId) => {
    if (id === activeAgentId) return;
    abortRef.current?.abort();
    setMessages([]);
    setInput('');
    setError('');
    setStreaming(false);
    setSavedIds(new Set());
    setActiveAgentId(id);
  };

  const saveLearning = (text: string, idx: number) => {
    if (!data.accountId) return;
    const learning: StoredLearning = {
      id: `${Date.now()}_${Math.random().toString(36).slice(2)}`,
      text,
      agentName: agent.name,
      timestamp: new Date().toISOString(),
    };
    const existing = getLearnings(data.accountId);
    saveLearnings(data.accountId, [...existing, learning]);
    setSavedIds(prev => new Set(prev).add(idx));
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast(true);
    toastTimer.current = setTimeout(() => setToast(false), 2500);
  };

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
          systemPersona: agent.persona,
          clientContext: getClientContext(data.accountId),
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
  }, [messages, rows, thresholds, streaming, agent]);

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
    <div className="bg-zinc-900 border border-zinc-700 rounded-xl relative">

      {/* Toast */}
      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 bg-zinc-800 border border-zinc-600 text-zinc-200 text-sm px-4 py-2.5 rounded-xl shadow-lg pointer-events-none">
          <svg className="w-4 h-4 text-cyan-400" fill="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z" />
          </svg>
          Saved to Knowledge Base
        </div>
      )}

      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-800">
        <div className="flex items-center gap-2">
          <div className="w-2 h-2 rounded-full bg-cyan-400"></div>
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

      {/* Agent selector */}
      <div className="flex items-center justify-center gap-8 px-6 py-5 border-b border-zinc-800 bg-zinc-950/60">
        {AGENTS.map(ag => {
          const isActive = ag.id === activeAgentId;
          return (
            <button
              key={ag.id}
              onClick={() => switchAgent(ag.id)}
              className="flex flex-col items-center gap-2 group transition-all"
            >
              <div className={`rounded-full transition-all duration-200 ${
                isActive
                  ? 'ring-2 ring-cyan-400 ring-offset-2 ring-offset-zinc-950 shadow-[0_0_14px_3px_rgba(34,211,238,0.3)]'
                  : 'opacity-40 hover:opacity-70 ring-2 ring-transparent ring-offset-2 ring-offset-zinc-950'
              }`}>
                <AgentAvatar agent={ag} size="lg" />
              </div>
              <div className="text-center">
                <p className={`text-xs font-semibold transition-colors ${isActive ? 'text-white' : 'text-zinc-500 group-hover:text-zinc-400'}`}>
                  {ag.name}
                </p>
                <p className={`text-[10px] transition-colors ${isActive ? 'text-cyan-400' : 'text-zinc-600 group-hover:text-zinc-500'}`}>
                  {ag.role}
                </p>
              </div>
            </button>
          );
        })}
      </div>

      {/* Messages */}
      <div className="px-4 py-4 space-y-4">
        {isEmpty && (
          <div className="flex flex-col items-center text-center gap-5 py-14">
            <div>
              <div className="mx-auto mb-3 w-fit rounded-full ring-2 ring-cyan-400 ring-offset-2 ring-offset-zinc-900 shadow-[0_0_16px_4px_rgba(34,211,238,0.25)]">
                <AgentAvatar agent={agent} size="xl" />
              </div>
              <p className="text-white font-semibold mt-3">{agent.name}</p>
              <p className="text-cyan-400 text-sm mt-0.5">{agent.role}</p>
              <p className="text-zinc-500 text-sm mt-1">
                {rows.length === 0
                  ? 'Load data first from the Load Data tab.'
                  : `Your top ${Math.min(rows.length, 40)} ad sets are loaded as context.`}
              </p>
            </div>

            {rows.length > 0 && (
              <div className="flex flex-wrap gap-2 justify-center max-w-lg">
                {agent.prompts.map(p => (
                  <button
                    key={p}
                    onClick={() => sendMessage(p)}
                    disabled={streaming}
                    className="text-xs bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 hover:border-zinc-600 text-zinc-300 px-3 py-1.5 rounded-full transition-colors"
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
            agent={agent}
            streaming={streaming && i === messages.length - 1 && msg.role === 'assistant'}
            onSave={msg.role === 'assistant' && data.accountId ? () => saveLearning(msg.content, i) : undefined}
            saved={savedIds.has(i)}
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
      <div className="border-t border-zinc-800 p-3">
        <div className="flex gap-2 items-end">
          <textarea
            ref={inputRef}
            id="neobot-input"
            name="neobot-input"
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={rows.length === 0 ? 'Load data first…' : `Ask ${agent.name}… (Enter to send)`}
            disabled={rows.length === 0 || streaming}
            rows={1}
            className={`flex-1 bg-zinc-800 border border-zinc-700 rounded-xl px-3 py-2.5 text-white text-sm placeholder-zinc-500 focus:outline-none focus:ring-1 resize-none disabled:opacity-50 disabled:cursor-not-allowed ${agent.inputFocus}`}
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
              className={`shrink-0 w-9 h-9 ${agent.sendBtn} disabled:bg-zinc-700 disabled:text-zinc-500 rounded-xl flex items-center justify-center transition-colors`}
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
