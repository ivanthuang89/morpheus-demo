'use client';

import { useState, useRef } from 'react';
import { AppData, AdSetRow, ThresholdSettings } from '@/lib/types';
import { formatCurrency, formatROAS, outcomeColor } from '@/lib/utils';
import { getClientContext, getKeyDates } from '@/lib/clientDocs';

interface AIAnalysisProps {
  data: AppData;
  thresholds: ThresholdSettings;
  weeklyNarrative: string;
  onWeeklyNarrativeChange: (s: string) => void;
}

// ─── Anomaly Alerts ───────────────────────────────────────────────────────────

type AnomalyType = 'high-cpm' | 'low-roas' | 'zero-purchases' | 'low-ctr';

interface Anomaly {
  adSetName: string;
  type: AnomalyType;
  headline: string;
  detail: string;
  severity: 'warning' | 'critical';
}

function detectAnomalies(rows: AdSetRow[]): Anomaly[] {
  const anomalies: Anomaly[] = [];

  const rowsWithImpressions = rows.filter(r => r.impressions > 0 && r.spend > 0);
  const avgCPM = rowsWithImpressions.length > 0
    ? rowsWithImpressions.reduce((sum, r) => sum + (r.spend / r.impressions * 1000), 0) / rowsWithImpressions.length
    : 0;

  for (const row of rows) {
    // CPM spike: > 2x account average
    if (avgCPM > 0 && row.impressions > 1000) {
      const cpm = (row.spend / row.impressions) * 1000;
      if (cpm > avgCPM * 2) {
        anomalies.push({
          adSetName: row.adSetName,
          type: 'high-cpm',
          headline: `CPM $${cpm.toFixed(2)} — ${(cpm / avgCPM).toFixed(1)}x the account average ($${avgCPM.toFixed(2)})`,
          detail: 'Delivery costs are running unusually high. Audience may be oversaturated or bid too aggressive.',
          severity: 'warning',
        });
      }
    }

    // ROAS < 100% with significant spend
    if (row.spend > 200 && row.roas > 0 && row.roas < 1) {
      anomalies.push({
        adSetName: row.adSetName,
        type: 'low-roas',
        headline: `${formatROAS(row.roas)} ROAS — returning less than it costs`,
        detail: `${formatCurrency(row.spend)} spent, ${formatCurrency(row.revenue)} returned. Actively losing money.`,
        severity: 'critical',
      });
    }

    // Significant spend with 0 purchases
    if (row.spend > 500 && row.purchases === 0) {
      anomalies.push({
        adSetName: row.adSetName,
        type: 'zero-purchases',
        headline: `${formatCurrency(row.spend)} spent — 0 purchases`,
        detail: 'No conversion signal at all. Review landing page, audience match, or pause immediately.',
        severity: 'critical',
      });
    }

    // Low CTR with high spend
    if (row.ctr < 0.005 && row.spend > 300 && row.impressions > 1000) {
      anomalies.push({
        adSetName: row.adSetName,
        type: 'low-ctr',
        headline: `CTR ${(row.ctr * 100).toFixed(2)}% — creative not connecting`,
        detail: 'Ad is being served but not clicked. Likely needs a creative refresh or audience realignment.',
        severity: 'warning',
      });
    }
  }

  return anomalies;
}

const ANOMALY_STYLES: Record<AnomalyType, { icon: string; bg: string; border: string; badge: string; badgeText: string }> = {
  'high-cpm':       { icon: '📈', bg: 'bg-amber-950/40',  border: 'border-amber-600/40',  badge: 'bg-amber-800 text-amber-200',  badgeText: 'High CPM' },
  'low-roas':       { icon: '📉', bg: 'bg-red-950/40',    border: 'border-red-600/40',    badge: 'bg-red-800 text-red-200',      badgeText: 'Low ROAS' },
  'zero-purchases': { icon: '🚫', bg: 'bg-red-950/40',    border: 'border-red-600/40',    badge: 'bg-red-800 text-red-200',      badgeText: 'No Conversions' },
  'low-ctr':        { icon: '👁', bg: 'bg-amber-950/40',  border: 'border-amber-600/40',  badge: 'bg-amber-800 text-amber-200',  badgeText: 'Low CTR' },
};

