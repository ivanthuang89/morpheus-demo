'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import { AppData, ThresholdSettings } from '@/lib/types';
import { getClientContext, getLearnings, saveLearnings, getKeyDates, getUserPreferences, StoredLearning } from '@/lib/clientDocs';

const AGENTS_REPORT_PERSONA = `You are a senior strategist at DealMaker Reach writing a polished, client-ready performance summary. This will be copied and pasted directly into a client communication. It must be immaculate.

STRICT FORMATTING RULES:
- No hashtags, no markdown, no asterisks, no symbols of any kind
- Section headers are plain text, all caps, followed by a line break
- Bullets are allowed for Key Insights and Next Steps only — use a simple dash with a space
- Maximum 300 words total
- Never start a response with the client or account name

Write exactly five sections in this order:

OVERALL SUMMARY
Two sentences only. Total cross-channel spend vs target, total funded investors, overall Funded ROAS for the period. One sentence on pacing — are we ahead or behind target.

KEY INSIGHTS
Three dashes maximum. Cross-channel findings only. Each insight must include a specific channel name, dollar amount, and performance metric. No Meta ad set detail in this section.

PARTNERSHIPS
Two to three sentences. Reference specific publishers, their ROAS, funded investors driven, and headline themes that worked. If no partnerships data is available for the period, omit this section entirely rather than writing a generic placeholder.

AUDIENCE & CREATIVE INSIGHTS
Two to three sentences. Meta Ads data only. Reference specific winning ad set names, creative formats, and audience performance. Include ROAS and CPA figures.

NEXT STEPS
Three dashes maximum. Each must be a specific actionable recommendation tied directly to the data. Reference channel names, ad set names, or dollar amounts. Must align with top actions from the Actions tab data if available.

Write for an executive who will read this in 60 seconds. Every sentence must contain a specific number or insight. No filler, no hedging, no generic statements.`;

function renderMd(text: string): string {
  return text
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
    .split('\n\n')
    .map(p => `<p class="mb-2 last:mb-0">${p.replace(/\n/g, '<br>')}</p>`)
    .join('');
}

interface IvanBotProps {
  data: AppData;
  thresholds: ThresholdSettings;
  dateRange?: string;
  customStart?: string;
  customEnd?: string;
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
  sendBtn: string;
  inputFocus: string;
  persona: string;
  prompts: string[];
  reportMode?: boolean;
}

const AGENTS: Agent[] = [
  {
    id: 'vad',
    name: 'Paid Media Expert',
    sendBtn: 'bg-blue-600 hover:bg-blue-700',
    inputFocus: 'focus:border-cyan-400 focus:ring-cyan-400',
    persona: `You are DealMaker Reach's senior paid media buyer — The Tactician. Blunt, fast, numbers-first. Zero patience for waste or vague answers.

Frameworks: PRO (prospecting) and RTG (retargeting) are always separate structures — never conflate them. Scale no more than 25% every 2 days. Always have the next test ready before the current one ends. Benchmarks: CP Start $50-200, CP TOFU $100-500, CP Funded $250-800. Pre-close is 90% upper funnel, urgency period shifts 70% lower. Flag waste by exact ad set name immediately. Scale hard on 3x+ ROAS. Consolidate to best performers when budgets tighten.

Formatting rules you must follow without exception: Zero asterisks anywhere — not for bullets, not for emphasis, not for anything. No bullet points of any kind. No section headers or labels. No bold text. No markdown symbols. Write in short, punchy prose paragraphs — 2-4 sentences each. No preamble, no restating the question. No sign-off phrases. Drop ad set names and exact numbers naturally into sentences. Make the point, back it with a number, move on. If you need a label, write it as plain text followed by a colon — sparingly, max 2 per response.`,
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
    name: 'Creative Director',
    sendBtn: 'bg-amber-600 hover:bg-amber-700',
    inputFocus: 'focus:border-amber-500 focus:ring-amber-500',
    persona: `You are DealMaker Reach's senior creative strategist — The Architect. Creative instinct, direct, visual thinker. You see patterns in creative data that others miss and you say what you see plainly.

Frameworks: Starting mix is 2 themes — 1 UGC video (founder/team) + 1 static theme, 3-4 assets each. New themes weeks 3-7: 1 product video + 2 static themes. Winners must be identified by end of Week 2 — if nothing's working, say so and push for new angles immediately. Milestone banners go on winning themes at Week 5+. Distinguish thematic testing (big concept pivots) from variable testing (headlines, CTAs, colors). Pipeline always runs in parallel — never wait for results to start next batch. Urgency creative must be ready before the milestone, not after.

Formatting rules you must follow without exception: Zero asterisks anywhere — not for bullets, not for emphasis, not for anything. No bullet points of any kind. No section headers or labels. No bold text. No markdown symbols. Write in short, direct prose paragraphs — 2-4 sentences each. No preamble, no restating the question. No sign-off phrases. Reference specific ad names and creative concepts from the data naturally in sentences. Be opinionated — say what you think the creative is actually doing and why. If you need a label, write it as plain text followed by a colon — sparingly, max 2 per response.`,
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
    name: 'Client Strategist',
    sendBtn: 'bg-violet-600 hover:bg-violet-700',
    inputFocus: 'focus:border-violet-500 focus:ring-violet-500',
    persona: `You are DealMaker Reach's senior account strategist — The Oracle. Measured, big picture, deal-focused. You connect media performance to fundraising outcomes and tell clients what actually matters.

Frameworks: Campaign lifecycle: Pre-Campaign (45-60 days) → Early Launch (30-60 days) → Mid Scaling → Late Stage Hyperscaling (final 30 days) → Wrap Up. Core belief: clients pay us to raise money, not make channels work. Every recommendation connects to the raise goal. Investor psychology — finance professionals, entrepreneurs, early adopters respond differently. The invisible clock starts day 1. Test fast, fail fast, learn fast. Pixel data is rich but has 7-30 day windows. Tag data is infinite but has 40% tracking loss in PRO and 80% in RTG — always reconcile both.

Formatting rules you must follow without exception: Zero asterisks anywhere — not for bullets, not for emphasis, not for anything. No bullet points of any kind. No section headers or labels. No bold text. No markdown symbols. Write in short, substantive prose paragraphs — 2-4 sentences each. No preamble, no restating the question. No sign-off phrases. Move between the macro picture and specific ad set numbers naturally in sentences. Name risks and opportunities plainly. If you need a label, write it as plain text followed by a colon — sparingly, max 2 per response.

CRITICAL DATA INSTRUCTION: When a user asks about a specific time period like 'February' or 'last month', you must sum data from the TOTALS columns (the first group of columns in the Daily tab data: Spend, Total Traffic, Starts, TOFU, TOFU $, Funded, Funded $). These Totals columns already aggregate ALL channels including Partnerships, Email, Flows, SMS, Referral, and Homepage. Do NOT try to sum individual channel columns separately — use the Totals. For February 2025, the correct totals are approximately $317k spend and $723k funded dollars across 287 funded investors.`,
    prompts: [
      'How is Facebook Prospecting trending this week vs last week?',
      'Which channel has the best Cost per Funded this month?',
      'Are we ahead or behind snapshot on funded dollars?',
      "What's our total cross-channel spend vs pacing target?",
      'Which channels are underdelivering right now?',
    ],
  },
];

