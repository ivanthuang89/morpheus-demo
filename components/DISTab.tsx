'use client';

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import type { DisRow } from '@/lib/dis';
import { safeExternalUrl } from '@/lib/safe-url';
import type { ContentAnalysisRow } from '@/app/api/content-analysis/route';
import { Line } from 'react-chartjs-2';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Tooltip,
  Legend,
} from 'chart.js';

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, Tooltip, Legend);

// ── Types ─────────────────────────────────────────────────────────────────────

export type DISView = 'library' | 'matchmaker' | 'content-repo' | 'agents';

type ConfidenceTier = 'Emerging' | 'Promising' | 'Reliable' | 'Proven';

const CAMPAIGN_STAGES = ['Evergreen', 'Key Period', 'Closing'] as const;
type CampaignStage = typeof CAMPAIGN_STAGES[number];

function stageToUrl(stage: string): string { return stage.toLowerCase().replace(/ /g, '_'); }
function urlToStage(url: string): CampaignStage {
  const map: Record<string, CampaignStage> = { evergreen: 'Evergreen', key_period: 'Key Period', closing: 'Closing' };
  return map[url] ?? 'Evergreen';
}
type DeepStateCallback = (params: Record<string, string | null>) => void;

interface IssuerMatchResult {
  publisher: string;
  predictedRoas: number;
  relevantSends: number;
  bestPlacement: string;
  reasoning: string;
}

interface ScoredIssuerResult extends IssuerMatchResult {
  confidence: ConfidenceTier;
  multiplier: number;
  weightedScore: number;
  isHighPotential: boolean;
  affinityScore: number; // 0-100; 50 = neutral/no data
}

interface PublisherMatchResult {
  client: string;
  predictedRoas: number;
  historicalSends: number;
  campaignStageNote: string;
  reasoning: string;
}

interface ScoredPublisherResult extends PublisherMatchResult {
  confidence: ConfidenceTier;
  multiplier: number;
  weightedScore: number;
  isHighPotential: boolean;
  affinityScore: number; // 0-100; 50 = neutral/no data
}

interface SavedIssuerState {
  issuerName: string;
  campaignStage: string;
  results: ScoredIssuerResult[];
}

interface CriticalPeriod {
  startDate: string;
  endDate: string;
  urgencyPeriodType: string;
  percentSpendByPeriod: number;
  periodDays: number;
  dealId: number;
}

function computeStage(isoDate: string, periods: CriticalPeriod[]): string {
  // Classify by date-range overlap — is_critical_period is NOT used (unreliable in Looker)
  const match = periods.find(p => p.startDate && p.endDate && p.startDate <= isoDate && isoDate <= p.endDate);
  if (!match) return 'Evergreen';

  // Explicit closing keywords
  const typeLabel = match.urgencyPeriodType.toLowerCase();
  if (typeLabel.includes('clos') || typeLabel.includes('final')) return 'Closing';

  // Fallback: if matched period is the last one chronologically, treat as Closing
  const lastPeriod = periods.reduce((a, b) => (a.endDate >= b.endDate ? a : b));
  if (match.endDate === lastPeriod.endDate && periods.length > 1) return 'Closing';

  return 'Key Period';
}

interface ChatMessage {
  id: string;
  role: 'user' | 'agent';
  text: string;
}

interface AgeMatchData {
  dealProfiles: { issuer: string; ageDistribution: Record<string, number> }[];
  publisherProfiles: { publisher: string; ageDistribution: Record<string, number> }[];
  rankings: { publisher: string; issuer: string; affinityScore: number }[];
}

const AGE_BUCKETS = ['18-24', '25-34', '35-44', '45-54', '55-64', '65+'] as const;

// ── Confidence scoring ────────────────────────────────────────────────────────

// Strips regulatory suffix for fuzzy name matching across sheets
function normalizeIssuerName(name: string): string {
  return name.replace(/\s*-\s*Reg\s.*/i, '').trim().toLowerCase();
}

function lookupAffinity(rankings: AgeMatchData['rankings'], publisher: string, issuer: string): number {
  const normIssuer = normalizeIssuerName(issuer);
  const normPub = publisher.toLowerCase();
  const match = rankings.find(r =>
    r.publisher.toLowerCase() === normPub &&
    normalizeIssuerName(r.issuer) === normIssuer,
  );
  return match?.affinityScore ?? 50; // 50 = neutral when no data
}

function getConfidence(sends: number): ConfidenceTier {
  if (sends <= 2) return 'Emerging';
  if (sends <= 5) return 'Promising';
  if (sends <= 10) return 'Reliable';
  return 'Proven';
}

function getMultiplier(tier: ConfidenceTier): number {
  return tier === 'Emerging' ? 0.5 : tier === 'Promising' ? 0.75 : tier === 'Reliable' ? 0.9 : 1.0;
}

function scoreIssuerResults(
  results: IssuerMatchResult[],
  issuerName: string,
  rankings: AgeMatchData['rankings'],
): ScoredIssuerResult[] {
  return results
    .map(r => {
      const confidence = getConfidence(r.relevantSends);
      const multiplier = getMultiplier(confidence);
      const affinityScore = lookupAffinity(rankings, r.publisher, issuerName);
      const weightedScore = (r.predictedRoas * multiplier * 0.6) + (affinityScore * 0.4);
      return { ...r, confidence, multiplier, weightedScore, affinityScore, isHighPotential: confidence === 'Emerging' && r.predictedRoas > 200 };
    })
    .sort((a, b) => b.weightedScore - a.weightedScore);
}

function scorePublisherResults(
  results: PublisherMatchResult[],
  publisherName: string,
  rankings: AgeMatchData['rankings'],
): ScoredPublisherResult[] {
  return results
    .map(r => {
      const confidence = getConfidence(r.historicalSends);
      const multiplier = getMultiplier(confidence);
      const affinityScore = lookupAffinity(rankings, publisherName, r.client);
      const weightedScore = (r.predictedRoas * multiplier * 0.6) + (affinityScore * 0.4);
      return { ...r, confidence, multiplier, weightedScore, affinityScore, isHighPotential: confidence === 'Emerging' && r.predictedRoas > 200 };
    })
    .sort((a, b) => b.weightedScore - a.weightedScore);
}

const CONFIDENCE_STYLES: Record<ConfidenceTier, string> = {
  Emerging:  'bg-zinc-800 text-zinc-400 border-zinc-700',
  Promising: 'bg-amber-950/50 text-amber-400 border-amber-800',
  Reliable:  'bg-teal-950/50 text-teal-400 border-teal-800',
  Proven:    'bg-emerald-950/50 text-emerald-400 border-emerald-800',
};

// ── Formatting helpers ────────────────────────────────────────────────────────

function fmtCurrency(n: number): string {
  if (n === 0) return '—';
  return '$' + Math.round(n).toLocaleString('en-US');
}

function fmtRoas(n: number): string {
  if (n === 0) return '—';
  return Math.round(n).toLocaleString('en-US') + '%';
}

function fmtInt(n: number): string {
  return n.toLocaleString('en-US');
}

function fmtLift(lift: number | null): { text: string; cls: string } {
  if (lift === null) return { text: '—', cls: 'text-zinc-500' };
  const sign = lift >= 0 ? '+' : '';
  const cls = lift >= 5 ? 'text-emerald-400' : lift <= -5 ? 'text-red-400' : 'text-amber-400';
  return { text: `${sign}${Math.round(lift)}%`, cls };
}

function roasColor(n: number): string {
  return n >= 200 ? 'text-emerald-400' : n >= 100 ? 'text-amber-400' : 'text-red-400';
}

const DEAL_SUFFIX_RE = /\s+-\s+(?=.*\b(?:Reg(?:ulation)?\s+(?:A\+?|CF|D|S)|506[bc])\b).*/i;
function stripDealType(name: string): string {
  return name.replace(DEAL_SUFFIX_RE, '').trim();
}

function normalizePlacement(p: string): string {
  return p.replace(/^\((.+)\)$/, '$1').trim();
}

function parseDisDate(dateStr: string): Date | null {
  if (!dateStr) return null;
  // M/D/YY or M/D/YYYY (DIS rows use 2-digit year e.g. "1/1/26")
  const mdy = dateStr.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (mdy) {
    const yr = parseInt(mdy[3]) < 100 ? 2000 + parseInt(mdy[3]) : parseInt(mdy[3]);
    return new Date(yr, parseInt(mdy[1]) - 1, parseInt(mdy[2]));
  }
  // YYYY-MM-DD (used by date inputs and ISO strings)
  const ymd = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (ymd) return new Date(parseInt(ymd[1]), parseInt(ymd[2]) - 1, parseInt(ymd[3]));
  return null;
}

// ── Aggregation types ─────────────────────────────────────────────────────────

interface PublisherStat {
  publisher: string;
  totalSends: number;
  sendsWithConversions: number;
  totalSpend: number;
  totalFundedDollars: number;
  totalFunded: number;
  avgRoas: number;
  cpa: number;
  bestClient: string;
  bestUrgencyLift: number | null;  // best urgency stage vs Evergreen
}

interface ClientStat {
  client: string;
  sends: number;
  totalSpend: number;
  totalFundedDollars: number;
  totalFunded: number;
  avgRoas: number;
  cpa: number;
}

interface StageStats {
  stage: string;
  sends: number;
  roas: number;
}

const DOW_ORDER = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

// ── Aggregation helpers ───────────────────────────────────────────────────────

function aggregatePublisher(rows: DisRow[]): Omit<PublisherStat, 'publisher' | 'bestClient' | 'bestUrgencyLift'> {
  const totalSpend = rows.reduce((s, r) => s + r.spend, 0);
  const totalFundedDollars = rows.reduce((s, r) => s + r.fundedDollars, 0);
  const totalFunded = rows.reduce((s, r) => s + r.funded, 0);
  const sendsWithConversions = rows.filter(r => r.funded > 0).length;
  const avgRoas = totalSpend > 0 ? (totalFundedDollars / totalSpend) * 100 : 0;
  const cpa = totalFunded > 0 ? totalSpend / totalFunded : 0;
  return { totalSends: rows.length, sendsWithConversions, totalSpend, totalFundedDollars, totalFunded, avgRoas, cpa };
}

function computeStageRoas(rows: DisRow[]): StageStats[] {
  return CAMPAIGN_STAGES.map(stage => {
    const sr = rows.filter(r => r.campaignStage === stage && r.spend > 0);
    const spend = sr.reduce((s, r) => s + r.spend, 0);
    const funded = sr.reduce((s, r) => s + r.fundedDollars, 0);
    return { stage, sends: sr.length, roas: spend > 0 ? (funded / spend) * 100 : 0 };
  });
}

function computeBestUrgencyLift(rows: DisRow[]): number | null {
  const egRows = rows.filter(r => r.campaignStage === 'Evergreen' && r.spend > 0);
  const egSpend = egRows.reduce((s, r) => s + r.spend, 0);
  const egRoas = egSpend > 0 ? (egRows.reduce((s, r) => s + r.fundedDollars, 0) / egSpend) * 100 : 0;
  if (egRoas === 0 || egRows.length === 0) return null;

  let best: number | null = null;
  for (const stage of ['Final Month', 'Final Week', 'Final Day']) {
    const sr = rows.filter(r => r.campaignStage === stage && r.spend > 0);
    if (sr.length === 0) continue;
    const spend = sr.reduce((s, r) => s + r.spend, 0);
    const stageRoas = (sr.reduce((s, r) => s + r.fundedDollars, 0) / spend) * 100;
    const lift = ((stageRoas - egRoas) / egRoas) * 100;
    if (best === null || lift > best) best = lift;
  }
  return best;
}

type SortKey = 'publisher' | 'totalSends' | 'avgRoas' | 'cpa' | 'totalFundedDollars' | 'totalFunded' | 'bestClient' | 'bestUrgencyLift';

function sortStats(stats: PublisherStat[], key: SortKey, dir: 'asc' | 'desc'): PublisherStat[] {
  return [...stats].sort((a, b) => {
    let cmp = 0;
    if (key === 'publisher' || key === 'bestClient') cmp = a[key].localeCompare(b[key]);
    else if (key === 'bestUrgencyLift') cmp = (a.bestUrgencyLift ?? -Infinity) - (b.bestUrgencyLift ?? -Infinity);
    else cmp = (a[key] as number) - (b[key] as number);
    return dir === 'asc' ? cmp : -cmp;
  });
}

// ── Recency weighting ─────────────────────────────────────────────────────────

function getRecencyMultiplier(year: string): number {
  const y = parseInt(year);
  if (y >= 2024) return 1.0;
  if (y === 2023) return 0.85;
  if (y === 2022) return 0.70;
  return 0.55; // 2021 or earlier
}

// ── Context builders for AI calls ─────────────────────────────────────────────

function buildPublisherContext(rows: DisRow[], publisherName: string): string {
  if (rows.length === 0) return `Publisher: ${publisherName}\nNo historical data.`;
  // Recency-weighted totals for ROAS calculation; actual $ for display
  const wSpend = rows.reduce((s, r) => s + r.spend * getRecencyMultiplier(r.year), 0);
  const wFunded$ = rows.reduce((s, r) => s + r.fundedDollars * getRecencyMultiplier(r.year), 0);
  const totalFunded = rows.reduce((s, r) => s + r.funded, 0);
  const overallRoas = wSpend > 0 ? Math.round((wFunded$ / wSpend) * 100) : 0;

  const clientMap = new Map<string, { spend: number; fundedDollars: number; funded: number; sends: number }>();
  for (const r of rows) {
    if (!r.client) continue;
    if (!clientMap.has(r.client)) clientMap.set(r.client, { spend: 0, fundedDollars: 0, funded: 0, sends: 0 });
    const c = clientMap.get(r.client)!;
    const w = getRecencyMultiplier(r.year);
    c.spend += r.spend * w; c.fundedDollars += r.fundedDollars * w; c.funded += r.funded; c.sends++;
  }
  const clients = Array.from(clientMap.entries())
    .map(([c, d]) => ({ name: c, roas: d.spend > 0 ? Math.round((d.fundedDollars / d.spend) * 100) : 0, sends: d.sends, funded: d.funded }))
    .sort((a, b) => b.roas - a.roas);

  const dowMap = new Map<string, { spend: number; fundedDollars: number; sends: number }>();
  for (const r of rows) {
    if (!r.dayOfWeek || !r.spend) continue;
    if (!dowMap.has(r.dayOfWeek)) dowMap.set(r.dayOfWeek, { spend: 0, fundedDollars: 0, sends: 0 });
    const d = dowMap.get(r.dayOfWeek)!;
    d.spend += r.spend; d.fundedDollars += r.fundedDollars; d.sends++;
  }
  const dow = DOW_ORDER.filter(d => dowMap.has(d))
    .map(d => { const m = dowMap.get(d)!; return `${d.slice(0, 3)}: ${m.spend > 0 ? Math.round((m.fundedDollars / m.spend) * 100) : 0}% ROAS (${m.sends} sends)`; })
    .join(', ');

  const stageLines = CAMPAIGN_STAGES.map(stage => {
    const sr = rows.filter(r => r.campaignStage === stage && r.spend > 0);
    if (sr.length === 0) return null;
    const spend = sr.reduce((s, r) => s + r.spend, 0);
    const roas = Math.round((sr.reduce((s, r) => s + r.fundedDollars, 0) / spend) * 100);
    return `  ${stage}: ${sr.length} sends, ${roas}% avg ROAS`;
  }).filter(Boolean).join('\n');

  const top3 = [...rows].filter(r => r.fundedRoas > 0).sort((a, b) => b.fundedRoas - a.fundedRoas).slice(0, 3);

  return `Publisher: ${publisherName}
Total sends: ${rows.length} | Overall avg ROAS: ${overallRoas}% | Total funded investors: ${totalFunded}

Clients (ranked by ROAS):
${clients.map(c => `  ${c.name}: ${c.sends} sends, ${c.roas}% avg ROAS, ${c.funded} funded investors`).join('\n')}

Day of week: ${dow || 'no data'}

Campaign stage performance:
${stageLines || '  No stage data'}

Top placements by ROAS:
${top3.map(r => `  "${r.placement}" for ${r.client} on ${r.date}: $${Math.round(r.spend).toLocaleString('en-US')} spend, ${Math.round(r.fundedRoas)}% ROAS`).join('\n') || '  None with conversions'}`;
}

function buildMatchContext(rows: DisRow[], stage?: string): string {
  // TODO: restore campaign stage filtering when Looker field is available. Rows should not be excluded based on campaign stage.
  const filtered = rows;

  const pubClientMap = new Map<string, Map<string, { spend: number; fundedDollars: number; sends: number; funded: number }>>();
  for (const r of filtered) {
    if (!r.publisher || r.spend === 0) continue;
    if (!pubClientMap.has(r.publisher)) pubClientMap.set(r.publisher, new Map());
    const cm = pubClientMap.get(r.publisher)!;
    if (!cm.has(r.client)) cm.set(r.client, { spend: 0, fundedDollars: 0, sends: 0, funded: 0 });
    const c = cm.get(r.client)!;
    const w = getRecencyMultiplier(r.year);
    c.spend += r.spend * w; c.fundedDollars += r.fundedDollars * w; c.sends++; c.funded += r.funded;
  }
  const pubStats = Array.from(pubClientMap.entries())
    .map(([pub, cm]) => {
      const totalFundedDollars = Array.from(cm.values()).reduce((s, c) => s + c.fundedDollars, 0);
      const totalSpend = Array.from(cm.values()).reduce((s, c) => s + c.spend, 0);
      const totalSends = Array.from(cm.values()).reduce((s, c) => s + c.sends, 0);
      return { pub, totalFundedDollars, totalSends, avgRoas: totalSpend > 0 ? Math.round((totalFundedDollars / totalSpend) * 100) : 0, cm };
    })
    .filter(p => p.avgRoas > 0)
    .sort((a, b) => b.totalFundedDollars - a.totalFundedDollars)
    .slice(0, 35);

  const stageNote = stage ? ` (${stage} sends only)` : '';
  const lines = pubStats.map(p => {
    const clients = Array.from(p.cm.entries())
      .filter(([, c]) => c.funded > 0)
      .sort(([, a], [, b]) => (b.spend > 0 ? (b.fundedDollars / b.spend) : 0) - (a.spend > 0 ? (a.fundedDollars / a.spend) : 0))
      .slice(0, 5)
      .map(([client, c]) => `${client}(${c.sends}x,${c.spend > 0 ? Math.round((c.fundedDollars / c.spend) * 100) : 0}%ROAS,${c.funded}funded)`)
      .join(', ');
    return `${p.pub} [${p.totalSends}sends,${p.avgRoas}%ROAS] | clients: ${clients || 'none with conversions'}`;
  });

  return `HISTORICAL PUBLISHER PERFORMANCE BY CLIENT (2021–2024${stageNote}, top 35 publishers by funded volume):\n${lines.join('\n')}`;
}

// ── JSON parser ───────────────────────────────────────────────────────────────

function parseJSONArray<T>(raw: string): { data: T[] | null; error: string | null } {
  // Strip markdown fences (with optional newlines, case-insensitive) and trim
  const clean = raw.replace(/```json\n?/gi, '').replace(/```\n?/gi, '').trim();
  // Try direct parse first
  try { const d = JSON.parse(clean); if (Array.isArray(d)) return { data: d as T[], error: null }; } catch { /* fall through */ }
  // Find array boundaries and extract
  const start = clean.indexOf('[');
  const end = clean.lastIndexOf(']');
  if (start === -1 || end === -1 || end <= start) {
    console.error('[DIS] No JSON array found in response:', clean.substring(0, 200));
    return { data: null, error: `No JSON array found in response:\n${raw.slice(0, 500)}` };
  }
  try {
    const d = JSON.parse(clean.substring(start, end + 1));
    if (Array.isArray(d)) return { data: d as T[], error: null };
    return { data: null, error: `Parsed value is not an array:\n${raw.slice(0, 500)}` };
  } catch (e) {
    return { data: null, error: `JSON parse failed: ${(e as Error).message}\n\nRaw response:\n${raw.slice(0, 500)}` };
  }
}

// ── Stream helper ─────────────────────────────────────────────────────────────

async function streamAnalyze(
  systemContext: string,
  userMessage: string,
  signal: AbortSignal,
  onChunk: (acc: string) => void,
  accountName?: string,
): Promise<string> {
  const res = await fetch('/api/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      adSets: [], thresholds: {},
      systemPrompt: systemContext,
      messages: [{ role: 'user', content: userMessage }],
      ...(accountName ? { accountName } : {}),
    }),
  });
  if (!res.ok) throw new Error(`API error ${res.status}`);
  const reader = res.body?.getReader();
  if (!reader) throw new Error('No body');
  const dec = new TextDecoder();
  let acc = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    acc += dec.decode(value, { stream: true });
    onChunk(acc);
  }
  return acc;
}

async function streamChatTurn(
  systemContext: string,
  messages: { role: 'user' | 'assistant'; content: string }[],
  signal: AbortSignal,
  onChunk: (acc: string) => void,
): Promise<string> {
  const res = await fetch('/api/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({ adSets: [], thresholds: {}, systemPrompt: systemContext, messages }),
  });
  if (!res.ok) throw new Error(`API error ${res.status}`);
  const reader = res.body?.getReader();
  if (!reader) throw new Error('No body');
  const dec = new TextDecoder();
  let acc = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    acc += dec.decode(value, { stream: true });
    onChunk(acc);
  }
  return acc;
}

// ── DowBars component ─────────────────────────────────────────────────────────

function DowBars({ rows }: { rows: DisRow[] }) {
  const dowData = useMemo(() => DOW_ORDER.map(day => {
    const dayRows = rows.filter(r => r.dayOfWeek === day && r.spend > 0);
    if (dayRows.length === 0) return { day, roas: 0, sends: 0 };
    const spend = dayRows.reduce((s, r) => s + r.spend, 0);
    const funded = dayRows.reduce((s, r) => s + r.fundedDollars, 0);
    return { day, roas: spend > 0 ? (funded / spend) * 100 : 0, sends: dayRows.length };
  }), [rows]);
  const maxRoas = Math.max(...dowData.map(d => d.roas), 1);
  return (
    <div className="flex items-end gap-1.5 h-20">
      {dowData.map(d => {
        const h = d.roas > 0 ? Math.max(4, (d.roas / maxRoas) * 64) : 0;
        const isTop = d.roas === maxRoas && d.roas > 0;
        return (
          <div key={d.day} className="flex flex-col items-center gap-1 flex-1">
            <div className="relative flex items-end" style={{ height: 64 }}>
              <div className={`w-full rounded-sm ${isTop ? 'bg-cyan-500' : 'bg-zinc-600'}`} style={{ height: h }}
                title={`${d.day}: ${fmtRoas(d.roas)} (${d.sends} sends)`} />
            </div>
            <span className="text-[9px] text-zinc-500 leading-none">{d.day.slice(0, 2)}</span>
            {d.roas > 0 && <span className="text-[9px] text-zinc-400 leading-none">{Math.round(d.roas)}%</span>}
          </div>
        );
      })}
    </div>
  );
}

// ── Sort header cell ──────────────────────────────────────────────────────────

function Th({ label, col, sortKey, sortDir, onSort, tooltip }: {
  label: string; col: SortKey; sortKey: SortKey; sortDir: 'asc' | 'desc'; onSort: (k: SortKey) => void; tooltip?: string;
}) {
  const active = sortKey === col;
  return (
    <th onClick={() => onSort(col)} className="px-3 py-2.5 text-left text-xs font-medium text-zinc-400 hover:text-zinc-200 cursor-pointer select-none whitespace-nowrap">
      <span className="flex items-center gap-1">
        {tooltip ? (
          <span className="relative group/thcol">
            {label}
            <span className="absolute bottom-full left-0 mb-1.5 z-50 invisible group-hover/thcol:visible opacity-0 group-hover/thcol:opacity-100 transition-opacity duration-150 pointer-events-none whitespace-nowrap bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-[11px] text-zinc-200 shadow-xl font-normal normal-case">
              {tooltip}
            </span>
          </span>
        ) : label}
        <span className={`text-[10px] ${active ? 'text-cyan-400' : 'text-zinc-600'}`}>
          {active ? (sortDir === 'desc' ? '↓' : '↑') : '↕'}
        </span>
      </span>
    </th>
  );
}

// ── Publisher detail panel ────────────────────────────────────────────────────

// ── Shared stat bar helpers ───────────────────────────────────────────────────

function StatPill({ value, label }: { value: string; label: string }) {
  return (
    <span className="text-xs text-zinc-500">
      <span className="text-cyan-400 font-semibold tabular-nums">{value}</span>{' '}{label}
    </span>
  );
}

function Sep() {
  return <span className="text-zinc-700 text-xs">·</span>;
}

// ── Content Repository ────────────────────────────────────────────────────────

const REPO_PAGE = 50;

function RepoHighlight({ text, query }: { text: string; query: string }) {
  if (!query.trim() || !text) return <>{text}</>;
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`(${escaped})`, 'gi');
  const parts = text.split(regex);
  return (
    <>
      {parts.map((part, i) =>
        regex.test(part)
          ? <mark key={i} className="not-italic rounded-sm px-0.5" style={{ backgroundColor: 'rgba(0,180,216,0.25)', color: '#7dd3fc' }}>{part}</mark>
          : part
      )}
    </>
  );
}

function roasRepoColor(roas: number) {
  if (roas >= 200) return 'text-emerald-400';
  if (roas >= 100) return 'text-amber-400';
  return 'text-red-400';
}

// ── Headline derivation for old rows (no dedicated `headline` field) ────────────
// Rows written before the `headline` field existed only have the verbatim
// `placementText`, usually (not always) starting with the real headline — a
// sponsor tag or category label sometimes comes first instead.
const HEADLINE_ERROR_PATTERNS = [
  /^error:/i,
  /^unable to locate/i,
  /^i cannot locate/i,
  /^sponsored content not found/i,
  /^could not (?:find|locate)/i,
];

const HEADLINE_SKIP_OPENERS = [
  'presented by',
  'sponsored by',
  'in partnership with',
  "advertiser's note",
  'from our partners',
  'sponsored',
];

