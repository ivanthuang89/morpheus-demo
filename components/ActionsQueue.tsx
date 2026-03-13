'use client';

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { AppData, AdSetRow, ThresholdSettings } from '@/lib/types';
import { getClientContext, getKeyDates, getUserPreferences } from '@/lib/clientDocs';
import { formatCurrency, formatROAS } from '@/lib/utils';

// ── Markdown renderer ─────────────────────────────────────────────────────────

function renderMd(text: string): string {
  return text
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
    .split('\n\n')
    .map(p => `<p class="mb-1 last:mb-0">${p.replace(/\n/g, '<br>')}</p>`)
    .join('');
}

// ── Signal categories ─────────────────────────────────────────────────────────

type SignalCategory = 'BudgetWaste' | 'Underperforming' | 'CreativeFatigue' | 'ScaleOpportunity' | 'AudienceExhaustion';

const SIGNAL_LABELS: Record<SignalCategory, string> = {
  BudgetWaste:        'Budget Waste',
  Underperforming:    'Underperforming',
  CreativeFatigue:    'Creative Fatigue',
  ScaleOpportunity:   'Scale Opportunity',
  AudienceExhaustion: 'Audience Exhaustion',
};

const SIGNAL_TOOLTIPS: Record<SignalCategory, string> = {
  BudgetWaste:        'Ad sets spending significantly with zero or near-zero return — immediate candidates to pause',
  Underperforming:    'Converting but below our ROAS benchmarks — needs creative or audience adjustment',
  CreativeFatigue:    'High impressions but declining CTR — audience has seen this too many times',
  ScaleOpportunity:   'Above benchmark ROAS with headroom to increase spend profitably',
  AudienceExhaustion: 'High frequency and diminishing returns — time to expand or refresh targeting',
};

const SIGNAL_STYLES: Record<SignalCategory, string> = {
  BudgetWaste:        'bg-red-950/50 text-red-300 border-red-800',
  Underperforming:    'bg-orange-950/50 text-orange-300 border-orange-800',
  CreativeFatigue:    'bg-amber-950/50 text-amber-300 border-amber-800',
  ScaleOpportunity:   'bg-green-950/50 text-green-300 border-green-800',
  AudienceExhaustion: 'bg-violet-950/50 text-violet-300 border-violet-800',
};

const SIGNAL_FILTER_STYLES: Record<SignalCategory, { active: string; inactive: string }> = {
  BudgetWaste:        { active: 'bg-red-900/60 border-red-600 text-red-300',        inactive: 'border-zinc-700 text-zinc-500 hover:text-zinc-300 hover:border-zinc-500' },
  Underperforming:    { active: 'bg-orange-900/60 border-orange-600 text-orange-300', inactive: 'border-zinc-700 text-zinc-500 hover:text-zinc-300 hover:border-zinc-500' },
  CreativeFatigue:    { active: 'bg-amber-900/60 border-amber-600 text-amber-300',   inactive: 'border-zinc-700 text-zinc-500 hover:text-zinc-300 hover:border-zinc-500' },
  ScaleOpportunity:   { active: 'bg-green-900/60 border-green-600 text-green-300',   inactive: 'border-zinc-700 text-zinc-500 hover:text-zinc-300 hover:border-zinc-500' },
  AudienceExhaustion: { active: 'bg-violet-900/60 border-violet-600 text-violet-300', inactive: 'border-zinc-700 text-zinc-500 hover:text-zinc-300 hover:border-zinc-500' },
};

// ── Anomaly detection → signal actions ───────────────────────────────────────