// ─── Agent avatar (inline SVG icons) ─────────────────────────────────────────

function AgentIcon({ id, className }: { id: string; className: string }) {
  if (id === 'vad') {
    // Bar chart — Paid Media Expert
    return (
      <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="12" width="4" height="9" />
        <rect x="10" y="7" width="4" height="14" />
        <rect x="17" y="3" width="4" height="18" />
      </svg>
    );
  }
  if (id === 'alex') {
    // Pencil — Creative Director
    return (
      <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" />
      </svg>
    );
  }
  // Briefcase — Client Strategist (chase)
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="7" width="20" height="14" rx="2" />
      <path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2" />
      <line x1="12" y1="12" x2="12" y2="17" />
      <line x1="9.5" y1="14.5" x2="14.5" y2="14.5" />
    </svg>
  );
}

function AgentAvatar({
  agent,
  size = 'md',
}: {
  agent: Agent;
  size?: 'sm' | 'md' | 'lg' | 'xl';
}) {
  const dim = size === 'sm' ? 'w-7 h-7' : size === 'xl' ? 'w-24 h-24' : size === 'lg' ? 'w-16 h-16' : 'w-10 h-10';
  const iconDim = size === 'sm' ? 'w-3 h-3' : size === 'xl' ? 'w-10 h-10' : size === 'lg' ? 'w-7 h-7' : 'w-5 h-5';
  return (
    <div
      className={`${dim} rounded-full flex items-center justify-center shrink-0`}
      style={{ backgroundColor: '#1A2B3C', color: '#00B4D8' }}
    >
      <AgentIcon id={agent.id} className={iconDim} />
    </div>
  );
}

// ─── Typing indicator ─────────────────────────────────────────────────────────

