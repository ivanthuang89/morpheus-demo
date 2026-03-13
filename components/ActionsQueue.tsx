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

// ── Anomaly detection ─────────────────────────────────────────────────────────

type AnomalyType = 'no-conversions' | 'low-roas' | 'high-spend-no-purchases' | 'low-ctr';

const ANOMALY_LABELS: Record<AnomalyType, string> = {
  'no-conversions':           'No Conversions',
  'low-roas':                 'Low ROAS',
  'high-spend-no-purchases':  'High Spend No Purchases',
  'low-ctr':                  'Low CTR',
};

function detectAnomalyActions(rows: AdSetRow[]): ActionItem[] {
  const items: ActionItem[] = [];

  for (const row of rows) {
    // High Spend No Purchases: >$500 spent, 0 purchases
    if (row.spend > 500 && row.purchases === 0) {
      items.push({
        id: `anomaly-${row.adSetName}-high-spend-no-purchases`,
        priority: 'URGENT',
        category: 'Flag',
        title: `${row.adSetName} — ${formatCurrency(row.spend)} spent with 0 purchases`,
        reasoning: 'No conversion signal at all at this spend level. Review landing page, audience match, or pause immediately.',
        source: 'anomaly',
        anomalyType: 'high-spend-no-purchases',
      });
      continue; // Don't also flag as no-conversions
    }

    // No Conversions: >$100 spent, 0 purchases (lower threshold)
    if (row.spend > 100 && row.purchases === 0) {
      items.push({
        id: `anomaly-${row.adSetName}-no-conversions`,
        priority: 'HIGH',
        category: 'Flag',
        title: `${row.adSetName} — ${formatCurrency(row.spend)} spent, 0 purchases`,
        reasoning: 'No conversions recorded yet. Monitor closely and pause if spend continues without results.',
        source: 'anomaly',
        anomalyType: 'no-conversions',
      });
    }

    // Low ROAS: spending >$200 and ROAS < 100%
    if (row.spend > 200 && row.roas > 0 && row.roas < 1) {
      items.push({
        id: `anomaly-${row.adSetName}-low-roas`,
        priority: 'HIGH',
        category: 'Flag',
        title: `${row.adSetName} — ${formatROAS(row.roas)} ROAS, returning less than it costs`,
        reasoning: `${formatCurrency(row.spend)} spent, ${formatCurrency(row.revenue)} returned. Actively losing money on this ad set.`,
        source: 'anomaly',
        anomalyType: 'low-roas',
      });
    }

    // Low CTR: <0.5% CTR with meaningful spend and impressions
    if (row.ctr < 0.005 && row.spend > 300 && row.impressions > 1000) {
      items.push({
        id: `anomaly-${row.adSetName}-low-ctr`,
        priority: 'MEDIUM',
        category: 'Flag',
        title: `${row.adSetName} — ${(row.ctr * 100).toFixed(2)}% CTR, creative not connecting`,
        reasoning: 'Ad is being served but not clicked. Likely needs a creative refresh or audience realignment.',
        source: 'anomaly',
        anomalyType: 'low-ctr',
      });
    }
  }

  return items;
}

// ── Types ─────────────────────────────────────────────────────────────────────

interface AIAction {
  priority: 'URGENT' | 'HIGH' | 'MEDIUM';
  category: 'Scale' | 'Pause' | 'Test' | 'Rotate' | 'Flag';
  title: string;
  reasoning: string;
}

interface ActionItem extends AIAction {
  id: string;
  source: 'ai' | 'anomaly';
  anomalyType?: AnomalyType;
}

type ActionStatus = 'open' | 'in-progress' | 'done';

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

function loadStatusMap(accountId: string): Record<string, ActionStatus> {
  if (typeof window === 'undefined') return {};
  try {
    return JSON.parse(localStorage.getItem(`actions_status:${accountId}`) ?? '{}');
  } catch { return {}; }
}

function saveStatusMap(accountId: string, map: Record<string, ActionStatus>): void {
  localStorage.setItem(`actions_status:${accountId}`, JSON.stringify(map));
}

// ── Style maps ────────────────────────────────────────────────────────────────

const PRIORITY_STYLES: Record<AIAction['priority'], string> = {
  URGENT: 'bg-red-950/60 border-red-700 text-red-300',
  HIGH:   'bg-amber-950/60 border-amber-700 text-amber-300',
  MEDIUM: 'bg-cyan-950/60 border-cyan-700 text-cyan-300',
};

const PRIORITY_DOT: Record<AIAction['priority'], string> = {
  URGENT: 'bg-red-400',
  HIGH:   'bg-amber-400',
  MEDIUM: 'bg-cyan-400',
};