function detectAnomalyActions(rows: AdSetRow[]): ActionItem[] {
  const items: ActionItem[] = [];

  for (const row of rows) {
    // Budget Waste — high spend, 0 purchases (critical)
    if (row.spend > 500 && row.purchases === 0) {
      items.push({
        id: `anomaly-${row.adSetName}-budgetwaste-high`,
        priority: 'URGENT',
        category: 'BudgetWaste',
        title: `${row.adSetName} — ${formatCurrency(row.spend)} spent with 0 purchases`,
        reasoning: 'No conversion signal at all at this spend level. Review landing page, audience match, or pause immediately.',
        source: 'anomaly',
      });
      continue; // skip lower threshold check
    }

    // Budget Waste — moderate spend, 0 purchases
    if (row.spend > 100 && row.purchases === 0) {
      items.push({
        id: `anomaly-${row.adSetName}-budgetwaste-low`,
        priority: 'HIGH',
        category: 'BudgetWaste',
        title: `${row.adSetName} — ${formatCurrency(row.spend)} spent, 0 purchases`,
        reasoning: 'No conversions recorded. Monitor closely and pause if spend continues without results.',
        source: 'anomaly',
      });
    }

    // Underperforming — spending but ROAS < 100%
    if (row.spend > 200 && row.roas > 0 && row.roas < 1) {
      items.push({
        id: `anomaly-${row.adSetName}-underperforming`,
        priority: 'HIGH',
        category: 'Underperforming',
        title: `${row.adSetName} — ${formatROAS(row.roas)} ROAS, returning less than it costs`,
        reasoning: `${formatCurrency(row.spend)} spent, ${formatCurrency(row.revenue)} returned. Actively losing money — adjust creative, audience, or pause.`,
        source: 'anomaly',
      });
    }

    // Creative Fatigue — low CTR with meaningful delivery
    if (row.ctr < 0.005 && row.spend > 300 && row.impressions > 1000) {
      items.push({
        id: `anomaly-${row.adSetName}-creativefatigue`,
        priority: 'MEDIUM',
        category: 'CreativeFatigue',
        title: `${row.adSetName} — ${(row.ctr * 100).toFixed(2)}% CTR, creative not connecting`,
        reasoning: 'Ad is being served but not clicked. Audience may have seen it too many times — needs a creative refresh or audience realignment.',
        source: 'anomaly',
      });
    }

    // Scale Opportunity — strong ROAS with spend > $300
    if (row.roas >= 1.5 && row.spend > 300 && row.purchases >= 2) {
      items.push({
        id: `anomaly-${row.adSetName}-scaleopportunity`,
        priority: 'HIGH',
        category: 'ScaleOpportunity',
        title: `${row.adSetName} — ${formatROAS(row.roas)} ROAS, ready to scale`,
        reasoning: `${row.purchases} purchases at ${formatCurrency(row.spend)} spend with strong return. Consider increasing budget 20-25% and monitoring closely.`,
        source: 'anomaly',
      });
    }
  }

  return items;
}

// ── Types ─────────────────────────────────────────────────────────────────────

type ActionPriority = 'URGENT' | 'HIGH' | 'MEDIUM';
type ActionStatus = 'open' | 'snoozed' | 'done' | 'ignored';

interface ActionStatusEntry {
  status: ActionStatus;
  snoozeUntil?: number; // ms timestamp
}

interface AIAction {
  priority: ActionPriority;
  category: SignalCategory;
  title: string;
  reasoning: string;
}

interface ActionItem extends AIAction {
  id: string;
  source: 'ai' | 'anomaly';
}

interface StoredActions {
  actions: AIAction[];
  generatedAt: string;
  dataSignature: string;
}

// ── localStorage helpers ──────────────────────────────────────────────────────

function actionId(a: AIAction): string {
  return `ai-${a.priority}-${a.category}-${a.title.slice(0, 40)}`;
}

function dataSignature(data: AppData): string {
  return `${data.current.length}-${data.dateLabel ?? ''}-${data.accountId ?? ''}`;
}

function loadStoredActions(accountId: string): StoredActions | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(`actions:${accountId}`);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function saveStoredActions(accountId: string, stored: StoredActions): void {
  localStorage.setItem(`actions:${accountId}`, JSON.stringify(stored));
}

function loadStatusMap(accountId: string): Record<string, ActionStatusEntry> {
  if (typeof window === 'undefined') return {};
  try {
    return JSON.parse(localStorage.getItem(`actions_status2:${accountId}`) ?? '{}');
  } catch { return {}; }
}