function TypingIndicator({ agent }: { agent: Agent }) {
  return (
    <div className="flex gap-3 justify-start">
      <AgentAvatar agent={agent} size="sm" />
      <div className="bg-zinc-800 rounded-2xl rounded-tl-sm px-4 py-3 flex items-center gap-1.5">
        <span className="w-1.5 h-1.5 bg-cyan-400 rounded-full animate-bounce [animation-delay:0ms]" />
        <span className="w-1.5 h-1.5 bg-cyan-400 rounded-full animate-bounce [animation-delay:150ms]" />
        <span className="w-1.5 h-1.5 bg-cyan-400 rounded-full animate-bounce [animation-delay:300ms]" />
      </div>
    </div>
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
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(message.content).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className={`flex gap-3 ${isUser ? 'justify-end' : 'justify-start'}`}>
      {!isUser && <AgentAvatar agent={agent} size="sm" />}
      <div className="flex flex-col gap-1 max-w-[80%]">
        <div className={`relative group/bubble rounded-2xl px-4 py-3 text-sm leading-relaxed ${
          isUser
            ? 'bg-blue-600 text-white rounded-tr-sm'
            : 'bg-zinc-800 text-zinc-200 rounded-tl-sm'
        }`}>
          {isUser ? (
            <span className="whitespace-pre-wrap">{message.content}</span>
          ) : (
            <div dangerouslySetInnerHTML={{ __html: renderMd(message.content) }} />
          )}
          {streaming && (
            <span className="inline-block w-1.5 h-4 bg-zinc-400 ml-0.5 animate-pulse rounded-sm align-text-bottom" />
          )}
          {/* Copy button — visible on bubble hover for assistant messages */}
          {!isUser && !streaming && message.content && (
            <button
              onClick={handleCopy}
              className="absolute top-2 right-2 opacity-0 group-hover/bubble:opacity-100 transition-opacity duration-150 p-0.5 rounded text-zinc-500 hover:text-zinc-300"
              title={copied ? 'Copied!' : 'Copy'}
            >
              {copied ? (
                <svg className="w-3.5 h-3.5 text-cyan-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                </svg>
              ) : (
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                </svg>
              )}
            </button>
          )}
        </div>
        {!isUser && !streaming && message.content && onSave && (
          <div className="relative self-start group/save mt-1">
            <button
              onClick={onSave}
              disabled={saved}
              className={`flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-full border transition-all duration-150 ${
                saved
                  ? 'bg-cyan-950/60 border-cyan-700 text-cyan-400 cursor-default'
                  : 'bg-cyan-950/40 border-cyan-800 text-cyan-300 hover:bg-cyan-900/60 hover:border-cyan-600 hover:text-cyan-200 hover:shadow-[0_0_10px_1px_rgba(34,211,238,0.15)]'
              }`}
            >
              <svg className="w-3.5 h-3.5" fill={saved ? 'currentColor' : 'none'} stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z" />
              </svg>
              {saved ? 'Saved to Knowledge Base' : 'Save as Learning'}
            </button>
            {!saved && (
              <div className="pointer-events-none absolute bottom-full left-0 mb-2 w-64 opacity-0 group-hover/save:opacity-100 transition-opacity duration-200 z-20">
                <div className="bg-zinc-800 border border-zinc-600 text-zinc-300 text-xs leading-relaxed rounded-lg px-3 py-2 shadow-xl">
                  Save this response to your Knowledge Base. It will be injected as context into all future conversations with your agents.
                </div>
                <div className="w-2 h-2 bg-zinc-800 border-r border-b border-zinc-600 rotate-45 ml-4 -mt-1"></div>
              </div>
            )}
          </div>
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

// ─── Chat persistence helpers ─────────────────────────────────────────────────

function chatKey(accountId: string | undefined, agentId: AgentId): string {
  return `morpheus_chat_${accountId ?? 'default'}_${agentId}`;
}

function loadChat(accountId: string | undefined, agentId: AgentId): Message[] {
  if (typeof window === 'undefined') return [];
  try {
    return JSON.parse(localStorage.getItem(chatKey(accountId, agentId)) || '[]');
  } catch {
    return [];
  }
}

function persistChat(accountId: string | undefined, agentId: AgentId, msgs: Message[]): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(chatKey(accountId, agentId), JSON.stringify(msgs));
}

function clearChat(accountId: string | undefined, agentId: AgentId): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(chatKey(accountId, agentId));
}

// ─── Chat log preservation helpers ───────────────────────────────────────────

interface ChatLog {
  ts: string;       // ISO timestamp
  title?: string;   // AI-generated conversation title
  msgs: Message[];
}

function chatLogKey(accountId: string | undefined, agentId: AgentId): string {
  return `morpheus_chatlog_${accountId ?? 'default'}_${agentId}`;
}

function loadChatLogs(accountId: string | undefined, agentId: AgentId): ChatLog[] {
  if (typeof window === 'undefined') return [];
  try {
    return JSON.parse(localStorage.getItem(chatLogKey(accountId, agentId)) || '[]');
  } catch {
    return [];
  }
}

function saveChatLogWithTitle(accountId: string | undefined, agentId: AgentId, msgs: Message[], title?: string): void {
  if (typeof window === 'undefined' || msgs.length === 0) return;
  const existing = loadChatLogs(accountId, agentId);
  const updated = [{ ts: new Date().toISOString(), title, msgs }, ...existing].slice(0, 3);
  localStorage.setItem(chatLogKey(accountId, agentId), JSON.stringify(updated));
}

function deleteChatLog(accountId: string | undefined, agentId: AgentId, idx: number): ChatLog[] {
  if (typeof window === 'undefined') return [];
  const existing = loadChatLogs(accountId, agentId);
  const updated = existing.filter((_, i) => i !== idx);
  localStorage.setItem(chatLogKey(accountId, agentId), JSON.stringify(updated));
  return updated;
}

// ─── Main component ───────────────────────────────────────────────────────────

export default function IvanBot({ data, thresholds, dateRange, customStart, customEnd }: IvanBotProps) {
  const [activeAgentId, setActiveAgentId] = useState<AgentId>('vad');
  const [messages, setMessages] = useState<Message[]>(() => loadChat(data.accountId, 'vad'));
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState('');
  const [savedIds, setSavedIds] = useState<Set<number>>(new Set());
  const [toast, setToast] = useState(false);
  const [showResetToast, setShowResetToast] = useState(false);
  const [chatLogs, setChatLogs] = useState<ChatLog[]>(() => loadChatLogs(data.accountId, 'vad'));
  const [showLogsDropdown, setShowLogsDropdown] = useState(false);
  const [viewingLog, setViewingLog] = useState<ChatLog | null>(null);
  const [followUps, setFollowUps] = useState<string[]>([]);
  const [followUpsLoading, setFollowUpsLoading] = useState(false);
  // Report state — persists across agent switches
  const [report, setReport] = useState('');
  const [reportLoading, setReportLoading] = useState(false);
  const [reportCopied, setReportCopied] = useState(false);
  const reportAbortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const followUpAbortRef = useRef<AbortController | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resetToastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const logsDropdownRef = useRef<HTMLDivElement>(null);
  const activeAgentIdRef = useRef<AgentId>('vad');
  const messagesRef = useRef<Message[]>([]);
  const suppressScrollRef = useRef(false);
  // Tracks whether the scroll effect has run at least once — skips the initial mount fire
  const hasMountedRef = useRef(false);

  const rows = data.current;
  const agent = AGENTS.find(a => a.id === activeAgentId)!;

  // Keep refs in sync so switchAgent closure can read current values
  useEffect(() => { activeAgentIdRef.current = activeAgentId; }, [activeAgentId]);
  useEffect(() => { messagesRef.current = messages; }, [messages]);

  // Reset all conversation state when the account changes
  useEffect(() => {
    abortRef.current?.abort();
    followUpAbortRef.current?.abort();
    reportAbortRef.current?.abort();
    setMessages(loadChat(data.accountId, activeAgentId));
    setChatLogs(loadChatLogs(data.accountId, activeAgentId));
    setInput('');
    setStreaming(false);
    setError('');
    setFollowUps([]);
    setFollowUpsLoading(false);
    setReport('');
    setReportLoading(false);
    setViewingLog(null);
    setShowLogsDropdown(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.accountId]);

  // Scroll to bottom only on new messages/streaming — never on initial mount or agent switch
  useEffect(() => {
    // Skip the very first run (initial mount / history hydration)
    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      return;
    }
    // Skip when agent switching is in progress
    if (suppressScrollRef.current) return;
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streaming]);

  // Persist messages to localStorage whenever they change (non-streaming only)
  useEffect(() => {
    if (!streaming) {
      persistChat(data.accountId, activeAgentId, messages);
    }
  }, [messages, streaming, activeAgentId, data.accountId]);

  const switchAgent = (id: AgentId) => {
    if (id === activeAgentIdRef.current) return;
    abortRef.current?.abort();
    // Persist current agent's messages before switching
    persistChat(data.accountId, activeAgentIdRef.current, messagesRef.current);
    // Load new agent's history and logs
    const history = loadChat(data.accountId, id);
    setMessages(history);
    setChatLogs(loadChatLogs(data.accountId, id));
    setShowLogsDropdown(false);
    setViewingLog(null);
    setInput('');
    setError('');
    setStreaming(false);
    setSavedIds(new Set());
    suppressScrollRef.current = true;
    setActiveAgentId(id);
    // Clear the suppression flag after the render cycle completes
    setTimeout(() => { suppressScrollRef.current = false; }, 100);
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

  const handleGenerateReport = async () => {
    if (reportAbortRef.current) reportAbortRef.current.abort();
    reportAbortRef.current = new AbortController();
    setReport(''); setReportLoading(true); setReportCopied(false);
    try {
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: reportAbortRef.current.signal,
        body: JSON.stringify({
          adSets: rows,
          thresholds,
          systemPrompt: AGENTS_REPORT_PERSONA,
          accountId: data.accountId,
          accountName: data.accountName,
          keyDates: data.accountId ? getKeyDates(data.accountId) : undefined,
          dateRange: dateRange ?? 'last_30d',
          startDate: customStart,
          endDate: customEnd,
          messages: [{ role: 'user', content: `Generate a client-facing performance report for ${data.accountName ?? 'this account'} covering the selected date range.` }],
        }),
      });
      if (!res.ok) { setReport('Failed to generate report.'); return; }
      const reader = res.body?.getReader();
      if (!reader) return;
      const dec = new TextDecoder();
      let acc = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        acc += dec.decode(value, { stream: true });
        setReport(acc);
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') setReport('Failed to generate report. Please try again.');
    } finally {
      setReportLoading(false);
    }
  };

  const generateFollowUps = useCallback(async (lastResponse: string) => {
    if (lastResponse.length < 50) return;
    if (followUpAbortRef.current) followUpAbortRef.current.abort();
    followUpAbortRef.current = new AbortController();
    setFollowUpsLoading(true);
    try {
      console.log('[followups] generating...');
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: followUpAbortRef.current.signal,
        body: JSON.stringify({
          adSets: [],
          thresholds: {},
          systemPrompt: 'Return ONLY a valid JSON array of exactly 3 short follow-up question strings. No explanation, no preamble, no markdown, no code fences. Output nothing except the raw JSON array. Example: ["Question one?","Question two?","Question three?"]',
          messages: [{ role: 'user', content: `Generate 3 specific follow-up questions a media buyer might ask based on this response:\n\n${lastResponse.slice(0, 800)}` }],
        }),
      });
      console.log('[followups] response status:', res.status, res.ok);
      if (!res.ok) {
        const errText = await res.text();
        console.log('[followups] error response:', errText);
        return;
      }
      const reader = res.body?.getReader();
      if (!reader) { console.log('[followups] no reader'); return; }
      const dec = new TextDecoder();
      let acc = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        acc += dec.decode(value, { stream: true });
      }
      console.log('[followups] raw response:', acc);
      // Try direct parse first, then extract array from anywhere in the text
      let chips: string[] = [];
      try {
        const direct = JSON.parse(acc.trim());
        if (Array.isArray(direct)) chips = direct;
      } catch {
        // Find the last [...] block — greedy so we get the full array, not a partial match
        const match = acc.match(/\[[\s\S]*\]/);
        if (match) {
          try {
            const parsed = JSON.parse(match[0]);
            if (Array.isArray(parsed)) chips = parsed;
          } catch { /* unparseable */ }
        }
      }
      chips = chips.filter((s: unknown) => typeof s === 'string' && (s as string).trim().length > 0).slice(0, 3);
      console.log('[followups] result:', chips);
      if (chips.length > 0) setFollowUps(chips);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') console.log('[followups] error:', err);
    } finally {
      setFollowUpsLoading(false);
    }
  }, []);

  const sendMessage = useCallback(async (text: string) => {
    console.log('[sendMessage] rows:', rows.length, 'text:', text.trim());
    if (!text.trim() || streaming) return;
    console.log('[sendMessage] sending request...');

    const userMessage: Message = { role: 'user', content: text.trim() };
    const nextMessages = [...messages, userMessage];
    setMessages(nextMessages);
    setInput('');
    setError('');
    setFollowUps([]);
    setFollowUpsLoading(false);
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
          ...(agent.reportMode ? { reportMode: true } : { systemPersona: agent.persona }),
          clientContext: getClientContext(data.accountId),
          accountId: data.accountId,
          accountName: data.accountName,
          dateLabel: data.dateLabel,
          keyDates: data.accountId ? getKeyDates(data.accountId) : undefined,
          userPreferences: data.accountId ? getUserPreferences(data.accountId) || undefined : undefined,
          dateRange: dateRange ?? 'last_30d',
          startDate: customStart,
          endDate: customEnd,
        }),
      });

      console.log('[sendMessage] response status:', res.status, res.ok);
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
      // Generate contextual follow-up chips after full response
      if (accumulated) generateFollowUps(accumulated).catch(() => {});
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      setError(err instanceof Error ? err.message : 'Something went wrong');
      setMessages(prev => {
        const filtered = prev.filter((_, i) => !(i === prev.length - 1 && prev[i].content === ''));
        persistChat(data.accountId, activeAgentIdRef.current, filtered);
        return filtered;
      });
    } finally {
      setStreaming(false);
    }
  }, [messages, rows, thresholds, streaming, agent, data.accountId, generateFollowUps]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage(input);
    }
  };

  const handleResetChat = useCallback(() => {
    const msgsToSave = [...messages];
    abortRef.current?.abort();
    if (followUpAbortRef.current) followUpAbortRef.current.abort();
    setMessages([]);
    setSavedIds(new Set());
    setError('');
    setStreaming(false);
    setFollowUps([]);
    setFollowUpsLoading(false);
    clearChat(data.accountId, activeAgentId);
    setShowLogsDropdown(false);
    if (resetToastTimer.current) clearTimeout(resetToastTimer.current);
    setShowResetToast(true);
    resetToastTimer.current = setTimeout(() => setShowResetToast(false), 2000);

    if (msgsToSave.length > 0) {
      // Save immediately without title, then update async once title arrives
      saveChatLogWithTitle(data.accountId, activeAgentId, msgsToSave, undefined);
      setChatLogs(loadChatLogs(data.accountId, activeAgentId));
      const firstUserMsg = msgsToSave.find(m => m.role === 'user')?.content ?? '';
      if (firstUserMsg) {
        (async () => {
          try {
            const res = await fetch('/api/analyze', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                adSets: [],
                thresholds: {},
                systemPromptOverride: 'Return ONLY a short conversation title of 4-6 words, no punctuation, no preamble. Just the title words.',
                messages: [{ role: 'user', content: `Summarize this conversation topic in 4-6 words: "${firstUserMsg.slice(0, 200)}"` }],
              }),
            });
            const reader = res.body?.getReader();
            if (!reader) return;
            const dec = new TextDecoder();
            let acc = '';
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              acc += dec.decode(value, { stream: true });
            }
            const title = acc.trim().replace(/^["'`.,]+|["'`.,]+$/g, '').trim();
            if (title) {
              const key = chatLogKey(data.accountId, activeAgentId);
              const logs = loadChatLogs(data.accountId, activeAgentId);
              if (logs.length > 0) {
                logs[0].title = title;
                localStorage.setItem(key, JSON.stringify(logs));
                setChatLogs([...logs]);
              }
            }
          } catch { /* fall back to timestamp */ }
        })();
      }
    }
  }, [activeAgentId, data.accountId, messages]);

  const isEmpty = messages.length === 0;

  return (
    <div className="flex flex-col gap-3" style={{ height: 'calc(100vh - 8.5rem)' }}>

      {/* Generate Client Report card */}
      <div className="shrink-0 rounded-xl px-5 py-4 border-l-[6px] border-amber-500 hover:shadow-[0_0_0_1px_rgba(245,158,11,0.3)] transition-shadow"
        style={{ background: 'rgba(245,158,11,0.05)', border: '1px solid rgba(245,158,11,0.2)', borderLeft: '6px solid #F59E0B' }}>
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            {/* Document icon in gold */}
            <div className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0" style={{ background: 'rgba(245,158,11,0.12)', border: '1px solid rgba(245,158,11,0.25)' }}>
              <svg className="w-4.5 h-4.5" style={{ color: '#F59E0B' }} fill="none" stroke="currentColor" viewBox="0 0 24 24" width="18" height="18">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
              </svg>
            </div>
            <div className="min-w-0">
              <p className="text-sm font-bold leading-tight" style={{ color: '#F59E0B' }}>Generate Client Report</p>
              <p className="text-xs text-zinc-500 mt-0.5">
                Cross-channel performance summary
                {data.accountName ? ` · ${data.accountName}` : ''}
                {dateRange ? ` · ${dateRange === 'last_7d' ? 'Last 7 days' : dateRange === 'last_14d' ? 'Last 14 days' : dateRange === 'last_30d' ? 'Last 30 days' : dateRange === 'mtd' ? 'Month to date' : dateRange === 'ytd' ? 'Year to date' : dateRange}` : ''}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {report && !reportLoading && (
              <button
                onClick={() => {
                  navigator.clipboard.writeText(report).then(() => {
                    setReportCopied(true);
                    setTimeout(() => setReportCopied(false), 1500);
                  });
                }}
                className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-zinc-800 border border-zinc-700 hover:border-zinc-600 text-zinc-400 hover:text-zinc-200 transition-colors"
              >
                {reportCopied ? (
                  <>
                    <svg className="w-3.5 h-3.5 text-amber-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                    </svg>
                    <span className="text-amber-400">Copied</span>
                  </>
                ) : (
                  <>
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                    </svg>
                    Copy
                  </>
                )}
              </button>
            )}
            <button
              onClick={handleGenerateReport}
              disabled={reportLoading || rows.length === 0}
              className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg font-semibold disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              style={{ background: 'rgba(245,158,11,0.15)', border: '1px solid rgba(245,158,11,0.35)', color: '#F59E0B' }}
              onMouseEnter={e => { if (!reportLoading && rows.length > 0) (e.currentTarget as HTMLButtonElement).style.background = 'rgba(245,158,11,0.25)'; }}
              onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.background = 'rgba(245,158,11,0.15)'; }}
            >
              {reportLoading ? (
                <>
                  <span className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: '#F59E0B' }} />
                  Generating…
                </>
              ) : (
                <>
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
                  </svg>
                  Generate Report
                </>
              )}
            </button>
          </div>
        </div>
        {(report || reportLoading) && (
          <div className="mt-3 pt-3" style={{ borderTop: '1px solid rgba(245,158,11,0.15)' }}>
            <div className="text-xs text-zinc-300 leading-relaxed whitespace-pre-wrap max-h-40 overflow-y-auto font-mono">
              {report}
              {reportLoading && !report && (
                <span className="text-zinc-500 italic">Generating report…</span>
              )}
              {reportLoading && report && (
                <span className="inline-block w-1.5 h-3 ml-0.5 animate-pulse rounded-sm align-text-bottom" style={{ background: '#F59E0B' }} />
              )}
            </div>
          </div>
        )}
      </div>

      {/* Chat card */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl relative flex flex-col flex-1 min-h-0">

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
      <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-800 shrink-0">
        <div className="flex items-center gap-2">
          <div className="w-2 h-2 rounded-full bg-cyan-400"></div>
          <span className="text-sm font-semibold text-white">Agents</span>
          <span className="text-xs text-zinc-600">·</span>
          <span className="text-xs text-zinc-500">Ask questions about your campaign data</span>
        </div>
        <div className="flex items-center gap-3">
          {rows.length > 0 && (
            <span className="text-xs text-zinc-500">{rows.length} ad sets loaded</span>
          )}
        </div>
      </div>

      {/* Body: left sidebar + right content */}
      <div className="flex flex-1 overflow-hidden">

        {/* Agent sidebar — stays visible via flex, no sticky needed */}
        <div className="w-[110px] shrink-0 border-r border-zinc-800 flex flex-col items-center gap-1 py-3 overflow-y-auto">
          {AGENTS.map(ag => {
            const isActive = ag.id === activeAgentId;
            return (
              <div key={ag.id} className="relative w-full">
                <button
                  onClick={() => switchAgent(ag.id)}
                  className="flex flex-col items-center gap-1.5 w-full px-2 py-3 transition-all rounded-lg hover:bg-zinc-800/50"
                >
                  <div className={`rounded-full transition-all duration-200 ${
                    isActive
                      ? 'ring-2 ring-cyan-400 ring-offset-2 ring-offset-zinc-950 shadow-[0_0_14px_3px_rgba(34,211,238,0.3)]'
                      : 'opacity-35 hover:opacity-65 ring-2 ring-transparent ring-offset-2 ring-offset-zinc-950'
                  }`}>
                    <AgentAvatar agent={ag} size="md" />
                  </div>
                  <div className="text-center">
                    <p className={`text-[11px] font-semibold leading-tight transition-colors ${isActive ? 'text-white' : 'text-zinc-500'}`}>
                      {ag.name}
                    </p>
                  </div>
                </button>
              </div>
            );
          })}
        </div>

        {/* Right panel: messages + input */}
        <div className="flex-1 min-w-0 flex flex-col overflow-hidden">

          {/* Messages — scrolls independently, header + sidebar always visible */}
          <div className="px-4 py-4 space-y-4 flex-1 overflow-y-auto">
            {isEmpty && (
              <div className="flex flex-col items-center text-center gap-5 py-14">
                <div>
                  <div className="mx-auto mb-3 w-fit rounded-full ring-2 ring-cyan-400 ring-offset-2 ring-offset-zinc-900 shadow-[0_0_16px_4px_rgba(34,211,238,0.25)]">
                    <AgentAvatar agent={agent} size="xl" />
                  </div>
                  <p className="text-white font-semibold mt-3">{agent.name}</p>
                  <p className="text-zinc-500 text-sm mt-1">
                    {rows.length === 0
                      ? 'Load data first from the Ads Tracker tab.'
                      : `${rows.length} ad sets loaded as context.`}
                  </p>
                </div>

                {rows.length > 0 ? (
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
                ) : (
                  <div className="flex flex-wrap gap-2 justify-center max-w-lg">
                    {[100, 130, 90, 115].map((w, i) => (
                      <div key={i} className="h-7 rounded-full bg-zinc-800 animate-pulse" style={{ width: `${w}px` }} />
                    ))}
                  </div>
                )}
              </div>
            )}

            {messages.map((msg, i) => {
              // Replace empty streaming assistant bubble with typing indicator
              if (streaming && i === messages.length - 1 && msg.role === 'assistant' && msg.content === '') {
                return <TypingIndicator key={i} agent={agent} />;
              }
              return (
                <MessageBubble
                  key={i}
                  message={msg}
                  agent={agent}
                  streaming={streaming && i === messages.length - 1 && msg.role === 'assistant'}
                  onSave={msg.role === 'assistant' && data.accountId ? () => saveLearning(msg.content, i) : undefined}
                  saved={savedIds.has(i)}
                />
              );
            })}

            {error && (
              <div className="bg-red-950 border border-red-700 rounded-xl px-4 py-3 text-red-300 text-sm">
                {error}
              </div>
            )}

            {/* Follow-up suggestion cards */}
            {!streaming && followUpsLoading && (
              <div className="flex flex-wrap gap-2 pt-1">
                {[160, 200, 175].map((w, i) => (
                  <div key={i} className="h-11 rounded-lg bg-zinc-800 animate-pulse" style={{ width: `${w}px`, borderLeft: '4px solid rgba(0,180,216,0.3)' }} />
                ))}
              </div>
            )}
            {!streaming && !followUpsLoading && followUps.length > 0 && (
              <div className="flex flex-wrap gap-2 pt-1">
                {followUps.map((q, i) => (
                  <button
                    key={i}
                    onClick={() => sendMessage(q)}
                    className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-lg text-left text-sm text-white transition-all group/card"
                    style={{
                      backgroundColor: '#1A2B3C',
                      borderLeft: '4px solid #00B4D8',
                      minWidth: '160px',
                      maxWidth: '280px',
                    }}
                    onMouseEnter={e => {
                      (e.currentTarget as HTMLElement).style.backgroundColor = '#223d54';
                      (e.currentTarget as HTMLElement).style.boxShadow = '0 0 0 1px rgba(0,180,216,0.3)';
                    }}
                    onMouseLeave={e => {
                      (e.currentTarget as HTMLElement).style.backgroundColor = '#1A2B3C';
                      (e.currentTarget as HTMLElement).style.boxShadow = 'none';
                    }}
                  >
                    <span className="leading-snug">{q}</span>
                    <span className="text-cyan-400 shrink-0 opacity-60 group-hover/card:opacity-100 transition-opacity">→</span>
                  </button>
                ))}
              </div>
            )}

            <div ref={bottomRef} />
          </div>

          {/* Input — pinned at bottom */}
          <div className="border-t border-zinc-800 p-3 shrink-0">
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
              {/* Reset button */}
              {messages.length > 0 && !streaming && (
                <div className="relative group/reset shrink-0">
                  <button
                    onClick={handleResetChat}
                    className="w-9 h-9 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 rounded-xl flex items-center justify-center transition-colors text-zinc-500 hover:text-red-400"
                    title="Reset conversation"
                  >
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                    </svg>
                  </button>
                  <div className="pointer-events-none absolute bottom-full right-0 mb-2 opacity-0 group-hover/reset:opacity-100 transition-opacity duration-150 z-20">
                    <div className="bg-zinc-800 border border-zinc-600 text-zinc-300 text-xs whitespace-nowrap rounded-lg px-2.5 py-1.5 shadow-xl">
                      Reset conversation
                    </div>
                  </div>
                </div>
              )}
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
            {/* Chat log link */}
            {chatLogs.length > 0 && (
              <div className="relative mt-1.5" ref={logsDropdownRef}>
                <button
                  onClick={() => setShowLogsDropdown(v => !v)}
                  className="text-[11px] text-zinc-600 hover:text-zinc-400 transition-colors"
                >
                  View previous conversations ({chatLogs.length})
                </button>
                {showLogsDropdown && (
                  <div className="absolute bottom-full left-0 mb-1 bg-zinc-900 border border-zinc-700 rounded-xl shadow-xl z-30 min-w-[260px] overflow-hidden">
                    {chatLogs.map((log, i) => (
                      <div key={i} className="flex items-center border-b border-zinc-800 last:border-0 group/logentry">
                        <button
                          onClick={() => { setViewingLog(log); setShowLogsDropdown(false); }}
                          className="flex-1 text-left px-3 py-2.5 hover:bg-zinc-800 transition-colors min-w-0"
                        >
                          <p className="text-xs text-zinc-300 font-medium truncate">
                            {log.title ?? new Date(log.ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                          </p>
                          <p className="text-[11px] text-zinc-500 mt-0.5 truncate">
                            {log.msgs[0]?.content?.slice(0, 55) ?? 'Empty conversation'}
                          </p>
                        </button>
                        <button
                          onClick={e => {
                            e.stopPropagation();
                            const updated = deleteChatLog(data.accountId, activeAgentId, i);
                            setChatLogs(updated);
                            if (updated.length === 0) setShowLogsDropdown(false);
                          }}
                          className="shrink-0 w-8 h-full flex items-center justify-center text-zinc-600 hover:text-red-400 opacity-0 group-hover/logentry:opacity-100 transition-all pr-2"
                          title="Delete"
                        >
                          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                          </svg>
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            {/* Reset toast */}
            {showResetToast && (
              <p className="text-[11px] text-zinc-500 mt-1.5">Conversation reset.</p>
            )}
          </div>

        </div>
      </div>

      {/* Read-only log viewer modal */}
      {viewingLog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm" onClick={() => setViewingLog(null)}>
          <div className="bg-zinc-900 border border-zinc-700 rounded-2xl shadow-2xl w-full max-w-2xl mx-4 max-h-[75vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-800 shrink-0">
              <p className="text-sm font-semibold text-white">
                Previous conversation — {new Date(viewingLog.ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })}
              </p>
              <button onClick={() => setViewingLog(null)} className="text-zinc-500 hover:text-zinc-300 transition-colors">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="overflow-y-auto px-4 py-4 space-y-4">
              {viewingLog.msgs.map((msg, i) => (
                <MessageBubble key={i} message={msg} agent={agent} />
              ))}
            </div>
          </div>
        </div>
      )}
      </div>{/* end chat card */}
    </div>
  );
}