const ANOMALY_FILTER_LABELS: Record<AnomalyType, string> = {
  'high-cpm':       'High CPM',
  'low-roas':       'Low ROAS',
  'zero-purchases': 'No Conversions',
  'low-ctr':        'Low CTR',
};

const COLLAPSE_AT = 5;

function AnomalyAlertsPanel({ rows }: { rows: AdSetRow[] }) {
  const all = detectAnomalies(rows);
  const [enabled, setEnabled] = useState<Set<AnomalyType>>(
    new Set(['high-cpm', 'low-roas', 'zero-purchases', 'low-ctr'])
  );
  const [expanded, setExpanded] = useState(false);

  if (all.length === 0) return null;

  const filtered = all.filter(a => enabled.has(a.type));
  const visible = expanded ? filtered : filtered.slice(0, COLLAPSE_AT);

  const toggle = (t: AnomalyType) =>
    setEnabled(prev => {
      const next = new Set(prev);
      next.has(t) ? next.delete(t) : next.add(t);
      return next;
    });

  const activeTypes = Array.from(new Set(all.map(a => a.type))) as AnomalyType[];

  return (
    <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-4">
      <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
        <h3 className="text-xs font-semibold text-zinc-400 uppercase tracking-wide flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-red-400 inline-block"></span>
          Anomaly Alerts
          <span className="bg-red-900 text-red-300 text-xs px-1.5 py-0.5 rounded-full font-medium">{filtered.length}</span>
        </h3>
        <div className="flex items-center gap-3 flex-wrap">
          {activeTypes.map(t => (
            <label key={t} className="flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={enabled.has(t)}
                onChange={() => toggle(t)}
                className="w-3 h-3 accent-red-500 cursor-pointer"
              />
              <span className="text-xs text-zinc-400">{ANOMALY_FILTER_LABELS[t]}</span>
            </label>
          ))}
        </div>
      </div>

      {filtered.length === 0 ? (
        <p className="text-zinc-500 text-sm">No alerts match the selected filters.</p>
      ) : (
        <>
          <div className="space-y-2">
            {visible.map((a, i) => {
              const s = ANOMALY_STYLES[a.type];
              return (
                <div key={i} className={`rounded-lg border px-3 py-2.5 ${s.bg} ${s.border}`}>
                  <div className="flex items-start gap-2">
                    <span className="text-base leading-none mt-0.5">{s.icon}</span>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap mb-0.5">
                        <span className={`text-xs font-semibold px-1.5 py-0.5 rounded ${s.badge}`}>{s.badgeText}</span>
                        <span className="text-white text-xs font-medium truncate" title={a.adSetName}>{a.adSetName}</span>
                      </div>
                      <p className="text-xs text-zinc-300 font-medium">{a.headline}</p>
                      <p className="text-xs text-zinc-500 mt-0.5">{a.detail}</p>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          {filtered.length > COLLAPSE_AT && (
            <button
              onClick={() => setExpanded(e => !e)}
              className="mt-3 text-xs text-zinc-500 hover:text-zinc-300 transition-colors"
            >
              {expanded ? 'Show less' : `Show all ${filtered.length} alerts`}
            </button>
          )}
        </>
      )}
    </div>
  );
}

// ─── Winners / Losers Panel ───────────────────────────────────────────────────

function ThumbnailBox({ url, accent }: { url?: string; accent: string }) {
  return (
    <div className={`w-12 h-12 rounded-lg border ${accent} bg-zinc-800 flex items-center justify-center shrink-0 overflow-hidden`}>
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="" className="w-full h-full object-cover" />
      ) : (
        <svg className="w-5 h-5 text-zinc-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
        </svg>
      )}
    </div>
  );
}

function WinnerCard({ row }: { row: AdSetRow }) {
  return (
    <div className="bg-green-950/30 border border-green-700/40 rounded-xl px-3 py-2.5 flex items-center gap-3">
      <ThumbnailBox url={row.thumbnail_url} accent="border-green-800/60" />
      <div className="flex-1 min-w-0">
        <div className="flex items-start justify-between gap-2 mb-1">
          <p className="text-white text-xs font-semibold leading-snug line-clamp-2 flex-1" title={row.adSetName}>{row.adSetName}</p>
          <span className="text-base font-bold text-green-400 leading-none shrink-0">{formatROAS(row.roas)}</span>
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className={`text-xs font-medium px-1.5 py-0.5 rounded-full ${outcomeColor(row.outcome)}`}>{row.outcome}</span>
          <span className="text-xs text-zinc-500">
            {row.purchases > 0 ? `${row.purchases} purchases · ` : ''}{formatCurrency(row.spend)} spent
          </span>
        </div>
      </div>
    </div>
  );
}

function LoserCard({ row }: { row: AdSetRow }) {
  return (
    <div className="bg-red-950/30 border border-red-700/40 rounded-xl px-3 py-2.5 flex items-center gap-3">
      <ThumbnailBox url={row.thumbnail_url} accent="border-red-800/60" />
      <div className="flex-1 min-w-0">
        <div className="flex items-start justify-between gap-2 mb-1">
          <p className="text-white text-xs font-semibold leading-snug line-clamp-2 flex-1" title={row.adSetName}>{row.adSetName}</p>
          <span className="text-base font-bold text-red-400 leading-none shrink-0">{formatROAS(row.roas)}</span>
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className={`text-xs font-medium px-1.5 py-0.5 rounded-full ${outcomeColor(row.outcome)}`}>{row.outcome}</span>
          <span className="text-xs text-zinc-500">
            {formatCurrency(row.spend)} spent{row.cpa > 0 ? ` · ${formatCurrency(row.cpa)} CPA` : ''}
          </span>
        </div>
      </div>
    </div>
  );
}

function WinnersLosersPanel({ rows }: { rows: AdSetRow[] }) {
  const winners = rows
    .filter(r => r.outcome === 'PRO Winner' || r.outcome === 'RTG Winner')
    .sort((a, b) => b.roas - a.roas)
    .slice(0, 5);

  const losers = rows
    .filter(r => r.outcome === 'Loser - High CPA')
    .sort((a, b) => b.spend - a.spend)
    .slice(0, 5);

  if (winners.length === 0 && losers.length === 0) return null;

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
      {winners.length > 0 && (
        <div>
          <h3 className="text-xs font-semibold text-zinc-400 uppercase tracking-wide mb-3 flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-green-400 inline-block"></span>
            Top Winners
          </h3>
          <div className="space-y-2">
            {winners.map(row => <WinnerCard key={row.id} row={row} />)}
          </div>
        </div>
      )}
      {losers.length > 0 && (
        <div>
          <h3 className="text-xs font-semibold text-zinc-400 uppercase tracking-wide mb-3 flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-red-400 inline-block"></span>
            Top Losers
          </h3>
          <div className="space-y-2">
            {losers.map(row => <LoserCard key={row.id} row={row} />)}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Weekly Narrative Summary ─────────────────────────────────────────────────

function WeeklySummaryPanel({ rows, thresholds, accountName, accountId, dateLabel, summary, onSummaryChange }: {
  rows: AdSetRow[];
  thresholds: ThresholdSettings;
  accountName?: string;
  accountId?: string;
  dateLabel?: string;
  summary: string;
  onSummaryChange: (s: string) => void;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const copyToClipboard = async () => {
    await navigator.clipboard.writeText(summary);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const generate = async () => {
    if (loading) {
      abortRef.current?.abort();
      return;
    }
    onSummaryChange('');
    setError('');
    setCopied(false);
    setLoading(true);
    abortRef.current = new AbortController();

    // All rows sorted by spend — no truncation
    const sorted = [...rows].sort((a, b) => b.spend - a.spend);

    const dataBlock = sorted.map(r =>
      `${r.adSetName} (${r.campaignName}): spend $${r.spend.toFixed(0)}, revenue $${r.revenue.toFixed(0)}, ROAS ${(r.roas * 100).toFixed(0)}%, ${r.purchases} purchases, CPA ${r.cpa > 0 ? '$' + r.cpa.toFixed(0) : 'N/A'}, outcome: ${r.outcome}`
    ).join('\n');

    const accountLine = accountName ? ` for ${accountName}` : '';
    const dateLine = dateLabel ? ` over ${dateLabel}` : '';

    const systemPrompt =
      'You are a senior strategist at a boutique performance media agency. You know this account deeply. Your voice is confident, direct, and insider — like a smart colleague writing a quick brief, not a consultant writing a report. No asterisks, no markdown, no corporate language. Use plain text only. The two section labels are "Insights:" and "Next Steps:" — nothing else gets a label or header.';

    const userPrompt =
      `Write a weekly performance update${accountLine}${dateLine} using exactly this structure:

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
          clientContext: getClientContext(accountId),
          accountId,
          accountName,
          dateLabel,
          keyDates: accountId ? getKeyDates(accountId) : undefined,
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
        onSummaryChange(accumulated);
      }
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="bg-zinc-900 border border-violet-500/30 rounded-2xl overflow-hidden shadow-lg shadow-violet-950/20">
      {/* Hero header */}
      <div className="bg-gradient-to-r from-violet-950/60 to-zinc-900 border-b border-violet-500/20 px-6 py-4 flex items-center justify-between flex-wrap gap-3">
        <div>
          <div className="flex items-center gap-2 mb-0.5">
            <span className="w-2 h-2 rounded-full bg-violet-400 inline-block"></span>
            <h2 className="text-base font-bold text-white tracking-tight">Weekly Narrative Summary</h2>
          </div>
          <p className="text-xs text-violet-300/70 ml-4">
            Based on {rows.length} ad sets{accountName ? ` · ${accountName}` : ''}{dateLabel ? ` · ${dateLabel}` : ''}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {summary && !loading && (
            <>
              <button
                onClick={copyToClipboard}
                className={`text-xs px-3 py-1.5 rounded-lg font-medium transition-all ${
                  copied ? 'bg-green-700 text-green-100' : 'bg-zinc-700 hover:bg-zinc-600 text-zinc-300'
                }`}
              >
                {copied ? 'Copied!' : 'Copy'}
              </button>
              <button
                onClick={() => window.print()}
                className="text-xs px-3 py-1.5 rounded-lg font-medium bg-zinc-700 hover:bg-zinc-600 text-zinc-300 transition-colors"
              >
                Save as PDF
              </button>
            </>
          )}
          <button
            onClick={generate}
            className={`text-sm px-4 py-1.5 rounded-lg font-semibold transition-colors ${
              loading
                ? 'bg-red-700 hover:bg-red-600 text-white'
                : 'bg-violet-600 hover:bg-violet-500 text-white'
            }`}
          >
            {loading ? 'Stop' : summary ? 'Regenerate' : 'Generate Summary'}
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="px-6 py-5">
        {error && <p className="text-red-400 text-sm">{error}</p>}

        {!summary && !loading && !error && (
          <p className="text-zinc-500 text-sm">
            Generate a client-ready weekly narrative — insights, wins, and next steps from Claude.
          </p>
        )}

        {(summary || loading) && (
          <div className="text-sm text-zinc-100 leading-relaxed whitespace-pre-wrap">
            {summary}
            {loading && (
              <span className="inline-block w-1.5 h-4 bg-violet-400 ml-0.5 animate-pulse rounded-sm align-text-bottom" />
            )}
          </div>
        )}
      </div>

      {/* Hidden print target */}
      {summary && (
        <div id="print-summary" style={{ display: 'none' }}>
          <h2>Weekly Summary{accountName ? ` — ${accountName}` : ''}{dateLabel ? ` (${dateLabel})` : ''}</h2>
          {summary}
        </div>
      )}
    </div>
  );
}

export default function AIAnalysis({ data, thresholds, weeklyNarrative, onWeeklyNarrativeChange }: AIAnalysisProps) {
  const rows = data.current;

  if (rows.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-zinc-500 gap-3">
        <svg className="w-12 h-12 opacity-30" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
        </svg>
        <p className="text-lg font-medium">No data loaded</p>
        <p className="text-sm">Load data from the Load Data tab to see your AI Snapshot.</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <WeeklySummaryPanel rows={rows} thresholds={thresholds} accountName={data.accountName} accountId={data.accountId} dateLabel={data.dateLabel} summary={weeklyNarrative} onSummaryChange={onWeeklyNarrativeChange} />
      <WinnersLosersPanel rows={rows} />
      <AnomalyAlertsPanel rows={rows} />
    </div>
  );
}