function saveStatusMap(accountId: string, map: Record<string, ActionStatusEntry>): void {
  localStorage.setItem(`actions_status2:${accountId}`, JSON.stringify(map));
}

// ── Style maps ────────────────────────────────────────────────────────────────

const PRIORITY_STYLES: Record<ActionPriority, string> = {
  URGENT: 'bg-red-950/60 border-red-700 text-red-300',
  HIGH:   'bg-amber-950/60 border-amber-700 text-amber-300',
  MEDIUM: 'bg-cyan-950/60 border-cyan-700 text-cyan-300',
};

const PRIORITY_DOT: Record<ActionPriority, string> = {
  URGENT: 'bg-red-400',
  HIGH:   'bg-amber-400',
  MEDIUM: 'bg-cyan-400',
};

const PRIORITY_ORDER: Record<ActionPriority, number> = { URGENT: 0, HIGH: 1, MEDIUM: 2 };

const SNOOZE_OPTIONS = [
  { label: '24 hours', ms: 24 * 60 * 60 * 1000 },
  { label: '3 days',   ms: 3  * 24 * 60 * 60 * 1000 },
  { label: '7 days',   ms: 7  * 24 * 60 * 60 * 1000 },
  { label: '14 days',  ms: 14 * 24 * 60 * 60 * 1000 },
];

// ── Component ─────────────────────────────────────────────────────────────────

interface ActionsQueueProps {
  data: AppData;
  thresholds: ThresholdSettings;
}