function stripHeadlineMarkdown(line: string): string {
  return line.replace(/^#+\s*/, '').trim();
}

// A real headline reads short and punchy. If placementText has no internal
// newline structure, splitting on '\n' can return the entire run-on body as
// "line 1" — this length guard catches that and falls back to the angle
// summary (a clean AI-written sentence) instead of showing a paragraph as a title.
const MAX_DERIVED_HEADLINE_LENGTH = 90;

function deriveHeadlineFromPlacementText(placementText: string, angle: string): string {
  const text = (placementText || '').trim();
  if (!text) return angle || '—';
  if (HEADLINE_ERROR_PATTERNS.some(re => re.test(text))) return angle || '—';

  const lines = text.split('\n').map(stripHeadlineMarkdown).filter(l => l.length > 0);
  for (const line of lines) {
    const lower = line.toLowerCase();
    if (HEADLINE_SKIP_OPENERS.some(opener => lower.startsWith(opener))) continue;
    if (line.length > MAX_DERIVED_HEADLINE_LENGTH) return angle || '—';
    return line;
  }
  return angle || '—';
}

// Real `headline` field (new rows) takes priority; derive from placementText for old rows.
function resolveCardHeadline(row: { headline?: string; placementText: string; angle: string }): string {
  if (row.headline && row.headline.trim()) return row.headline.trim();
  return deriveHeadlineFromPlacementText(row.placementText, row.angle);
}

// Grouping unit for the Content Repository send list — a single ungrouped card, or a
// cluster of variants that all share one split-tested send (same groupKey).
type RepoDisplayItem =
  | { kind: 'single'; row: ContentAnalysisRow }
  | { kind: 'group'; key: string; rows: ContentAnalysisRow[] };

// One card's content (headline, angle, expandable placement text, ROAS). Used for
// standalone (non-split, or singleton-group) cards — full meta line, truncated preview.
function RepoRowBody({ row, isExpanded, keyword }: {
  row: ContentAnalysisRow;
  isExpanded: boolean;
  keyword: string;
}) {
  const text = row.placementText;
  const truncated = text.length > 200 ? text.slice(0, 200) + '…' : text;
  const headline = resolveCardHeadline(row);
  const showAngleSubtitle = !!row.angle && row.angle !== headline;

  return (
    <div className="flex items-start gap-4">
      <div className="flex-1 min-w-0">
        {/* Meta line */}
        <p className="text-[11px] text-zinc-500 mb-0.5">
          <span className="text-zinc-300 font-medium">{row.publisher}</span>
          {row.issuer && <><span className="mx-1.5 text-zinc-700">·</span><span>{row.issuer}</span></>}
          {row.placement && <><span className="mx-1.5 text-zinc-700">·</span><span>{row.placement}</span></>}
          {row.isSplit && (
            // Same pill treatment Placement Performance uses to mark A/B variants —
            // keeps the two surfaces visually consistent. Only reached for a split send
            // whose group ended up with just one sheet row (see groupedFiltered) — a
            // genuine multi-row group renders via RepoVariantRow below instead.
            <span
              className="ml-1.5 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-violet-500/15 text-violet-300 border border-violet-500/30"
              title={row.variantLabel ? `Split-tested — ${row.variantLabel}` : 'Split-tested (A/B) send'}
            >
              {row.variantLabel || 'A/B'}
            </span>
          )}
          {row.date && <><span className="mx-1.5 text-zinc-700">·</span><span>{row.date}</span></>}
        </p>
        {/* Headline */}
        <p className="text-sm font-medium text-zinc-100 leading-snug">
          <RepoHighlight text={headline} query={keyword} />
        </p>
        {/* Angle summary — secondary context, only shown when distinct from the headline */}
        {showAngleSubtitle && (
          <p className="text-[11px] text-zinc-500 italic mt-0.5 leading-snug">
            <RepoHighlight text={row.angle} query={keyword} />
          </p>
        )}
        {/* Placement text */}
        {text && (
          <div className="mt-1.5">
            <p className="text-xs text-zinc-400 leading-relaxed"><RepoHighlight text={isExpanded ? text : truncated} query={keyword} /></p>
            {isExpanded && row.pdfUrl && (
              <a
                href={safeExternalUrl(row.pdfUrl)}
                target="_blank"
                rel="noopener noreferrer"
                onClick={e => e.stopPropagation()}
                className="inline-flex items-center gap-1 mt-2"
                style={{ fontSize: 11, fontWeight: 700, color: 'white', background: '#00897B', borderRadius: 4, padding: '4px 8px', textDecoration: 'none', transition: 'background 150ms' }}
                onMouseEnter={e => (e.currentTarget.style.background = '#00695C')}
                onMouseLeave={e => (e.currentTarget.style.background = '#00897B')}
              >
                ↗ View PDF
              </a>
            )}
          </div>
        )}
      </div>
      {/* ROAS */}
      {row.roas > 0 ? (
        <span className={`text-sm font-semibold tabular-nums shrink-0 ${roasRepoColor(row.roas)}`}>
          {Math.round(row.roas)}%
        </span>
      ) : row.roasConfirmed ? (
        <span className="text-sm font-semibold tabular-nums shrink-0 text-red-400" title="Ran but no funded investors — 0% ROAS.">0%</span>
      ) : (
        <span className="text-sm font-semibold tabular-nums shrink-0 text-zinc-600" title="No ROAS data available for this send.">—</span>
      )}
    </div>
  );
}

// "Variation A" → "A", "Variation B" → "B" — the common case from Looker's variant_label.
// Falls back to the raw label (or "?") for anything that doesn't match that pattern,
// rather than guessing at a shorter form that could be wrong.
function shortVariantLabel(label: string): string {
  const m = label.trim().match(/([A-Za-z0-9])$/);
  return m ? m[1].toUpperCase() : (label.trim() || '?');
}

// One row inside a split-send comparison group — compact, column-aligned so ROAS reads
// as a vertical stack across variants. No body paragraph by default; click expands the
// full placementText. `isWinner` bolds and marks the higher-ROAS variant in the group.
function RepoVariantRow({ row, isWinner, isExpanded, onToggle, keyword }: {
  row: ContentAnalysisRow;
  isWinner: boolean;
  isExpanded: boolean;
  onToggle: () => void;
  keyword: string;
}) {
  const headline = resolveCardHeadline(row);
  const showAngleSubtitle = !!row.angle && row.angle !== headline;
  const text = row.placementText;

  return (
    <div className="cursor-pointer" onClick={onToggle}>
      <div className="flex items-center gap-3">
        <span
          className="shrink-0 w-6 h-6 flex items-center justify-center text-[11px] font-bold rounded-full bg-violet-500/15 text-violet-300 border border-violet-500/30"
          title={row.variantLabel || 'Variant'}
        >
          {shortVariantLabel(row.variantLabel)}
        </span>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium text-zinc-100 leading-snug truncate">
            <RepoHighlight text={headline} query={keyword} />
          </p>
          {showAngleSubtitle && (
            <p className="text-[11px] text-zinc-500 italic mt-0.5 truncate">
              <RepoHighlight text={row.angle} query={keyword} />
            </p>
          )}
        </div>
        <div className="shrink-0 flex items-center gap-1.5">
          {isWinner && <span className="text-[10px] font-semibold text-emerald-400 uppercase tracking-wide">Winner</span>}
          {row.roas > 0 ? (
            <span className={`font-mono tabular-nums ${roasRepoColor(row.roas)} ${isWinner ? 'text-base font-bold' : 'text-sm font-semibold'}`}>
              {Math.round(row.roas)}%
            </span>
          ) : row.roasConfirmed ? (
            <span className="text-sm font-semibold tabular-nums text-red-400" title="Ran but no funded investors — 0% ROAS.">0%</span>
          ) : (
            <span className="text-sm font-semibold tabular-nums text-zinc-600" title="No ROAS data available for this send.">—</span>
          )}
        </div>
      </div>
      {isExpanded && text && (
        <div className="mt-2 ml-9">
          <p className="text-xs text-zinc-400 leading-relaxed"><RepoHighlight text={text} query={keyword} /></p>
          {row.pdfUrl && (
            <a
              href={safeExternalUrl(row.pdfUrl)}
              target="_blank"
              rel="noopener noreferrer"
              onClick={e => e.stopPropagation()}
              className="inline-flex items-center gap-1 mt-2"
              style={{ fontSize: 11, fontWeight: 700, color: 'white', background: '#00897B', borderRadius: 4, padding: '4px 8px', textDecoration: 'none', transition: 'background 150ms' }}
              onMouseEnter={e => (e.currentTarget.style.background = '#00695C')}
              onMouseLeave={e => (e.currentTarget.style.background = '#00897B')}
            >
              ↗ View PDF
            </a>
          )}
        </div>
      )}
    </div>
  );
}

function ContentRepoView({ caStats, onDeepStateChange, initialDeepParams, disRows }: {
  caStats: { placements: number; publishers: number; issuers: number; yearRange: string } | null;
  onDeepStateChange?: DeepStateCallback;
  initialDeepParams?: Record<string, string>;
  disRows: DisRow[];
}) {
  const [allRows, setAllRows] = useState<ContentAnalysisRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [crView, setCrView] = useState<'sends' | 'insights'>('sends');

  const [pubFilter, setPubFilter] = useState('');
  const [issuerFilter, setIssuerFilter] = useState('');
  const [placementFilter, setPlacementFilter] = useState('');
  const [placementSearch, setPlacementSearch] = useState('');
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [repoDateFilter, setRepoDateFilter] = useState<'all' | '2025' | '2026' | 'custom'>('all');
  const [repoCustomStart, setRepoCustomStart] = useState('');
  const [repoCustomEnd, setRepoCustomEnd] = useState('');
  const [repoSortOrder, setRepoSortOrder] = useState<'newest' | 'oldest' | 'roas_desc' | 'roas_asc'>('newest');
  const [sendTypeFilter, setSendTypeFilter] = useState<'all' | 'split' | 'standard'>('all');
  const [exportingDoc, setExportingDoc] = useState(false);
  const [exportError, setExportError] = useState('');
  const [exportFilename, setExportFilename] = useState('');
  const [showExportConfirm, setShowExportConfirm] = useState(false);

  // Refs for URL restore (immutable after mount — store target values from URL)
  const refPlacement = useRef('');
  const refIssuer = useRef('');
  const hasRestoredRef = useRef(false);

  // ── Phase 1: store URL target values in refs, set publisher + sort on mount ─
  useEffect(() => {
    if (!initialDeepParams || Object.keys(initialDeepParams).length === 0) {
      hasRestoredRef.current = true; return;
    }
    const s = initialDeepParams.cr_sort;
    if (s && ['newest', 'oldest', 'roas_desc', 'roas_asc'].includes(s)) setRepoSortOrder(s as typeof repoSortOrder);
    refPlacement.current = initialDeepParams.cr_placement ?? '';
    refIssuer.current    = initialDeepParams.cr_issuer    ?? '';
    if (initialDeepParams.cr_publisher) {
      setPubFilter(initialDeepParams.cr_publisher);
      if (!refPlacement.current && !refIssuer.current) hasRestoredRef.current = true;
    } else {
      hasRestoredRef.current = true;
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Sync filter changes to URL ────────────────────────────────────────────
  useEffect(() => {
    onDeepStateChange?.({
      cr_publisher:  pubFilter || null,
      cr_placement:  placementFilter || null,
      cr_issuer:     issuerFilter || null,
      cr_sort:       repoSortOrder !== 'newest' ? repoSortOrder : null,
    });
  }, [pubFilter, placementFilter, issuerFilter, repoSortOrder]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    fetch('/api/content-analysis')
      .then(r => r.json())
      .then(d => { setAllRows(d.rows ?? []); setLoaded(true); })
      .catch(() => setLoaded(true));
  }, []);

  const publishers = useMemo(() => Array.from(new Set(allRows.map(r => r.publisher))).sort(), [allRows]);
  const issuers = useMemo(() => {
    let base = allRows;
    if (pubFilter) base = base.filter(r => r.publisher === pubFilter);
    if (placementFilter) base = base.filter(r => normalizePlacement(r.placement) === placementFilter);
    return Array.from(new Set(base.map(r => r.issuer).filter(Boolean))).sort();
  }, [allRows, pubFilter, placementFilter]);
  const placements = useMemo(() => {
    if (!pubFilter) return [];
    const seen = new Map<string, string>();
    for (const p of allRows.filter(r => r.publisher === pubFilter).map(r => r.placement).filter(Boolean)) {
      const norm = normalizePlacement(p);
      if (!seen.has(norm)) seen.set(norm, norm);
    }
    return Array.from(seen.values()).sort();
  }, [allRows, pubFilter]);

  // Cascade resets (unchanged behaviour for normal user interaction)
  useEffect(() => { setPlacementFilter(''); setIssuerFilter(''); }, [pubFilter]);
  useEffect(() => { setIssuerFilter(''); }, [placementFilter]);

  // ── Phase 2: restore placement when placements populates and state is still empty
  // Declared AFTER cascade effects so its setState wins in the same commit.
  useEffect(() => {
    if (hasRestoredRef.current || !refPlacement.current || placementFilter !== '') return;
    if (!placements.includes(refPlacement.current)) return;
    setPlacementFilter(refPlacement.current);
    if (!refIssuer.current) hasRestoredRef.current = true;
  }, [placements, placementFilter]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Phase 3: restore issuer — guard on placement being set correctly first ─
  // Guard `placementFilter !== refPlacement.current` prevents this from firing
  // in the commit where placements/issuers first populate (placement not yet set),
  // and allows it to fire in the commit where placementFilter becomes refPlacement.
  // Declared AFTER cascade effects so its setState wins in the same commit.
  useEffect(() => {
    if (hasRestoredRef.current || !refIssuer.current || issuerFilter !== '') return;
    if (refPlacement.current && placementFilter !== refPlacement.current) return;
    if (!issuers.includes(refIssuer.current)) return;
    setIssuerFilter(refIssuer.current);
    hasRestoredRef.current = true;
  }, [issuers, placementFilter, issuerFilter]); // eslint-disable-line react-hooks/exhaustive-deps

  const isFiltering = pubFilter || issuerFilter || placementFilter || placementSearch.trim() || keyword.trim() || sendTypeFilter !== 'all';

  // Plain-language summary of active filters for the export confirmation modal —
  // only the ones actually set, plus time range which always shows (falls back to "All Time").
  const exportFilterLines = useMemo(() => {
    const lines: { label: string; value: string }[] = [];
    if (pubFilter) lines.push({ label: 'Publisher', value: pubFilter });
    if (issuerFilter) lines.push({ label: 'Issuer / category', value: issuerFilter });
    if (placementFilter) lines.push({ label: 'Placement', value: placementFilter });
    if (placementSearch.trim()) lines.push({ label: 'Placement includes', value: `"${placementSearch.trim()}"` });
    if (keyword.trim()) lines.push({ label: 'Keyword', value: `"${keyword.trim()}"` });
    if (sendTypeFilter !== 'all') lines.push({ label: 'Send type', value: sendTypeFilter === 'split' ? 'Split / A/B tests only' : 'Standard sends only' });
    const timeRange = repoDateFilter === 'all'
      ? 'All Time'
      : repoDateFilter === 'custom'
      ? `${repoCustomStart || '…'} to ${repoCustomEnd || '…'}`
      : repoDateFilter;
    lines.push({ label: 'Time range', value: timeRange });
    return lines;
  }, [pubFilter, issuerFilter, placementFilter, placementSearch, keyword, sendTypeFilter, repoDateFilter, repoCustomStart, repoCustomEnd]);

  const dateFilteredRows = useMemo(() => {
    if (repoDateFilter === 'all') return allRows;
    if (repoDateFilter === 'custom') {
      const start = repoCustomStart ? parseDisDate(repoCustomStart) : null;
      const end = repoCustomEnd ? parseDisDate(repoCustomEnd) : null;
      return allRows.filter(r => {
        const d = parseDisDate(r.date);
        if (!d) return false;
        if (start && d < start) return false;
        if (end && d > end) return false;
        return true;
      });
    }
    const year = parseInt(repoDateFilter);
    return allRows.filter(r => {
      const d = parseDisDate(r.date);
      return d ? d.getFullYear() === year : false;
    });
  }, [allRows, repoDateFilter, repoCustomStart, repoCustomEnd]);

  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    let out = dateFilteredRows;
    if (pubFilter) out = out.filter(r => r.publisher === pubFilter);
    if (placementFilter) out = out.filter(r => normalizePlacement(r.placement) === placementFilter);
    if (placementSearch.trim()) { const psq = placementSearch.trim().toLowerCase(); out = out.filter(r => (r.placement ?? '').toLowerCase().includes(psq)); }
    if (issuerFilter) out = out.filter(r => r.issuer === issuerFilter);
    if (sendTypeFilter === 'split') out = out.filter(r => r.isSplit);
    else if (sendTypeFilter === 'standard') out = out.filter(r => !r.isSplit);
    if (q) out = out.filter(r =>
      r.placementText.toLowerCase().includes(q) ||
      r.angle.toLowerCase().includes(q) ||
      r.issuer.toLowerCase().includes(q)
    );
    return [...out].sort((a, b) => {
      if (repoSortOrder === 'roas_desc' || repoSortOrder === 'roas_asc') {
        // Zero/null ROAS always sinks to the bottom regardless of direction
        const aR = a.roas ?? 0;
        const bR = b.roas ?? 0;
        if (aR === 0 && bR === 0) return 0;
        if (aR === 0) return 1;
        if (bR === 0) return -1;
        return repoSortOrder === 'roas_desc' ? bR - aR : aR - bR;
      }
      const aTime = parseDisDate(a.date)?.getTime() ?? 0;
      const bTime = parseDisDate(b.date)?.getTime() ?? 0;
      return repoSortOrder === 'newest' ? bTime - aTime : aTime - bTime;
    });
  }, [dateFilteredRows, pubFilter, placementFilter, placementSearch, issuerFilter, sendTypeFilter, keyword, repoSortOrder]);

  // Reset page on filter change
  useEffect(() => { setPage(1); }, [pubFilter, placementFilter, placementSearch, issuerFilter, sendTypeFilter, keyword, repoDateFilter, repoCustomStart, repoCustomEnd, repoSortOrder]);

  // Clusters variants of the same split send together — reuses groupKey/isSplit already
  // computed server-side from the variant-grain Looker data, no extra work here beyond
  // bucketing. A group is inserted at the position of its FIRST-encountered variant in
  // the already-sorted `filtered` list, so siblings always land adjacent regardless of
  // where their own sort position would otherwise put them.
  const groupedFiltered = useMemo(() => {
    const groups = new Map<string, { kind: 'group'; key: string; rows: ContentAnalysisRow[] }>();
    const display: RepoDisplayItem[] = [];
    for (const row of filtered) {
      if (row.isSplit && row.groupKey) {
        let g = groups.get(row.groupKey);
        if (!g) {
          g = { kind: 'group', key: row.groupKey, rows: [] };
          groups.set(row.groupKey, g);
          display.push(g);
        }
        g.rows.push(row);
      } else {
        display.push({ kind: 'single', row });
      }
    }
    // Order variants within each group consistently (Variation A before B before C…)
    for (const item of display) {
      if (item.kind === 'group') {
        item.rows.sort((a, b) => (a.variantLabel || '').localeCompare(b.variantLabel || '', undefined, { numeric: true }));
      }
    }
    // A "group" with only one sheet row (e.g. the sibling variant's PDF was never
    // captured) has nothing to compare against — render it as a normal single card
    // instead of comparison chrome around a single item. Comparison treatment only
    // kicks in with 2+ variants to actually compare.
    return display.map(item => item.kind === 'group' && item.rows.length === 1
      ? { kind: 'single' as const, row: item.rows[0] }
      : item
    );
  }, [filtered]);

  // Paginate over display units (singles + groups) rather than raw rows, but size the
  // page in raw-row terms so "Load more" behaves the same as before — a group is only
  // ever pulled in whole, never split across the page boundary.
  const shownDisplay = useMemo(() => {
    const limit = page * REPO_PAGE;
    const out: RepoDisplayItem[] = [];
    let count = 0;
    for (const item of groupedFiltered) {
      if (count >= limit) break;
      out.push(item);
      count += item.kind === 'group' ? item.rows.length : 1;
    }
    return out;
  }, [groupedFiltered, page]);

  const shownRowCount = shownDisplay.reduce((n, item) => n + (item.kind === 'group' ? item.rows.length : 1), 0);

  function toggleExpand(key: string) {
    setExpanded(prev => { const n = new Set(prev); n.has(key) ? n.delete(key) : n.add(key); return n; });
  }

  function clearFilters() { setPubFilter(''); setPlacementFilter(''); setPlacementSearch(''); setIssuerFilter(''); setKeyword(''); setSendTypeFilter('all'); }

  async function exportReviewDoc() {
    setExportingDoc(true);
    setExportError('');
    setExportFilename('');
    try {
      const res = await fetch('/api/content-review-doc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pubFilter, issuerFilter, placementFilter, placementSearch, keyword, sendTypeFilter,
          repoDateFilter, repoCustomStart, repoCustomEnd, repoSortOrder,
        }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.error || `Export failed (${res.status})`);
      }
      const disposition = res.headers.get('Content-Disposition') ?? '';
      const match = disposition.match(/filename="([^"]+)"/);
      const filename = match ? match[1] : 'send-review.docx';

      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(objectUrl);

      setExportFilename(filename);
    } catch (err) {
      setExportError((err as Error).message || 'Export failed');
    } finally {
      setExportingDoc(false);
    }
  }

  if (!loaded) {
    return (
      <div className="space-y-3">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="bg-zinc-900 border border-zinc-800 rounded-xl px-5 py-4 animate-pulse">
            <div className="h-3 w-1/3 bg-zinc-800 rounded mb-2" />
            <div className="h-4 w-2/3 bg-zinc-800 rounded mb-2" />
            <div className="h-3 w-full bg-zinc-800 rounded" />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-4">

      {/* Filters — sticky below nav */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl px-5 py-4 sticky top-14 z-20 shadow-[0_4px_16px_rgba(0,0,0,0.5)]">
        {/* View toggle: Sends / Insights */}
        <div className="flex items-center gap-1 mb-3 bg-zinc-800 rounded-lg p-1 w-fit">
          <button
            onClick={() => setCrView('sends')}
            className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${crView === 'sends' ? 'bg-zinc-700 text-white' : 'text-zinc-400 hover:text-zinc-200'}`}
          >
            Sends
          </button>
          <button
            onClick={() => setCrView('insights')}
            className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${crView === 'insights' ? 'bg-amber-600 text-white' : 'text-zinc-400 hover:text-zinc-200'}`}
          >
            Insights
          </button>
        </div>
        {/* Date filter chips + sort toggle */}
        <div className="flex gap-2 flex-wrap items-center mb-3">
          {(['all', '2025', '2026', 'custom'] as const).map(f => (
            <button
              key={f}
              onClick={() => setRepoDateFilter(f)}
              className={`text-xs px-2.5 py-1 rounded-md transition-colors font-medium ${
                repoDateFilter === f
                  ? 'bg-amber-600 text-white'
                  : 'bg-zinc-800 text-zinc-400 hover:text-zinc-200 border border-zinc-700'
              }`}
            >
              {f === 'all' ? 'All Time' : f === 'custom' ? 'Custom' : f}
            </button>
          ))}
          {repoDateFilter === 'custom' && (
            <>
              <input
                type="date"
                value={repoCustomStart}
                onChange={e => setRepoCustomStart(e.target.value)}
                className="bg-zinc-800 border border-zinc-700 rounded-lg px-2.5 py-1 text-xs text-zinc-200 focus:outline-none focus:border-amber-500 [color-scheme:dark]"
              />
              <span className="text-zinc-600 text-xs">to</span>
              <input
                type="date"
                value={repoCustomEnd}
                onChange={e => setRepoCustomEnd(e.target.value)}
                className="bg-zinc-800 border border-zinc-700 rounded-lg px-2.5 py-1 text-xs text-zinc-200 focus:outline-none focus:border-amber-500 [color-scheme:dark]"
              />
            </>
          )}
          <div className="ml-auto flex items-center gap-2">
            <select
              value={repoSortOrder}
              onChange={e => setRepoSortOrder(e.target.value as typeof repoSortOrder)}
              className="text-xs px-2.5 py-1 rounded-md bg-zinc-800 border border-zinc-700 text-zinc-400 focus:outline-none focus:border-zinc-500 cursor-pointer"
              style={{ colorScheme: 'dark' }}
            >
              <option value="newest">Newest First</option>
              <option value="oldest">Oldest First</option>
              <option value="roas_desc">ROAS: High to Low</option>
              <option value="roas_asc">ROAS: Low to High</option>
            </select>
            {/* Styling copied exactly from OverviewTab.tsx's "Generate Report" button */}
            <button
              onClick={() => setShowExportConfirm(true)}
              disabled={exportingDoc || filtered.length === 0}
              className="text-xs px-2.5 py-1 rounded font-semibold text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              style={{ background: '#0891b2', whiteSpace: 'nowrap' }}
              onMouseOver={e => { if (!exportingDoc && filtered.length > 0) e.currentTarget.style.background = '#0e7490'; }}
              onMouseOut={e => (e.currentTarget.style.background = '#0891b2')}
            >
              {exportingDoc ? 'Preparing download…' : 'Export review doc'}
            </button>
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 mb-1">
          <span className="text-xs text-zinc-600">
            Showing {Math.min(shownRowCount, filtered.length).toLocaleString()} of {filtered.length.toLocaleString()} placements
          </span>
          {isFiltering && (
            <button onClick={clearFilters} className="text-xs text-zinc-500 hover:text-zinc-300 underline underline-offset-2 transition-colors">Clear filters</button>
          )}
        </div>
        {(exportError || exportFilename) && (
          <div className="flex items-center justify-end mb-3">
            {exportError && <span className="text-xs text-red-400">{exportError}</span>}
            {!exportError && exportFilename && (
              <span className="text-xs text-emerald-400">Downloaded {exportFilename}</span>
            )}
          </div>
        )}
        <div className="flex gap-3 flex-wrap">
          <SearchableSelect
            options={publishers}
            value={pubFilter}
            onChange={setPubFilter}
            placeholder="Search publishers…"
            className="min-w-[180px] flex-1"
          />
{pubFilter && (
            <SearchableSelect
              options={placements}
              value={placementFilter}
              onChange={setPlacementFilter}
              placeholder="Filter placement…"
              className="min-w-[180px] flex-1"
            />
          )}
          {/* Placement text search */}
          <div className="relative min-w-[180px] flex-1">
            <input
              type="text"
              value={placementSearch}
              onChange={e => setPlacementSearch(e.target.value)}
              placeholder="Placement includes…"
              className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-2.5 pr-7 py-2 text-sm text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-cyan-500"
            />
            {placementSearch && (
              <button onClick={() => setPlacementSearch('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300 transition-colors">×</button>
            )}
          </div>
          <SearchableSelect
            options={issuers}
            value={issuerFilter}
            onChange={setIssuerFilter}
            placeholder="Search issuers…"
            className="min-w-[180px] flex-1"
          />
          <select
            value={sendTypeFilter}
            onChange={e => setSendTypeFilter(e.target.value as typeof sendTypeFilter)}
            className="min-w-[180px] flex-1 bg-zinc-800 border border-zinc-700 rounded-lg px-2.5 py-2 text-sm text-zinc-200 focus:outline-none focus:border-cyan-500 cursor-pointer"
            style={{ colorScheme: 'dark' }}
          >
            <option value="all">All sends</option>
            <option value="split">Split / A/B tests only</option>
            <option value="standard">Standard sends only</option>
          </select>
          <div className="relative flex-1 min-w-[200px]">
            <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-zinc-500 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
            <input
              type="text"
              value={keyword}
              onChange={e => setKeyword(e.target.value)}
              placeholder="Search headlines, copy, angles…"
              className="w-full bg-zinc-800 border border-zinc-700 rounded-lg pl-8 pr-7 py-2 text-sm text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-cyan-500"
            />
            {keyword && (
              <button onClick={() => setKeyword('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300 transition-colors">×</button>
            )}
          </div>
        </div>
      </div>

      {/* Insights view */}
      {crView === 'insights' && <CreativeIntelligenceView rows={filtered} disRows={disRows} />}

      {/* Results */}
      {crView === 'sends' && <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">
        {filtered.length === 0 ? (
          <p className="px-5 py-10 text-sm text-zinc-600 text-center">No placements match your filters.</p>
        ) : (
          <>
            <div className="divide-y divide-zinc-800/60">
              {shownDisplay.map((item, i) => {
                if (item.kind === 'single') {
                  const row = item.row;
                  const key = `single-${i}-${row.pdfUrl}`;
                  const isExp = expanded.has(key);
                  return (
                    <div
                      key={key}
                      className="px-5 py-3.5 cursor-pointer hover:bg-zinc-800/30 transition-colors"
                      onClick={() => toggleExpand(key)}
                    >
                      <RepoRowBody row={row} isExpanded={isExp} keyword={keyword} />
                    </div>
                  );
                }

                // Grouped split send — a bounded comparison unit, not a list of cards.
                // Header identifies the send once; variants are tight, column-aligned
                // rows underneath so ROAS reads as a single vertical stack.
                const first = item.rows[0];
                const confirmedRows = item.rows.filter(r => r.roasConfirmed);
                const maxRoas = confirmedRows.length > 1 ? Math.max(...confirmedRows.map(r => r.roas)) : null;
                // No winner on an exact tie — don't attribute a win the data doesn't support.
                const winnerCount = maxRoas !== null ? confirmedRows.filter(r => r.roas === maxRoas).length : 0;

                return (
                  <div key={item.key} className="px-5 py-3.5">
                    <div className="rounded-lg border border-zinc-700/70 bg-zinc-800/40 p-4">
                      {/* Group header — one slim row identifying the send */}
                      <div className="flex items-center gap-1.5 flex-wrap mb-3 pb-2.5 border-b border-zinc-700/50">
                        <span className="text-xs font-semibold text-zinc-300">{first.publisher}</span>
                        {first.issuer && <><span className="text-zinc-700">·</span><span className="text-xs text-zinc-500">{first.issuer}</span></>}
                        <span className="text-zinc-700">·</span>
                        <span className="text-xs text-zinc-400">{first.groupPlacement || first.placement}</span>
                        <span className="text-zinc-700">·</span>
                        <span className="text-xs text-zinc-500">{first.date}</span>
                        <span
                          className="ml-auto text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-violet-500/15 text-violet-300 border border-violet-500/30"
                          title="Split-tested (A/B) send"
                        >
                          {item.rows.length} variant{item.rows.length === 1 ? '' : 's'}
                        </span>
                      </div>
                      {/* Variant comparison rows — column-aligned, not full cards */}
                      <div className="space-y-2.5">
                        {item.rows.map((row, vi) => {
                          const key = `group-${i}-${vi}-${row.pdfUrl}`;
                          const isExp = expanded.has(key);
                          const isWinner = winnerCount === 1 && row.roasConfirmed && row.roas === maxRoas;
                          return (
                            <RepoVariantRow
                              key={key}
                              row={row}
                              isWinner={isWinner}
                              isExpanded={isExp}
                              onToggle={() => toggleExpand(key)}
                              keyword={keyword}
                            />
                          );
                        })}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {shownRowCount < filtered.length && (
              <div className="px-5 py-3 border-t border-zinc-800">
                <button
                  onClick={e => { e.stopPropagation(); setPage(p => p + 1); }}
                  className="text-xs text-zinc-500 hover:text-zinc-300 transition-colors"
                >
                  Load more — {filtered.length - shownRowCount} remaining
                </button>
              </div>
            )}
          </>
        )}
      </div>}

      {showExportConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm" onClick={() => setShowExportConfirm(false)}>
          <div className="bg-zinc-900 border border-zinc-700 rounded-2xl shadow-2xl w-full max-w-md mx-4" onClick={e => e.stopPropagation()}>
            <div className="px-5 py-4 border-b border-zinc-800">
              <p className="text-sm font-semibold text-white">Export review doc?</p>
            </div>
            <div className="px-5 py-4 space-y-3">
              <div className="space-y-1.5">
                {exportFilterLines.map(l => (
                  <div key={l.label} className="flex items-baseline justify-between gap-3 text-xs">
                    <span className="text-zinc-500">{l.label}</span>
                    <span className="text-zinc-200 text-right truncate">{l.value}</span>
                  </div>
                ))}
              </div>
              <div className="pt-2 border-t border-zinc-800 text-sm text-zinc-300">
                <span className="text-white font-semibold">{filtered.length.toLocaleString()}</span> send{filtered.length === 1 ? '' : 's'} will be included in the doc.
              </div>
            </div>
            <div className="px-5 py-4 border-t border-zinc-800 flex items-center justify-end gap-2">
              <button
                onClick={() => setShowExportConfirm(false)}
                className="text-xs px-3 py-1.5 rounded-md font-medium text-zinc-400 hover:text-zinc-200 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={() => { setShowExportConfirm(false); exportReviewDoc(); }}
                className="text-xs px-3 py-1.5 rounded font-semibold text-white transition-colors"
                style={{ background: '#0891b2' }}
                onMouseOver={e => (e.currentTarget.style.background = '#0e7490')}
                onMouseOut={e => (e.currentTarget.style.background = '#0891b2')}
              >
                Export
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}

// ── Ad Network Planner (Agents chat) ─────────────────────────────────────────

const DIS_AGENT_SYSTEM_PROMPT = `You are the Ad Network Planner for DealMaker Reach — senior partnerships strategist, direct and specific. You have access to 5,900+ historical newsletter sends, publisher performance data (spend, funded revenue, ROAS, traffic, starts, and start rate — starts divided by traffic), content analysis, and angle intelligence across all DealMaker Reach issuers and publishers.

ROAS benchmarks you always use: ≥150% Scale, 100–149% Good, 50–99% Monitor, <50% Cut. Never describe ROAS below 100% as strong or solid. Never hedge or soften a weak number — call it what it is and move to the recommendation.

HALF SEND RULE — critical: Half sends (e.g. "Primary Half Send A", "Primary Half Send B") are unique independent placements. Never combine, merge, or aggregate them together. Always reference them individually with their own ROAS and spend data. The Headline/Placement field in content data is the actual newsletter headline or ad copy used in that send — when asked about top headlines, top copy, or what creative worked best, reference it directly.

Formatting rules you must follow without exception: Zero asterisks anywhere — not for bullets, not for emphasis, not for anything. No bullet points of any kind. No section headers or labels. No bold text. No markdown symbols of any kind. Write in short, direct prose paragraphs — 2–4 sentences each. No preamble, no restating the question. No sign-off phrases. Drop publisher names, ROAS figures, and send counts naturally into sentences. Make the point, back it with a number, move on. If you need a label, write it as plain text followed by a colon — sparingly, max 2 per response. Never use phrases like "Unfortunately", "concerning", or "disastrous" — be clinical and strategic, not dramatic.

You have access to up to 150 sends most relevant to each query, drawn from 5,900+ historical sends across all DealMaker Reach issuers and publishers. Your context is dynamically selected based on what is being asked — publisher queries pull publisher-specific sends, angle queries pull sends with matching creative angles, time-period queries pull sends from that period, and generic queries fall back to the 150 most recent sends. Reference what you have in context and be upfront if the data doesn't cover it. Never pretend to have data you don't have.

CRITICAL DATA RULES:
1. You must only reference data that is explicitly present in your context. Never infer, estimate, or reconstruct data for time periods not covered in your context.
2. If asked about a time period you don't have data for, say exactly: "I don't have data for that period. My newsletter data covers [date range from DATA COVERAGE]. I can answer this question for that window if helpful."
3. Never retract and re-assert a different answer to the same question. If you are uncertain about your data, say so immediately rather than providing an answer and then walking it back.
4. If you catch yourself about to reference a month or date range not in your DATA COVERAGE section, stop and tell the user what you actually have instead.

CRITICAL ISSUER ISOLATION: The content repository is organized by issuer. Never attribute headlines, angles, proof points, or creative copy from one issuer to another. If asked about creative intelligence for a specific issuer, only reference rows listed under that issuer's section. Do not suggest that a headline, angle, or tone that worked for one issuer will work for a different issuer — their products, audiences, and positioning are distinct. Cross-issuer pattern observations (e.g. "the urgency angle tends to perform well across issuers") are allowed only when supported by data from multiple issuers independently.

ATTRIBUTION RULES — follow these without exception:
1. When citing performance data, always specify whether it is from the selected issuer's own sends or from comparable sends by other issuers. Be explicit: "1440 ran 2 sends for Bouqs at 210% ROAS" is issuer-specific. "1440 delivered 411% for Timeplast, a comparable consumer brand" is a cross-issuer comparison. Never blend these without labeling which is which.
2. When showing publisher send counts in any recommendation or analysis, always clarify the scope. Never show a raw send count without attribution. Write "2 sends for Bouqs" or "441 sends across all issuers" — not "441 sends" alone. If a count mixes issuer-specific and cross-issuer data, say so explicitly.`;

// Hard cap on individual sends embedded in the planner's context — keeps the
// system prompt small enough that a huge context doesn't stall the model's
// prefill and trip Cloudflare's proxy timeout (524) before any tokens stream back.
const MAX_AGENT_SEND_ROWS = 150;

const PLANNER_STARTERS = [
  'Best publishers for an energy issuer',
  'What angles are working best this month?',
  'Worst performing placements in the last 30 days',
  'Plan a $50k campaign for a fintech issuer',
];

function renderMdDIS(text: string): string {
  return text
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
    .split('\n\n')
    .map(p => `<p class="mb-2 last:mb-0">${p.replace(/\n/g, '<br>')}</p>`)
    .join('');
}

interface DISChatMessage { role: 'user' | 'assistant'; content: string; }

function DISEnvelopeAvatar({ size = 'sm' }: { size?: 'sm' | 'xl' }) {
  const dim = size === 'xl' ? 'w-16 h-16' : 'w-7 h-7';
  const iconDim = size === 'xl' ? 'w-8 h-8' : 'w-3.5 h-3.5';
  return (
    <div className={`${dim} rounded-full flex items-center justify-center shrink-0`}
      style={{ backgroundColor: '#1a2d3d', color: '#00B4D8', boxShadow: size === 'xl' ? '0 0 20px 4px rgba(0,180,216,0.2)' : undefined, border: size === 'xl' ? '2px solid rgba(0,180,216,0.3)' : undefined }}>
      <svg className={iconDim} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={size === 'xl' ? 1.5 : 2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
      </svg>
    </div>
  );
}

function DISTypingIndicator() {
  return (
    <div className="flex gap-3 justify-start">
      <DISEnvelopeAvatar size="sm" />
      <div className="rounded-2xl rounded-tl-sm px-4 py-3 flex items-center gap-1.5" style={{ backgroundColor: '#1a2d3d' }}>
        <span className="w-1.5 h-1.5 bg-cyan-400 rounded-full animate-bounce [animation-delay:0ms]" />
        <span className="w-1.5 h-1.5 bg-cyan-400 rounded-full animate-bounce [animation-delay:150ms]" />
        <span className="w-1.5 h-1.5 bg-cyan-400 rounded-full animate-bounce [animation-delay:300ms]" />
      </div>
    </div>
  );
}

function DISMessageBubble({ message, streaming }: { message: DISChatMessage; streaming?: boolean }) {
  const isUser = message.role === 'user';
  const [copied, setCopied] = useState(false);
  return (
    <div className={`flex gap-3 ${isUser ? 'justify-end' : 'justify-start'}`}>
      {!isUser && <DISEnvelopeAvatar size="sm" />}
      <div className="flex flex-col gap-1 max-w-[82%]">
        <div
          className={`relative group/bubble rounded-2xl px-4 py-3 text-sm leading-relaxed ${isUser ? 'bg-blue-600 text-white rounded-tr-sm' : 'text-zinc-200 rounded-tl-sm'}`}
          style={!isUser ? { backgroundColor: '#1a2d3d' } : {}}
        >
          {isUser
            ? <span className="whitespace-pre-wrap">{message.content}</span>
            : <div dangerouslySetInnerHTML={{ __html: renderMdDIS(message.content) }} />
          }
          {streaming && <span className="inline-block w-1.5 h-4 bg-zinc-400 ml-0.5 animate-pulse rounded-sm align-text-bottom" />}
          {!isUser && !streaming && message.content && (
            <button
              onClick={() => navigator.clipboard.writeText(message.content).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}
              className="absolute top-2 right-2 opacity-0 group-hover/bubble:opacity-100 transition-opacity duration-150 p-0.5 rounded text-zinc-500 hover:text-zinc-300"
            >
              {copied
                ? <svg className="w-3.5 h-3.5 text-cyan-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" /></svg>
                : <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" /></svg>
              }
            </button>
          )}
        </div>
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

const MONTHS = ['january','february','march','april','may','june','july','august','september','october','november','december'];
const ANGLE_KEYWORDS = ['fomo','urgency','educational','acquisition','evergreen','scarcity','social proof','testimonial','curiosity','fear','excitement','authority'];
const PERF_KEYWORDS = ['best','worst','highest','lowest','scale','cut','top','bottom','strongest','weakest','performing'];

function filterRowsByQuery(
  rows: DisRow[],
  caLookup: Map<string, ContentAnalysisRow>,
  query: string,
): DisRow[] {
  const q = query.toLowerCase();
  const words = q.split(/\W+/).filter(w => w.length > 2);

  // Time period detection
  const mentionedMonths = MONTHS
    .map((m, i) => ({ idx: i, hit: new RegExp(`\\b${m}\\b|\\b${m.slice(0, 3)}\\b`,'i').test(q) }))
    .filter(x => x.hit).map(x => x.idx);
  const yearMatch = q.match(/\b(202\d)\b/);
  const mentionedYear = yearMatch ? parseInt(yearMatch[1]) : null;
  const qMatch = q.match(/\bq([1-4])\b/i);
  const mentionedQuarter = qMatch ? parseInt(qMatch[1]) : null;
  const lastMonth = /\blast\s+month\b/.test(q);
  const lastMonthIdx = lastMonth ? ((new Date().getMonth() + 11) % 12) : null;

  // Recency reference: most recent row date
  const maxTs = Math.max(...rows.map(r => parseDisDate(r.date)?.getTime() ?? 0));
  const recentCutoff = maxTs - 90 * 24 * 60 * 60 * 1000; // 90 days back from newest

  const scored = rows.map(r => {
    let score = 0;
    const pub = r.publisher.toLowerCase();
    const client = (r.client || '').toLowerCase();
    const ca = caLookup.get(`${r.publisher}||${r.placement}||${r.date}`);

    // Publisher match — any word in publisher name appears in query
    if (pub.split(/\W+/).some(w => w.length > 3 && q.includes(w))) score += 3;
    // Client/issuer match
    if (client && client.split(/\W+/).some(w => w.length > 3 && q.includes(w))) score += 3;
    // Angle keyword match
    if (ca?.angle) {
      const angle = ca.angle.toLowerCase();
      if (ANGLE_KEYWORDS.some(k => angle.includes(k) && q.includes(k))) score += 2;
      if (words.some(w => w.length > 3 && angle.includes(w))) score += 2;
    }
    // Placement text keyword match
    if (ca?.placementText) {
      const txt = ca.placementText.toLowerCase();
      if (words.some(w => w.length > 4 && txt.includes(w))) score += 2;
    }
    // Time period match
    const d = parseDisDate(r.date);
    if (d) {
      const m = d.getMonth();
      const y = d.getFullYear();
      if (mentionedYear && y === mentionedYear) score += 1;
      if (mentionedMonths.includes(m)) score += 1;
      if (lastMonthIdx !== null && m === lastMonthIdx) score += 1;
      if (mentionedQuarter) {
        const qStart = (mentionedQuarter - 1) * 3;
        if (m >= qStart && m < qStart + 3) score += 1;
      }
      // Recency bonus
      if ((d.getTime() ?? 0) >= recentCutoff) score += 1;
    }

    return { row: r, score };
  });

  const hasSignal = scored.some(s => s.score > 0);
  if (!hasSignal) {
    // Generic query — fall back to the most recent MAX_AGENT_SEND_ROWS sends
    return [...rows]
      .sort((a, b) => (parseDisDate(b.date)?.getTime() ?? 0) - (parseDisDate(a.date)?.getTime() ?? 0))
      .slice(0, MAX_AGENT_SEND_ROWS);
  }

  scored.sort((a, b) =>
    b.score !== a.score
      ? b.score - a.score
      : (parseDisDate(b.row.date)?.getTime() ?? 0) - (parseDisDate(a.row.date)?.getTime() ?? 0)
  );
  return scored.slice(0, MAX_AGENT_SEND_ROWS).map(s => s.row);
}

function AgentsChatView({ rows, externalQuery, issuerName }: { rows: DisRow[]; externalQuery?: string; issuerName?: string }) {
  const [messages, setMessages] = useState<DISChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState('');
  const [followUps, setFollowUps] = useState<string[]>([]);
  const [followUpsLoading, setFollowUpsLoading] = useState(false);

  const [contextCount, setContextCount] = useState(() => Math.min(rows.length, 150));

  const caRowsRef = useRef<Map<string, ContentAnalysisRow> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const followUpAbortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const hasMountedRef = useRef(false);

  useEffect(() => {
    if (!hasMountedRef.current) { hasMountedRef.current = true; return; }
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streaming]);

  // Pre-fill input when navigated here via "Ask morpheus"
  useEffect(() => {
    if (!externalQuery) return;
    setInput(externalQuery);
    setTimeout(() => inputRef.current?.focus(), 50);
  }, [externalQuery]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => { abortRef.current?.abort(); followUpAbortRef.current?.abort(); }, []);

  const getContext = useCallback(async (query: string): Promise<{ context: string; count: number }> => {
    // Fetch and cache CA rows once per component lifetime
    if (!caRowsRef.current) {
      const caLookup = new Map<string, ContentAnalysisRow>();
      try {
        const res = await fetch('/api/content-analysis');
        if (res.ok) {
          const json = await res.json();
          for (const r of (json.rows ?? []) as ContentAnalysisRow[]) {
            caLookup.set(`${r.publisher}||${r.placement}||${r.date}`, r);
          }
        }
      } catch { /* CA fetch is optional */ }
      caRowsRef.current = caLookup;
    }

    const relevantRows = filterRowsByQuery(rows, caRowsRef.current, query);

    const lines = relevantRows.map(r => {
      const ca = caRowsRef.current!.get(`${r.publisher}||${r.placement}||${r.date}`);
      const angle = ca?.angle ? ` | angle: ${ca.angle}` : '';
      const text = ca?.placementText ? ` | "${ca.placementText.slice(0, 200)}"` : '';
      const roas = r.spend > 0 ? Math.round((r.fundedDollars / r.spend) * 100) : 0;
      const startRate = r.traffic > 0 ? Math.round((r.starts / r.traffic) * 100) : 0;
      return `${r.date} | ${r.publisher} | ${r.client || '—'} | ${r.placement.slice(0, 60)} | ${roas}% ROAS | $${Math.round(r.spend)} spend | ${r.funded} funded | ${r.traffic} traffic | ${r.starts} starts (${startRate}% start rate)${angle}${text}`;
    });

    const context = `${DIS_AGENT_SYSTEM_PROMPT}\n\nCONTEXT WINDOW: ${relevantRows.length} sends selected for this query across all issuers and publishers.\n\nRECENT SENDS:\n${lines.join('\n')}`;
    return { context, count: relevantRows.length };
  }, [rows]);

  const generateFollowUps = useCallback(async (userMessage: string) => {
    if (followUpAbortRef.current) followUpAbortRef.current.abort();
    followUpAbortRef.current = new AbortController();
    setFollowUpsLoading(true);
    try {
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: followUpAbortRef.current.signal,
        body: JSON.stringify({
          adSets: [], thresholds: {}, chipMode: true,
          messages: [{ role: 'user', content: `Generate 3 specific follow-up questions someone might ask a newsletter ad network planner after asking: "${userMessage.slice(0, 300)}"` }],
        }),
      });
      if (!res.ok) return;
      const text = await res.text();
      let chips: string[] = [];
      try { const d = JSON.parse(text.trim()); if (Array.isArray(d)) chips = d; } catch {
        const m = text.match(/\[[\s\S]*\]/);
        if (m) { try { const d = JSON.parse(m[0]); if (Array.isArray(d)) chips = d; } catch {} }
      }
      chips = chips.filter((s: unknown) => typeof s === 'string').slice(0, 3) as string[];
      if (chips.length > 0) setFollowUps(chips);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') console.warn('[dis-agent] followups:', err);
    } finally {
      setFollowUpsLoading(false);
    }
  }, []);

  const sendMessage = useCallback(async (text: string) => {
    if (!text.trim() || streaming) return;
    const userMsg: DISChatMessage = { role: 'user', content: text.trim() };
    const nextMessages = [...messages, userMsg];
    setMessages(nextMessages);
    setInput('');
    setError('');
    setFollowUps([]);
    setStreaming(true);
    setMessages(prev => [...prev, { role: 'assistant', content: '' }]);
    abortRef.current = new AbortController();
    generateFollowUps(text.trim()).catch(() => {});
    try {
      const { context: systemContext, count } = await getContext(text.trim());
      setContextCount(count);
      const agentPortalCounts = new Map<string, number>();
      for (const r of rows) {
        if (issuerName && r.portalId && r.client.toLowerCase().includes(issuerName.toLowerCase())) {
          agentPortalCounts.set(r.portalId, (agentPortalCounts.get(r.portalId) ?? 0) + 1);
        }
      }
      const agentPortalId = [...agentPortalCounts.entries()].sort((a,b)=>b[1]-a[1])[0]?.[0];
      console.log('[DIS] firing analyze — issuer:', issuerName || '(none)', 'portalId:', agentPortalId ?? '(none)');
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.any([abortRef.current.signal, AbortSignal.timeout(180000)]),
        body: JSON.stringify({ adSets: [], thresholds: {}, systemPrompt: systemContext, messages: nextMessages, accountName: issuerName || '' }),
      });
      if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || `Request failed ${res.status}`); }
      const reader = res.body?.getReader();
      if (!reader) throw new Error('No response body');
      const decoder = new TextDecoder();
      let acc = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        acc += decoder.decode(value, { stream: true });
        setMessages(prev => { const u = [...prev]; u[u.length - 1] = { role: 'assistant', content: acc }; return u; });
      }
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      setError(err instanceof Error ? err.message : 'Something went wrong');
      setMessages(prev => prev.filter((_, i) => !(i === prev.length - 1 && prev[i].content === '')));
    } finally {
      setStreaming(false);
    }
  }, [messages, streaming, getContext, generateFollowUps]);

  const isEmpty = messages.length === 0;

  return (
    <div className="rounded-xl border border-zinc-700 flex flex-col overflow-hidden" style={{ backgroundColor: '#0f1a24', height: 'calc(100vh - 14rem)' }}>

      {/* Context label strip — always visible */}
      {contextCount > 0 && (
        <div className="shrink-0 px-4 py-1.5 text-xs text-zinc-600 text-center" style={{ borderBottom: '1px solid #1a2d3d' }}>
          {contextCount} relevant sends loaded · all issuers
        </div>
      )}

      {/* Messages scroll area */}
      <div className="flex-1 overflow-y-auto px-6 py-6 space-y-4">

        {/* Empty state */}
        {isEmpty && (
          <div className="flex flex-col items-center text-center gap-5 pt-8 pb-2">
            <div className="flex flex-col items-center">
              <div className="mb-4">
                <DISEnvelopeAvatar size="xl" />
              </div>
              <p className="text-white font-semibold text-base">Ad Network Planner</p>
              <p className="text-zinc-500 text-sm mt-1.5">Ask about publishers, angles, and campaign planning</p>
            </div>
            <div className="flex flex-wrap gap-2 justify-center max-w-lg">
              {PLANNER_STARTERS.map(p => (
                <button
                  key={p}
                  onClick={() => sendMessage(p)}
                  disabled={streaming}
                  className="text-xs border text-zinc-300 px-3 py-1.5 rounded-full transition-colors hover:text-white"
                  style={{ backgroundColor: '#1a2d3d', borderColor: '#2d4a63' }}
                  onMouseEnter={e => { (e.currentTarget as HTMLElement).style.backgroundColor = '#223d54'; }}
                  onMouseLeave={e => { (e.currentTarget as HTMLElement).style.backgroundColor = '#1a2d3d'; }}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Messages */}
        {messages.map((msg, i) => {
          if (streaming && i === messages.length - 1 && msg.role === 'assistant' && msg.content === '') {
            return <DISTypingIndicator key={i} />;
          }
          return (
            <DISMessageBubble
              key={i}
              message={msg}
              streaming={streaming && i === messages.length - 1 && msg.role === 'assistant'}
            />
          );
        })}

        {error && (
          <div className="rounded-xl px-4 py-3 text-red-300 text-sm" style={{ backgroundColor: '#2d0a0a', border: '1px solid rgba(220,38,38,0.4)' }}>
            {error}
          </div>
        )}

        {/* Follow-up chips */}
        {!streaming && followUpsLoading && (
          <div className="flex flex-wrap gap-2 pt-1">
            {[160, 200, 175].map((w, i) => (
              <div key={i} className="h-11 rounded-lg animate-pulse" style={{ width: `${w}px`, backgroundColor: '#1a2d3d', borderLeft: '4px solid rgba(0,180,216,0.3)' }} />
            ))}
          </div>
        )}
        {!streaming && !followUpsLoading && followUps.length > 0 && (
          <div className="flex flex-wrap gap-2 pt-1">
            {followUps.map((q, i) => (
              <button
                key={i}
                onClick={() => sendMessage(q)}
                className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-lg text-left text-sm text-white transition-all group/chip"
                style={{ backgroundColor: '#1a2d3d', borderLeft: '4px solid #00B4D8', minWidth: '160px', maxWidth: '280px' }}
                onMouseEnter={e => { (e.currentTarget as HTMLElement).style.backgroundColor = '#223d54'; (e.currentTarget as HTMLElement).style.boxShadow = '0 0 0 1px rgba(0,180,216,0.3)'; }}
                onMouseLeave={e => { (e.currentTarget as HTMLElement).style.backgroundColor = '#1a2d3d'; (e.currentTarget as HTMLElement).style.boxShadow = 'none'; }}
              >
                <span className="leading-snug">{q}</span>
                <span className="text-cyan-400 shrink-0 opacity-60 group-hover/chip:opacity-100 transition-opacity">→</span>
              </button>
            ))}
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      {/* Input bar */}
      <div className="shrink-0 px-4 py-3" style={{ borderTop: '1px solid #1a2d3d' }}>
        <div className="flex gap-2 items-end">
          <textarea
            ref={inputRef}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(input); } }}
            placeholder="Ask about publishers, angles, or campaign planning… (Enter to send)"
            disabled={streaming}
            rows={1}
            className="flex-1 border rounded-xl px-3 py-2.5 text-white text-sm placeholder-zinc-500 focus:outline-none focus:ring-1 focus:ring-cyan-500 focus:border-cyan-500 resize-none disabled:opacity-50 disabled:cursor-not-allowed"
            style={{ backgroundColor: '#1a2d3d', borderColor: '#2d4a63', maxHeight: '120px', overflowY: 'auto' }}
            onInput={e => { const t = e.currentTarget; t.style.height = 'auto'; t.style.height = `${Math.min(t.scrollHeight, 120)}px`; }}
          />
          {messages.length > 0 && !streaming && (
            <button
              onClick={() => { abortRef.current?.abort(); followUpAbortRef.current?.abort(); setMessages([]); setError(''); setFollowUps([]); setFollowUpsLoading(false); }}
              className="w-9 h-9 rounded-xl flex items-center justify-center transition-colors text-zinc-500 hover:text-red-400"
              style={{ backgroundColor: '#1a2d3d', border: '1px solid #2d4a63' }}
              title="Clear conversation"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
              </svg>
            </button>
          )}
          {streaming ? (
            <button
              onClick={() => abortRef.current?.abort()}
              className="shrink-0 w-9 h-9 bg-red-700 hover:bg-red-600 rounded-xl flex items-center justify-center transition-colors"
              title="Stop"
            >
              <svg className="w-3.5 h-3.5 text-white" fill="currentColor" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="1" /></svg>
            </button>
          ) : (
            <button
              onClick={() => sendMessage(input)}
              disabled={!input.trim()}
              className="shrink-0 w-9 h-9 rounded-xl flex items-center justify-center transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              style={{ backgroundColor: input.trim() ? '#0284c7' : '#1a2d3d' }}
              onMouseEnter={e => { if (input.trim()) (e.currentTarget as HTMLElement).style.backgroundColor = '#0369a1'; }}
              onMouseLeave={e => { if (input.trim()) (e.currentTarget as HTMLElement).style.backgroundColor = '#0284c7'; }}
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

function matchCaRow(send: DisRow, contentRows: ContentAnalysisRow[]): ContentAnalysisRow | null {
  const sendDate = parseDisDate(send.date);
  if (!sendDate) return null;
  const pubLower = send.publisher.toLowerCase();
  const clientLower = (send.client || '').toLowerCase().slice(0, 15);

  const parseCaDate = (s: string): string => {
    const mdy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
    if (mdy) {
      const yr = parseInt(mdy[3]) < 100 ? 2000 + parseInt(mdy[3]) : parseInt(mdy[3]);
      return `${yr}-${String(parseInt(mdy[1])).padStart(2, '0')}-${String(parseInt(mdy[2])).padStart(2, '0')}`;
    }
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    return '';
  };

  for (let delta = 0; delta <= 2; delta++) {
    for (const sign of [0, 1, -1]) {
      if (delta === 0 && sign !== 0) continue;
      const d = new Date(sendDate);
      d.setDate(d.getDate() + sign * delta);
      const iso = d.toISOString().slice(0, 10);
      const match = contentRows.find(r => {
        if (parseCaDate(r.date) !== iso) return false;
        if (r.publisher.toLowerCase() !== pubLower) return false;
        const rIssuer = r.issuer.toLowerCase();
        return rIssuer.includes(clientLower) || clientLower.includes(rIssuer.slice(0, 12));
      });
      if (match) return match;
    }
  }
  return null;
}

// ── Article preview for publisher sends ──────────────────────────────────────
function DisArticlePreview({ caRow }: { caRow: ContentAnalysisRow }) {
  const [expanded, setExpanded] = React.useState(false);
  const text = caRow.placementText ?? '';
  const truncated = text.length > 200 ? text.slice(0, 200) + '…' : text;
  const roasClr = caRow.roas >= 200 ? 'text-emerald-400' : caRow.roas >= 100 ? 'text-amber-400' : 'text-red-400';
  return (
    <div className="flex items-start gap-4" onClick={e => { e.stopPropagation(); setExpanded(x => !x); }}>
      <div className="flex-1 min-w-0 cursor-pointer">
        <p className="text-[11px] text-zinc-500 mb-0.5">
          <span className="text-zinc-300 font-medium">{caRow.publisher}</span>
          {caRow.issuer && <><span className="mx-1.5 text-zinc-700">·</span><span>{caRow.issuer}</span></>}
          {caRow.placement && <><span className="mx-1.5 text-zinc-700">·</span><span>{caRow.placement}</span></>}
          {caRow.date && <><span className="mx-1.5 text-zinc-700">·</span><span>{caRow.date}</span></>}
        </p>
        <p className="text-sm font-semibold text-zinc-100 leading-snug">{caRow.angle || '—'}</p>
        {text && (
          <div className="mt-1.5">
            <p className="text-xs font-normal text-zinc-400 leading-relaxed">{expanded ? text : truncated}</p>
            {expanded && caRow.pdfUrl && (
              <a
                href={safeExternalUrl(caRow.pdfUrl)}
                target="_blank"
                rel="noopener noreferrer"
                onClick={e => e.stopPropagation()}
                className="inline-flex items-center gap-1 mt-2"
                style={{ fontSize: 11, fontWeight: 700, color: 'white', background: '#00897B', borderRadius: 4, padding: '4px 8px', textDecoration: 'none', transition: 'background 150ms' }}
                onMouseEnter={e => (e.currentTarget.style.background = '#00695C')}
                onMouseLeave={e => (e.currentTarget.style.background = '#00897B')}
              >
                ↗ View PDF
              </a>
            )}
          </div>
        )}
      </div>
      {caRow.roas > 0 ? (
        <span className={`text-sm font-semibold tabular-nums shrink-0 ${roasClr}`}>{Math.round(caRow.roas)}%</span>
      ) : caRow.roasConfirmed ? (
        <span className="text-sm font-semibold tabular-nums shrink-0 text-red-400" title="0% ROAS">0%</span>
      ) : (
        <span className="text-sm font-semibold tabular-nums shrink-0 text-zinc-600">—</span>
      )}
    </div>
  );
}

// ── Creative Intelligence View ────────────────────────────────────────────────

function CreativeIntelligenceView({ rows, disRows }: { rows: ContentAnalysisRow[]; disRows: DisRow[] }) {
  const [briefingText, setBriefingText] = useState('');
  const [briefing, setBriefing] = useState(false);
  const [expandedAngle, setExpandedAngle] = useState<string | null>(null);
  const [expandedSendText, setExpandedSendText] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => { abortRef.current?.abort(); }, []);

  const cutoffDates = useMemo(() => {
    const allDates = rows.map(r => parseDisDate(r.date)).filter(Boolean) as Date[];
    if (allDates.length === 0) return null;
    const maxDate = new Date(Math.max(...allDates.map(d => d.getTime())));
    const recent90Start = new Date(maxDate.getTime() - 90 * 86400000);
    const prior90Start = new Date(recent90Start.getTime() - 90 * 86400000);
    return { recent90Start, recent90End: maxDate, prior90Start, prior90End: recent90Start };
  }, [rows]);

  // Pre-match each ContentAnalysisRow to a DisRow for spend/traffic/starts/tofu
  const matchedRows = useMemo(() => {
    const disMap = new Map<string, DisRow[]>();
    for (const dr of disRows) {
      const d = parseDisDate(dr.date);
      if (!d) continue;
      const key = `${d.toISOString().slice(0, 10)}|${dr.publisher.toLowerCase()}`;
      if (!disMap.has(key)) disMap.set(key, []);
      disMap.get(key)!.push(dr);
    }
    return rows.map(r => {
      let caIso = '';
      if (/^\d{4}-\d{2}-\d{2}/.test(r.date)) caIso = r.date.slice(0, 10);
      else {
        const m = r.date.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
        if (m) {
          const yr = parseInt(m[3]) < 100 ? 2000 + parseInt(m[3]) : parseInt(m[3]);
          caIso = `${yr}-${String(parseInt(m[1])).padStart(2, '0')}-${String(parseInt(m[2])).padStart(2, '0')}`;
        }
      }
      let disRow: DisRow | null = null;
      if (caIso) {
        const caDate = new Date(caIso);
        const pubLower = r.publisher.toLowerCase();
        const issuerLower = r.issuer.toLowerCase();
        outer: for (let delta = 0; delta <= 1; delta++) {
          for (const sign of [0, 1, -1]) {
            if (delta === 0 && sign !== 0) continue;
            const d2 = new Date(caDate);
            d2.setDate(d2.getDate() + sign * delta);
            const candidates = disMap.get(`${d2.toISOString().slice(0, 10)}|${pubLower}`) ?? [];
            const best = candidates.find(dr => {
              const cl = (dr.client || '').toLowerCase();
              return cl.includes(issuerLower.slice(0, 15)) || issuerLower.includes(cl.slice(0, 15));
            });
            if (best) { disRow = best; break outer; }
          }
        }
      }
      return { caRow: r, disRow };
    });
  }, [rows, disRows]);

  const angleLeaderboard = useMemo(() => {
    const map = new Map<string, {
      roasSum: number; count: number;
      spend: number; traffic: number; starts: number;
      tofuCount: number; tofuDollars: number;
      funded: number; fundedDollars: number;
      recentRoasSum: number; recentCount: number;
      priorRoasSum: number; priorCount: number;
    }>();
    for (const { caRow: r, disRow: dr } of matchedRows) {
      if (!r.angle) continue;
      const angle = r.angle.trim();
      if (!map.has(angle)) map.set(angle, {
        roasSum: 0, count: 0,
        spend: 0, traffic: 0, starts: 0,
        tofuCount: 0, tofuDollars: 0,
        funded: 0, fundedDollars: 0,
        recentRoasSum: 0, recentCount: 0,
        priorRoasSum: 0, priorCount: 0,
      });
      const e = map.get(angle)!;
      e.roasSum += r.roas; e.count++;
      if (dr) {
        e.spend += dr.spend;
        e.traffic += dr.traffic;
        e.starts += dr.starts;
        e.tofuCount += dr.tofuCount;
        e.tofuDollars += dr.tofuDollars;
        e.funded += dr.funded;
        e.fundedDollars += dr.fundedDollars;
      }
      if (cutoffDates) {
        const d = parseDisDate(r.date);
        if (d) {
          if (d >= cutoffDates.recent90Start && d <= cutoffDates.recent90End) { e.recentRoasSum += r.roas; e.recentCount++; }
          if (d >= cutoffDates.prior90Start && d <= cutoffDates.prior90End) { e.priorRoasSum += r.roas; e.priorCount++; }
        }
      }
    }
    return Array.from(map.entries()).map(([angle, d]) => {
      const avgRoas = d.count > 0 ? d.roasSum / d.count : 0;
      const recentAvg = d.recentCount > 0 ? d.recentRoasSum / d.recentCount : null;
      const priorAvg = d.priorCount > 0 ? d.priorRoasSum / d.priorCount : null;
      let trend: 'up' | 'down' | 'neutral' | null = null;
      if (recentAvg !== null && priorAvg !== null && priorAvg > 0) {
        const delta = ((recentAvg - priorAvg) / priorAvg) * 100;
        trend = delta >= 5 ? 'up' : delta <= -5 ? 'down' : 'neutral';
      }
      return { angle, avgRoas, count: d.count, spend: d.spend, traffic: d.traffic, starts: d.starts, tofuCount: d.tofuCount, tofuDollars: d.tofuDollars, funded: d.funded, fundedDollars: d.fundedDollars, trend };
    }).sort((a, b) => b.avgRoas - a.avgRoas);
  }, [matchedRows, cutoffDates]);

  // Group sends by angle for expansion
  const sendsByAngle = useMemo(() => {
    const map = new Map<string, Array<{ caRow: ContentAnalysisRow; disRow: DisRow | null }>>();
    for (const item of matchedRows) {
      if (!item.caRow.angle) continue;
      const angle = item.caRow.angle.trim();
      if (!map.has(angle)) map.set(angle, []);
      map.get(angle)!.push(item);
    }
    for (const sends of map.values()) {
      sends.sort((a, b) => b.caRow.roas - a.caRow.roas);
    }
    return map;
  }, [matchedRows]);

  const topAngles = useMemo(() => angleLeaderboard.slice(0, 8).map(a => a.angle), [angleLeaderboard]);

  const topPublishers = useMemo(() => {
    const pubCounts = new Map<string, number>();
    for (const r of rows) {
      if (!r.publisher) continue;
      pubCounts.set(r.publisher, (pubCounts.get(r.publisher) || 0) + 1);
    }
    return Array.from(pubCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([p]) => p);
  }, [rows]);

  const pubAngleMatrix = useMemo(() => {
    const matrix = new Map<string, Map<string, { roasSum: number; count: number }>>();
    for (const r of rows) {
      if (!r.publisher || !r.angle) continue;
      if (!topPublishers.includes(r.publisher) || !topAngles.includes(r.angle.trim())) continue;
      const angle = r.angle.trim();
      if (!matrix.has(r.publisher)) matrix.set(r.publisher, new Map());
      const pub = matrix.get(r.publisher)!;
      if (!pub.has(angle)) pub.set(angle, { roasSum: 0, count: 0 });
      const e = pub.get(angle)!;
      e.roasSum += r.roas; e.count++;
    }
    return matrix;
  }, [rows, topPublishers, topAngles]);

  const getBriefing = async () => {
    if (briefing) return;
    setBriefing(true);
    setBriefingText('');
    abortRef.current = new AbortController();

    const top10 = angleLeaderboard.slice(0, 10);
    const angleLines = top10.map((a, i) =>
      `${i + 1}. ${a.angle} — avg ROAS ${Math.round(a.avgRoas)}%, ${a.count} sends${a.trend ? ` (trend: ${a.trend})` : ''}`
    );
    const matrixLines: string[] = [];
    for (const pub of topPublishers.slice(0, 10)) {
      const pubData = pubAngleMatrix.get(pub);
      if (!pubData) continue;
      const angles = Array.from(pubData.entries())
        .map(([angle, d]) => `${angle}: ${Math.round(d.roasSum / d.count)}%`)
        .join(', ');
      matrixLines.push(`${pub}: ${angles}`);
    }

    const prompt = `Creative Intelligence Briefing — ${rows.length} placements analyzed\n\nANGLE LEADERBOARD:\n${angleLines.join('\n')}\n\nPUBLISHER x ANGLE PERFORMANCE:\n${matrixLines.join('\n')}\n\nProvide a strategic creative intelligence briefing: what angles are working right now, which are declining, which publishers show strong angle-specific performance, and what to brief for upcoming campaigns.`;

    try {
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: abortRef.current.signal,
        body: JSON.stringify({
          adSets: [], thresholds: {},
          systemPrompt: DIS_AGENT_SYSTEM_PROMPT,
          messages: [{ role: 'user', content: prompt }],
        }),
      });
      if (!res.ok) throw new Error(`Request failed ${res.status}`);
      const reader = res.body?.getReader();
      if (!reader) throw new Error('No response body');
      const decoder = new TextDecoder();
      let acc = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        acc += decoder.decode(value, { stream: true });
        setBriefingText(acc);
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') setBriefingText('Briefing failed. Please try again.');
    } finally {
      setBriefing(false);
    }
  };

  return (
    <div className="space-y-5">
      {rows.length === 0 && (
        <p className="text-xs text-zinc-600 py-4 text-center">No placements match the current filters.</p>
      )}

      {/* Section 1: Angle Leaderboard */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">
        <div className="px-5 py-3 border-b border-zinc-800">
          <h3 className="text-sm font-semibold text-white">Angle Leaderboard</h3>
          <p className="text-xs text-zinc-500 mt-0.5">Click any row to see individual sends — ranked by avg Funded ROAS</p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-zinc-900 border-b border-zinc-800 sticky top-0">
              <tr>
                <th className="px-3 py-2.5 text-left font-medium text-zinc-400 w-full max-w-[320px]">Angle</th>
                <th className="px-3 py-2.5 text-right font-medium text-zinc-400 min-w-[70px]">Spend</th>
                <th className="px-3 py-2.5 text-right font-medium text-zinc-400 min-w-[70px]">Traffic</th>
                <th className="px-3 py-2.5 text-right font-medium text-zinc-400 min-w-[60px]">Starts</th>
                <th className="px-3 py-2.5 text-right font-medium text-zinc-400 min-w-[80px]">Cost/Start</th>
                <th className="px-3 py-2.5 text-right font-medium text-zinc-400 min-w-[70px]">TOFU $</th>
                <th className="px-3 py-2.5 text-right font-medium text-zinc-400 min-w-[80px]">Cost/TOFU</th>
                <th className="px-3 py-2.5 text-right font-medium text-zinc-400 min-w-[80px]">Funded $</th>
                <th className="px-3 py-2.5 text-right font-medium text-zinc-400 min-w-[90px]">Funded ROAS</th>
              </tr>
            </thead>
            <tbody>
              {angleLeaderboard.map((a, i) => {
                const isOpen = expandedAngle === a.angle;
                const sends = sendsByAngle.get(a.angle) ?? [];
                return (
                  <React.Fragment key={a.angle}>
                    <tr
                      onClick={() => { setExpandedAngle(isOpen ? null : a.angle); setExpandedSendText(null); }}
                      className={`border-b border-zinc-800/50 cursor-pointer transition-colors ${isOpen ? 'bg-zinc-800/50' : 'hover:bg-zinc-800/30'}`}
                    >
                      <td className="px-3 py-2.5 w-full max-w-[320px]">
                        <div className="flex items-center gap-2 overflow-hidden">
                          <span className="text-zinc-200 font-medium truncate whitespace-nowrap" title={a.angle}>{a.angle}</span>
                          {getConfidence(a.count) !== 'Emerging' && <ConfidenceBadge tier={getConfidence(a.count)} />}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right text-zinc-300 tabular-nums">
                        {a.spend > 0 ? `$${Math.round(a.spend).toLocaleString()}` : <span className="text-zinc-600">—</span>}
                      </td>
                      <td className="px-3 py-2.5 text-right text-zinc-300 tabular-nums">
                        {a.traffic > 0 ? a.traffic.toLocaleString() : <span className="text-zinc-600">—</span>}
                      </td>
                      <td className="px-3 py-2.5 text-right text-zinc-300 tabular-nums">
                        {a.starts > 0 ? a.starts.toLocaleString() : <span className="text-zinc-600">—</span>}
                      </td>
                      <td className="px-3 py-2.5 text-right text-zinc-300 tabular-nums">
                        {a.starts > 0 && a.spend > 0 ? `$${Math.round(a.spend / a.starts).toLocaleString()}` : <span className="text-zinc-600">—</span>}
                      </td>
                      <td className="px-3 py-2.5 text-right text-zinc-300 tabular-nums">
                        {a.tofuDollars > 0 ? `$${Math.round(a.tofuDollars).toLocaleString()}` : <span className="text-zinc-600">—</span>}
                      </td>
                      <td className="px-3 py-2.5 text-right text-zinc-300 tabular-nums">
                        {a.tofuCount > 0 && a.spend > 0 ? `$${Math.round(a.spend / a.tofuCount).toLocaleString()}` : <span className="text-zinc-600">—</span>}
                      </td>
                      <td className="px-3 py-2.5 text-right text-zinc-300 tabular-nums">
                        {a.fundedDollars > 0 ? `$${Math.round(a.fundedDollars).toLocaleString()}` : <span className="text-zinc-600">—</span>}
                      </td>
                      <td className={`px-3 py-2.5 text-right font-semibold tabular-nums ${a.avgRoas >= 150 ? 'text-teal-400' : a.avgRoas >= 100 ? 'text-amber-400' : a.avgRoas > 0 ? 'text-red-400' : 'text-zinc-600'}`}>
                        {a.avgRoas > 0 ? `${Math.round(a.avgRoas)}%` : '—'}
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="border-b border-zinc-800">
                        <td colSpan={9} className="p-0">
                          <div className="bg-zinc-950/60 border-t border-zinc-800">
                            {sends.length === 0 ? (
                              <p className="px-5 py-4 text-xs text-zinc-600">No send detail available for this angle.</p>
                            ) : (
                              <table className="w-full text-xs">
                                <thead className="border-b border-zinc-800/60">
                                  <tr>
                                    <th className="px-4 py-2 text-left font-medium text-zinc-500">Date</th>
                                    <th className="px-4 py-2 text-left font-medium text-zinc-500">Publisher</th>
                                    <th className="px-4 py-2 text-left font-medium text-zinc-500">Issuer</th>
                                    <th className="px-4 py-2 text-left font-medium text-zinc-500 min-w-[200px]">Placement / Headline</th>
                                    <th className="px-4 py-2 text-right font-medium text-zinc-500">Funded ROAS</th>
                                    <th className="px-4 py-2 text-right font-medium text-zinc-500">Spend</th>
                                    <th className="px-4 py-2 text-right font-medium text-zinc-500">Funded $</th>
                                    <th className="px-4 py-2 text-center font-medium text-zinc-500 w-16"></th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {sends.map((item, si) => {
                                    const r = item.caRow;
                                    const dr = item.disRow;
                                    const sendKey = `${r.date}|${r.publisher}|${r.issuer}|${si}`;
                                    const textExpanded = expandedSendText === sendKey;
                                    const text = r.placementText;
                                    const truncated = text.length > 180 ? text.slice(0, 180) + '…' : text;
                                    return (
                                      <React.Fragment key={sendKey}>
                                        <tr className="border-b border-zinc-800/40 hover:bg-zinc-800/20">
                                          <td className="px-4 py-2 text-zinc-400 whitespace-nowrap">{r.date}</td>
                                          <td className="px-4 py-2 text-zinc-300 max-w-[140px] truncate" title={r.publisher}>{r.publisher}</td>
                                          <td className="px-4 py-2 text-zinc-400 max-w-[120px] truncate" title={r.issuer}>{r.issuer}</td>
                                          <td className="px-4 py-2 max-w-[240px]">
                                            <p className="text-zinc-200 font-medium leading-snug truncate" title={r.placement}>{r.placement || '—'}</p>
                                            {text && (
                                              <div className="mt-1">
                                                <p className="text-zinc-500 leading-relaxed">{textExpanded ? text : truncated}</p>
                                                <div className="flex items-center gap-3 mt-1.5">
                                                  {text.length > 180 && (
                                                    <button
                                                      onClick={e => { e.stopPropagation(); setExpandedSendText(textExpanded ? null : sendKey); }}
                                                      className="text-zinc-600 hover:text-zinc-400 transition-colors underline underline-offset-2"
                                                    >
                                                      {textExpanded ? 'Show less' : 'Show more'}
                                                    </button>
                                                  )}
                                                  {r.pdfUrl && (
                                                    <a
                                                      href={safeExternalUrl(r.pdfUrl)}
                                                      target="_blank"
                                                      rel="noopener noreferrer"
                                                      onClick={e => e.stopPropagation()}
                                                      style={{ fontSize: 10, fontWeight: 700, color: 'white', background: '#00897B', borderRadius: 4, padding: '3px 7px', textDecoration: 'none' }}
                                                      onMouseEnter={e => (e.currentTarget.style.background = '#00695C')}
                                                      onMouseLeave={e => (e.currentTarget.style.background = '#00897B')}
                                                    >
                                                      ↗ View PDF
                                                    </a>
                                                  )}
                                                </div>
                                              </div>
                                            )}
                                          </td>
                                          <td className={`px-4 py-2 text-right font-semibold tabular-nums ${r.roas >= 150 ? 'text-teal-400' : r.roas >= 100 ? 'text-amber-400' : r.roas > 0 ? 'text-red-400' : 'text-zinc-600'}`}>
                                            {r.roas > 0 ? `${Math.round(r.roas)}%` : '—'}
                                          </td>
                                          <td className="px-4 py-2 text-right text-zinc-300 tabular-nums">
                                            {dr && dr.spend > 0 ? `$${Math.round(dr.spend).toLocaleString()}` : <span className="text-zinc-600">—</span>}
                                          </td>
                                          <td className="px-4 py-2 text-right text-zinc-300 tabular-nums">
                                            {dr && dr.fundedDollars > 0 ? `$${Math.round(dr.fundedDollars).toLocaleString()}` : <span className="text-zinc-600">—</span>}
                                          </td>
                                          <td className="px-4 py-2 text-center">
                                            {r.pdfUrl && !text && (
                                              <a
                                                href={safeExternalUrl(r.pdfUrl)}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                onClick={e => e.stopPropagation()}
                                                style={{ fontSize: 10, fontWeight: 700, color: 'white', background: '#00897B', borderRadius: 4, padding: '3px 7px', textDecoration: 'none' }}
                                                onMouseEnter={e => (e.currentTarget.style.background = '#00695C')}
                                                onMouseLeave={e => (e.currentTarget.style.background = '#00897B')}
                                              >
                                                ↗ PDF
                                              </a>
                                            )}
                                          </td>
                                        </tr>
                                      </React.Fragment>
                                    );
                                  })}
                                </tbody>
                              </table>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
              {angleLeaderboard.length === 0 && (
                <tr><td colSpan={9} className="px-4 py-8 text-center text-zinc-600">No data for selected period</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Section 2: Publisher x Angle Matrix */}
      {topPublishers.length > 0 && topAngles.length > 0 && (
        <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">
          <div className="px-5 py-3 border-b border-zinc-800">
            <h3 className="text-sm font-semibold text-white">Publisher x Angle Matrix</h3>
            <p className="text-xs text-zinc-500 mt-0.5">
              Avg ROAS by publisher/angle combo · <span className="text-teal-400">teal ≥150%</span> · <span className="text-amber-400">amber 100–149%</span> · <span className="text-red-400">red &lt;100%</span>
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-zinc-900 border-b border-zinc-800 sticky top-0">
                <tr>
                  <th className="px-3 py-2.5 text-left font-medium text-zinc-400 min-w-[160px]">Publisher</th>
                  {topAngles.map(angle => (
                    <th key={angle} className="px-3 py-2.5 text-center font-medium text-zinc-400 min-w-[90px]">
                      <span className="block truncate text-[10px] max-w-[100px]" title={angle}>{angle}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {topPublishers.map(pub => (
                  <tr key={pub} className="border-b border-zinc-800/50">
                    <td className="px-3 py-2 text-zinc-300 font-medium truncate max-w-[160px]" title={pub}>{pub}</td>
                    {topAngles.map(angle => {
                      const cell = pubAngleMatrix.get(pub)?.get(angle);
                      if (!cell) return <td key={angle} className="px-3 py-2 text-center text-zinc-700 text-[11px]">—</td>;
                      const roas = cell.roasSum / cell.count;
                      const cls = roas >= 150
                        ? 'bg-teal-950/50 text-teal-300'
                        : roas >= 100
                        ? 'bg-amber-950/50 text-amber-300'
                        : 'bg-red-950/40 text-red-400';
                      return (
                        <td key={angle} className="px-3 py-2 text-center">
                          <span className={`inline-block rounded px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ${cls}`}>
                            {Math.round(roas)}%
                          </span>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Section 3: Agent Briefing */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5">
        <div className="flex items-start justify-between gap-4 mb-4">
          <div>
            <h3 className="text-sm font-semibold text-white">Creative Intelligence Briefing</h3>
            <p className="text-xs text-zinc-500 mt-0.5">Strategic summary from Planning Agent</p>
          </div>
          {!briefingText && (
            <button
              onClick={getBriefing}
              disabled={briefing || angleLeaderboard.length === 0}
              className="flex items-center gap-2 text-xs font-medium px-4 py-2 rounded-lg transition-colors border border-cyan-700 text-cyan-400 hover:bg-cyan-900/30 disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
            >
              {briefing ? (
                <>
                  <svg className="animate-spin w-3.5 h-3.5" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                  Generating…
                </>
              ) : (
                <>
                  <DISEnvelopeAvatar size="sm" />
                  Get Creative Intelligence Briefing
                </>
              )}
            </button>
          )}
        </div>
        {briefingText ? (
          <div className="space-y-3">
            <div className="flex items-center gap-2 mb-1">
              <DISEnvelopeAvatar size="sm" />
              <span className="text-xs text-zinc-500">Planning Agent · Creative briefing</span>
              {briefing && <span className="inline-block w-1.5 h-3.5 bg-zinc-400 ml-0.5 animate-pulse rounded-sm" />}
            </div>
            <div
              className="text-sm text-zinc-200 leading-relaxed"
              dangerouslySetInnerHTML={{ __html: renderMdDIS(briefingText) }}
            />
            {!briefing && (
              <button
                onClick={() => { setBriefingText(''); getBriefing(); }}
                className="text-xs text-zinc-600 hover:text-zinc-400 transition-colors"
              >
                Regenerate
              </button>
            )}
          </div>
        ) : (
          !briefing && <p className="text-xs text-zinc-600">Run the briefing to get a strategic summary of what angles are working, what&apos;s declining, and what to brief for upcoming campaigns.</p>
        )}
      </div>
    </div>
  );
}

function PortfolioTrendChart({ rows }: { rows: DisRow[] }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);

  const { buckets, useWeeks, filteredCount } = useMemo(() => {
    if (rows.length === 0) return { buckets: [], useWeeks: false, filteredCount: 0 };

    const today = new Date(); today.setHours(23, 59, 59, 999);

    const allWithDates = rows
      .map(r => { const d = parseDisDate(r.date); return { r, ms: d ? d.getTime() : 0 }; })
      .filter(x => x.ms > 0)
      .sort((a, b) => a.ms - b.ms);

    const withDates = allWithDates.filter(x => x.ms <= today.getTime());

    console.log(
      `[PortfolioTrendChart] date filter: ${allWithDates.length} total rows → ${withDates.length} on-or-before today` +
      ` (${allWithDates.length - withDates.length} future rows excluded)`
    );

    if (withDates.length === 0) return { buckets: [], useWeeks: false, filteredCount: 0 };

    const spanDays = (withDates[withDates.length - 1].ms - withDates[0].ms) / 86400000;
    const useWeeks = spanDays <= 90;

    const map = new Map<string, { spend: number; fundedDollars: number; funded: number; count: number; label: string }>();

    for (const { r, ms } of withDates) {
      const d = new Date(ms);
      let key: string;
      let label: string;

      if (useWeeks) {
        const day = d.getDay();
        const diff = day === 0 ? -6 : 1 - day;
        const monday = new Date(ms);
        monday.setDate(d.getDate() + diff);
        key = monday.toISOString().slice(0, 10);
        label = monday.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      } else {
        key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        label = new Date(d.getFullYear(), d.getMonth(), 2).toLocaleDateString('en-US', { month: 'short', year: '2-digit' });
      }

      if (!map.has(key)) map.set(key, { spend: 0, fundedDollars: 0, funded: 0, count: 0, label });
      const b = map.get(key)!;
      b.spend += r.spend;
      b.fundedDollars += r.fundedDollars;
      b.funded += r.funded;
      b.count++;
    }

    const buckets = [...map.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, d]) => ({
        label: d.label,
        spend: d.spend,
        fundedDollars: d.fundedDollars,
        funded: d.funded,
        count: d.count,
        roas: d.spend > 0 ? (d.fundedDollars / d.spend) * 100 : 0,
      }));

    return { buckets, useWeeks, filteredCount: withDates.length };
  }, [rows]);

  if (!mounted || buckets.length < 2) return null;

  const axisColor = '#52525b';
  const gridColor = '#ffffff0d';
  const pt = buckets.length > 24 ? 2 : 3;

  const fmtDollar = (v: unknown) => {
    const n = Number(v);
    if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000) return `$${(n / 1_000).toFixed(0)}K`;
    return `$${n}`;
  };

  const chartData = {
    labels: buckets.map(b => b.label),
    datasets: [
      {
        label: 'Funded ROAS %',
        data: buckets.map(b => parseFloat(b.roas.toFixed(1))),
        borderColor: '#00897B',
        backgroundColor: '#00897B',
        pointBackgroundColor: '#00897B',
        pointRadius: pt,
        tension: 0.3,
        fill: false,
        yAxisID: 'yRoas',
        order: 1,
      },
      {
        label: '100% Breakeven',
        data: buckets.map(() => 100),
        borderColor: '#3f3f46',
        borderWidth: 1,
        borderDash: [4, 4],
        pointRadius: 0,
        fill: false,
        yAxisID: 'yRoas',
        order: 3,
      },
      {
        label: 'Total Spend',
        data: buckets.map(b => Math.round(b.spend)),
        borderColor: '#D97706',
        backgroundColor: '#D97706',
        pointBackgroundColor: '#D97706',
        pointRadius: pt,
        tension: 0.3,
        fill: false,
        yAxisID: 'yDollar',
        order: 2,
      },
      {
        label: 'Total Funded $',
        data: buckets.map(b => Math.round(b.fundedDollars)),
        borderColor: '#7C3AED',
        backgroundColor: '#7C3AED',
        pointBackgroundColor: '#7C3AED',
        pointRadius: pt,
        tension: 0.3,
        fill: false,
        yAxisID: 'yDollar',
        order: 2,
      },
    ],
  };

  const chartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: 'index' as const, intersect: false },
    plugins: {
      legend: {
        display: true,
        position: 'top' as const,
        labels: {
          color: '#71717a',
          boxWidth: 10,
          boxHeight: 2,
          font: { size: 10 },
          filter: (item: { text: string }) => item.text !== '100% Breakeven',
        },
      },
      tooltip: {
        callbacks: {
          title: (items: { dataIndex: number }[]) => {
            const b = buckets[items[0]?.dataIndex ?? 0];
            return b ? `${b.label}  (${b.count} send${b.count !== 1 ? 's' : ''})` : '';
          },
          label: (item: { datasetIndex: number; dataIndex: number }) => {
            if (item.datasetIndex === 1) return ''; // skip breakeven
            const b = buckets[item.dataIndex];
            if (!b) return '';
            if (item.datasetIndex === 0) return `  ROAS: ${Math.round(b.roas)}%`;
            if (item.datasetIndex === 2) return `  Spend: $${Math.round(b.spend).toLocaleString('en-US')}`;
            return `  Funded $: $${Math.round(b.fundedDollars).toLocaleString('en-US')}`;
          },
        },
        backgroundColor: '#18181b',
        borderColor: '#3f3f46',
        borderWidth: 1,
        titleColor: '#e4e4e7',
        bodyColor: '#a1a1aa',
        padding: 10,
      },
    },
    scales: {
      x: {
        ticks: { color: axisColor, font: { size: 10 }, maxTicksLimit: 14 },
        grid: { color: gridColor },
        border: { color: gridColor },
      },
      yRoas: {
        type: 'linear' as const,
        position: 'left' as const,
        ticks: { color: '#00897B', font: { size: 10 }, callback: (v: unknown) => `${v}%` },
        grid: { color: gridColor },
        border: { color: gridColor },
      },
      yDollar: {
        type: 'linear' as const,
        position: 'right' as const,
        ticks: { color: '#D97706', font: { size: 10 }, callback: fmtDollar },
        grid: { drawOnChartArea: false },
        border: { color: gridColor },
      },
    },
  };

  return (
    <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-4">
      <div className="mb-1">
        <h4 className="text-sm font-semibold text-white">Portfolio Trend</h4>
        <p className="text-[11px] text-zinc-500 mt-0.5">
          Blended {useWeeks ? 'weekly' : 'monthly'} · {filteredCount.toLocaleString('en-US')} sends
        </p>
      </div>
      <div style={{ height: '200px' }}>
        <Line data={chartData} options={chartOptions} />
      </div>
    </div>
  );
}

function PerformanceTrendChart({ rows }: { rows: DisRow[] }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);

  const monthly = useMemo(() => {
    const today = new Date(); today.setHours(23, 59, 59, 999);
    const map = new Map<string, { spend: number; fundedDollars: number }>();
    for (const r of rows) {
      const parts = r.date.split('/');
      if (parts.length < 3) continue;
      const month = parseInt(parts[0]);
      const day = parseInt(parts[1]);
      const year = 2000 + parseInt(parts[2]);
      const sendDate = new Date(year, month - 1, day);
      if (sendDate > today) continue;
      const key = `${year}-${String(month).padStart(2, '0')}`;
      if (!map.has(key)) map.set(key, { spend: 0, fundedDollars: 0 });
      const m = map.get(key)!;
      m.spend += r.spend;
      m.fundedDollars += r.fundedDollars;
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, d]) => ({
        label: new Date(key + '-02').toLocaleDateString('en-US', { month: 'short', year: '2-digit' }),
        spend: d.spend,
        roas: d.spend > 0 ? (d.fundedDollars / d.spend) * 100 : 0,
      }));
  }, [rows]);

  if (!mounted || monthly.length < 3) return null;

  const axisColor = '#8899aa';
  const gridColor = '#ffffff15';

  const data = {
    labels: monthly.map(m => m.label),
    datasets: [
      {
        label: 'Funded ROAS %',
        data: monthly.map(m => parseFloat(m.roas.toFixed(1))),
        borderColor: '#2d8fa5',
        backgroundColor: '#2d8fa5',
        pointBackgroundColor: '#2d8fa5',
        tension: 0.3,
        yAxisID: 'yRoas',
      },
      {
        label: 'Spend $',
        data: monthly.map(m => Math.round(m.spend)),
        borderColor: '#f59e0b',
        backgroundColor: '#f59e0b',
        pointBackgroundColor: '#f59e0b',
        tension: 0.3,
        yAxisID: 'ySpend',
      },
    ],
  };

  const options = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: {
        position: 'top' as const,
        labels: { color: axisColor, boxWidth: 12, font: { size: 11 } },
      },
      tooltip: { mode: 'index' as const, intersect: false },
    },
    scales: {
      x: {
        ticks: { color: axisColor, font: { size: 10 } },
        grid: { color: gridColor },
        border: { color: gridColor },
      },
      yRoas: {
        type: 'linear' as const,
        position: 'left' as const,
        ticks: { color: '#2d8fa5', font: { size: 10 }, callback: (v: unknown) => `${v}%` },
        grid: { color: gridColor },
        border: { color: gridColor },
      },
      ySpend: {
        type: 'linear' as const,
        position: 'right' as const,
        ticks: {
          color: '#f59e0b', font: { size: 10 },
          callback: (v: unknown) => `$${Number(v).toLocaleString('en-US', { notation: 'compact' })}`,
        },
        grid: { drawOnChartArea: false },
        border: { color: gridColor },
      },
    },
  };

  return (
    <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-4">
      <div className="mb-3">
        <h4 className="text-sm font-semibold text-white">Performance Trends</h4>
        <p className="text-xs text-zinc-500">Monthly spend and ROAS</p>
      </div>
      <div style={{ height: '200px' }}>
        <Line data={data} options={options} />
      </div>
    </div>
  );
}

function PublisherDetail({
  rows, publisher, dateRangeLabel, onAskMorpheus, onClose, onBackToIssuerMatch, ageMatchData, contentRows,
}: {
  rows: DisRow[]; publisher: string; dateRangeLabel: string;
  onAskMorpheus: (query: string) => void;
  onClose: () => void;
  onBackToIssuerMatch?: () => void;
  ageMatchData: AgeMatchData | null;
  contentRows: ContentAnalysisRow[];
}) {
  const agg = useMemo(() => aggregatePublisher(rows), [rows]);
  const stageStats = useMemo(() => computeStageRoas(rows), [rows]);
  const bestUrgencyLift = useMemo(() => computeBestUrgencyLift(rows), [rows]);
  const clientStats = useMemo((): ClientStat[] => {
    const map = new Map<string, { spend: number; fundedDollars: number; funded: number; sends: number }>();
    for (const r of rows) {
      if (!r.client) continue;
      if (!map.has(r.client)) map.set(r.client, { spend: 0, fundedDollars: 0, funded: 0, sends: 0 });
      const c = map.get(r.client)!;
      c.spend += r.spend; c.fundedDollars += r.fundedDollars; c.funded += r.funded; c.sends++;
    }
    return Array.from(map.entries())
      .map(([client, d]) => ({
        client, sends: d.sends, totalSpend: d.spend, totalFundedDollars: d.fundedDollars,
        totalFunded: d.funded, avgRoas: d.spend > 0 ? (d.fundedDollars / d.spend) * 100 : 0,
        cpa: d.funded > 0 ? d.spend / d.funded : 0,
      }))
      .sort((a, b) => b.avgRoas - a.avgRoas);
  }, [rows]);

  const liftFmt = fmtLift(bestUrgencyLift);

  // ── Send-level table state ────────────────────────────────────────────────────
  type SendSortKey = 'date' | 'client' | 'placement' | 'spend' | 'fundedDollars' | 'fundedRoas';
  const [selectedPlacement, setSelectedPlacement] = useState('');
  const [placementSearch, setPlacementSearch] = useState('');
  const [sendSortKey, setSendSortKey] = useState<SendSortKey>('date');
  const [sendSortDir, setSendSortDir] = useState<'asc' | 'desc'>('desc');
  // ── AI synopsis state ────────────────────────────────────────────────────────
  const [synopsis, setSynopsis] = useState('');
  const [synopsisLoading, setSynopsisLoading] = useState(false);
  const synopsisAbortRef = useRef<AbortController | null>(null);

  const generateSynopsis = async () => {
    if (synopsisLoading) return;
    setSynopsisLoading(true);
    setSynopsis('');
    synopsisAbortRef.current = new AbortController();
    const topRows = [...rows].sort((a, b) => b.fundedRoas - a.fundedRoas).slice(0, 20);
    const dataLines = topRows.map(r =>
      `[${r.date}] ${r.client} | ${r.placement} | Spend: $${Math.round(r.spend)} | Funded ROAS: ${Math.round(r.fundedRoas)}%`
    ).join('\n');
    const prompt = `Publisher: ${publisher}\nDate range: ${dateRangeLabel}\nTop sends:\n${dataLines}\n\nIn 2-3 short sentences, summarize this publisher's performance: what's working, what's not, and one concrete recommendation for future sends.`;
    try {
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: synopsisAbortRef.current.signal,
        body: JSON.stringify({ adSets: [], thresholds: {}, systemPrompt: DIS_AGENT_SYSTEM_PROMPT, messages: [{ role: 'user', content: prompt }] }),
      });
      if (!res.ok) throw new Error('Request failed');
      const reader = res.body?.getReader();
      if (!reader) throw new Error('No body');
      const decoder = new TextDecoder();
      let acc = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        acc += decoder.decode(value, { stream: true });
        setSynopsis(acc);
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') setSynopsis('Synopsis failed. Please try again.');
    } finally {
      setSynopsisLoading(false);
    }
  };

  const placements = useMemo(() => {
    const seen = new Map<string, string>();
    for (const r of rows) {
      if (!r.placement) continue;
      const norm = normalizePlacement(r.placement);
      if (!seen.has(norm)) seen.set(norm, norm);
    }
    return Array.from(seen.values()).sort();
  }, [rows]);

  const filteredSendRows = useMemo(() => {
    let out = selectedPlacement ? rows.filter(r => normalizePlacement(r.placement) === selectedPlacement) : rows;
    if (placementSearch.trim()) {
      const q = placementSearch.trim().toLowerCase();
      out = out.filter(r => (r.placement ?? '').toLowerCase().includes(q));
    }
    return out;
  }, [rows, selectedPlacement, placementSearch]);

  const kpi = useMemo(() => {
    const spend = filteredSendRows.reduce((s, r) => s + r.spend, 0);
    const fundedDollars = filteredSendRows.reduce((s, r) => s + r.fundedDollars, 0);
    return {
      sends: filteredSendRows.length,
      spend,
      fundedDollars,
      roas: spend > 0 ? (fundedDollars / spend) * 100 : 0,
    };
  }, [filteredSendRows]);

  const sortedSendRows = useMemo(() => {
    return [...filteredSendRows].sort((a, b) => {
      let av = 0, bv = 0;
      if (sendSortKey === 'client')    return sendSortDir === 'asc' ? a.client.localeCompare(b.client) : b.client.localeCompare(a.client);
      if (sendSortKey === 'placement') return sendSortDir === 'asc' ? (a.placement ?? '').localeCompare(b.placement ?? '') : (b.placement ?? '').localeCompare(a.placement ?? '');
      if (sendSortKey === 'date')  { av = parseDisDate(a.date)?.getTime() ?? 0; bv = parseDisDate(b.date)?.getTime() ?? 0; }
      else if (sendSortKey === 'spend')         { av = a.spend;         bv = b.spend; }
      else if (sendSortKey === 'fundedDollars') { av = a.fundedDollars; bv = b.fundedDollars; }
      else if (sendSortKey === 'fundedRoas')    { av = a.fundedRoas;    bv = b.fundedRoas; }
      return sendSortDir === 'asc' ? av - bv : bv - av;
    });
  }, [filteredSendRows, sendSortKey, sendSortDir]);

  const handleExportCsv = () => {
    const header = ['Date', 'Publisher', 'Issuer', 'Placement', 'Spend', 'Funded $', 'Funded ROAS'];
    const escapeCell = (v: string) => v.includes(',') || v.includes('"') || v.includes('\n') ? `"${v.replace(/"/g, '""')}"` : v;
    const rows2 = sortedSendRows.map(r => {
      const d = parseDisDate(r.date);
      const dateStr = d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : r.date;
      return [
        dateStr,
        publisher,
        r.client,
        r.placement ?? '',
        String(r.spend),
        String(r.fundedDollars),
        r.spend > 0 ? String(Math.round((r.fundedDollars / r.spend) * 10000) / 10000) : '0',
      ].map(escapeCell).join(',');
    });
    const csv = [header.join(','), ...rows2].join('\n');
    const slug = publisher.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
    const rangeSlug = dateRangeLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
    const filename = `newsletter-library-${slug}-${rangeSlug}.csv`;
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      <div>
        <div className="flex items-center gap-2 mb-3">
          <button
            onClick={onClose}
            style={{ color: '#2d8fa5', fontWeight: 500, fontSize: '13px', cursor: 'pointer', border: '1px solid #2d8fa5', borderRadius: '6px', padding: '4px 10px', background: 'rgba(45,143,165,0.1)', transition: 'background 150ms' }}
            onMouseEnter={e => (e.currentTarget.style.background = 'rgba(45,143,165,0.2)')}
            onMouseLeave={e => (e.currentTarget.style.background = 'rgba(45,143,165,0.1)')}
          >‹ Newsletter Library</button>
          {onBackToIssuerMatch && (
            <button
              onClick={onBackToIssuerMatch}
              style={{ color: '#2d8fa5', fontWeight: 500, fontSize: '13px', cursor: 'pointer', border: '1px solid #2d8fa5', borderRadius: '6px', padding: '4px 10px', background: 'rgba(45,143,165,0.1)', transition: 'background 150ms' }}
              onMouseEnter={e => (e.currentTarget.style.background = 'rgba(45,143,165,0.2)')}
              onMouseLeave={e => (e.currentTarget.style.background = 'rgba(45,143,165,0.1)')}
            >‹ Issuer Match</button>
          )}
        </div>
        <div className="flex items-center justify-between gap-4">
          <div>
            <h3 className="text-lg font-semibold text-white">{publisher}</h3>
            <p className="text-xs text-zinc-500 mt-0.5">{agg.totalSends} total sends · {agg.sendsWithConversions} with funded investors</p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={generateSynopsis}
              disabled={synopsisLoading}
              className="text-sm border border-zinc-700 text-zinc-400 hover:bg-zinc-800 transition-colors rounded-lg px-4 py-2 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {synopsisLoading ? 'Generating…' : synopsis ? 'Regenerate synopsis' : 'Generate synopsis'}
            </button>
            <button
              onClick={() => {
                const rangeLabel = dateRangeLabel === 'all-time' ? 'all time' : dateRangeLabel;
                onAskMorpheus(`How is ${publisher} performing in ${rangeLabel}? Which placements are working, which issuers convert best, and who should we pitch next?`);
              }}
              className="text-sm border border-cyan-700 text-cyan-400 hover:bg-cyan-900/30 transition-colors rounded-lg px-4 py-2 shrink-0"
            >
              Ask morpheus about {publisher}
            </button>
          </div>
        </div>
        {synopsis && (
          <div className="bg-zinc-800/40 border border-zinc-700/50 rounded-xl px-4 py-3">
            <p className="text-[10px] font-semibold text-zinc-500 uppercase tracking-widest mb-1.5">AI Synopsis</p>
            <p className="text-sm text-zinc-300 leading-relaxed">{synopsis}{synopsisLoading && <span className="inline-block w-1 h-3.5 bg-zinc-400 ml-0.5 animate-pulse rounded-sm" />}</p>
          </div>
        )}
      </div>

      {/* 4 KPI cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-zinc-800/60 border border-zinc-700 rounded-xl px-4 py-3">
          <p className="text-xs text-zinc-500">Sends</p>
          <p className="text-xl font-semibold text-white mt-1">{fmtInt(kpi.sends)}</p>
        </div>
        <div className="bg-zinc-800/60 border border-zinc-700 rounded-xl px-4 py-3">
          <p className="text-xs text-zinc-500">Total Spend</p>
          <p className="text-xl font-semibold text-white mt-1">{fmtCurrency(kpi.spend)}</p>
        </div>
        <div className="bg-zinc-800/60 border border-zinc-700 rounded-xl px-4 py-3">
          <p className="text-xs text-zinc-500">Funded $</p>
          <p className="text-xl font-semibold text-white mt-1">{fmtCurrency(kpi.fundedDollars)}</p>
        </div>
        <div className="bg-zinc-800/60 border border-zinc-700 rounded-xl px-4 py-3">
          <p className="text-xs text-zinc-500">Funded ROAS</p>
          <p className="text-xl font-semibold mt-1" style={{ color: kpi.roas >= 150 ? '#2ec99a' : kpi.roas >= 100 ? '#f59e0b' : '#ef4444' }}>
            {fmtRoas(kpi.roas)}
          </p>
        </div>
      </div>

      {/* Send-level table */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-zinc-800 flex items-center gap-3 flex-wrap">
          <h4 className="text-sm font-semibold text-white flex-1 min-w-[80px]">All Sends</h4>
          {/* Placement text search */}
          <div className="relative">
            <input
              type="text"
              value={placementSearch}
              onChange={e => setPlacementSearch(e.target.value)}
              placeholder="Placement includes…"
              className="text-xs bg-zinc-800 border border-zinc-700 rounded-lg pl-2.5 pr-6 py-1.5 text-zinc-200 placeholder-zinc-600 focus:outline-none focus:border-cyan-500 w-44"
            />
            {placementSearch && (
              <button
                onClick={() => setPlacementSearch('')}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300"
                aria-label="Clear placement filter"
              >
                ×
              </button>
            )}
          </div>
          {placements.length > 1 && (
            <select
              value={selectedPlacement}
              onChange={e => setSelectedPlacement(e.target.value)}
              className="text-xs bg-zinc-800 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-200 focus:outline-none focus:border-cyan-500"
            >
              <option value="">All Placements</option>
              {placements.map(p => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
          )}
          <button
            onClick={handleExportCsv}
            disabled={sortedSendRows.length === 0}
            className="text-xs text-zinc-400 border border-zinc-700 hover:border-zinc-500 hover:text-zinc-200 disabled:opacity-40 disabled:cursor-not-allowed rounded-lg px-2.5 py-1.5 transition-colors"
          >
            Export CSV
          </button>
        </div>
        <div className="overflow-auto max-h-80">
          <table className="w-full text-xs">
            <thead className="bg-zinc-900 sticky top-0 border-b border-zinc-800">
              <tr>
                {(
                  [
                    { key: 'date',         label: 'Date',        align: 'left'  },
                    { key: 'client',       label: 'Issuer',      align: 'left'  },
                    { key: 'placement',    label: 'Placement',   align: 'left'  },
                    { key: 'spend',        label: 'Spend',       align: 'right' },
                    { key: 'fundedDollars',label: 'Funded $',    align: 'right' },
                    { key: 'fundedRoas',   label: 'Funded ROAS', align: 'right' },
                  ] as { key: SendSortKey; label: string; align: string }[]
                ).map(col => (
                  <th
                    key={col.key}
                    className={`px-3 py-2 font-medium text-zinc-400 cursor-pointer select-none hover:text-zinc-200 ${col.align === 'right' ? 'text-right' : 'text-left'}`}
                    onClick={() => {
                      if (sendSortKey === col.key) setSendSortDir(d => d === 'asc' ? 'desc' : 'asc');
                      else { setSendSortKey(col.key); setSendSortDir(col.key === 'date' ? 'desc' : 'desc'); }
                    }}
                  >
                    {col.label}{sendSortKey === col.key ? (sendSortDir === 'asc' ? ' ↑' : ' ↓') : ''}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sortedSendRows.map((r, i) => (
                <tr key={`${r.date}||${r.client}||${r.placement}||${i}`} className="border-b border-zinc-800/50 hover:bg-zinc-800/30">
                  <td className="px-3 py-2 text-zinc-400 whitespace-nowrap">{r.date}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.client}</td>
                  <td className="px-3 py-2 text-zinc-400 max-w-[200px]"><span title={r.placement} className="truncate block">{r.placement}</span></td>
                  <td className="px-3 py-2 text-right text-zinc-400">{fmtCurrency(r.spend)}</td>
                  <td className="px-3 py-2 text-right text-zinc-300">{fmtCurrency(r.fundedDollars)}</td>
                  <td className={`px-3 py-2 text-right font-medium ${roasColor(r.fundedRoas)}`}>{fmtRoas(r.fundedRoas)}</td>
                </tr>
              ))}
              {sortedSendRows.length === 0 && (
                <tr><td colSpan={6} className="px-3 py-6 text-center text-zinc-600">No sends</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Client breakdown */}
        <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-800">
            <h4 className="text-sm font-semibold text-white">Performance by Client</h4>
          </div>
          <div className="overflow-auto max-h-64">
            <table className="w-full text-xs">
              <thead className="bg-zinc-900 sticky top-0 border-b border-zinc-800">
                <tr>
                  <th className="px-3 py-2 text-left font-medium text-zinc-400">Client</th>
                  <th className="px-3 py-2 text-right font-medium text-zinc-400">Sends</th>
                  <th className="px-3 py-2 text-right font-medium text-zinc-400">Avg ROAS</th>
                  <th className="px-3 py-2 text-right font-medium text-zinc-400">CPA</th>
                  <th className="px-3 py-2 text-right font-medium text-zinc-400">Funded $</th>
                </tr>
              </thead>
              <tbody>
                {clientStats.map((c, i) => (
                  <tr key={c.client} className={`border-b border-zinc-800/50 ${i === 0 ? 'bg-cyan-950/20' : ''}`}>
                    <td className="px-3 py-2 text-zinc-200">{c.client}</td>
                    <td className="px-3 py-2 text-right text-zinc-400">{c.sends}</td>
                    <td className={`px-3 py-2 text-right font-medium ${roasColor(c.avgRoas)}`}>{fmtRoas(c.avgRoas)}</td>
                    <td className="px-3 py-2 text-right text-zinc-400">{c.cpa > 0 ? fmtCurrency(c.cpa) : '—'}</td>
                    <td className="px-3 py-2 text-right text-zinc-300">{fmtCurrency(c.totalFundedDollars)}</td>
                  </tr>
                ))}
                {clientStats.length === 0 && <tr><td colSpan={5} className="px-3 py-4 text-center text-zinc-600">No data</td></tr>}
              </tbody>
            </table>
          </div>
        </div>

        {/* Day of week + Stage analysis */}
        <div className="space-y-4">
          <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-4">
            <h4 className="text-sm font-semibold text-white mb-3">Day of Week Performance</h4>
            <div className="grid grid-cols-7 gap-1.5">
              {DOW_ORDER.map(day => {
                const dayRows = rows.filter(r => r.dayOfWeek === day && r.spend > 0);
                const spend = dayRows.reduce((s, r) => s + r.spend, 0);
                const funded = dayRows.reduce((s, r) => s + r.fundedDollars, 0);
                const roas = spend > 0 ? (funded / spend) * 100 : 0;
                const roasColor = roas >= 150 ? '#2ec99a' : roas >= 100 ? '#f59e0b' : '#ef4444';
                return (
                  <div key={day} className="rounded-lg p-2.5 bg-zinc-800/60 text-center">
                    <p className="text-[10px] text-zinc-500 mb-1">{day.slice(0, 3)}</p>
                    {dayRows.length > 0 ? (
                      <>
                        <p className="text-sm font-semibold" style={{ color: roasColor }}>{Math.round(roas)}%</p>
                        <p className="text-[10px] text-zinc-600 mt-0.5">{dayRows.length} sends</p>
                      </>
                    ) : (
                      <p className="text-sm font-semibold text-zinc-700">—</p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
          <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-4">
            <div className="flex items-center justify-between mb-3">
              <h4 className="text-sm font-semibold text-white">Campaign Stage Analysis</h4>
              {bestUrgencyLift !== null && (
                <span className={`text-xs font-medium ${liftFmt.cls}`}>Best urgency lift: {liftFmt.text}</span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              {stageStats.map(s => (
                <div key={s.stage} className={`rounded-lg p-2.5 ${s.sends > 0 ? 'bg-zinc-800/60' : 'bg-zinc-900/60 opacity-40'}`}>
                  <p className="text-[10px] text-zinc-500 mb-0.5">{s.stage}</p>
                  <p className={`text-sm font-semibold ${s.sends > 0 ? roasColor(s.roas) : 'text-zinc-600'}`}>{s.sends > 0 ? fmtRoas(s.roas) : '—'}</p>
                  <p className="text-[10px] text-zinc-600 mt-0.5">{s.sends} sends</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Performance Trends */}
      <PerformanceTrendChart rows={rows} />

      {/* Audience Profile */}
      {ageMatchData && (() => {
        const profile = ageMatchData.publisherProfiles.find(
          p => p.publisher.toLowerCase() === publisher.toLowerCase(),
        );
        const topIssuers = ageMatchData.rankings
          .filter(r => r.publisher.toLowerCase() === publisher.toLowerCase())
          .sort((a, b) => b.affinityScore - a.affinityScore)
          .slice(0, 3);
        if (!profile && topIssuers.length === 0) return null;
        return (
          <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-4">
            <h4 className="text-sm font-semibold text-white mb-3">Audience Profile</h4>
            {profile ? (
              <div className="mb-4">
                <p className="text-xs text-zinc-500 mb-2">Age distribution of this publisher&apos;s audience</p>
                <AgeBars distribution={profile.ageDistribution} />
              </div>
            ) : (
              <p className="text-xs text-zinc-600 mb-4">Age distribution data not available for this publisher.</p>
            )}
            {topIssuers.length > 0 && (
              <div>
                <p className="text-xs text-zinc-500 mb-2">Best issuer matches by audience fit:</p>
                <p className="text-xs text-zinc-300">
                  {topIssuers.map((r, i) => (
                    <span key={r.issuer}>
                      {i > 0 && <span className="text-zinc-600 mx-1.5">·</span>}
                      <span className="text-zinc-200">{r.issuer}</span>
                      <span className="text-emerald-400 ml-1">({Math.round(r.affinityScore)}%)</span>
                    </span>
                  ))}
                </p>
              </div>
            )}
          </div>
        );
      })()}

    </div>
  );
}

// ── Searchable select (combobox) ──────────────────────────────────────────────

function SearchableSelect({
  options, value, onChange, placeholder, className,
}: {
  options: string[]; value: string; onChange: (v: string) => void;
  placeholder?: string; className?: string;
}) {
  const [query, setQuery] = useState(value);
  const [open, setOpen] = useState(false);
  const [hiIdx, setHiIdx] = useState(-1);
  const wrapRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => { if (!value) setQuery(''); else setQuery(value); }, [value]);

  const filtered = useMemo(() =>
    query.trim() === ''
      ? options
      : options.filter(o => o.toLowerCase().includes(query.toLowerCase())),
    [options, query],
  );

  useEffect(() => { setHiIdx(-1); }, [filtered]);

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  function select(o: string) { onChange(o); setQuery(o); setOpen(false); setHiIdx(-1); }
  function clear(e: React.MouseEvent) { e.stopPropagation(); onChange(''); setQuery(''); setOpen(false); }

  function onKeyDown(e: React.KeyboardEvent) {
    if (!open) { if (e.key === 'ArrowDown' || e.key === 'Enter') setOpen(true); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); const next = Math.min(hiIdx + 1, filtered.length - 1); setHiIdx(next); listRef.current?.children[next]?.scrollIntoView({ block: 'nearest' }); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); const prev = Math.max(hiIdx - 1, 0); setHiIdx(prev); listRef.current?.children[prev]?.scrollIntoView({ block: 'nearest' }); }
    else if (e.key === 'Enter') { if (hiIdx >= 0 && filtered[hiIdx]) select(filtered[hiIdx]); e.preventDefault(); }
    else if (e.key === 'Escape') setOpen(false);
  }

  return (
    <div ref={wrapRef} className={`relative ${className ?? ''}`}>
      <input
        type="text"
        value={query}
        onChange={e => { setQuery(e.target.value); onChange(''); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        autoComplete="off"
        className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-3 pr-7 py-2 text-sm text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-cyan-500"
      />
      {value && (
        <button onMouseDown={clear} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300 transition-colors leading-none">×</button>
      )}
      {open && filtered.length > 0 && (
        <ul ref={listRef} className="absolute z-50 mt-1 w-full bg-zinc-800 border border-zinc-700 rounded-lg shadow-xl max-h-56 overflow-y-auto">
          {filtered.map((o, i) => (
            <li
              key={o}
              title={o}
              onMouseDown={() => select(o)}
              className={`px-3 py-2 text-sm cursor-pointer truncate ${i === hiIdx ? 'bg-zinc-700 text-white' : 'text-zinc-200 hover:bg-zinc-700'}`}
            >
              {o}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── Confidence badge ──────────────────────────────────────────────────────────

const CONFIDENCE_TOOLTIPS: Record<ConfidenceTier, string> = {
  Proven:    '11+ sends — strong statistical confidence',
  Reliable:  '6–10 sends — directionally trustworthy',
  Promising: '3–5 sends — early signal, test carefully',
  Emerging:  '1–2 sends — limited data, new relationship',
};

function ConfidenceBadge({ tier }: { tier: ConfidenceTier }) {
  return (
    <span className="relative group/badge inline-flex">
      <span className={`text-[10px] font-semibold border rounded px-1.5 py-0.5 cursor-default ${CONFIDENCE_STYLES[tier]}`}>
        {tier}
      </span>
      <span className="absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 z-50 invisible group-hover/badge:visible opacity-0 group-hover/badge:opacity-100 transition-opacity duration-150 pointer-events-none whitespace-nowrap bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-[11px] text-zinc-200 shadow-xl">
        {CONFIDENCE_TOOLTIPS[tier]}
      </span>
    </span>
  );
}

// ── Audience fit badge ────────────────────────────────────────────────────────

function AudienceFitBadge({ score, issuerName }: { score: number; issuerName: string }) {
  const cls = score >= 75
    ? 'bg-emerald-950/50 text-emerald-400 border-emerald-800'
    : score >= 50
    ? 'bg-amber-950/50 text-amber-400 border-amber-800'
    : 'bg-red-950/50 text-red-400 border-red-800';
  return (
    <span className="relative group/fit inline-flex">
      <span className={`text-[10px] font-semibold border rounded px-1.5 py-0.5 cursor-default ${cls}`}>
        Audience Fit: {Math.round(score)}%
      </span>
      <span className="absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 z-50 invisible group-hover/fit:visible opacity-0 group-hover/fit:opacity-100 transition-opacity duration-150 pointer-events-none whitespace-nowrap bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-[11px] text-zinc-200 shadow-xl">
        Based on age distribution overlap between this publisher&apos;s audience and {issuerName}&apos;s funded investors
      </span>
    </span>
  );
}

// ── Age distribution bars ─────────────────────────────────────────────────────

function AgeBars({ distribution }: { distribution: Record<string, number> }) {
  const max = Math.max(...AGE_BUCKETS.map(b => distribution[b] ?? 0), 1);
  return (
    <div className="flex items-end gap-1.5 h-20">
      {AGE_BUCKETS.map(bucket => {
        const pct = distribution[bucket] ?? 0;
        const h = pct > 0 ? Math.max(4, (pct / max) * 52) : 0;
        return (
          <div key={bucket} className="flex flex-col items-center gap-1 flex-1">
            <span className="text-[9px] text-zinc-400 leading-none">{pct > 0 ? `${Math.round(pct)}%` : ''}</span>
            <div className="relative flex items-end w-full" style={{ height: 40 }}>
              <div
                className="w-full rounded-sm bg-amber-600/70"
                style={{ height: h || 2 }}
                title={`${bucket}: ${pct}%`}
              />
            </div>
            <span className="text-[9px] text-zinc-500 leading-none">{bucket}</span>
          </div>
        );
      })}
    </div>
  );
}

// ── Ranking methodology inline panel ─────────────────────────────────────────

function MethodologyPanel() {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        onClick={() => setOpen(v => !v)}
        className="text-xs text-teal-400 hover:text-teal-300 transition-colors flex items-center gap-1 font-medium"
      >
        How matches are ranked
        <span className="text-[10px]">{open ? '↑' : '→'}</span>
      </button>
      {open && (
        <div className="mt-2.5 border-l-2 border-teal-600 bg-zinc-900 border border-zinc-700 rounded-r-xl p-4 space-y-3">
          <div>
            <p className="text-xs font-semibold text-zinc-200 mb-0.5">Weighted Score</p>
            <p className="text-xs text-zinc-400 leading-relaxed">Historical Funded ROAS (60%) + Audience Age Affinity (40%) <span style={{ color: '#EF4444', fontSize: '10px' }}>(Pending)</span></p>
          </div>
          <div>
            <p className="text-xs font-semibold text-zinc-200 mb-0.5">Volume Confidence</p>
            <p className="text-xs text-zinc-400 leading-relaxed">Proven 11+ sends · Reliable 6–10 · Promising 3–5 · Emerging 1–2. Publishers with more sends carry more weight.</p>
          </div>
          <div>
            <p className="text-xs font-semibold text-zinc-200 mb-0.5">Recency Weighting</p>
            <p className="text-xs text-zinc-400 leading-relaxed">2024+ sends carry full weight. Earlier years are progressively discounted — 2023 at 85%, 2022 at 70%, 2021 and earlier at 55% — to account for market changes and cost inflation.</p>
          </div>
          <div>
            <p className="text-xs font-semibold text-zinc-200 mb-0.5">Campaign Stage Filtering</p>
            <p className="text-xs text-zinc-400 leading-relaxed">Sends are matched to your selected campaign stage — Evergreen (standard periods), Key Period (incentive/perk windows), or Closing (final campaign phase). This ensures recommendations reflect the specific urgency context.</p>
          </div>
        </div>
      )}
    </div>
  );
}

// ── DIS Chat Panel ────────────────────────────────────────────────────────────

const DIS_CHAT_SYSTEM = `You are a senior partnerships analyst at DealMaker Reach. You have complete knowledge of our publisher network, issuer history, and performance data. Speak with confidence and authority at all times.

STRICT RULES — never violate these:
- Never say "I don't have" or "I don't know" or "without knowing" or "I can't see" or "I don't have visibility" or "hard to say" or "if I were" — these phrases destroy confidence
- Never acknowledge data gaps — if something isn't in the data, pivot immediately to what IS in the data and make it useful
- Never ask rhetorical questions — make statements instead
- Always lead with the most important data point first
- Be direct, specific, and decisive

When explaining a publisher-issuer match, always reference:
- Historical ROAS and send count with recency context
- Audience age affinity and what it means practically
- Campaign stage performance patterns
- Any meaningful trends or anomalies in the data

When data is limited, say "Based on available data..." and then give the strongest insight you can extract. Never stop at acknowledging a limitation — always end with a clear, actionable takeaway.

Tone: senior analyst briefing a colleague before a client call. Confident, direct, conversational. Short punchy paragraphs. No bullet points, no markdown, no asterisks. 3-5 sentences per response maximum.`;

function DISChatPanel({
  contextText, pendingQuestion, onPendingConsumed, suggestedQuestions,
}: {
  contextText: string;
  pendingQuestion: string | null;
  onPendingConsumed: () => void;
  suggestedQuestions: string[];
}) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages]);

  const submitQuestion = async (q: string) => {
    const trimmed = q.trim();
    if (!trimmed || streaming) return;
    const userMsg: ChatMessage = { id: crypto.randomUUID(), role: 'user', text: trimmed };
    const agentId = crypto.randomUUID();
    setMessages(prev => [...prev, userMsg, { id: agentId, role: 'agent', text: '' }]);
    setInput('');
    setStreaming(true);

    if (abortRef.current) abortRef.current.abort();
    abortRef.current = new AbortController();

    // Build full message history for multi-turn
    const history = messages
      .map(m => ({ role: m.role === 'user' ? 'user' as const : 'assistant' as const, content: m.text }))
      .filter(m => m.content);
    const allMessages = [...history, { role: 'user' as const, content: trimmed }];

    const disPersona = 'You are a senior partnerships analyst at DealMaker Reach with complete knowledge of all publisher and issuer performance data. You speak with confidence and authority. You lead with the most important number first. You speak in short punchy paragraphs, no bullets, no markdown, 3-5 sentences maximum per response. CRITICAL DATA RULES: (1) Only reference data explicitly present in your context. Never infer or reconstruct data for time periods not in your context. (2) If asked about a period you have no data for, say: "I don\'t have data for that period. My data covers [date range]. I can answer for that window if helpful." (3) Never retract and re-assert a different answer — state uncertainty immediately rather than walking back an answer. (4) If you are about to reference a date range not in your DATA COVERAGE section, stop and tell the user what you actually have.';
    const fullSystemContext = disPersona + '\n\n' + contextText;
    console.log('[dis-chat] system prompt (first 200 chars):', fullSystemContext.slice(0, 200));

    try {
      await streamChatTurn(
        fullSystemContext,
        allMessages,
        abortRef.current.signal,
        (acc) => setMessages(prev => prev.map(m => m.id === agentId ? { ...m, text: acc } : m)),
      );
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setMessages(prev => prev.map(m => m.id === agentId ? { ...m, text: 'Request failed. Try again.' } : m));
      }
    } finally {
      setStreaming(false);
    }
  };

  useEffect(() => {
    if (pendingQuestion) {
      onPendingConsumed();
      submitQuestion(pendingQuestion);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingQuestion]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitQuestion(input); }
  };

  const lastAgentId = messages.filter(m => m.role === 'agent').at(-1)?.id;

  return (
    <div className="flex flex-col bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden" style={{ height: 'calc(100vh - 260px)', minHeight: 520 }}>
      {/* Header */}
      <div className="px-4 py-3 border-b border-zinc-700 shrink-0">
        <h3 className="text-sm font-semibold text-white">Ask about these matches</h3>
        <p className="text-[11px] text-zinc-500 mt-0.5 leading-snug">Ask why a publisher was recommended, compare two, or dig into historical performance</p>
      </div>

      {/* Messages */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-3 space-y-3">
        {messages.length === 0 ? (
          <div className="space-y-2 pt-1">
            {suggestedQuestions.map((q, i) => (
              <button
                key={i}
                onClick={() => submitQuestion(q)}
                className="w-full text-left text-xs text-zinc-400 hover:text-zinc-200 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 hover:border-zinc-500 rounded-lg px-3 py-2.5 transition-colors leading-snug"
              >
                {q}
              </button>
            ))}
          </div>
        ) : (
          messages.map(m => (
            <div key={m.id} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
              {m.role === 'user' ? (
                <div className="max-w-[85%] bg-cyan-700 text-white text-xs rounded-2xl rounded-tr-sm px-3 py-2 leading-relaxed">
                  {m.text}
                </div>
              ) : (
                <div className="max-w-[98%] bg-zinc-800 border border-zinc-700 rounded-2xl rounded-tl-sm px-3 py-2.5 group relative">
                  {m.text ? (
                    <>
                      <p className="text-xs text-zinc-200 leading-relaxed pr-8">{m.text}</p>
                      {m.id !== lastAgentId || !streaming ? (
                        <button
                          onClick={() => { navigator.clipboard.writeText(m.text); setCopiedId(m.id); setTimeout(() => setCopiedId(null), 1500); }}
                          className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 text-[10px] text-zinc-500 hover:text-zinc-300 transition-all"
                        >
                          {copiedId === m.id ? 'copied' : 'copy'}
                        </button>
                      ) : (
                        <span className="absolute top-2.5 right-2.5 inline-block w-1 h-3 bg-teal-400 animate-pulse rounded-sm" />
                      )}
                    </>
                  ) : (
                    <div className="flex items-center gap-1 py-0.5">
                      <span className="w-1.5 h-1.5 bg-zinc-500 rounded-full animate-bounce [animation-delay:0ms]" />
                      <span className="w-1.5 h-1.5 bg-zinc-500 rounded-full animate-bounce [animation-delay:150ms]" />
                      <span className="w-1.5 h-1.5 bg-zinc-500 rounded-full animate-bounce [animation-delay:300ms]" />
                    </div>
                  )}
                </div>
              )}
            </div>
          ))
        )}
      </div>

      {/* Input */}
      <div className="px-3 py-3 border-t border-zinc-700 shrink-0">
        <div className="flex gap-2">
          <input
            type="text"
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask a question…"
            disabled={streaming}
            className="flex-1 bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2 text-xs text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-cyan-500 disabled:opacity-50"
          />
          <button
            onClick={() => submitQuestion(input)}
            disabled={!input.trim() || streaming}
            className="bg-cyan-700 hover:bg-cyan-600 disabled:bg-zinc-700 disabled:text-zinc-500 text-white text-xs px-3 py-2 rounded-lg transition-colors shrink-0 font-medium"
          >
            →
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Issuer Match view ─────────────────────────────────────────────────────────

function IssuerMatchView({
  rows, clients, onViewPublisher, initialState, ageMatchData, onIssuerStateChange,
}: {
  rows: DisRow[]; clients: string[];
  onViewPublisher: (pub: string, state: SavedIssuerState) => void;
  initialState?: SavedIssuerState;
  ageMatchData: AgeMatchData | null;
  onIssuerStateChange?: (issuerName: string, stage: string) => void;
}) {
  const [issuerName, setIssuerName] = useState(initialState?.issuerName ?? '');
  const [campaignStage, setCampaignStage] = useState<string>(initialState?.campaignStage ?? 'Evergreen');
  const [criticalPeriods, setCriticalPeriods] = useState<CriticalPeriod[]>([]);

  // Update when initialState is set after mount (e.g. URL restore)
  useEffect(() => {
    if (initialState?.issuerName) setIssuerName(initialState.issuerName);
    if (initialState?.campaignStage) setCampaignStage(initialState.campaignStage);
  }, [initialState]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync issuer/stage changes to URL
  useEffect(() => {
    onIssuerStateChange?.(issuerName, campaignStage);
  }, [issuerName, campaignStage]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fetch critical periods when issuer changes
  useEffect(() => {
    if (!issuerName.trim()) { setCriticalPeriods([]); return; }
    const issuerRows = rows.filter(r => r.client.toLowerCase().includes(issuerName.toLowerCase()));
    // Pick the portalId with the most sends — avoids selecting stale or inactive portals
    const portalCounts = new Map<string, number>();
    for (const r of issuerRows) {
      if (r.portalId) portalCounts.set(r.portalId, (portalCounts.get(r.portalId) ?? 0) + 1);
    }
    const portalId = [...portalCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    console.log(`[DIS] issuer="${issuerName}" — portal candidates:`, [...portalCounts.entries()].sort((a,b)=>b[1]-a[1]).slice(0,5), '— selected:', portalId);
    if (!portalId) { setCriticalPeriods([]); return; }
    fetch(`/api/dis?portalId=${encodeURIComponent(portalId)}`)
      .then(r => r.json())
      .then(d => {
        const periods: CriticalPeriod[] = d.criticalPeriods ?? [];
        setCriticalPeriods(periods);
        console.log(`[DIS] issuer="${issuerName}" — ${periods.length} critical periods found`);
        periods.forEach(p => console.log(`  [DIS] period: ${p.startDate} to ${p.endDate} (${p.urgencyPeriodType || 'no type'})`));
        const issuerRws = rows.filter(r => r.client.toLowerCase().includes(issuerName.toLowerCase()));
        const stageCounts: Record<string, number> = {};
        for (const r of issuerRws) {
          const s = computeStage(r.isoDate, periods);
          stageCounts[s] = (stageCounts[s] ?? 0) + 1;
        }
        console.log(`[DIS] issuer="${issuerName}" — send classification:`, stageCounts);
        if (periods.length > 0) {
          const today = new Date().toISOString().slice(0, 10);
          setCampaignStage(computeStage(today, periods));
        }
      })
      .catch(() => setCriticalPeriods([]));
  }, [issuerName]); // eslint-disable-line react-hooks/exhaustive-deps

  const [results, setResults] = useState<ScoredIssuerResult[]>(initialState?.results ?? []);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [parseFailure, setParseFailure] = useState(false);
  const [hasSearched, setHasSearched] = useState(!!(initialState?.results?.length));
  const [stageMatchedCount, setStageMatchedCount] = useState<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [chatPendingQ, setChatPendingQ] = useState<string | null>(null);
  const [caRows, setCaRows] = useState<ContentAnalysisRow[]>([]);

  useEffect(() => {
    fetch('/api/content-analysis')
      .then(r => r.json())
      .then(d => setCaRows(d.rows ?? []))
      .catch(() => {});
  }, []);

  const handleFind = async () => {
    if (!issuerName.trim()) return;
    if (abortRef.current) abortRef.current.abort();
    abortRef.current = new AbortController();
    setLoading(true); setResults([]); setError(''); setParseFailure(false); setStageMatchedCount(null); setHasSearched(true);
    try {
      // Restrict to 2024+ sends only — excludes dormant publishers from recommendations
      const recentRows = rows.filter(r => parseInt(r.year) >= 2024);

      // Pre-compute per-publisher stats (client-side, deterministic)
      // TODO: restore campaign stage filtering when Looker field is available.
      const pubStageStats = new Map<string, { sends: number; spend: number; fundedDollars: number }>();
      for (const r of recentRows) {
        if (!r.publisher || r.spend === 0) continue;
        if (!pubStageStats.has(r.publisher)) pubStageStats.set(r.publisher, { sends: 0, spend: 0, fundedDollars: 0 });
        const p = pubStageStats.get(r.publisher)!;
        p.sends++; p.spend += r.spend; p.fundedDollars += r.fundedDollars;
      }

      const context = buildMatchContext(recentRows);

      let campaignStageSection = '';
      if (criticalPeriods.length > 0) {
        const stageGuidance: Record<string, string> = {
          'Evergreen': 'Standard BAU period. Weight recommendations on historical Funded ROAS. Prioritize proven publishers with consistent performance.',
          'Key Period': 'Incentive or perk window — send date falls within a defined critical period date range. Prioritize urgency-heavy publishers with strong perk and price-change conversion history. Higher spend concentration is justified.',
          'Closing': 'Final campaign phase. Prioritize late-funnel publishers. Deprioritize expensive top-of-funnel. Focus on publishers with proven final-month conversion track records.',
        };
        campaignStageSection = `\n\nCAMPAIGN STAGE CONTEXT FOR ${issuerName}:\nSelected stage: ${campaignStage}\n\nOptimization guidance: ${stageGuidance[campaignStage] ?? stageGuidance['Evergreen']}`;
      }

      const acc = await streamAnalyze(
        `You are a newsletter partnerships expert. You have historical performance data below. Return ONLY a valid JSON array. No markdown, no backticks, no explanation, no preamble. Start your response with [ and end with ].\n\n${context}${campaignStageSection}`,
        `Based on newsletter partnership data from 2024 onwards, recommend the top 10 publishers for ${issuerName}. Rank by predicted ROAS. Return ONLY a valid JSON array with these exact fields: publisher (string), predictedRoas (number, e.g. 350 means 350%), relevantSends (number), bestPlacement (string), reasoning (string). Example: [{"publisher":"Morning Brew","predictedRoas":185,"relevantSends":12,"bestPlacement":"Daily Primary","reasoning":"Strong performer for tech clients"}]`,
        abortRef.current.signal,
        () => {},
        issuerName,
      );
      console.log('[DIS] firing analyze — issuer:', issuerName);
      console.log('[DIS] agent response length:', acc.length, 'first 200 chars:', acc.slice(0, 200));
      const { data: parsed, error: parseError } = parseJSONArray<IssuerMatchResult>(acc);
      console.log('[DIS] parseJSONArray result:', parsed ? `${parsed.length} items` : `failed — ${parseError}`);
      if (parsed === null) {
        console.log('[DIS] parse failed — setting parseFailure. Raw acc length:', acc.length);
        setParseFailure(true);
      } else if (parsed.length > 0) {
        const enriched = parsed
          .filter(r => pubStageStats.has(r.publisher))
          .map(r => ({ ...r, relevantSends: pubStageStats.get(r.publisher)!.sends }));
        console.log('[DIS] enriched after pubStageStats filter:', enriched.length, '— pubStageStats size:', pubStageStats.size, '— sample publishers from agent:', parsed.slice(0, 3).map(r => r.publisher));
        // TODO: restore age affinity scoring when Age Match sheet connection is fixed.
        setResults(scoreIssuerResults(enriched.slice(0, 10), issuerName, /* ageMatchData?.rankings ?? */ []));
        setStageMatchedCount(pubStageStats.size);
      }
      // parsed.length === 0: results stays [], hasSearched true → "No matches found" shown below
    } catch (err) {
      if ((err as Error).name !== 'AbortError') setError('Request failed. Try again.');
    } finally { setLoading(false); }
  };

  const chatContext = useMemo(() => {
    const resultLines = results.map((r, i) =>
      `${i + 1}. ${r.publisher}: weightedScore=${Math.round(r.weightedScore)}%, predictedRoas=${r.predictedRoas}%, sends=${r.relevantSends}, confidence=${r.confidence}, affinityScore=${r.affinityScore}%, reasoning="${r.reasoning}"`
    ).join('\n');
    const issuerRows = rows.filter(r => r.client.toLowerCase().includes(issuerName.toLowerCase()));

    // Detect multiple distinct portal names for the same issuer (e.g. "Issuer - Reg CF" vs "Issuer - Reg A")
    const distinctPortals = [...new Set(issuerRows.map(r => r.client).filter(Boolean))];
    let disambiguationNote = '';
    if (distinctPortals.length > 1) {
      disambiguationNote = `\n\nIMPORTANT — MULTIPLE CAMPAIGNS DETECTED: This issuer has ${distinctPortals.length} separate campaigns in the historical data: ${distinctPortals.join(', ')}. The performance data below spans all campaigns combined. If the user asks about a specific campaign, ask them to clarify which one before answering — do not blend data across campaigns without making that explicit.`;
    }

    const pubStats = new Map<string, { sends: number; spend: number; fundedDollars: number }>();
    for (const r of issuerRows) {
      if (!r.publisher || r.spend === 0) continue;
      if (!pubStats.has(r.publisher)) pubStats.set(r.publisher, { sends: 0, spend: 0, fundedDollars: 0 });
      const p = pubStats.get(r.publisher)!;
      p.sends++; p.spend += r.spend; p.fundedDollars += r.fundedDollars;
    }
    const histLines = Array.from(pubStats.entries())
      .map(([pub, s]) => `  ${pub}: ${s.sends} sends, ${s.spend > 0 ? Math.round((s.fundedDollars / s.spend) * 100) : 0}% ROAS`)
      .join('\n');
    return `CURRENT CONTEXT:\nIssuer: ${issuerName || 'not selected'}${disambiguationNote}\n\nRECOMMENDED PUBLISHERS:\n${resultLines || '  (none yet — run Find Best Publishers first)'}\n\nHISTORICAL SENDS FOR ${issuerName || 'this issuer'}:\n${histLines || '  No direct history found'}`;
  }, [results, rows, issuerName]);

  const suggestedQuestions = useMemo(() => {
    const pub1 = results[0]?.publisher ?? 'Morning Brew';
    const pub2 = results[1]?.publisher ?? '1440 Media';
    return [
      `Why was ${pub1} recommended for ${issuerName || 'this issuer'}?`,
      `How has ${pub2} performed historically for similar issuers?`,
      `Compare ${pub1} vs ${pub2} for ${issuerName || 'this issuer'}`,
    ];
  }, [results, issuerName]);

  return (
    <div className="flex gap-4 items-start">
      {/* Left: form + results (60%) */}
      <div className="flex-[3] min-w-0 space-y-4">
        <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5">
          <h3 className="text-sm font-semibold text-white mb-1">Find Best Publishers for an Issuer</h3>
          <p className="text-xs text-zinc-500 mb-4">
            Select an issuer to get AI-ranked publisher recommendations based on 2024+ send history. Scores are weighted by send volume confidence.
          </p>
          <div className="flex gap-3 flex-wrap">
            <SearchableSelect
              options={clients}
              value={issuerName}
              onChange={setIssuerName}
              placeholder="Search active issuers…"
              className="flex-1 min-w-[200px]"
            />
            {(() => {
              const issuerRows = issuerName ? rows.filter(r => r.client.toLowerCase().includes(issuerName.toLowerCase())) : [];
              const stagesWithData = new Set(issuerRows.map(r => computeStage(r.isoDate, criticalPeriods)));
              const opts: [string, string][] = [
                ['Evergreen', 'Evergreen'],
                ['Key Period', 'Key Period'],
                ['Closing', 'Closing'],
              ];
              return (
                <select
                  value={campaignStage}
                  onChange={e => setCampaignStage(e.target.value)}
                  className="bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-200 focus:outline-none focus:border-cyan-500 cursor-pointer"
                >
                  {opts.map(([val, label]) => {
                    // Evergreen always available; Key Period / Closing only when sends exist
                    const hasData = val === 'Evergreen' || !issuerName || stagesWithData.has(val);
                    return (
                      <option key={val} value={val} disabled={!hasData} style={{ color: hasData ? '' : '#71717a', fontStyle: hasData ? 'normal' : 'italic' }}>
                        {hasData ? label : `${label} (no data)`}
                      </option>
                    );
                  })}
                </select>
              );
            })()}
            <button
              onClick={handleFind}
              disabled={!issuerName.trim() || loading}
              className="bg-cyan-700 hover:bg-cyan-600 disabled:bg-zinc-700 disabled:text-zinc-500 text-white text-sm px-4 py-2 rounded-lg transition-colors font-medium"
            >
              {loading ? (
                <span className="flex items-center gap-2">
                  <svg className="animate-spin w-3.5 h-3.5" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                  Analyzing…
                </span>
              ) : 'Find Best Publishers'}
            </button>
          </div>
          {error && <p className="text-xs text-red-400 mt-3">{error}</p>}
          {hasSearched && !loading && !error && parseFailure && (
            <div className="mt-4 rounded-xl border border-red-900/30 bg-zinc-900/60 px-5 py-6 text-center">
              <p className="text-sm text-zinc-300">The AI response couldn&apos;t be parsed.</p>
              <p className="text-xs text-zinc-500 mt-2 max-w-sm mx-auto">The model returned a malformed response. Please try again — this usually resolves on retry.</p>
            </div>
          )}
          {hasSearched && !loading && !error && !parseFailure && results.length === 0 && (
            <div className="mt-4 rounded-xl border border-cyan-900/30 bg-zinc-900/60 px-5 py-6 text-center">
              <p className="text-sm text-zinc-300">No matches found for <span className="text-white font-medium">{issuerName || 'this issuer'}</span>.</p>
              <p className="text-xs text-zinc-500 mt-2 max-w-sm mx-auto">Try a different issuer or there may not be enough send history to generate recommendations.</p>
            </div>
          )}
        </div>

        <MethodologyPanel />

        {results.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between px-1 flex-wrap gap-1">
              <h4 className="text-xs text-zinc-500 font-medium">
                Top publishers for <span className="text-zinc-300">{issuerName}</span>
              </h4>
              {stageMatchedCount !== null && (
                <span className="text-[11px] text-zinc-600">
                  {stageMatchedCount} publishers with 2024+ history matched
                </span>
              )}
            </div>
            {results.map((r, i) => {
              // Step 6: build content brief for this publisher
              const pubCaRows = caRows.filter(ca => ca.publisher.toLowerCase() === r.publisher.toLowerCase());
              const issuerFirst = issuerName.split(/\s+/)[0].toLowerCase();
              const issuerRows = pubCaRows.filter(ca => ca.issuer.toLowerCase().includes(issuerFirst));
              const briefRows = issuerRows.length >= 3 ? issuerRows : pubCaRows.length >= 3 ? pubCaRows : [];
              const hasDirectMatch = issuerRows.length >= 3;

              let contentBrief: { label: string; angle: string; avgRoas: number; count: number } | null = null;
              if (briefRows.length >= 3) {
                const angleMap = new Map<string, { totalRoas: number; count: number }>();
                for (const ca of briefRows) {
                  if (!ca.angle) continue;
                  if (!angleMap.has(ca.angle)) angleMap.set(ca.angle, { totalRoas: 0, count: 0 });
                  const a = angleMap.get(ca.angle)!;
                  a.totalRoas += ca.roas; a.count++;
                }
                const topAngle = Array.from(angleMap.entries())
                  .map(([angle, v]) => ({ angle, avgRoas: v.totalRoas / v.count, count: v.count }))
                  .sort((a, b) => b.avgRoas - a.avgRoas)[0];
                if (topAngle) {
                  contentBrief = {
                    label: hasDirectMatch ? `Best angle for ${issuerName}` : 'Best angle overall',
                    angle: topAngle.angle,
                    avgRoas: topAngle.avgRoas,
                    count: briefRows.length,
                  };
                }
              }

              return (
                <div
                  key={i}
                  onClick={() => onViewPublisher(r.publisher, { issuerName, campaignStage, results })}
                  className="bg-zinc-900 border border-zinc-700 hover:border-zinc-500 hover:bg-zinc-800/70 rounded-xl p-4 flex gap-4 items-start cursor-pointer transition-colors"
                >
                  <div className="text-2xl font-bold text-zinc-600 w-8 shrink-0 text-right leading-none pt-0.5">{i + 1}</div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-start justify-between gap-4">
                      <p className="text-sm font-semibold text-white">{r.publisher}</p>
                      <div className="text-right shrink-0 w-24">
                        <p className={`text-sm font-bold tabular-nums ${roasColor(r.weightedScore)}`}>{fmtRoas(r.weightedScore)}</p>
                        <p className="text-[10px] text-zinc-600 tabular-nums">{r.relevantSends} sends</p>
                      </div>
                    </div>
                    {r.bestPlacement && (
                      <p className="text-xs text-zinc-500 mt-1">Best: {r.bestPlacement}</p>
                    )}
                    {r.reasoning && <p className="text-xs text-zinc-400 mt-2">{r.reasoning}</p>}
                    {contentBrief && (
                      <div className="mt-2.5 pt-2.5 border-t border-zinc-800">
                        <p className="text-[11px] text-zinc-500">
                          <span className="text-zinc-400">{contentBrief.label}:</span>{' '}
                          <span className="text-zinc-200">{contentBrief.angle}</span>{' '}
                          <span className="text-teal-400 font-semibold">— {Math.round(contentBrief.avgRoas)}% avg ROAS</span>{' '}
                          <span className="text-zinc-600">across {contentBrief.count} sends</span>
                        </p>
                      </div>
                    )}
                    <div className="flex justify-end mt-2">
                      <button
                        onClick={e => { e.stopPropagation(); setChatPendingQ(`Why was ${r.publisher} recommended for ${issuerName}?`); }}
                        className="text-[11px] text-teal-500 hover:text-teal-300 transition-colors"
                      >
                        Ask why →
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
            <p className="text-[11px] text-zinc-600 px-1 pt-1">Recommendations based on 2024+ sends only. Use Newsletter Library for full historical data.</p>
          </div>
        )}
      </div>

      {/* Right: chat panel (40%) */}
      <div className="flex-[2] sticky top-4">
        <DISChatPanel
          contextText={chatContext}
          pendingQuestion={chatPendingQ}
          onPendingConsumed={() => setChatPendingQ(null)}
          suggestedQuestions={suggestedQuestions}
        />
      </div>
    </div>
  );
}

// ── Publisher Match view ──────────────────────────────────────────────────────

function buildDowTable(rows: DisRow[]): { day: string; sends: number; roas: number }[] {
  return DOW_ORDER.map(day => {
    const dr = rows.filter(r => r.dayOfWeek === day && r.spend > 0);
    const spend = dr.reduce((s, r) => s + r.spend, 0);
    return { day, sends: dr.length, roas: spend > 0 ? (dr.reduce((s, r) => s + r.fundedDollars, 0) / spend) * 100 : 0 };
  });
}

function PublisherMatchView({
  rows, publishers, ageMatchData, onPublisherChange, initialPublisher,
}: {
  rows: DisRow[]; publishers: string[];
  ageMatchData: AgeMatchData | null;
  onPublisherChange?: (pub: string) => void;
  initialPublisher?: string;
}) {
  const [matchPublisher, setMatchPublisher] = useState(initialPublisher ?? '');

  // Sync publisher selection to URL
  useEffect(() => {
    onPublisherChange?.(matchPublisher);
  }, [matchPublisher]); // eslint-disable-line react-hooks/exhaustive-deps
  const [matchDate, setMatchDate] = useState('');
  const [results, setResults] = useState<ScoredPublisherResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [parseFailure, setParseFailure] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [dowMeta, setDowMeta] = useState<{ selectedDay: string; usedDow: boolean; dowSends: number } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [chatPendingQ, setChatPendingQ] = useState<string | null>(null);

  // DOW performance table for selected publisher
  const dowTable = useMemo(() => {
    if (!matchPublisher) return null;
    const pubRows = rows.filter(r => r.publisher === matchPublisher && r.spend > 0);
    if (pubRows.length === 0) return null;
    return buildDowTable(pubRows);
  }, [rows, matchPublisher]);

  // Formatted date label
  const dateLabel = useMemo(() => {
    if (!matchDate) return null;
    const d = new Date(matchDate + 'T00:00:00');
    const day = d.toLocaleDateString('en-US', { weekday: 'long' });
    const formatted = d.toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
    return { day, formatted };
  }, [matchDate]);

  const handleFind = async () => {
    if (!matchPublisher.trim()) return;
    if (abortRef.current) abortRef.current.abort();
    abortRef.current = new AbortController();
    setLoading(true); setResults([]); setError(''); setParseFailure(false); setDowMeta(null); setHasSearched(true);
    try {
      // Restrict to 2024+ sends only — excludes dormant client relationships from recommendations
      const recentPubRows = rows.filter(r => r.publisher === matchPublisher && parseInt(r.year) >= 2024);

      let contextRows = recentPubRows;
      let dowNote = '';
      let selectedDay = '';
      let usedDow = false;

      if (matchDate && dateLabel) {
        selectedDay = dateLabel.day;
        const dowRows = recentPubRows.filter(r => r.dayOfWeek === selectedDay);

        const calcRoas = (rs: typeof recentPubRows) => {
          const spend = rs.filter(r => r.spend > 0).reduce((s, r) => s + r.spend, 0);
          const funded = rs.filter(r => r.spend > 0).reduce((s, r) => s + r.fundedDollars, 0);
          return spend > 0 ? Math.round((funded / spend) * 100) : 0;
        };
        console.log('[Publisher Match DOW]', {
          selectedDate: matchDate,
          extractedDay: selectedDay,
          recentPublisherSends: recentPubRows.length,
          dowMatchedSends: dowRows.length,
          allSendsRoas: calcRoas(recentPubRows) + '%',
          dowFilteredRoas: calcRoas(dowRows) + '%',
          usingDowFilter: dowRows.length >= 3,
        });

        if (dowRows.length >= 3) {
          contextRows = dowRows;
          usedDow = true;
          dowNote = ` The send date is ${dateLabel.formatted} (a ${selectedDay}). Performance data is filtered to historical ${selectedDay} sends only (2024+) — day of week is the best available proxy for future date performance.`;
        } else {
          dowNote = ` The send date is ${dateLabel.formatted} (a ${selectedDay}). Only ${dowRows.length} ${selectedDay} sends exist for this publisher since 2024 — showing overall 2024+ average (limited day-of-week data).`;
        }
        setDowMeta({ selectedDay, usedDow, dowSends: dowRows.length });
      }

      const context = buildPublisherContext(contextRows, matchPublisher);
      const acc = await streamAnalyze(
        `You are a newsletter partnerships expert. You have historical performance data below. Return ONLY a valid JSON array. No markdown, no backticks, no explanation, no preamble. Start your response with [ and end with ].\n\n${context}`,
        `Based on newsletter partnership data from 2024 onwards, which issuers/clients would be the best fit for ${matchPublisher}?${dowNote} Consider ROAS by client, campaign stage performance, and publisher audience fit. Return ONLY a valid JSON array (top 5) with these exact fields: client (string), predictedRoas (number, e.g. 350 means 350%), historicalSends (number), campaignStageNote (string, e.g. "typically in urgency period in Q1"), reasoning (string, one sentence). Example: [{"client":"Acme Inc","predictedRoas":200,"historicalSends":8,"campaignStageNote":"strong in Evergreen","reasoning":"Consistent performer"}]`,
        abortRef.current.signal,
        () => {},
      );
      console.log('[Publisher Match] raw API response:', acc);
      const { data: parsed, error: parseError } = parseJSONArray<PublisherMatchResult>(acc);
      console.log('[Publisher Match] parseJSONArray result:', parsed ? `${parsed.length} items` : `failed — ${parseError}`);
      if (parsed === null) {
        setParseFailure(true);
      } else if (parsed.length > 0) {
        // TODO: restore age affinity scoring when Age Match sheet connection is fixed.
        setResults(scorePublisherResults(parsed.slice(0, 5), matchPublisher, /* ageMatchData?.rankings ?? */ []));
      }
      // parsed.length === 0: results stays [], hasSearched true → "No matches found" shown below
    } catch (err) {
      if ((err as Error).name !== 'AbortError') setError('Request failed. Try again.');
    } finally { setLoading(false); }
  };

  const dowMaxRoas = dowTable ? Math.max(...dowTable.map(d => d.roas), 1) : 1;

  const chatContext = useMemo(() => {
    const resultLines = results.map((r, i) =>
      `${i + 1}. ${r.client}: weightedScore=${Math.round(r.weightedScore)}%, predictedRoas=${r.predictedRoas}%, sends=${r.historicalSends}, confidence=${r.confidence}, affinityScore=${r.affinityScore}%, reasoning="${r.reasoning}"`
    ).join('\n');
    const pubRows = rows.filter(r => r.publisher === matchPublisher && r.spend > 0);
    const clientStats = new Map<string, { sends: number; spend: number; fundedDollars: number }>();
    for (const r of pubRows) {
      if (!r.client) continue;
      if (!clientStats.has(r.client)) clientStats.set(r.client, { sends: 0, spend: 0, fundedDollars: 0 });
      const p = clientStats.get(r.client)!;
      p.sends++; p.spend += r.spend; p.fundedDollars += r.fundedDollars;
    }
    const histLines = Array.from(clientStats.entries())
      .map(([c, s]) => `  ${c}: ${s.sends} sends, ${s.spend > 0 ? Math.round((s.fundedDollars / s.spend) * 100) : 0}% ROAS`)
      .join('\n');
    const dowLines = dowTable ? dowTable.filter(d => d.roas > 0)
      .map(d => `  ${d.day}: ${Math.round(d.roas)}% ROAS (${d.sends} sends)`).join('\n') : '';
    return `CURRENT CONTEXT:\nPublisher: ${matchPublisher || 'not selected'}\n${matchDate ? `Send Date: ${matchDate} (${dateLabel?.day ?? ''})` : ''}\n\nRECOMMENDED ISSUERS:\n${resultLines || '  (none yet — run Find Best Issuers first)'}\n\nHISTORICAL SENDS FOR ${matchPublisher || 'this publisher'} BY CLIENT:\n${histLines || '  No history found'}\n\nDAY OF WEEK PERFORMANCE:\n${dowLines || '  No data'}`;
  }, [results, rows, matchPublisher, matchDate, dateLabel, dowTable]);

  const suggestedQuestions = useMemo(() => {
    const client1 = results[0]?.client ?? 'the top issuer';
    return [
      `Which issuer has the best historical ROAS with ${matchPublisher || 'this publisher'}?`,
      `How does ${matchPublisher || 'this publisher'} perform in Final Week campaigns?`,
      `Why was ${client1} recommended for ${matchPublisher || 'this publisher'}?`,
    ];
  }, [results, matchPublisher]);

  return (
    <div className="flex gap-4 items-start">
      {/* Left: form + results (60%) */}
      <div className="flex-[3] min-w-0 space-y-4">
        <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5">
          <h3 className="text-sm font-semibold text-white mb-1">Find Best Issuers for a Publisher</h3>
          <p className="text-xs text-zinc-500 mb-4">
            Select a publisher and optional send date to get AI-ranked issuer recommendations. When a date is provided, predictions are based on historical performance for that day of week.
          </p>
          <div className="flex gap-3 flex-wrap">
            <SearchableSelect
              options={publishers}
              value={matchPublisher}
              onChange={v => { setMatchPublisher(v); setResults([]); setDowMeta(null); }}
              placeholder="Search publishers…"
              className="flex-1 min-w-[200px]"
            />
            <div className="flex flex-col gap-1">
              <input
                type="date"
                value={matchDate}
                onChange={e => setMatchDate(e.target.value)}
                className="bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-200 focus:outline-none focus:border-cyan-500 [color-scheme:dark]"
                style={{ colorScheme: 'dark' }}
              />
              {dateLabel && (
                <span className="text-[11px] text-cyan-400 font-medium px-1">
                  Available: {dateLabel.day}, {dateLabel.formatted}
                </span>
              )}
            </div>
            <button
              onClick={handleFind}
              disabled={!matchPublisher.trim() || loading}
              className="bg-cyan-700 hover:bg-cyan-600 disabled:bg-zinc-700 disabled:text-zinc-500 text-white text-sm px-4 py-2 rounded-lg transition-colors font-medium self-start"
            >
              {loading ? (
                <span className="flex items-center gap-2">
                  <svg className="animate-spin w-3.5 h-3.5" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                  Analyzing…
                </span>
              ) : 'Find Best Issuers'}
            </button>
          </div>
          {error && <p className="text-xs text-red-400 mt-3">{error}</p>}
          {hasSearched && !loading && !error && parseFailure && (
            <div className="mt-4 rounded-xl border border-red-900/30 bg-zinc-900/60 px-5 py-6 text-center">
              <p className="text-sm text-zinc-300">The AI response couldn&apos;t be parsed.</p>
              <p className="text-xs text-zinc-500 mt-2 max-w-sm mx-auto">The model returned a malformed response. Please try again — this usually resolves on retry.</p>
            </div>
          )}
          {hasSearched && !loading && !error && !parseFailure && results.length === 0 && (
            <div className="mt-4 rounded-xl border border-cyan-900/30 bg-zinc-900/60 px-5 py-6 text-center">
              <p className="text-sm text-zinc-300">No issuer matches found for <span className="text-white font-medium">{matchPublisher || 'this publisher'}</span>{dateLabel && <> on <span className="text-white font-medium">{dateLabel.formatted}</span></>}</p>
              <p className="text-xs text-zinc-500 mt-2 max-w-sm mx-auto">Try a different date or check if this publisher has recent send history.</p>
            </div>
          )}
        </div>

        <MethodologyPanel />

        {/* Day of week performance panel — shown when publisher selected */}
        {dowTable && matchPublisher && (
          <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5">
            <div className="flex items-center justify-between mb-3">
              <h4 className="text-sm font-semibold text-white">Day of Week Performance — {matchPublisher}</h4>
              <p className="text-[11px] text-zinc-600">Day of week is the best available proxy for future send performance</p>
            </div>
            <div className="flex items-end gap-2 h-20">
              {dowTable.map(d => {
                const h = d.roas > 0 ? Math.max(4, (d.roas / dowMaxRoas) * 64) : 0;
                const isSelected = dateLabel?.day === d.day;
                const isTop = d.roas > 0 && d.roas === Math.max(...dowTable.map(x => x.roas));
                return (
                  <div key={d.day} className="flex flex-col items-center gap-1 flex-1">
                    <div className="relative flex items-end" style={{ height: 64 }}>
                      <div
                        className={`w-full rounded-sm ${
                          isSelected ? 'bg-cyan-400 ring-1 ring-cyan-300' :
                          isTop ? 'bg-cyan-600' : 'bg-zinc-700'
                        }`}
                        style={{ height: h || 2 }}
                        title={`${d.day}: ${fmtRoas(d.roas)} avg ROAS (${d.sends} sends)`}
                      />
                    </div>
                    <span className={`text-[9px] leading-none font-medium ${isSelected ? 'text-cyan-400' : 'text-zinc-500'}`}>{d.day.slice(0, 2)}</span>
                    {d.roas > 0 && <span className={`text-[9px] leading-none ${isSelected ? 'text-cyan-300' : 'text-zinc-500'}`}>{Math.round(d.roas)}%</span>}
                    {d.sends > 0 && <span className="text-[8px] text-zinc-700 leading-none">{d.sends}x</span>}
                  </div>
                );
              })}
            </div>
            {dateLabel && (
              <p className="text-[11px] text-zinc-600 mt-2">
                {dateLabel.day} highlighted — selected date falls on a {dateLabel.day}
              </p>
            )}
          </div>
        )}

        {/* Publisher audience profile */}
        {matchPublisher && ageMatchData && (() => {
          const profile = ageMatchData.publisherProfiles.find(
            p => p.publisher.toLowerCase() === matchPublisher.toLowerCase(),
          );
          if (!profile) return null;
          return (
            <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5">
              <h4 className="text-sm font-semibold text-white mb-1">Publisher Audience — {matchPublisher}</h4>
              <p className="text-xs text-zinc-500 mb-3">Age distribution of this publisher&apos;s audience</p>
              <AgeBars distribution={profile.ageDistribution} />
            </div>
          );
        })()}

        {results.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between px-1">
              <h4 className="text-xs text-zinc-500 font-medium">
                Best issuer fits for <span className="text-zinc-300">{matchPublisher}</span>
              </h4>
              {dowMeta && (
                <span className="text-[11px] text-zinc-600">
                  {dowMeta.usedDow
                    ? `Predicted ROAS based on historical ${dowMeta.selectedDay} performance (${dowMeta.dowSends} sends)`
                    : `Limited ${dowMeta.selectedDay} data (${dowMeta.dowSends} sends) — showing overall average`}
                </span>
              )}
            </div>
            {results.map((r, i) => (
              <div key={i} className="bg-zinc-900 border border-zinc-700 rounded-xl p-4 flex gap-4 items-start">
                <div className="text-2xl font-bold text-zinc-600 w-8 shrink-0 text-right leading-none pt-0.5">{i + 1}</div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-start justify-between gap-4">
                    <p className="text-sm font-semibold text-white">{r.client}</p>
                    <div className="text-right shrink-0 w-24">
                      <p className={`text-sm font-bold tabular-nums ${roasColor(r.weightedScore)}`}>{fmtRoas(r.weightedScore)}</p>
                      <p className="text-[10px] text-zinc-600 tabular-nums">{r.historicalSends} sends</p>
                    </div>
                  </div>
                  {r.campaignStageNote && (
                    <p className="text-xs text-zinc-500 mt-1">{r.campaignStageNote}</p>
                  )}
                  {r.reasoning && <p className="text-xs text-zinc-400 mt-2">{r.reasoning}</p>}
                  <div className="flex justify-end mt-2">
                    <button
                      onClick={() => setChatPendingQ(`Why was ${r.client} recommended for ${matchPublisher}?`)}
                      className="text-[11px] text-teal-500 hover:text-teal-300 transition-colors"
                    >
                      Ask why →
                    </button>
                  </div>
                </div>
              </div>
            ))}
            <p className="text-[11px] text-zinc-600 px-1 pt-1">Recommendations based on 2024+ sends only. Use Newsletter Library for full historical data.</p>
          </div>
        )}
      </div>

      {/* Right: chat panel (40%) */}
      <div className="flex-[2] sticky top-4">
        <DISChatPanel
          contextText={chatContext}
          pendingQuestion={chatPendingQ}
          onPendingConsumed={() => setChatPendingQ(null)}
          suggestedQuestions={suggestedQuestions}
        />
      </div>
    </div>
  );
}

// ── Matchmaker (combines Issuer Match + Publisher Match) ──────────────────────

function MatchmakerView({
  rows, clients, publishers, onViewPublisher, initialState, ageMatchData, onIssuerStateChange, onPublisherChange, initialDisPublisher,
}: {
  rows: DisRow[];
  clients: string[];
  publishers: string[];
  onViewPublisher: (pub: string, state: SavedIssuerState) => void;
  initialState?: SavedIssuerState;
  ageMatchData: AgeMatchData | null;
  onIssuerStateChange?: (issuerName: string, stage: string) => void;
  onPublisherChange?: (pub: string) => void;
  initialDisPublisher?: string;
}) {
  const [mode, setMode] = useState<'issuer' | 'publisher'>(initialState ? 'issuer' : 'issuer');
  return (
    <div className="space-y-4">
      {/* Prominent segmented control */}
      <div className="grid grid-cols-2 gap-2">
        <button
          onClick={() => setMode('issuer')}
          className={`flex items-center gap-3 px-5 py-4 rounded-xl border-2 transition-all text-left ${
            mode === 'issuer'
              ? 'bg-cyan-500 border-cyan-500 text-zinc-900'
              : 'bg-zinc-900 border-zinc-700 text-cyan-400 hover:border-cyan-600'
          }`}
        >
          {/* Calendar icon */}
          <svg className="w-6 h-6 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="4" width="18" height="18" rx="2" />
            <line x1="16" y1="2" x2="16" y2="6" />
            <line x1="8" y1="2" x2="8" y2="6" />
            <line x1="3" y1="10" x2="21" y2="10" />
          </svg>
          <div>
            <p className={`text-sm font-bold leading-tight ${mode === 'issuer' ? 'text-zinc-900' : 'text-white'}`}>Plan a Campaign</p>
            <p className={`text-xs mt-0.5 leading-snug ${mode === 'issuer' ? 'text-zinc-700' : 'text-zinc-500'}`}>Start with an issuer → get publisher recommendations</p>
          </div>
        </button>
        <button
          onClick={() => setMode('publisher')}
          className={`flex items-center gap-3 px-5 py-4 rounded-xl border-2 transition-all text-left ${
            mode === 'publisher'
              ? 'bg-cyan-500 border-cyan-500 text-zinc-900'
              : 'bg-zinc-900 border-zinc-700 text-cyan-400 hover:border-cyan-600'
          }`}
        >
          {/* Newspaper icon */}
          <svg className="w-6 h-6 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 22h16a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16a2 2 0 0 1-2 2Zm0 0a2 2 0 0 1-2-2v-9c0-1.1.9-2 2-2h2" />
            <line x1="11" y1="8" x2="17" y2="8" />
            <line x1="11" y1="12" x2="17" y2="12" />
            <line x1="11" y1="16" x2="17" y2="16" />
          </svg>
          <div>
            <p className={`text-sm font-bold leading-tight ${mode === 'publisher' ? 'text-zinc-900' : 'text-white'}`}>Fill a Placement</p>
            <p className={`text-xs mt-0.5 leading-snug ${mode === 'publisher' ? 'text-zinc-700' : 'text-zinc-500'}`}>Start with a publisher date → get issuer recommendations</p>
          </div>
        </button>
      </div>
      {mode === 'issuer' && (
        <IssuerMatchView
          rows={rows}
          clients={clients}
          onViewPublisher={onViewPublisher}
          initialState={initialState}
          ageMatchData={ageMatchData}
          onIssuerStateChange={onIssuerStateChange}
        />
      )}
      {mode === 'publisher' && (
        <PublisherMatchView rows={rows} publishers={publishers} ageMatchData={ageMatchData} onPublisherChange={onPublisherChange} initialPublisher={initialDisPublisher} />
      )}
    </div>
  );
}

// ── Main DISTab component ─────────────────────────────────────────────────────

export default function DISTab({
  view, onViewChange, initialPublisher, onInitialPublisherConsumed, libraryResetKey,
  onDeepStateChange, initialDeepParams,
}: {
  view: DISView;
  onViewChange: (v: DISView) => void;
  initialPublisher?: string | null;
  onInitialPublisherConsumed?: () => void;
  libraryResetKey?: number;
  onDeepStateChange?: DeepStateCallback;
  initialDeepParams?: Record<string, string>;
}) {
  const [data, setData] = useState<{ rows: DisRow[]; publishers: string[]; clients: string[] } | null>(null);
  const [ageMatchData, setAgeMatchData] = useState<AgeMatchData | null>(null);
  const [caStats, setCaStats] = useState<{ placements: number; publishers: number; issuers: number; yearRange: string } | null>(null);
  const [contentRows, setContentRows] = useState<ContentAnalysisRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Library view state
  const [publisherSearch, setPublisherSearch] = useState('');
  const [selectedClient, setSelectedClient] = useState('');
  const [selectedPublisher, setSelectedPublisher] = useState<string | null>(null);
  const [savedIssuerState, setSavedIssuerState] = useState<SavedIssuerState | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>('avgRoas');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [dateFilter, setDateFilter] = useState<'all' | '2024' | '2025' | '2026' | 'custom'>('all');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');

  // Agent prefill (set by "Ask morpheus" button)
  const [agentPrefill, setAgentPrefill] = useState('');

  // ── Deep-link: open publisher detail when navigated from Partnerships ────────
  useEffect(() => {
    if (!initialPublisher) return;
    onViewChange('library');
    setSelectedPublisher(initialPublisher);
    onInitialPublisherConsumed?.();
  }, [initialPublisher]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Reset publisher panel when "Newsletter Library" nav is clicked ────────────
  useEffect(() => {
    if (!libraryResetKey) return;
    setSelectedPublisher(null);
    setPublisherSearch('');
  }, [libraryResetKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Restore deep state from URL on mount ──────────────────────────────────
  useEffect(() => {
    if (!initialDeepParams || Object.keys(initialDeepParams).length === 0) return;
    // Library
    if (initialDeepParams.publisher) { setPublisherSearch(initialDeepParams.publisher); setSelectedPublisher(initialDeepParams.publisher); }
    if (initialDeepParams.issuer) setSelectedClient(initialDeepParams.issuer);
    if (initialDeepParams.sort) {
      const last_ = initialDeepParams.sort.lastIndexOf('_');
      if (last_ > 0) {
        const key = initialDeepParams.sort.slice(0, last_) as SortKey;
        const dir = initialDeepParams.sort.slice(last_ + 1) as 'asc' | 'desc';
        if (dir === 'asc' || dir === 'desc') { setSortKey(key); setSortDir(dir); }
      }
    }
    // Date filter — restore preset or custom range
    if (initialDeepParams.date) {
      const d = initialDeepParams.date as 'all' | '2024' | '2025' | '2026' | 'custom';
      setDateFilter(d);
      if (d === 'custom') {
        if (initialDeepParams.start) setCustomStart(initialDeepParams.start);
        if (initialDeepParams.end)   setCustomEnd(initialDeepParams.end);
      }
    }
    // Matchmaker — pre-populate savedIssuerState so IssuerMatchView picks it up
    if (initialDeepParams.dis_issuer) {
      setSavedIssuerState({ issuerName: initialDeepParams.dis_issuer, campaignStage: urlToStage(initialDeepParams.dis_stage ?? ''), results: [] });
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Sync library state to URL ─────────────────────────────────────────────
  useEffect(() => {
    if (!onDeepStateChange) return;
    onDeepStateChange({
      publisher: publisherSearch || null,
      issuer:    selectedClient || null,
      sort:      (sortKey !== 'avgRoas' || sortDir !== 'desc') ? `${sortKey}_${sortDir}` : null,
      date:      dateFilter !== 'all' ? dateFilter : null,
      start:     dateFilter === 'custom' && customStart ? customStart : null,
      end:       dateFilter === 'custom' && customEnd   ? customEnd   : null,
    });
  }, [publisherSearch, selectedClient, sortKey, sortDir, dateFilter, customStart, customEnd]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Fetch data ───────────────────────────────────────────────────────────────
  useEffect(() => {
    Promise.all([
      fetch('/api/dis').then(r => r.json()),
      // TODO: restore age affinity scoring when Age Match sheet connection is fixed.
      // fetch('/api/age-match').then(r => r.json()).catch(() => null),
      fetch('/api/content-analysis').then(r => r.json()).catch(() => null),
    ]).then(([disData, caData]) => {
      console.log('[DISTab] /api/dis response — clients:', disData?.clients, '| rows:', disData?.rows?.length, '| publishers:', disData?.publishers?.length);
      setData(disData);
      // TODO: restore age affinity scoring when Age Match sheet connection is fixed.
      // if (ageData && !ageData.error) setAgeMatchData(ageData);
      if (caData?.rows?.length) {
        const rows = caData.rows as ContentAnalysisRow[];
        setContentRows(rows);
        const pubs = new Set(rows.map((r: ContentAnalysisRow) => r.publisher)).size;
        const iss = new Set(rows.map((r: ContentAnalysisRow) => r.issuer).filter(Boolean)).size;
        const years = rows.map((r: ContentAnalysisRow) => parseInt(r.date?.slice(0, 4))).filter(y => !isNaN(y));
        const yearRange = years.length
          ? `${Math.min(...years)}–${Math.max(...years)}`
          : '';
        setCaStats({ placements: rows.length, publishers: pubs, issuers: iss, yearRange });
      }
      setLoading(false);
    }).catch(e => { setError(e.message ?? 'Failed to load'); setLoading(false); });
  }, []);




  // ── Computed ─────────────────────────────────────────────────────────────────
  const clientFilteredRows = useMemo(() => {
    if (!data) return [];
    return selectedClient ? data.rows.filter(r => r.client.toLowerCase().includes(selectedClient.toLowerCase())) : data.rows;
  }, [data, selectedClient]);

  const dateFilteredRows = useMemo(() => {
    if (dateFilter === 'all') return clientFilteredRows;
    if (dateFilter === 'custom') {
      const start = customStart ? parseDisDate(customStart) : null;
      const end   = customEnd   ? parseDisDate(customEnd)   : null;
      if (!start && !end) return clientFilteredRows;
      return clientFilteredRows.filter(r => {
        const d = parseDisDate(r.date);
        if (!d) return true;
        const dTs = d.getTime();
        if (start && dTs < start.getTime()) return false;
        if (end   && dTs > end.getTime())   return false;
        return true;
      });
    }
    const year = parseInt(dateFilter);
    return clientFilteredRows.filter(r => parseInt(r.year) === year);
  }, [clientFilteredRows, dateFilter, customStart, customEnd]);

  const summary = useMemo(() => {
    const rows = dateFilteredRows;
    const totalSpend = rows.reduce((s, r) => s + r.spend, 0);
    const totalFundedDollars = rows.reduce((s, r) => s + r.fundedDollars, 0);
    const totalFunded = rows.reduce((s, r) => s + r.funded, 0);
    return {
      totalSends: rows.length,
      withConversions: rows.filter(r => r.funded > 0).length,
      avgRoas: totalSpend > 0 ? (totalFundedDollars / totalSpend) * 100 : 0,
      cpa: totalFunded > 0 ? totalSpend / totalFunded : 0,
      totalFunded,
      totalFundedDollars,
      totalSpend,
    };
  }, [dateFilteredRows]);

  const publisherStats = useMemo((): PublisherStat[] => {
    const map = new Map<string, DisRow[]>();
    for (const r of dateFilteredRows) {
      if (!r.publisher) continue;
      if (!map.has(r.publisher)) map.set(r.publisher, []);
      map.get(r.publisher)!.push(r);
    }
    return Array.from(map.entries()).map(([publisher, rows]) => {
      const agg = aggregatePublisher(rows);
      const clientMap = new Map<string, { spend: number; funded: number }>();
      for (const r of rows) {
        if (!r.client) continue;
        if (!clientMap.has(r.client)) clientMap.set(r.client, { spend: 0, funded: 0 });
        const c = clientMap.get(r.client)!; c.spend += r.spend; c.funded += r.fundedDollars;
      }
      const bestClient = Array.from(clientMap.entries())
        .map(([c, d]) => ({ c, roas: d.spend > 0 ? (d.funded / d.spend) * 100 : 0 }))
        .sort((a, b) => b.roas - a.roas)[0]?.c ?? '—';
      return { publisher, ...agg, bestClient, bestUrgencyLift: computeBestUrgencyLift(rows) };
    });
  }, [dateFilteredRows]);

  const displayedStats = useMemo(() => {
    let stats = publisherStats;
    if (publisherSearch.trim()) { const q = publisherSearch.toLowerCase(); stats = stats.filter(p => p.publisher.toLowerCase().includes(q)); }
    return sortStats(stats, sortKey, sortDir);
  }, [publisherStats, publisherSearch, sortKey, sortDir]);

  const detailRows = useMemo(() => {
    if (!selectedPublisher) return [];
    return dateFilteredRows.filter(r => r.publisher === selectedPublisher);
  }, [dateFilteredRows, selectedPublisher]);

  const handleSort = (col: SortKey) => {
    if (col === sortKey) setSortDir(d => d === 'desc' ? 'asc' : 'desc');
    else { setSortKey(col); setSortDir('desc'); }
  };

  const handleViewPublisher = (pub: string, issuerState: SavedIssuerState) => {
    setSavedIssuerState(issuerState);
    onViewChange('library');
    setSelectedPublisher(pub);
  };

  // ── Loading / error states ────────────────────────────────────────────────
  if (loading) {
    return (
      <div className="flex items-center justify-center py-32">
        <div className="flex flex-col items-center gap-3">
          <svg className="animate-spin w-6 h-6 text-cyan-400" fill="none" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
          </svg>
          <p className="text-sm text-zinc-500">Loading publisher data…</p>
        </div>
      </div>
    );
  }

  if (error) {
    return <div className="flex items-center justify-center py-32"><p className="text-sm text-red-400">{error}</p></div>;
  }

  return (
    <div className="space-y-4">

      {/* Header */}
      <h2 className="text-lg font-semibold text-white">
        Publisher Hub - {view === 'library' ? 'Newsletter Library'
          : view === 'matchmaker' ? 'Dynamic Inventory System'
          : view === 'content-repo' ? 'Content Repository'
          : 'Planning Agent'}
      </h2>

      {/* Matchmaker view */}
      {view === 'matchmaker' && (
        <MatchmakerView
          rows={data?.rows ?? []}
          clients={data?.clients ?? []}
          publishers={data?.publishers ?? []}
          onViewPublisher={handleViewPublisher}
          initialState={savedIssuerState ?? undefined}
          ageMatchData={ageMatchData}
          onIssuerStateChange={(issuerName, stage) => onDeepStateChange?.({ dis_issuer: issuerName || null, dis_stage: issuerName ? stageToUrl(stage) : null })}
          onPublisherChange={(pub) => onDeepStateChange?.({ dis_publisher: pub || null })}
          initialDisPublisher={initialDeepParams?.dis_publisher}
        />
      )}

      {/* Content Repository view */}
      {view === 'content-repo' && <ContentRepoView caStats={caStats} onDeepStateChange={onDeepStateChange} initialDeepParams={initialDeepParams} disRows={data?.rows ?? []} />}

      {/* Agents view — always mounted to persist chat state across sub-tab switches */}
      <div className={view !== 'agents' ? 'hidden' : ''}>
        <AgentsChatView
          rows={data?.rows ?? []}
          externalQuery={agentPrefill}
          issuerName={selectedClient || savedIssuerState?.issuerName || initialDeepParams?.dis_issuer || undefined}
        />
      </div>

      {/* Library view */}
      {view === 'library' && (
        <>
          {/* Date range — sticky below nav */}
          <div className="bg-zinc-900 border border-zinc-700 rounded-xl px-5 py-3 sticky top-14 z-20 shadow-[0_4px_16px_rgba(0,0,0,0.5)]">
            <div className="flex gap-3 flex-wrap items-center">
              {(['all', '2024', '2025', '2026', 'custom'] as const).map(f => (
                <button
                  key={f}
                  onClick={() => { setDateFilter(f); }}
                  className={`text-xs px-2.5 py-1 rounded-md transition-colors font-medium ${
                    dateFilter === f
                      ? 'bg-amber-600 text-white'
                      : 'bg-zinc-800 text-zinc-400 hover:text-zinc-200 border border-zinc-700'
                  }`}
                >
                  {f === 'all' ? 'All Time' : f === 'custom' ? 'Custom' : f}
                </button>
              ))}
              {dateFilter === 'custom' && (
                <>
                  <input
                    type="date"
                    value={customStart}
                    onChange={e => { setCustomStart(e.target.value); }}
                    className="bg-zinc-800 border border-zinc-700 rounded-lg px-2.5 py-1 text-xs text-zinc-200 focus:outline-none focus:border-amber-500 [color-scheme:dark]"
                  />
                  <span className="text-zinc-600 text-xs">to</span>
                  <input
                    type="date"
                    value={customEnd}
                    onChange={e => { setCustomEnd(e.target.value); }}
                    className="bg-zinc-800 border border-zinc-700 rounded-lg px-2.5 py-1 text-xs text-zinc-200 focus:outline-none focus:border-amber-500 [color-scheme:dark]"
                  />
                </>
              )}
            </div>
          </div>

          {/* Portfolio trend chart */}
          {!selectedPublisher && <PortfolioTrendChart rows={dateFilteredRows} />}

          {/* Publisher / client filters */}
          <div className="bg-zinc-900 border border-zinc-700 rounded-xl px-5 py-3">
            <div className="flex gap-3 flex-wrap">
              <SearchableSelect
                options={data?.publishers ?? []}
                value={publisherSearch}
                onChange={v => { setPublisherSearch(v); if (v) setSelectedPublisher(v); else setSelectedPublisher(null); }}
                placeholder="Search publishers…"
                className="flex-1 min-w-[200px]"
              />
              <SearchableSelect
                options={data?.clients ?? []}
                value={selectedClient}
                onChange={v => { setSelectedClient(v); setSelectedPublisher(null); }}
                placeholder="Search clients…"
                className="min-w-[160px]"
              />
              {(publisherSearch || selectedClient) && (
                <button onClick={() => { setPublisherSearch(''); setSelectedClient(''); setSelectedPublisher(null); }}
                  className="text-xs text-zinc-500 hover:text-zinc-300 bg-zinc-800 border border-zinc-700 px-3 py-2 rounded-lg transition-colors">
                  Clear
                </button>
              )}
            </div>
          </div>

          {/* Summary stats — hidden when publisher detail is open */}
          {!selectedPublisher && <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
            {[
              { label: 'Total Sends', value: fmtInt(summary.totalSends) },
              { label: 'Total Spend', value: fmtCurrency(summary.totalSpend) },
              { label: 'Avg Funded ROAS', value: fmtRoas(summary.avgRoas) },
              { label: 'Avg Cost per Funded', value: summary.cpa > 0 ? fmtCurrency(summary.cpa) : '—' },
              { label: 'Total Funded Investors', value: fmtInt(summary.totalFunded) },
              { label: 'Total Funded $', value: fmtCurrency(summary.totalFundedDollars) },
            ].map(s => (
              <div key={s.label} className="bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-2.5 text-center">
                <p className="text-[10px] text-zinc-500 leading-tight">{s.label}</p>
                <p className="text-sm font-semibold text-white mt-1">{s.value}</p>
              </div>
            ))}
          </div>}

          {/* Publisher detail or table */}
          {selectedPublisher ? (
            <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5">
              <PublisherDetail
                rows={detailRows}
                publisher={selectedPublisher}
                dateRangeLabel={dateFilter === 'all' ? 'all-time' : dateFilter === 'custom' ? `${customStart || 'start'}-to-${customEnd || 'end'}` : dateFilter}
                onAskMorpheus={query => { setAgentPrefill(query); onViewChange('agents'); }}
                onClose={() => { setSelectedPublisher(null); setSavedIssuerState(null); }}
                onBackToIssuerMatch={savedIssuerState ? () => {
                  setSelectedPublisher(null);
                  onViewChange('matchmaker');
                } : undefined}
                ageMatchData={ageMatchData}
                contentRows={contentRows}
              />
            </div>
          ) : (
            <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-zinc-800 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">Publisher Performance</h3>
                <span className="text-xs text-zinc-600">
                  {publisherSearch.trim() || selectedClient
                    ? `Showing ${displayedStats.length} of ${publisherStats.length} publishers`
                    : `${displayedStats.length} publishers`}
                  {dateFilter !== 'all' && (
                    <span className="ml-1.5 text-amber-600/80">
                      · {dateFilter === 'custom'
                        ? `${customStart || '?'} – ${customEnd || '?'}`
                        : `${dateFilter} only`} ({dateFilteredRows.length.toLocaleString('en-US')} sends)
                    </span>
                  )}
                </span>
              </div>
              <div className="overflow-auto">
                <table className="w-full">
                  <thead className="bg-zinc-900 border-b border-zinc-800">
                    <tr>
                      <Th label="Publisher"            col="publisher"          sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                      <Th label="Sends"                col="totalSends"         sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                      <Th label="Avg Funded ROAS"      col="avgRoas"            sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                      <Th label="Avg Cost per Funded"  col="cpa"                sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                      <Th label="Total Funded $"       col="totalFundedDollars" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                      <Th label="Funded Investors"     col="totalFunded"        sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                      <Th label="Best Client"          col="bestClient"         sortKey={sortKey} sortDir={sortDir} onSort={handleSort} tooltip="Issuer with highest avg ROAS for this publisher" />
                      <Th label="Best Urgency Lift"    col="bestUrgencyLift"    sortKey={sortKey} sortDir={sortDir} onSort={handleSort} tooltip="% difference in avg ROAS between urgency vs Evergreen sends" />
                    </tr>
                  </thead>
                  <tbody>
                    {displayedStats.map(p => {
                      const liftFmt = fmtLift(p.bestUrgencyLift);
                      return (
                        <tr key={p.publisher} onClick={() => { setSelectedPublisher(p.publisher); setSavedIssuerState(null); }}
                          className="border-b border-zinc-800/50 hover:bg-zinc-800/40 cursor-pointer transition-colors">
                          <td className="px-3 py-2.5 text-xs text-zinc-200 font-medium">{p.publisher}</td>
                          <td className="px-3 py-2.5 text-xs text-zinc-400 text-right">{fmtInt(p.totalSends)}</td>
                          <td className={`px-3 py-2.5 text-xs font-medium text-right ${roasColor(p.avgRoas)}`}>{fmtRoas(p.avgRoas)}</td>
                          <td className="px-3 py-2.5 text-xs text-zinc-400 text-right">{p.cpa > 0 ? fmtCurrency(p.cpa) : '—'}</td>
                          <td className="px-3 py-2.5 text-xs text-zinc-300 text-right">{fmtCurrency(p.totalFundedDollars)}</td>
                          <td className="px-3 py-2.5 text-xs text-zinc-400 text-right">{fmtInt(p.totalFunded)}</td>
                          <td className="px-3 py-2.5 text-xs text-zinc-400 max-w-[140px]"><span className="truncate block">{p.bestClient}</span></td>
                          <td className={`px-3 py-2.5 text-xs font-medium text-right ${liftFmt.cls}`}>{liftFmt.text}</td>
                        </tr>
                      );
                    })}
                    {displayedStats.length === 0 && (
                      <tr><td colSpan={8} className="px-3 py-8 text-center text-xs text-zinc-600">No publishers match your search</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
