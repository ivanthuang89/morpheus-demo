'use client';

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { AppData, AdSetRow, ThresholdSettings } from '@/lib/types';
import { getClientContext, getKeyDates, getUserPreferences } from '@/lib/clientDocs';
import { formatCurrency, formatROAS, detectFormat } from '@/lib/utils';
import { parseAdSetName, parseConceptName } from '@/lib/parseData';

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

const ALL_SIGNAL_CATEGORIES: SignalCategory[] = [
  'BudgetWaste', 'Underperforming', 'CreativeFatigue', 'ScaleOpportunity', 'AudienceExhaustion',
];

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

const SIGNAL_DOT_COLORS: Record<SignalCategory, string> = {
  BudgetWaste:        'bg-red-500',
  Underperforming:    'bg-orange-500',
  CreativeFatigue:    'bg-amber-500',
  ScaleOpportunity:   'bg-green-500',
  AudienceExhaustion: 'bg-violet-500',
};

const SIGNAL_SHORT_LABELS: Record<SignalCategory, string> = {
  BudgetWaste:        'Budget',
  Underperforming:    'Under',
  CreativeFatigue:    'Creative',
  ScaleOpportunity:   'Scale',
  AudienceExhaustion: 'Audience',
};

const SIGNAL_BADGE_STYLES: Record<SignalCategory, string> = {
  BudgetWaste:        'bg-red-950/60 text-red-400 border-red-800/60',
  Underperforming:    'bg-orange-950/60 text-orange-400 border-orange-800/60',
  CreativeFatigue:    'bg-amber-950/60 text-amber-400 border-amber-800/60',
  ScaleOpportunity:   'bg-green-950/60 text-green-400 border-green-800/60',
  AudienceExhaustion: 'bg-violet-950/60 text-violet-400 border-violet-800/60',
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
        title: `${parseAdSetName(row.adSetName)} — ${formatCurrency(row.spend)} spent with 0 purchases`,
        reasoning: 'No conversion signal at all at this spend level. Review landing page, audience match, or pause immediately.',
        level: 'Ad Set',
        source: 'anomaly',
        rawAdSetName: row.adSetName,
      });
      continue;
    }

    // Budget Waste — moderate spend, 0 purchases
    if (row.spend > 100 && row.purchases === 0) {
      items.push({
        id: `anomaly-${row.adSetName}-budgetwaste-low`,
        priority: 'HIGH',
        category: 'BudgetWaste',
        level: 'Ad Set',
        title: `${parseAdSetName(row.adSetName)} — ${formatCurrency(row.spend)} spent, 0 purchases`,
        reasoning: 'No conversions recorded. Monitor closely and pause if spend continues without results.',
        source: 'anomaly',
        rawAdSetName: row.adSetName,
      });
    }

    // Underperforming — spending but ROAS < 100%
    if (row.spend > 200 && row.roas > 0 && row.roas < 1) {
      items.push({
        id: `anomaly-${row.adSetName}-underperforming`,
        priority: 'HIGH',
        category: 'Underperforming',
        level: 'Ad Set',
        title: `${parseAdSetName(row.adSetName)} — ${formatROAS(row.roas)} ROAS, returning less than it costs`,
        reasoning: `${formatCurrency(row.spend)} spent, ${formatCurrency(row.revenue)} returned. Actively losing money — adjust creative, audience, or pause.`,
        source: 'anomaly',
        rawAdSetName: row.adSetName,
      });
    }

    // Creative Fatigue — low CTR with meaningful delivery
    if (row.ctr < 0.005 && row.spend > 300 && row.impressions > 1000) {
      items.push({
        id: `anomaly-${row.adSetName}-creativefatigue`,
        priority: 'MEDIUM',
        category: 'CreativeFatigue',
        level: 'Ad Set',
        title: `${parseAdSetName(row.adSetName)} — ${(row.ctr * 100).toFixed(2)}% CTR, creative not connecting`,
        reasoning: 'Ad is being served but not clicked. Audience may have seen it too many times — needs a creative refresh or audience realignment.',
        source: 'anomaly',
        rawAdSetName: row.adSetName,
      });
    }

    // Scale Opportunity — strong ROAS with spend > $300
    if (row.roas >= 1.5 && row.spend > 300 && row.purchases >= 2) {
      items.push({
        id: `anomaly-${row.adSetName}-scaleopportunity`,
        priority: 'HIGH',
        category: 'ScaleOpportunity',
        level: 'Ad Set',
        title: `${parseAdSetName(row.adSetName)} — ${formatROAS(row.roas)} ROAS, ready to scale`,
        reasoning: `${row.purchases} purchases at ${formatCurrency(row.spend)} spend with strong return. Consider increasing budget 20-25% and monitoring closely.`,
        source: 'anomaly',
        rawAdSetName: row.adSetName,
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
  snoozeUntil?: number;
}

interface AIAction {
  priority: ActionPriority;
  category: SignalCategory;
  level?: 'Ad Set' | 'Ad';
  title: string;
  reasoning: string;
}

interface ActionItem extends AIAction {
  id: string;
  source: 'ai' | 'anomaly';
  rawAdSetName?: string;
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

// ── Date range label helper ────────────────────────────────────────────────────

function dateRangeLabel(range?: string, start?: string, end?: string): string {
  if (range === 'last_7d') return 'the last 7 days';
  if (range === 'last_14d') return 'the last 14 days';
  if (range === 'custom' && start && end) return `${start} – ${end}`;
  return 'the last 30 days';
}

// ── Constants ─────────────────────────────────────────────────────────────────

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
  dateRange?: string;
  customStart?: string;
  customEnd?: string;
  reportText?: string;
  onReportTextChange?: (text: string) => void;
}

export default function ActionsQueue({ data, thresholds, dateRange, customStart, customEnd, reportText: reportTextProp, onReportTextChange }: ActionsQueueProps) {
  const accountId = data.accountId ?? '';
  const sig = dataSignature(data);

  const [aiActions, setAiActions] = useState<AIAction[]>([]);
  const [generatedAt, setGeneratedAt] = useState<string | null>(null);
  const [storedSig, setStoredSig] = useState<string>('');
  const [statusMap, setStatusMap] = useState<Record<string, ActionStatusEntry>>({});
  const [returnedFromSnooze, setReturnedFromSnooze] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [activeFilters, setActiveFilters] = useState<Set<SignalCategory>>(new Set(ALL_SIGNAL_CATEGORIES));
  const [levelFilter, setLevelFilter] = useState<'All' | 'Ad Set' | 'Ad'>('All');
  const [snoozePickerId, setSnoozePickerId] = useState<string | null>(null);
  const [snoozedExpanded, setSnoozedExpanded] = useState(true);
  const [doneExpanded, setDoneExpanded] = useState(false);
  const [ignoredExpanded, setIgnoredExpanded] = useState(false);
  const [categoryExpanded, setCategoryExpanded] = useState<Record<SignalCategory, boolean>>(
    Object.fromEntries(ALL_SIGNAL_CATEGORIES.map(c => [c, true])) as Record<SignalCategory, boolean>
  );
  const [showAll, setShowAll] = useState(false);
  const [reportText, setReportTextLocal] = useState(reportTextProp ?? '');
  const setReportText = useCallback((t: string) => {
    setReportTextLocal(t);
    onReportTextChange?.(t);
  }, [onReportTextChange]);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState('');
  const [reportCopied, setReportCopied] = useState(false);
  const reportAbortRef = useRef<AbortController | null>(null);
  const hasAutoGeneratedRef = useRef(false);
  const snoozeRef = useRef<HTMLDivElement>(null);

  // Ad set names for level detection
  const adSetNames = useMemo(() => new Set(data.current.map(r => r.adSetName)), [data.current]);

  function detectLevel(action: ActionItem): 'Ad Set' | 'Ad' {
    if (action.level) return action.level;
    for (const name of adSetNames) {
      if (name && action.title.includes(name)) return 'Ad Set';
    }
    return 'Ad';
  }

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
  const nowMs = Date.now();
  const getStatus = (id: string): ActionStatus => {
    const entry = statusMap[id];
    if (!entry) return 'open';
    if (entry.status === 'snoozed' && entry.snoozeUntil && entry.snoozeUntil <= nowMs) return 'open';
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
  const doneActions = useMemo(() =>
    allActions.filter(a => getStatus(a.id) === 'done'),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allActions, statusMap]
  );
  const ignoredActions = useMemo(() =>
    allActions.filter(a => getStatus(a.id) === 'ignored'),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allActions, statusMap]
  );

  const openCount    = activeActions.length;
  const snoozedCount = snoozedActions.length;
  const doneCount    = doneActions.length;
  const ignoredCount = ignoredActions.length;

  // Spend impact for ranking
  const getSpendImpact = useCallback((action: ActionItem): number => {
    if (action.rawAdSetName) {
      const row = data.current.find(r => r.adSetName === action.rawAdSetName);
      return row?.spend ?? 0;
    }
    const match = action.title.match(/\$([\d,]+)/);
    if (match) return parseFloat(match[1].replace(/,/g, ''));
    return 0;
  }, [data.current]);

  // Top 10 sorted purely by spend impact (dollar impact first, then priority as tiebreaker)
  const top10 = useMemo(() => {
    return [...activeActions]
      .sort((a, b) => {
        const impactDiff = getSpendImpact(b) - getSpendImpact(a);
        if (Math.abs(impactDiff) > 0.01) return impactDiff;
        return PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority];
      })
      .slice(0, 10);
  }, [activeActions, getSpendImpact]);

  // ── Actions ────────────────────────────────────────────────────────────────

  const generate = useCallback(async () => {
    if (data.current.length === 0) return;
    setLoading(true); setError('');
    try {
      const res = await fetch('/api/actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          adSets: data.current,
          ads: data.ads ?? undefined,
          thresholds,
          keyDates: accountId ? getKeyDates(accountId) : undefined,
          clientContext: getClientContext(accountId),
          userPreferences: accountId ? getUserPreferences(accountId) || undefined : undefined,
          accountName: data.accountName, dateLabel: data.dateLabel,
          dateRange: dateRange ?? 'last_30d',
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

  // ── Client report generation ───────────────────────────────────────────────

  const generateReport = useCallback(async () => {
    if (data.current.length === 0) return;
    if (reportLoading) { reportAbortRef.current?.abort(); return; }
    setReportText(''); setReportError(''); setReportCopied(false); setReportLoading(true);
    reportAbortRef.current = new AbortController();
    try {
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: reportAbortRef.current.signal,
        body: JSON.stringify({
          adSets: data.current,
          thresholds,
          messages: [{ role: 'user', content: 'Generate a client-facing performance report for this account.' }],
          reportMode: true,
          accountName: data.accountName ?? '',
          dateLabel: data.dateLabel,
          dateRange: dateRange ?? 'last_30d',
          clientContext: accountId ? getClientContext(accountId) : undefined,
          accountId,
          keyDates: accountId ? getKeyDates(accountId) : undefined,
          recommendedActions: top10.length > 0
            ? top10.map((a, i) => `${i + 1}. [${a.priority}] ${a.category} — ${a.title}`).join('\n')
            : undefined,
        }),
      });
      if (!res.ok) { const j = await res.json(); throw new Error(j.error ?? `Request failed ${res.status}`); }
      const reader = res.body?.getReader();
      if (!reader) throw new Error('No response body');
      const decoder = new TextDecoder();
      let acc = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        acc += decoder.decode(value, { stream: true });
        setReportText(acc);
      }
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      setReportError(err instanceof Error ? err.message : 'Something went wrong');
    } finally { setReportLoading(false); }
  }, [data.current, thresholds, accountId, dateRange, reportLoading]);

  const copyReport = async () => {
    await navigator.clipboard.writeText(reportText);
    setReportCopied(true);
    setTimeout(() => setReportCopied(false), 2000);
  };

  // ── Helpers ────────────────────────────────────────────────────────────────

  function snoozeLabel(entry: ActionStatusEntry | undefined): string {
    if (!entry?.snoozeUntil) return '';
    const ms = entry.snoozeUntil - Date.now();
    const days = Math.ceil(ms / 86400000);
    if (days <= 0) return 'today';
    if (days === 1) return 'tomorrow';
    return `${days}d`;
  }

  // ── Compact triage row ─────────────────────────────────────────────────────

  function ActionRow({ action, rank }: { action: ActionItem; rank: number }) {
    const [completing, setCompleting] = useState(false);
    const spend = getSpendImpact(action);
    const adSetShortName = action.rawAdSetName ? parseAdSetName(action.rawAdSetName) : null;
    const description = action.title.includes(' — ')
      ? action.title.split(' — ').slice(1).join(' — ')
      : action.title;

    // Look up row metrics for the ad set
    const row = action.rawAdSetName
      ? data.current.find(r => r.adSetName === action.rawAdSetName)
      : null;

    // 2–3 metrics relevant to the category
    type Metric = { label: string; value: string; highlight?: string };
    const metrics: Metric[] = [];
    if (row) {
      const fmtRoas = (v: number) => `${(v * 100).toFixed(0)}%`;
      const fmtCtr  = (v: number) => `${(v * 100).toFixed(2)}%`;
      if (action.category === 'BudgetWaste' || action.category === 'Underperforming') {
        metrics.push({ label: 'Spend',    value: formatCurrency(row.spend) });
        metrics.push({ label: 'ROAS',     value: fmtRoas(row.roas), highlight: row.roas < 0.5 ? 'red' : row.roas < 1.0 ? 'amber' : undefined });
        if (row.cpa > 0) metrics.push({ label: 'CPA', value: formatCurrency(row.cpa) });
      } else if (action.category === 'ScaleOpportunity') {
        metrics.push({ label: 'Spend',     value: formatCurrency(row.spend) });
        metrics.push({ label: 'ROAS',      value: fmtRoas(row.roas), highlight: 'green' });
        metrics.push({ label: 'Purchases', value: String(row.purchases) });
      } else if (action.category === 'CreativeFatigue') {
        metrics.push({ label: 'Spend', value: formatCurrency(row.spend) });
        metrics.push({ label: 'CTR',   value: fmtCtr(row.ctr), highlight: row.ctr < 0.005 ? 'red' : 'amber' });
      } else {
        metrics.push({ label: 'Spend',     value: formatCurrency(row.spend) });
        metrics.push({ label: 'ROAS',      value: fmtRoas(row.roas) });
        metrics.push({ label: 'Purchases', value: String(row.purchases) });
      }
    }

    // Spend impact pill
    const isOpportunity = action.category === 'ScaleOpportunity';
    const impactPillStyle = isOpportunity
      ? 'bg-green-950/60 text-green-400 border-green-800/60'
      : action.category === 'BudgetWaste'
      ? 'bg-red-950/60 text-red-400 border-red-800/60'
      : 'bg-amber-950/60 text-amber-400 border-amber-800/60';
    const impactLabel = spend > 0
      ? `${formatCurrency(spend)} ${isOpportunity ? 'opportunity' : 'at risk'}`
      : null;

    const handleDone = () => {
      setCompleting(true);
      setTimeout(() => setStatus(action.id, 'done'), 350);
    };

    return (
      <div className={`flex items-start gap-2.5 py-3 border-b border-zinc-800/60 last:border-0 transition-opacity duration-300 ${completing ? 'opacity-0' : 'opacity-100'}`}>
        {/* Rank + badge */}
        <div className="flex flex-col items-center gap-1 pt-0.5 shrink-0 w-14">
          <span className="text-[10px] font-mono text-zinc-600 select-none">{String(rank).padStart(2, '0')}</span>
          <span className={`text-[9px] font-semibold px-1.5 py-0.5 rounded border leading-tight text-center ${SIGNAL_BADGE_STYLES[action.category]}`}>
            {SIGNAL_SHORT_LABELS[action.category]}
          </span>
        </div>

        {/* Content: name + description + metrics */}
        <div className="flex-1 min-w-0">
          {adSetShortName && (
            <p className="text-xs font-semibold text-white truncate leading-snug">{adSetShortName}</p>
          )}
          <p className={`text-xs text-zinc-400 leading-snug truncate ${adSetShortName ? 'mt-0.5' : ''}`}>{description}</p>
          {metrics.length > 0 && (
            <div className="flex items-center gap-3 mt-1.5">
              {metrics.map(m => (
                <div key={m.label}>
                  <p className="text-[9px] text-zinc-600 uppercase tracking-wide leading-none">{m.label}</p>
                  <p className={`text-[11px] font-semibold leading-tight mt-0.5 ${
                    m.highlight === 'green' ? 'text-emerald-400' :
                    m.highlight === 'red'   ? 'text-red-400' :
                    m.highlight === 'amber' ? 'text-amber-400' :
                    'text-zinc-300'
                  }`}>{m.value}</p>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Impact pill + buttons */}
        <div className="flex flex-col items-end gap-1.5 shrink-0">
          {impactLabel && (
            <span className={`text-[10px] font-medium px-2 py-0.5 rounded-full border whitespace-nowrap ${impactPillStyle}`}>
              {impactLabel}
            </span>
          )}
          <div className="flex items-center gap-1">
            <button
              onClick={handleDone}
              disabled={completing}
              className="text-[11px] text-green-600 hover:text-green-400 border border-zinc-700 hover:border-green-700 rounded px-2 py-0.5 transition-colors font-medium"
              title="Mark done"
            >
              ✓ Done
            </button>
            <button
              onClick={() => setStatus(action.id, 'ignored')}
              className="text-[11px] text-zinc-600 hover:text-zinc-400 border border-zinc-700 hover:border-zinc-600 rounded px-2 py-0.5 transition-colors"
              title="Ignore"
            >
              Ignore
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ── Expanded action card ───────────────────────────────────────────────────

  function ActionCard({ action, section }: { action: ActionItem; section: 'active' | 'snoozed' | 'done' | 'ignored' }) {
    const isResolved = section === 'done' || section === 'ignored';
    const isSnoozed = section === 'snoozed';
    const hasReturned = returnedFromSnooze.has(action.id);
    const isSnoozeOpen = snoozePickerId === action.id;
    const level = detectLevel(action);

    return (
      <div className={`bg-zinc-900 border rounded-xl p-4 transition-all ${isResolved ? 'border-zinc-800' : 'border-zinc-700'}`}>
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap">
            <span className={`inline-flex items-center text-xs border rounded-full px-2.5 py-0.5 ${
              level === 'Ad Set'
                ? 'bg-cyan-950/50 text-cyan-400 border-cyan-800'
                : 'bg-violet-950/50 text-violet-400 border-violet-800'
            }`}>
              {level}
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

          {!isResolved && (
            <div className="flex items-center gap-1.5 shrink-0" ref={isSnoozeOpen ? snoozeRef : undefined}>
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
              {isSnoozed && (
                <button
                  onClick={() => setStatus(action.id, 'open')}
                  className="text-xs text-zinc-500 hover:text-zinc-300 border border-zinc-700 hover:border-zinc-500 rounded-full px-2.5 py-0.5 transition-colors"
                >
                  Unsnooze
                </button>
              )}
              <button
                onClick={() => setStatus(action.id, 'done')}
                className="text-xs text-green-600 hover:text-green-400 border border-zinc-700 hover:border-green-700 rounded-full px-2.5 py-0.5 transition-colors"
              >
                ✓ Done
              </button>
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

          {isResolved && (
            <button
              onClick={() => setStatus(action.id, 'open')}
              className="text-xs text-zinc-400 hover:text-zinc-200 border border-zinc-700 hover:border-zinc-500 rounded-full px-2.5 py-0.5 transition-colors shrink-0"
            >
              ↩ Reopen
            </button>
          )}
        </div>

        {action.rawAdSetName ? (
          <div className="mt-2.5">
            <p className={`text-sm font-semibold leading-tight ${isResolved ? 'line-through text-zinc-500' : 'text-white'}`}>
              {parseAdSetName(action.rawAdSetName)}{detectFormat(action.rawAdSetName) !== 'Unknown' ? ` · ${detectFormat(action.rawAdSetName)}` : ''}
            </p>
            <p className={`text-[11px] leading-tight mt-0.5 ${isResolved ? 'text-zinc-600' : 'text-zinc-500'}`}>
              {parseConceptName(action.rawAdSetName)}
            </p>
            {action.title.includes(' — ') && (
              <p className={`text-xs mt-1.5 ${isResolved ? 'text-zinc-600' : 'text-zinc-400'}`}>
                {action.title.split(' — ').slice(1).join(' — ')}
              </p>
            )}
          </div>
        ) : (
          <div className={`text-sm font-medium mt-2.5 leading-snug ${isResolved ? 'line-through text-zinc-500' : 'text-white'}`}
            dangerouslySetInnerHTML={{ __html: renderMd(action.title) }}
          />
        )}
        <div className={`text-xs mt-1.5 leading-relaxed ${isResolved ? 'text-zinc-600' : 'text-zinc-400'}`}
          dangerouslySetInnerHTML={{ __html: renderMd(action.reasoning) }}
        />
      </div>
    );
  }

  // ── Collapsible section header ─────────────────────────────────────────────

  function SectionHeader({
    label, count, expanded, onToggle, accent,
  }: {
    label: string; count: number; expanded: boolean; onToggle: () => void; accent?: string;
  }) {
    return (
      <button
        onClick={onToggle}
        className="flex items-center gap-2 text-xs font-semibold text-zinc-400 hover:text-zinc-200 transition-colors w-full text-left"
      >
        <svg className={`w-3.5 h-3.5 transition-transform shrink-0 ${expanded ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
        </svg>
        {accent ? (
          <span className={`inline-flex items-center text-xs border rounded-full px-2.5 py-0.5 ${accent}`}>
            {label}
          </span>
        ) : (
          <span>{label}</span>
        )}
        <span className="text-zinc-600">({count})</span>
      </button>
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
        <p className="text-zinc-600 text-sm mt-1">Load ad set data in the Meta Ads Tracker tab first.</p>
      </div>
    );
  }

  // ── Render ──────────────────────────────────────────────────────────────────

  const reportDateLabel = dateRange === 'last_7d'  ? 'Last 7 Days'
    : dateRange === 'last_14d' ? 'Last 14 Days'
    : dateRange === 'last_30d' ? 'Last 30 Days'
    : dateRange === 'mtd'      ? 'Month to Date'
    : (customStart && customEnd) ? `${customStart} — ${customEnd}`
    : 'Selected Period';

  return (
    <div className="space-y-4">

      {/* 50/50 split layout */}
      <div className="grid grid-cols-2 gap-0 items-start">

        {/* ── Left: triage ── */}
        <div className="pr-6 space-y-3">

          {/* Header */}
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-white">Today&apos;s Actions</h2>
              <div className="flex items-center gap-2 mt-0.5">
                {generatedAt ? (
                  <span className="text-xs text-zinc-500">
                    Generated {new Date(generatedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                  </span>
                ) : (
                  <span className="text-xs text-zinc-600">AI actions not yet generated</span>
                )}
                {isStale && (
                  <span className="text-xs text-amber-400 bg-amber-950/50 border border-amber-800 rounded-full px-2 py-0.5">
                    Stale
                  </span>
                )}
              </div>
            </div>
            <button
              onClick={generate}
              disabled={loading}
              className="flex items-center gap-1.5 bg-cyan-700/30 hover:bg-cyan-700/50 border border-cyan-700 text-cyan-300 text-xs font-medium px-3 py-1.5 rounded-lg transition-colors disabled:opacity-50 shrink-0"
            >
              {loading ? (
                <>
                  <svg className="animate-spin w-3 h-3" viewBox="0 0 24 24" fill="none">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                  Analyzing…
                </>
              ) : (
                <>
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                  </svg>
                  Generate Actions
                </>
              )}
            </button>
          </div>

          {/* Error */}
          {error && (
            <div className="bg-red-950/50 border border-red-800 rounded-lg px-3 py-2 text-red-300 text-xs">
              {error}
            </div>
          )}

          {/* Loading skeleton */}
          {loading && (
            <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-3 animate-pulse">
              {[1, 2, 3, 4].map(i => (
                <div key={i} className="flex items-start gap-2.5 py-2 border-b border-zinc-800/60 last:border-0">
                  <div className="w-14 space-y-1">
                    <div className="h-2 bg-zinc-800 rounded w-8 mx-auto" />
                    <div className="h-4 bg-zinc-800 rounded w-full" />
                  </div>
                  <div className="flex-1 space-y-1.5">
                    <div className="h-3 bg-zinc-800 rounded w-2/3" />
                    <div className="h-2.5 bg-zinc-800/80 rounded w-full" />
                    <div className="flex gap-3 mt-1">
                      <div className="h-5 w-12 bg-zinc-800 rounded" />
                      <div className="h-5 w-12 bg-zinc-800 rounded" />
                    </div>
                  </div>
                  <div className="space-y-1">
                    <div className="h-4 w-24 bg-zinc-800 rounded-full" />
                    <div className="h-5 w-20 bg-zinc-800 rounded" />
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Triage list */}
          {!loading && (
            <div className="bg-zinc-900 border border-zinc-800 rounded-xl px-4 py-1">
              {top10.length === 0 ? (
                <div className="py-8 text-center">
                  {openCount === 0 && allActions.length > 0 ? (
                    <p className="text-zinc-500 text-sm">All actions resolved or snoozed.</p>
                  ) : (
                    <p className="text-zinc-500 text-sm">No actions flagged — generate AI actions or load data.</p>
                  )}
                </div>
              ) : (
                top10.map((action, i) => (
                  <ActionRow key={action.id} action={action} rank={i + 1} />
                ))
              )}
            </div>
          )}

          {/* Show all / summary row */}
          {!loading && allActions.length > 0 && (
            <div className="flex items-center gap-4">
              <button
                onClick={() => setShowAll(v => !v)}
                className="text-xs text-zinc-500 hover:text-zinc-300 transition-colors flex items-center gap-1.5"
              >
                <svg className={`w-3 h-3 transition-transform ${showAll ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                </svg>
                {showAll ? 'Hide' : `Show all ${allActions.length} actions`}
              </button>
              {(snoozedCount > 0 || doneCount > 0 || ignoredCount > 0) && (
                <span className="text-xs text-zinc-600">
                  {snoozedCount > 0 && `${snoozedCount} snoozed`}
                  {snoozedCount > 0 && (doneCount > 0 || ignoredCount > 0) && ' · '}
                  {doneCount > 0 && `${doneCount} done`}
                  {doneCount > 0 && ignoredCount > 0 && ' · '}
                  {ignoredCount > 0 && `${ignoredCount} ignored`}
                </span>
              )}
            </div>
          )}

        </div>

        {/* ── Right: client report panel ── */}
        <div className="border-l border-zinc-800 pl-6 space-y-3">

          {/* Report header */}
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-white">Client Report</h2>
              <p className="text-xs text-zinc-500 mt-0.5">
                {data.accountName ? `${data.accountName} · ` : ''}{reportDateLabel}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {reportText && !reportLoading && (
                <button
                  onClick={copyReport}
                  className={`text-xs px-3 py-1.5 rounded-lg font-medium transition-all ${reportCopied ? 'bg-green-700 text-green-100' : 'bg-zinc-700 hover:bg-zinc-600 text-zinc-300'}`}
                >
                  {reportCopied ? 'Copied!' : 'Copy'}
                </button>
              )}
              <button
                onClick={generateReport}
                disabled={data.current.length === 0}
                className={`text-xs px-3 py-1.5 rounded-lg font-medium transition-colors disabled:opacity-50 ${
                  reportLoading ? 'bg-red-700 hover:bg-red-600 text-white' : 'bg-violet-600 hover:bg-violet-500 text-white'
                }`}
              >
                {reportLoading ? 'Stop' : reportText ? 'Regenerate' : 'Generate Report'}
              </button>
            </div>
          </div>

          {/* Report output */}
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 min-h-[200px]">
            {reportError && <p className="text-red-400 text-xs">{reportError}</p>}
            {!reportText && !reportLoading && !reportError && (
              <p className="text-zinc-600 text-xs">
                {data.current.length === 0
                  ? 'Load data in the Meta Ads Tracker tab first.'
                  : 'Generate a client-facing performance narrative ready to copy into an email or deck.'}
              </p>
            )}
            {(reportText || reportLoading) && (
              <div className="text-xs text-zinc-200 leading-relaxed">
                <div dangerouslySetInnerHTML={{ __html: renderMd(reportText) }} />
                {reportLoading && (
                  <span className="inline-block w-1 h-3.5 bg-violet-400 ml-0.5 animate-pulse rounded-sm align-text-bottom" />
                )}
              </div>
            )}
          </div>

        </div>

      </div>
      {/* End 50/50 grid */}

      {/* Expanded full list */}
      {!loading && showAll && (
        <div className="space-y-5 pt-1">

          {/* Filter chips */}
          <div className="bg-zinc-900 border border-zinc-700 rounded-xl px-4 py-3">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs font-semibold text-zinc-400 shrink-0 mr-1">Filter:</span>
              {ALL_SIGNAL_CATEGORIES.map(cat => {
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
                    <div className="pointer-events-none absolute bottom-full left-0 mb-2 z-40 opacity-0 group-hover:opacity-100 transition-opacity duration-150">
                      <div className="bg-zinc-800 border border-zinc-600 text-zinc-300 text-xs leading-relaxed rounded-lg px-3 py-2 shadow-xl w-56">
                        {SIGNAL_TOOLTIPS[cat]}
                      </div>
                      <div className="w-2 h-2 bg-zinc-800 border-r border-b border-zinc-600 rotate-45 ml-4 -mt-1" />
                    </div>
                  </div>
                );
              })}
              {activeFilters.size < ALL_SIGNAL_CATEGORIES.length && (
                <button
                  onClick={() => setActiveFilters(new Set(ALL_SIGNAL_CATEGORIES))}
                  className="text-xs text-cyan-400 hover:text-cyan-300 transition-colors ml-1"
                >
                  Select all
                </button>
              )}
            </div>
            <div className="flex items-center gap-2 mt-2 pt-2 border-t border-zinc-800">
              <span className="text-xs font-semibold text-zinc-400 shrink-0 mr-1">Level:</span>
              {(['All', 'Ad Set', 'Ad'] as const).map(lvl => (
                <button
                  key={lvl}
                  onClick={() => setLevelFilter(lvl)}
                  className={`text-xs border rounded-full px-3 py-1 transition-colors ${
                    levelFilter === lvl
                      ? lvl === 'Ad Set'
                        ? 'bg-cyan-900/60 border-cyan-600 text-cyan-300'
                        : lvl === 'Ad'
                        ? 'bg-violet-900/60 border-violet-600 text-violet-300'
                        : 'bg-zinc-700 border-zinc-500 text-zinc-200'
                      : 'border-zinc-700 text-zinc-500 hover:text-zinc-300 hover:border-zinc-500'
                  }`}
                >
                  {lvl}
                </button>
              ))}
            </div>
          </div>

          {/* Grouped active actions */}
          {activeFilters.size === 0 ? (
            <div className="text-center py-12 bg-zinc-900/50 border border-zinc-800 rounded-xl">
              <p className="text-zinc-500 text-sm">No filters selected — choose a category above to see actions</p>
            </div>
          ) : (
            <div className="space-y-5">
              {ALL_SIGNAL_CATEGORIES.filter(cat => activeFilters.has(cat)).map(cat => {
                const catActions = activeActions.filter(a =>
                  a.category === cat &&
                  (levelFilter === 'All' || detectLevel(a) === levelFilter)
                );
                if (catActions.length === 0) return null;
                return (
                  <div key={cat}>
                    <div className="mb-3">
                      <SectionHeader
                        label={SIGNAL_LABELS[cat]}
                        count={catActions.length}
                        expanded={categoryExpanded[cat]}
                        onToggle={() => setCategoryExpanded(prev => ({ ...prev, [cat]: !prev[cat] }))}
                        accent={SIGNAL_STYLES[cat]}
                      />
                    </div>
                    {categoryExpanded[cat] && (
                      <div className="space-y-3">
                        {catActions.map(action => (
                          <ActionCard key={action.id} action={action} section="active" />
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
              {activeActions.filter(a => activeFilters.has(a.category) && (levelFilter === 'All' || detectLevel(a) === levelFilter)).length === 0 && openCount > 0 && (
                <p className="text-zinc-500 text-sm text-center py-8">No open actions in the selected categories.</p>
              )}
            </div>
          )}

          {/* Snoozed section */}
          {snoozedActions.length > 0 && (
            <div>
              <div className="mb-3">
                <SectionHeader
                  label="Snoozed"
                  count={snoozedCount}
                  expanded={snoozedExpanded}
                  onToggle={() => setSnoozedExpanded(e => !e)}
                />
              </div>
              {snoozedExpanded && (
                <div className="space-y-3">
                  {snoozedActions.map(action => (
                    <ActionCard key={action.id} action={action} section="snoozed" />
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Done section */}
          {doneActions.length > 0 && (
            <div>
              <div className="mb-3">
                <SectionHeader
                  label="Done"
                  count={doneCount}
                  expanded={doneExpanded}
                  onToggle={() => setDoneExpanded(e => !e)}
                />
              </div>
              {doneExpanded && (
                <div className="space-y-3">
                  {doneActions.map(action => (
                    <ActionCard key={action.id} action={action} section="done" />
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Ignored section */}
          {ignoredActions.length > 0 && (
            <div>
              <div className="mb-3">
                <SectionHeader
                  label="Ignored"
                  count={ignoredCount}
                  expanded={ignoredExpanded}
                  onToggle={() => setIgnoredExpanded(e => !e)}
                />
              </div>
              {ignoredExpanded && (
                <div className="space-y-3">
                  {ignoredActions.map(action => (
                    <ActionCard key={action.id} action={action} section="ignored" />
                  ))}
                </div>
              )}
            </div>
          )}

        </div>
      )}

    </div>
  );
}