const CATEGORY_STYLES: Record<AIAction['category'], string> = {
  Scale:  'bg-green-950/50 text-green-300 border-green-800',
  Pause:  'bg-red-950/50 text-red-300 border-red-800',
  Test:   'bg-blue-950/50 text-blue-300 border-blue-800',
  Rotate: 'bg-purple-950/50 text-purple-300 border-purple-800',
  Flag:   'bg-amber-950/50 text-amber-300 border-amber-800',
};

const STATUS_STYLES: Record<ActionStatus, string> = {
  'open':        'bg-zinc-800 text-zinc-400 border-zinc-700',
  'in-progress': 'bg-amber-950/60 text-amber-300 border-amber-700',
  'done':        'bg-green-950/60 text-green-400 border-green-700',
};

const STATUS_LABELS: Record<ActionStatus, string> = {
  'open':        'Open',
  'in-progress': 'In Progress',
  'done':        'Done',
};

const PRIORITY_ORDER: Record<AIAction['priority'], number> = { URGENT: 0, HIGH: 1, MEDIUM: 2 };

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
  const [statusMap, setStatusMap] = useState<Record<string, ActionStatus>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [enabledAnomalyTypes, setEnabledAnomalyTypes] = useState<Set<AnomalyType>>(
    new Set(['no-conversions', 'low-roas', 'high-spend-no-purchases', 'low-ctr'])
  );
  const hasAutoGeneratedRef = useRef(false);

  // Hydrate from localStorage on mount / accountId change
  useEffect(() => {
    if (!accountId) return;
    const stored = loadStoredActions(accountId);
    if (stored) {
      setAiActions(stored.actions);
      setGeneratedAt(stored.generatedAt);
      setStoredSig(stored.dataSignature);
    } else {
      setAiActions([]);
      setGeneratedAt(null);
      setStoredSig('');
    }
    setStatusMap(loadStatusMap(accountId));
    hasAutoGeneratedRef.current = false;
  }, [accountId]);

  // Anomaly-based actions derived from live data
  const anomalyActions = useMemo(() => detectAnomalyActions(data.current), [data.current]);

  // Active anomaly types present in current data
  const activeAnomalyTypes = useMemo(() =>
    Array.from(new Set(anomalyActions.map(a => a.anomalyType!))) as AnomalyType[],
    [anomalyActions]
  );

  // Combined sorted list
  const visibleActions = useMemo(() => {
    const anomalyItems = anomalyActions.filter(a => enabledAnomalyTypes.has(a.anomalyType!));
    const aiItems: ActionItem[] = aiActions.map(a => ({ ...a, id: actionId(a), source: 'ai' as const }));
    // Deduplicate by id in case anomaly overlaps AI suggestion
    const seen = new Set<string>();
    return [...anomalyItems, ...aiItems]
      .filter(a => { if (seen.has(a.id)) return false; seen.add(a.id); return true; })
      .sort((a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority]);
  }, [anomalyActions, enabledAnomalyTypes, aiActions]);

  // Status counts
  const openCount = visibleActions.filter(a => (statusMap[a.id] ?? 'open') === 'open').length;
  const inProgressCount = visibleActions.filter(a => statusMap[a.id] === 'in-progress').length;
  const doneCount = visibleActions.filter(a => statusMap[a.id] === 'done').length;

  const generate = useCallback(async () => {
    if (data.current.length === 0) return;
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          adSets: data.current,
          thresholds,
          keyDates: accountId ? getKeyDates(accountId) : undefined,
          clientContext: getClientContext(accountId),
          userPreferences: accountId ? getUserPreferences(accountId) || undefined : undefined,
          accountName: data.accountName,
          dateLabel: data.dateLabel,
        }),
      });
      if (!res.ok) {
        const j = await res.json();
        throw new Error(j.error ?? 'Request failed');
      }
      const { actions: fresh } = await res.json();
      const now = new Date().toISOString();
      setAiActions(fresh);
      setGeneratedAt(now);
      setStoredSig(sig);
      if (accountId) saveStoredActions(accountId, { actions: fresh, generatedAt: now, dataSignature: sig });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to generate actions');
    } finally {
      setLoading(false);
    }
  }, [data, thresholds, accountId, sig]);

  // Auto-generate on first open if nothing cached
  useEffect(() => {
    if (hasAutoGeneratedRef.current) return;
    if (data.current.length === 0) return;
    if (loading) return;
    hasAutoGeneratedRef.current = true;
    const stored = loadStoredActions(accountId);
    if (!stored) generate();
  }, [data.current.length, accountId, generate, loading]);

  const cycleStatus = (id: string) => {
    setStatusMap(prev => {
      const current = prev[id] ?? 'open';
      const next: ActionStatus = current === 'open' ? 'in-progress' : current === 'in-progress' ? 'done' : 'open';
      const updated = { ...prev, [id]: next };
      saveStatusMap(accountId, updated);
      return updated;
    });
  };

  const toggleAnomalyType = (t: AnomalyType) =>
    setEnabledAnomalyTypes(prev => {
      const next = new Set(prev);
      next.has(t) ? next.delete(t) : next.add(t);
      return next;
    });

  const isStale = storedSig && storedSig !== sig;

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

      {/* Anomaly filters */}
      {activeAnomalyTypes.length > 0 && (
        <div className="bg-zinc-900 border border-zinc-700 rounded-xl px-4 py-3">
          <div className="flex items-center gap-4 flex-wrap">
            <span className="text-xs font-semibold text-zinc-400 flex items-center gap-1.5 shrink-0">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400 inline-block"></span>
              Anomaly Flags
            </span>
            {activeAnomalyTypes.map(t => (
              <label key={t} className="flex items-center gap-1.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={enabledAnomalyTypes.has(t)}
                  onChange={() => toggleAnomalyType(t)}
                  className="w-3 h-3 accent-amber-500 cursor-pointer"
                />
                <span className="text-xs text-zinc-400">{ANOMALY_LABELS[t]}</span>
              </label>
            ))}
          </div>
        </div>
      )}

      {/* Summary line */}
      {visibleActions.length > 0 && !loading && (
        <div className="text-xs text-zinc-500 flex items-center gap-3">
          <span className="text-zinc-300 font-medium">{visibleActions.length} actions</span>
          <span className="text-zinc-600">·</span>
          <span>{openCount} open</span>
          <span className="text-zinc-600">·</span>
          <span className="text-amber-400">{inProgressCount} in progress</span>
          <span className="text-zinc-600">·</span>
          <span className="text-green-400">{doneCount} done</span>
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
                <div className="h-5 w-14 bg-zinc-800 rounded-full" />
              </div>
              <div className="h-4 bg-zinc-800/80 rounded w-3/4 mb-2.5" />
              <div className="h-3 bg-zinc-800/80 rounded w-full mb-1.5" />
              <div className="h-3 bg-zinc-800/80 rounded w-5/6" />
            </div>
          ))}
        </div>
      )}

      {/* Actions list */}
      {!loading && visibleActions.length > 0 && (
        <div className="space-y-3">
          {visibleActions.map((action) => {
            const status = statusMap[action.id] ?? 'open';
            const isDone = status === 'done';
            return (
              <div
                key={action.id}
                className={`bg-zinc-900 border rounded-xl p-4 transition-all ${isDone ? 'border-zinc-800 opacity-40' : 'border-zinc-700'}`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className={`inline-flex items-center gap-1.5 text-xs font-semibold border rounded-full px-2.5 py-0.5 ${PRIORITY_STYLES[action.priority]}`}>
                      <span className={`w-1.5 h-1.5 rounded-full ${PRIORITY_DOT[action.priority]}`} />
                      {action.priority}
                    </span>
                    <span className={`inline-flex items-center text-xs border rounded-full px-2.5 py-0.5 ${CATEGORY_STYLES[action.category]}`}>
                      {action.category}
                    </span>
                    {action.source === 'anomaly' && (
                      <span className="text-xs text-zinc-600 italic">auto-detected</span>
                    )}
                  </div>
                  {/* Status pill — cycles on click */}
                  <button
                    onClick={() => cycleStatus(action.id)}
                    className={`shrink-0 text-xs font-medium border rounded-full px-2.5 py-0.5 transition-all ${STATUS_STYLES[status]}`}
                    title="Click to change status"
                  >
                    {STATUS_LABELS[status]}
                  </button>
                </div>

                <div className={`text-sm font-medium mt-2.5 leading-snug ${isDone ? 'line-through text-zinc-500' : 'text-white'}`}
                  dangerouslySetInnerHTML={{ __html: renderMd(action.title) }}
                />
                <div className={`text-xs mt-1.5 leading-relaxed ${isDone ? 'text-zinc-600' : 'text-zinc-400'}`}
                  dangerouslySetInnerHTML={{ __html: renderMd(action.reasoning) }}
                />
              </div>
            );
          })}
        </div>
      )}

      {/* Empty result after generation */}
      {!loading && visibleActions.length === 0 && !error && (
        <div className="text-center py-16 text-zinc-500 text-sm">
          No actions flagged. Generate AI actions or check back with more data.
        </div>
      )}

    </div>
  );
}