export default function ActionsQueue({ data, thresholds }: ActionsQueueProps) {
  const accountId = data.accountId ?? '';
  const sig = dataSignature(data);

  const [aiActions, setAiActions] = useState<AIAction[]>([]);
  const [generatedAt, setGeneratedAt] = useState<string | null>(null);
  const [storedSig, setStoredSig] = useState<string>('');
  const [statusMap, setStatusMap] = useState<Record<string, ActionStatusEntry>>({});
  const [returnedFromSnooze, setReturnedFromSnooze] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [activeFilters, setActiveFilters] = useState<Set<SignalCategory>>(new Set());
  const [snoozePickerId, setSnoozePickerId] = useState<string | null>(null);
  const [resolvedExpanded, setResolvedExpanded] = useState(false);
  const [snoozedExpanded, setSnoozedExpanded] = useState(true);
  const hasAutoGeneratedRef = useRef(false);
  const snoozeRef = useRef<HTMLDivElement>(null);

  // Close snooze picker on outside click
  useEffect(() => {
    if (!snoozePickerId) return;
    const handler = (e: MouseEvent) => {
      if (snoozeRef.current && !snoozeRef.current.contains(e.target as Node)) {
        setSnoozePickerId(null);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [snoozePickerId]);

  // Hydrate from localStorage; resolve expired snoozes
  useEffect(() => {
    if (!accountId) return;
    const stored = loadStoredActions(accountId);
    if (stored) {
      setAiActions(stored.actions);
      setGeneratedAt(stored.generatedAt);
      setStoredSig(stored.dataSignature);
    } else {
      setAiActions([]); setGeneratedAt(null); setStoredSig('');
    }

    const rawStatus = loadStatusMap(accountId);
    const now = Date.now();
    const expired = new Set<string>();
    const resolved = { ...rawStatus };
    for (const [id, entry] of Object.entries(rawStatus)) {
      if (entry.status === 'snoozed' && entry.snoozeUntil && entry.snoozeUntil <= now) {
        resolved[id] = { status: 'open' };
        expired.add(id);
      }
    }
    if (expired.size > 0) saveStatusMap(accountId, resolved);
    setStatusMap(resolved);
    setReturnedFromSnooze(expired);
    hasAutoGeneratedRef.current = false;
  }, [accountId]);

  // All actions merged (anomaly + AI)
  const anomalyActions = useMemo(() => detectAnomalyActions(data.current), [data.current]);

  const allActions = useMemo(() => {
    const aiItems: ActionItem[] = aiActions.map(a => ({ ...a, id: actionId(a), source: 'ai' as const }));
    const seen = new Set<string>();
    return [...anomalyActions, ...aiItems]
      .filter(a => { if (seen.has(a.id)) return false; seen.add(a.id); return true; })
      .sort((a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority]);
  }, [anomalyActions, aiActions]);

  // Partition by effective status
  const now = Date.now();
  const getStatus = (id: string): ActionStatus => {
    const entry = statusMap[id];
    if (!entry) return 'open';
    if (entry.status === 'snoozed' && entry.snoozeUntil && entry.snoozeUntil <= now) return 'open';
    return entry.status;
  };

  const activeActions = useMemo(() =>
    allActions.filter(a => getStatus(a.id) === 'open'),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allActions, statusMap]
  );
  const snoozedActions = useMemo(() =>
    allActions.filter(a => getStatus(a.id) === 'snoozed'),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allActions, statusMap]
  );
  const resolvedActions = useMemo(() =>
    allActions.filter(a => { const s = getStatus(a.id); return s === 'done' || s === 'ignored'; }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allActions, statusMap]
  );

  // Filtered active actions
  const filteredActive = useMemo(() => {
    if (activeFilters.size === 0) return activeActions;
    return activeActions.filter(a => activeFilters.has(a.category));
  }, [activeActions, activeFilters]);

  // Summary counts
  const openCount = activeActions.length;
  const snoozedCount = snoozedActions.length;
  const resolvedCount = resolvedActions.length;

  // ── Actions ────────────────────────────────────────────────────────────────

  const generate = useCallback(async () => {
    if (data.current.length === 0) return;
    setLoading(true); setError('');
    try {
      const res = await fetch('/api/actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          adSets: data.current, thresholds,
          keyDates: accountId ? getKeyDates(accountId) : undefined,
          clientContext: getClientContext(accountId),
          userPreferences: accountId ? getUserPreferences(accountId) || undefined : undefined,
          accountName: data.accountName, dateLabel: data.dateLabel,
        }),
      });
      if (!res.ok) { const j = await res.json(); throw new Error(j.error ?? 'Request failed'); }
      const { actions: fresh } = await res.json();
      const ts = new Date().toISOString();
      setAiActions(fresh); setGeneratedAt(ts); setStoredSig(sig);
      if (accountId) saveStoredActions(accountId, { actions: fresh, generatedAt: ts, dataSignature: sig });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to generate actions');
    } finally { setLoading(false); }
  }, [data, thresholds, accountId, sig]);

  useEffect(() => {
    if (hasAutoGeneratedRef.current || data.current.length === 0 || loading) return;
    hasAutoGeneratedRef.current = true;
    if (!loadStoredActions(accountId)) generate();
  }, [data.current.length, accountId, generate, loading]);

  const setStatus = useCallback((id: string, status: 'open' | 'done' | 'ignored') => {
    setStatusMap(prev => {
      const updated = { ...prev, [id]: { status } };
      saveStatusMap(accountId, updated);
      return updated;
    });
    if (status === 'open') setReturnedFromSnooze(prev => { const n = new Set(prev); n.delete(id); return n; });
  }, [accountId]);

  const snooze = useCallback((id: string, ms: number) => {
    setSnoozePickerId(null);
    setStatusMap(prev => {
      const entry: ActionStatusEntry = { status: 'snoozed', snoozeUntil: Date.now() + ms };
      const updated: Record<string, ActionStatusEntry> = { ...prev, [id]: entry };
      saveStatusMap(accountId, updated);
      return updated;
    });
    setReturnedFromSnooze(prev => { const n = new Set(prev); n.delete(id); return n; });
  }, [accountId]);

  const toggleFilter = (f: SignalCategory) =>
    setActiveFilters(prev => { const n = new Set(prev); n.has(f) ? n.delete(f) : n.add(f); return n; });

  const isStale = storedSig && storedSig !== sig;

  // ── Helpers ────────────────────────────────────────────────────────────────

  function snoozeLabel(entry: ActionStatusEntry | undefined): string {
    if (!entry?.snoozeUntil) return '';
    const ms = entry.snoozeUntil - Date.now();
    const days = Math.ceil(ms / 86400000);
    if (days <= 0) return 'today';
    if (days === 1) return 'tomorrow';
    return `${days}d`;
  }

  // ── Action card ────────────────────────────────────────────────────────────

  function ActionCard({ action, section }: { action: ActionItem; section: 'active' | 'snoozed' | 'resolved' }) {
    const status = getStatus(action.id);
    const isResolved = section === 'resolved';
    const isSnoozed = section === 'snoozed';
    const hasReturned = returnedFromSnooze.has(action.id);
    const isSnoozeOpen = snoozePickerId === action.id;

    return (
      <div className={`bg-zinc-900 border rounded-xl p-4 transition-all ${isResolved ? 'border-zinc-800 opacity-50' : 'border-zinc-700'}`}>
        {/* Top row: badges + actions */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap">
            <span className={`inline-flex items-center gap-1.5 text-xs font-semibold border rounded-full px-2.5 py-0.5 ${PRIORITY_STYLES[action.priority]}`}>
              <span className={`w-1.5 h-1.5 rounded-full ${PRIORITY_DOT[action.priority]}`} />
              {action.priority}
            </span>
            <span className={`inline-flex items-center text-xs border rounded-full px-2.5 py-0.5 ${SIGNAL_STYLES[action.category]}`}>
              {SIGNAL_LABELS[action.category]}
            </span>
            {action.source === 'anomaly' && (
              <span className="text-xs text-zinc-600 italic">auto-detected</span>
            )}
            {hasReturned && (
              <span className="text-xs bg-amber-950/60 border border-amber-700 text-amber-300 rounded-full px-2 py-0.5">
                ⏰ Returned from snooze
              </span>
            )}
          </div>

          {/* Action buttons */}
          {!isResolved && (
            <div className="flex items-center gap-1.5 shrink-0" ref={isSnoozeOpen ? snoozeRef : undefined}>
              {/* Snooze */}
              {!isSnoozed && (
                <div className="relative">
                  <button
                    onClick={() => setSnoozePickerId(isSnoozeOpen ? null : action.id)}
                    className="text-xs text-zinc-500 hover:text-zinc-300 border border-zinc-700 hover:border-zinc-500 rounded-full px-2.5 py-0.5 transition-colors flex items-center gap-1"
                  >
                    ⏱ Snooze
                    <svg className="w-2.5 h-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                    </svg>
                  </button>
                  {isSnoozeOpen && (
                    <div className="absolute right-0 top-full mt-1 z-30 bg-zinc-800 border border-zinc-700 rounded-lg overflow-hidden shadow-xl min-w-[130px]">
                      {SNOOZE_OPTIONS.map(opt => (
                        <button
                          key={opt.label}
                          onClick={() => snooze(action.id, opt.ms)}
                          className="w-full text-left px-3 py-2 text-xs text-zinc-300 hover:bg-zinc-700 hover:text-white transition-colors"
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {isSnoozed && (
                <span className="text-xs text-zinc-500 border border-zinc-700 rounded-full px-2.5 py-0.5">
                  until {snoozeLabel(statusMap[action.id])}
                </span>
              )}
              {/* Unsnooze */}
              {isSnoozed && (
                <button
                  onClick={() => setStatus(action.id, 'open')}
                  className="text-xs text-zinc-500 hover:text-zinc-300 border border-zinc-700 hover:border-zinc-500 rounded-full px-2.5 py-0.5 transition-colors"
                >
                  Unsnooze
                </button>
              )}
              {/* Done */}
              <button
                onClick={() => setStatus(action.id, 'done')}
                className="text-xs text-green-600 hover:text-green-400 border border-zinc-700 hover:border-green-700 rounded-full px-2.5 py-0.5 transition-colors"
              >
                ✓ Done
              </button>
              {/* Ignore */}
              {!isSnoozed && (
                <button
                  onClick={() => setStatus(action.id, 'ignored')}
                  className="text-xs text-zinc-600 hover:text-zinc-400 border border-zinc-700 hover:border-zinc-600 rounded-full px-2.5 py-0.5 transition-colors"
                >
                  Ignore
                </button>
              )}
            </div>
          )}

          {/* Resolved: reopen */}
          {isResolved && (
            <div className="flex items-center gap-2 shrink-0">
              <span className="text-xs text-zinc-600 italic">{status === 'done' ? 'Done' : 'Ignored'}</span>
              <button
                onClick={() => setStatus(action.id, 'open')}
                className="text-xs text-zinc-600 hover:text-zinc-400 transition-colors"
              >
                Reopen
              </button>
            </div>
          )}
        </div>

        <div className={`text-sm font-medium mt-2.5 leading-snug ${isResolved ? 'line-through text-zinc-500' : 'text-white'}`}
          dangerouslySetInnerHTML={{ __html: renderMd(action.title) }}
        />
        <div className={`text-xs mt-1.5 leading-relaxed ${isResolved ? 'text-zinc-600' : 'text-zinc-400'}`}
          dangerouslySetInnerHTML={{ __html: renderMd(action.reasoning) }}
        />
      </div>
    );
  }

  // ── Empty state ─────────────────────────────────────────────────────────────
  if (data.current.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-24 text-center">
        <div className="w-14 h-14 rounded-2xl bg-zinc-800 border border-zinc-700 flex items-center justify-center mb-4">
          <svg className="w-6 h-6 text-zinc-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
          </svg>
        </div>
        <p className="text-zinc-400 font-medium">No data loaded</p>
        <p className="text-zinc-600 text-sm mt-1">Load ad set data in the Ads Tracker tab first.</p>
      </div>
    );
  }

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <div className="space-y-4">

      {/* Header */}
      <div className="flex items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-white">Recommended Actions</h2>
          <div className="flex items-center gap-3 mt-0.5">
            {generatedAt ? (
              <span className="text-xs text-zinc-500">
                AI actions from {new Date(generatedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
              </span>
            ) : (
              <span className="text-xs text-zinc-600">AI actions not yet generated</span>
            )}
            {isStale && (
              <span className="text-xs text-amber-400 bg-amber-950/50 border border-amber-800 rounded-full px-2 py-0.5">
                Stale — data has changed
              </span>
            )}
          </div>
        </div>
        <button
          onClick={generate}
          disabled={loading}
          className="flex items-center gap-2 bg-cyan-700/30 hover:bg-cyan-700/50 border border-cyan-700 text-cyan-300 text-sm font-medium px-4 py-2 rounded-lg transition-colors disabled:opacity-50"
        >
          {loading ? (
            <>
              <svg className="animate-spin w-3.5 h-3.5" viewBox="0 0 24 24" fill="none">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
              Analyzing…
            </>
          ) : (
            <>
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
              {aiActions.length > 0 ? 'Regenerate AI' : 'Generate AI Actions'}
            </>
          )}
        </button>
      </div>

      {/* Signal filters */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl px-4 py-3">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs font-semibold text-zinc-400 shrink-0 mr-1">Filter:</span>
          {(Object.keys(SIGNAL_LABELS) as SignalCategory[]).map(cat => {
            const active = activeFilters.has(cat);
            return (
              <div key={cat} className="relative group">
                <button
                  onClick={() => toggleFilter(cat)}
                  className={`text-xs border rounded-full px-3 py-1 transition-colors ${active ? SIGNAL_FILTER_STYLES[cat].active : SIGNAL_FILTER_STYLES[cat].inactive}`}
                >
                  {SIGNAL_LABELS[cat]}
                  <span className="ml-1 opacity-60">ⓘ</span>
                </button>
                {/* Tooltip */}
                <div className="pointer-events-none absolute bottom-full left-0 mb-2 z-40 opacity-0 group-hover:opacity-100 transition-opacity duration-150">
                  <div className="bg-zinc-800 border border-zinc-600 text-zinc-300 text-xs leading-relaxed rounded-lg px-3 py-2 shadow-xl w-56">
                    {SIGNAL_TOOLTIPS[cat]}
                  </div>
                  <div className="w-2 h-2 bg-zinc-800 border-r border-b border-zinc-600 rotate-45 ml-4 -mt-1"></div>
                </div>
              </div>
            );
          })}
          {activeFilters.size > 0 && (
            <button
              onClick={() => setActiveFilters(new Set())}
              className="text-xs text-cyan-400 hover:text-cyan-300 transition-colors ml-1"
            >
              Clear filters
            </button>
          )}
        </div>
      </div>

      {/* Summary line */}
      {allActions.length > 0 && !loading && (
        <div className="text-xs text-zinc-500 flex items-center gap-3">
          <span className="text-zinc-300 font-medium">{allActions.length} total</span>
          <span className="text-zinc-600">·</span>
          <span className="text-white">{openCount} open</span>
          <span className="text-zinc-600">·</span>
          <span className="text-amber-400">{snoozedCount} snoozed</span>
          <span className="text-zinc-600">·</span>
          <span className="text-zinc-500">{resolvedCount} resolved</span>
        </div>
      )}

      {/* Error */}
      {error && (
        <div className="bg-red-950/50 border border-red-800 rounded-lg px-4 py-3 text-red-300 text-sm">
          {error}
        </div>
      )}

      {/* Loading skeleton */}
      {loading && (
        <div className="space-y-3">
          {[1, 2, 3, 4, 5].map(i => (
            <div key={i} className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 animate-pulse">
              <div className="flex items-center gap-3 mb-3">
                <div className="h-5 w-16 bg-zinc-800 rounded-full" />
                <div className="h-5 w-24 bg-zinc-800 rounded-full" />
              </div>
              <div className="h-4 bg-zinc-800/80 rounded w-3/4 mb-2.5" />
              <div className="h-3 bg-zinc-800/80 rounded w-full mb-1.5" />
              <div className="h-3 bg-zinc-800/80 rounded w-5/6" />
            </div>
          ))}
        </div>
      )}

      {/* Active actions */}
      {!loading && (
        <div className="space-y-3">
          {filteredActive.map(action => (
            <ActionCard key={action.id} action={action} section="active" />
          ))}
          {activeFilters.size > 0 && filteredActive.length === 0 && activeActions.length > 0 && (
            <p className="text-zinc-500 text-sm text-center py-6">
              No open actions match the selected filters.
            </p>
          )}
          {allActions.length === 0 && !loading && !error && (
            <p className="text-center py-16 text-zinc-500 text-sm">
              No actions flagged. Generate AI actions or check back with more data.
            </p>
          )}
        </div>
      )}

      {/* Snoozed section */}
      {!loading && snoozedActions.length > 0 && (
        <div>
          <button
            onClick={() => setSnoozedExpanded(e => !e)}
            className="flex items-center gap-2 text-xs font-semibold text-zinc-500 hover:text-zinc-300 transition-colors mb-3"
          >
            <svg className={`w-3.5 h-3.5 transition-transform ${snoozedExpanded ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
            Snoozed ({snoozedCount})
          </button>
          {snoozedExpanded && (
            <div className="space-y-3">
              {snoozedActions.map(action => (
                <ActionCard key={action.id} action={action} section="snoozed" />
              ))}
            </div>
          )}
        </div>
      )}

      {/* Resolved section */}
      {!loading && resolvedActions.length > 0 && (
        <div>
          <button
            onClick={() => setResolvedExpanded(e => !e)}
            className="flex items-center gap-2 text-xs font-semibold text-zinc-500 hover:text-zinc-300 transition-colors mb-3"
          >
            <svg className={`w-3.5 h-3.5 transition-transform ${resolvedExpanded ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
            {resolvedExpanded ? `Resolved (${resolvedCount})` : `Show resolved (${resolvedCount})`}
          </button>
          {resolvedExpanded && (
            <div className="space-y-3">
              {resolvedActions.map(action => (
                <ActionCard key={action.id} action={action} section="resolved" />
              ))}
            </div>
          )}
        </div>
      )}

    </div>
  );
}
