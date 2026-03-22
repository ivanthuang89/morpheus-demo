'use client';

import { useState, useEffect, useRef, useMemo } from 'react';
import type { DisRow } from '@/lib/dis';
import type { ContentAnalysisRow } from '@/app/api/content-analysis/route';

// ── Types ─────────────────────────────────────────────────────────────────────

export type DISView = 'library' | 'issuer-match' | 'publisher-match' | 'content-repo';

type ConfidenceTier = 'Emerging' | 'Promising' | 'Reliable' | 'Proven';

const CAMPAIGN_STAGES = ['Evergreen', 'Final Month', 'Final Week', 'Final Day'] as const;
type CampaignStage = typeof CAMPAIGN_STAGES[number];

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
  campaignStage: CampaignStage;
  results: ScoredIssuerResult[];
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

function parseDisDate(dateStr: string): Date | null {
  if (!dateStr) return null;
  const mdy = dateStr.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (mdy) return new Date(parseInt(mdy[3]), parseInt(mdy[1]) - 1, parseInt(mdy[2]));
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
  const filtered = stage ? rows.filter(r => r.campaignStage === stage) : rows;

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
): Promise<string> {
  const res = await fetch('/api/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      adSets: [], thresholds: {},
      systemPrompt: systemContext,
      messages: [{ role: 'user', content: userMessage }],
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

function Th({ label, col, sortKey, sortDir, onSort }: {
  label: string; col: SortKey; sortKey: SortKey; sortDir: 'asc' | 'desc'; onSort: (k: SortKey) => void;
}) {
  const active = sortKey === col;
  return (
    <th onClick={() => onSort(col)} className="px-3 py-2.5 text-left text-xs font-medium text-zinc-400 hover:text-zinc-200 cursor-pointer select-none whitespace-nowrap">
      <span className="flex items-center gap-1">
        {label}
        <span className={`text-[10px] ${active ? 'text-cyan-400' : 'text-zinc-600'}`}>
          {active ? (sortDir === 'desc' ? '↓' : '↑') : '↕'}
        </span>
      </span>
    </th>
  );
}

// ── Publisher detail panel ────────────────────────────────────────────────────

// ── Content Patterns Panel (Step 5) ──────────────────────────────────────────

function computeContentPatterns(rows: ContentAnalysisRow[]) {
  // Group by angle → avg ROAS, send count
  const angleMap = new Map<string, { totalRoas: number; count: number }>();
  for (const r of rows) {
    if (!r.angle) continue;
    if (!angleMap.has(r.angle)) angleMap.set(r.angle, { totalRoas: 0, count: 0 });
    const a = angleMap.get(r.angle)!;
    a.totalRoas += r.roas; a.count++;
  }
  const angles = Array.from(angleMap.entries())
    .filter(([, v]) => v.count >= 2)
    .map(([angle, v]) => ({ angle, avgRoas: v.totalRoas / v.count, count: v.count }))
    .sort((a, b) => b.avgRoas - a.avgRoas);

  const topAngles = angles.slice(0, 3);
  const bottomAngles = [...angles].sort((a, b) => a.avgRoas - b.avgRoas).slice(0, 3);

  // Dominant tone among converted sends (ROAS > 100)
  const convertedRows = rows.filter(r => r.roas > 100 && r.tone);
  const toneCount = new Map<string, number>();
  for (const r of convertedRows) toneCount.set(r.tone, (toneCount.get(r.tone) ?? 0) + 1);
  const dominantTone = Array.from(toneCount.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

  // Best performing send
  const best = [...rows].filter(r => r.roas > 0).sort((a, b) => b.roas - a.roas)[0] ?? null;

  return { topAngles, bottomAngles, dominantTone, best };
}

function ContentPatternsPanel({ publisher }: { publisher: string }) {
  const [caRows, setCaRows] = useState<ContentAnalysisRow[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    fetch('/api/content-analysis')
      .then(r => r.json())
      .then(d => {
        const pub = publisher.toLowerCase();
        setCaRows((d.rows as ContentAnalysisRow[]).filter(r => r.publisher.toLowerCase() === pub));
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, [publisher]);

  if (!loaded) return null;
  if (caRows.length < 5) {
    return (
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-4">
        <h4 className="text-sm font-semibold text-white mb-2">Content Patterns</h4>
        <p className="text-xs text-zinc-600">Insufficient data for content patterns ({caRows.length} analyzed sends — need 5+).</p>
      </div>
    );
  }

  const { topAngles, bottomAngles, dominantTone, best } = computeContentPatterns(caRows);

  return (
    <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">
      <div className="px-4 py-3 border-b border-zinc-800 flex items-center justify-between">
        <h4 className="text-sm font-semibold text-white">Content Patterns</h4>
        <span className="text-[11px] text-zinc-600">{caRows.length} analyzed sends</span>
      </div>
      <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-4">

        {/* Top converting angles */}
        {topAngles.length > 0 && (
          <div>
            <p className="text-[11px] font-semibold text-teal-500 uppercase tracking-wide mb-2">Top Converting Angles</p>
            <div className="space-y-2">
              {topAngles.map((a, i) => (
                <div key={i} className="flex items-start justify-between gap-3">
                  <p className="text-xs text-zinc-300 leading-snug flex-1">{a.angle}</p>
                  <div className="text-right shrink-0">
                    <p className={`text-xs font-semibold tabular-nums ${roasColor(a.avgRoas)}`}>{Math.round(a.avgRoas)}%</p>
                    <p className="text-[10px] text-zinc-600">{a.count} sends</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Underperforming angles */}
        {bottomAngles.length > 0 && (
          <div>
            <p className="text-[11px] font-semibold text-zinc-500 uppercase tracking-wide mb-2">Underperforming Angles</p>
            <div className="space-y-2">
              {bottomAngles.map((a, i) => (
                <div key={i} className="flex items-start justify-between gap-3">
                  <p className="text-xs text-zinc-400 leading-snug flex-1">{a.angle}</p>
                  <div className="text-right shrink-0">
                    <p className="text-xs font-semibold tabular-nums text-zinc-500">{Math.round(a.avgRoas)}%</p>
                    <p className="text-[10px] text-zinc-600">{a.count} sends</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Dominant tone + best send */}
        <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-4 pt-3 border-t border-zinc-800">
          {dominantTone && (
            <div>
              <p className="text-[11px] font-semibold text-teal-500 uppercase tracking-wide mb-1">Dominant Tone (Converted)</p>
              <p className="text-sm font-semibold text-white capitalize">{dominantTone}</p>
              <p className="text-[11px] text-zinc-600 mt-0.5">Most common tone among sends with ROAS &gt; 100%</p>
            </div>
          )}
          {best && (
            <div>
              <p className="text-[11px] font-semibold text-teal-500 uppercase tracking-wide mb-1">Best Performing Send</p>
              <p className="text-xs text-zinc-300 leading-snug">{best.placement || best.issuer}</p>
              <p className="text-[11px] text-zinc-500 mt-0.5">{best.date} · <span className={`font-semibold ${roasColor(best.roas)}`}>{Math.round(best.roas)}% ROAS</span></p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function PublisherDetail({
  rows, publisher, insight, insightLoading, onRefreshInsight, onClose, onBackToIssuerMatch, ageMatchData,
}: {
  rows: DisRow[]; publisher: string;
  insight: string; insightLoading: boolean; onRefreshInsight: () => void;
  onClose: () => void;
  onBackToIssuerMatch?: () => void;
  ageMatchData: AgeMatchData | null;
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

  const top5 = useMemo(() => [...rows].filter(r => r.fundedRoas > 0).sort((a, b) => b.fundedRoas - a.fundedRoas).slice(0, 5), [rows]);
  const liftFmt = fmtLift(bestUrgencyLift);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-semibold text-white">{publisher}</h3>
          <p className="text-xs text-zinc-500 mt-0.5">{agg.totalSends} total sends · {agg.sendsWithConversions} with funded investors</p>
        </div>
        <div className="flex items-center gap-2">
          {onBackToIssuerMatch && (
            <button onClick={onBackToIssuerMatch} className="flex items-center gap-1.5 text-xs text-cyan-400 hover:text-cyan-300 bg-cyan-950/40 hover:bg-cyan-900/50 border border-cyan-800 px-3 py-1.5 rounded-lg transition-colors">
              ← Issuer Match
            </button>
          )}
          <button onClick={onClose} className="flex items-center gap-1.5 text-xs text-zinc-400 hover:text-white bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 px-3 py-1.5 rounded-lg transition-colors">
            ← All Publishers
          </button>
        </div>
      </div>

      {/* AI Insight card */}
      <div className="bg-zinc-800/60 border border-cyan-800/50 rounded-xl p-4">
        <div className="flex items-center justify-between mb-2">
          <span className="text-xs font-semibold text-cyan-400 flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 bg-cyan-400 rounded-full"></span>
            Insights
          </span>
          <button
            onClick={onRefreshInsight}
            disabled={insightLoading}
            className="text-[11px] text-zinc-500 hover:text-zinc-300 transition-colors disabled:opacity-40"
          >
            {insightLoading ? (
              <svg className="animate-spin w-3 h-3" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
            ) : '↻ Refresh'}
          </button>
        </div>
        {insightLoading && !insight && (
          <div className="flex items-center gap-2">
            <div className="flex gap-1">
              <span className="w-1.5 h-1.5 bg-cyan-400 rounded-full animate-bounce [animation-delay:0ms]" />
              <span className="w-1.5 h-1.5 bg-cyan-400 rounded-full animate-bounce [animation-delay:150ms]" />
              <span className="w-1.5 h-1.5 bg-cyan-400 rounded-full animate-bounce [animation-delay:300ms]" />
            </div>
            <span className="text-xs text-zinc-500">Analyzing…</span>
          </div>
        )}
        {insight ? (
          <p className="text-sm text-zinc-200 leading-relaxed">
            {insight}
            {insightLoading && <span className="inline-block w-1 h-3.5 bg-cyan-400 ml-0.5 animate-pulse rounded-sm align-text-bottom" />}
          </p>
        ) : !insightLoading && (
          <p className="text-xs text-zinc-600">Click refresh to generate insights.</p>
        )}
      </div>

      {/* 4 stat cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          { label: 'Total Sends', value: fmtInt(agg.totalSends) },
          { label: 'Avg Funded ROAS', value: fmtRoas(agg.avgRoas) },
          { label: 'Avg Cost per Funded', value: agg.cpa > 0 ? fmtCurrency(agg.cpa) : '—' },
          { label: 'Total Funded Investors', value: fmtInt(agg.totalFunded) },
        ].map(s => (
          <div key={s.label} className="bg-zinc-800/60 border border-zinc-700 rounded-xl px-4 py-3">
            <p className="text-xs text-zinc-500">{s.label}</p>
            <p className="text-xl font-semibold text-white mt-1">{s.value}</p>
          </div>
        ))}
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
            <DowBars rows={rows} />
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

      {/* Top 5 placements */}
      {top5.length > 0 && (
        <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-800">
            <h4 className="text-sm font-semibold text-white">Top 5 Placements by Funded ROAS</h4>
          </div>
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-zinc-800">
                <th className="px-3 py-2 text-left font-medium text-zinc-400">Date</th>
                <th className="px-3 py-2 text-left font-medium text-zinc-400">Client</th>
                <th className="px-3 py-2 text-left font-medium text-zinc-400">Placement</th>
                <th className="px-3 py-2 text-right font-medium text-zinc-400">Spend</th>
                <th className="px-3 py-2 text-right font-medium text-zinc-400">Funded $</th>
                <th className="px-3 py-2 text-right font-medium text-zinc-400">ROAS</th>
              </tr>
            </thead>
            <tbody>
              {top5.map((r, i) => (
                <tr key={i} className="border-b border-zinc-800/50">
                  <td className="px-3 py-2 text-zinc-400 whitespace-nowrap">{r.date}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.client}</td>
                  <td className="px-3 py-2 text-zinc-400 max-w-[180px]"><span title={r.placement} className="truncate block">{r.placement}</span></td>
                  <td className="px-3 py-2 text-right text-zinc-400">{fmtCurrency(r.spend)}</td>
                  <td className="px-3 py-2 text-right text-zinc-300">{fmtCurrency(r.fundedDollars)}</td>
                  <td className="px-3 py-2 text-right font-medium text-emerald-400">{fmtRoas(r.fundedRoas)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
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

      {/* Content Patterns (Step 5) */}
      <ContentPatternsPanel publisher={publisher} />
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
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => { if (!value) setQuery(''); }, [value]);

  const filtered = useMemo(() =>
    query.trim() === ''
      ? options
      : options.filter(o => o.toLowerCase().includes(query.toLowerCase())),
    [options, query],
  );

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  return (
    <div ref={wrapRef} className={`relative ${className ?? ''}`}>
      <input
        type="text"
        value={query}
        onChange={e => { setQuery(e.target.value); onChange(''); setOpen(true); }}
        onFocus={() => setOpen(true)}
        placeholder={placeholder}
        autoComplete="off"
        className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-cyan-500"
      />
      {open && filtered.length > 0 && (
        <ul className="absolute z-50 mt-1 w-full bg-zinc-800 border border-zinc-700 rounded-lg shadow-xl max-h-56 overflow-y-auto">
          {filtered.map(o => (
            <li
              key={o}
              onMouseDown={() => { onChange(o); setQuery(o); setOpen(false); }}
              className="px-3 py-2 text-sm text-zinc-200 hover:bg-zinc-700 cursor-pointer truncate"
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
            <p className="text-xs text-zinc-400 leading-relaxed">Historical Funded ROAS (60%) + Audience Age Affinity (40%)</p>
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
            <p className="text-xs text-zinc-400 leading-relaxed">Only sends matching your selected campaign stage are included. This ensures recommendations reflect the specific urgency context.</p>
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

    const disPersona = 'You are a senior partnerships analyst at DealMaker Reach with complete knowledge of all publisher and issuer performance data. You speak with total confidence and authority. You never say I don\'t have, I can\'t see, without knowing, hard to say, or any phrase that suggests uncertainty or missing data. If data is limited you say Based on available data and immediately deliver the strongest insight possible. You always end with a clear decisive takeaway. You lead with the most important number first. You speak in short punchy paragraphs, no bullets, no markdown, 3-5 sentences maximum per response.';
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
  rows, clients, onViewPublisher, initialState, ageMatchData,
}: {
  rows: DisRow[]; clients: string[];
  onViewPublisher: (pub: string, state: SavedIssuerState) => void;
  initialState?: SavedIssuerState;
  ageMatchData: AgeMatchData | null;
}) {
  const [issuerName, setIssuerName] = useState(initialState?.issuerName ?? '');
  const [campaignStage, setCampaignStage] = useState<CampaignStage>(initialState?.campaignStage ?? 'Evergreen');
  const [results, setResults] = useState<ScoredIssuerResult[]>(initialState?.results ?? []);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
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

  // Filter to active clients only (at least one send >= Jan 2024)
  const activeClients = useMemo(() => {
    const JAN_2024 = new Date(2024, 0, 1);
    const active = new Set<string>();
    for (const r of rows) {
      if (!r.client) continue;
      const d = parseDisDate(r.date);
      if (d && d >= JAN_2024) active.add(r.client);
    }
    return clients.filter(c => active.has(c));
  }, [rows, clients]);

  const handleFind = async () => {
    if (!issuerName.trim()) return;
    if (abortRef.current) abortRef.current.abort();
    abortRef.current = new AbortController();
    setLoading(true); setResults([]); setError(''); setStageMatchedCount(null);
    try {
      // Restrict to 2024+ sends only — excludes dormant publishers from recommendations
      const recentRows = rows.filter(r => parseInt(r.year) >= 2024);

      // Pre-compute stage-filtered stats per publisher (client-side, deterministic)
      const pubStageStats = new Map<string, { sends: number; spend: number; fundedDollars: number }>();
      for (const r of recentRows) {
        if (!r.publisher || r.campaignStage !== campaignStage || r.spend === 0) continue;
        if (!pubStageStats.has(r.publisher)) pubStageStats.set(r.publisher, { sends: 0, spend: 0, fundedDollars: 0 });
        const p = pubStageStats.get(r.publisher)!;
        p.sends++; p.spend += r.spend; p.fundedDollars += r.fundedDollars;
      }

      // Console log: per-publisher stage breakdown
      console.log('[Issuer Match Stage Filter]', {
        issuer: issuerName, stage: campaignStage,
        totalRows: rows.length, recentRows: recentRows.length,
        publishersWithStageData: pubStageStats.size,
      });
      for (const [pub, s] of pubStageStats.entries()) {
        const totalSends = recentRows.filter(r => r.publisher === pub).length;
        const stageRoas = s.spend > 0 ? Math.round((s.fundedDollars / s.spend) * 100) : 0;
        console.log(`  ${pub}: totalSends=${totalSends}, stageSends=${s.sends}, stageRoas=${stageRoas}%`);
      }

      const context = buildMatchContext(recentRows, campaignStage);
      const acc = await streamAnalyze(
        `You are a newsletter partnerships expert. You have historical performance data below. Return ONLY a valid JSON array. No markdown, no backticks, no explanation, no preamble. Start your response with [ and end with ].\n\n${context}`,
        `Based on newsletter partnership data from 2024 onwards, recommend the top 10 publishers for ${issuerName} in ${campaignStage} campaign stage. Only include publishers that have at least one send in the ${campaignStage} stage since 2024. Rank by predicted ROAS. Return ONLY a valid JSON array with these exact fields: publisher (string), predictedRoas (number, e.g. 350 means 350%), relevantSends (number), bestPlacement (string), reasoning (string). Example: [{"publisher":"Morning Brew","predictedRoas":185,"relevantSends":12,"bestPlacement":"Daily Primary","reasoning":"Strong performer for tech clients"}]`,
        abortRef.current.signal,
        () => {},
      );
      console.log('[Issuer Match] raw API response:', acc);
      const { data: parsed, error: parseError } = parseJSONArray<IssuerMatchResult>(acc);
      if (parsed && parsed.length > 0) {
        // Override AI's relevantSends with our computed stage-filtered counts,
        // and exclude any publisher with zero stage-filtered sends
        const enriched = parsed
          .filter(r => pubStageStats.has(r.publisher))
          .map(r => ({ ...r, relevantSends: pubStageStats.get(r.publisher)!.sends }));
        setResults(scoreIssuerResults(enriched.slice(0, 10), issuerName, ageMatchData?.rankings ?? []));
        setStageMatchedCount(pubStageStats.size);
      } else {
        setError(parseError ?? 'Could not parse recommendations. Try again.');
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') setError('Request failed. Try again.');
    } finally { setLoading(false); }
  };

  const chatContext = useMemo(() => {
    const resultLines = results.map((r, i) =>
      `${i + 1}. ${r.publisher}: weightedScore=${Math.round(r.weightedScore)}%, predictedRoas=${r.predictedRoas}%, sends=${r.relevantSends}, confidence=${r.confidence}, affinityScore=${r.affinityScore}%, reasoning="${r.reasoning}"`
    ).join('\n');
    const issuerRows = rows.filter(r => r.client === issuerName);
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
    return `CURRENT CONTEXT:\nIssuer: ${issuerName || 'not selected'}\nCampaign Stage: ${campaignStage}\n\nRECOMMENDED PUBLISHERS:\n${resultLines || '  (none yet — run Find Best Publishers first)'}\n\nHISTORICAL SENDS FOR ${issuerName || 'this issuer'}:\n${histLines || '  No direct history found'}`;
  }, [results, rows, issuerName, campaignStage]);

  const suggestedQuestions = useMemo(() => {
    const pub1 = results[0]?.publisher ?? 'Morning Brew';
    const pub2 = results[1]?.publisher ?? '1440 Media';
    return [
      `Why was ${pub1} recommended for ${issuerName || 'this issuer'}?`,
      `How has ${pub2} performed in ${campaignStage} campaigns historically?`,
      `Compare ${pub1} vs ${pub2} for ${issuerName || 'this issuer'}`,
    ];
  }, [results, issuerName, campaignStage]);

  return (
    <div className="flex gap-4 items-start">
      {/* Left: form + results (60%) */}
      <div className="flex-[3] min-w-0 space-y-4">
        <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5">
          <h3 className="text-sm font-semibold text-white mb-1">Find Best Publishers for an Issuer</h3>
          <p className="text-xs text-zinc-500 mb-4">
            Select an issuer and campaign stage to get AI-ranked publisher recommendations. Scores are weighted by send volume confidence.
            <span className="ml-1.5 text-zinc-600">({activeClients.length} active issuers since Jan 2024)</span>
          </p>
          <div className="flex gap-3 flex-wrap">
            <SearchableSelect
              options={activeClients}
              value={issuerName}
              onChange={setIssuerName}
              placeholder="Search active issuers…"
              className="flex-1 min-w-[200px]"
            />
            <select
              value={campaignStage}
              onChange={e => setCampaignStage(e.target.value as CampaignStage)}
              className="bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-200 focus:outline-none focus:border-cyan-500 cursor-pointer"
            >
              {CAMPAIGN_STAGES.map(s => <option key={s}>{s}</option>)}
            </select>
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
        </div>

        <MethodologyPanel />

        {results.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between px-1 flex-wrap gap-1">
              <h4 className="text-xs text-zinc-500 font-medium">
                Top publishers for <span className="text-zinc-300">{issuerName}</span> · {campaignStage}
              </h4>
              {stageMatchedCount !== null && (
                <span className="text-[11px] text-zinc-600">
                  {campaignStage} history only — {stageMatchedCount} publishers matched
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
            <p className="text-[11px] text-zinc-600 px-1 pt-1">Recommendations based on 2024+ sends only. Use Publisher Intelligence for full historical data.</p>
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
  rows, publishers, ageMatchData,
}: {
  rows: DisRow[]; publishers: string[];
  ageMatchData: AgeMatchData | null;
}) {
  const [matchPublisher, setMatchPublisher] = useState('');
  const [matchDate, setMatchDate] = useState('');
  const [results, setResults] = useState<ScoredPublisherResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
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
    setLoading(true); setResults([]); setError(''); setDowMeta(null);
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
      if (parsed && parsed.length > 0) setResults(scorePublisherResults(parsed.slice(0, 5), matchPublisher, ageMatchData?.rankings ?? []));
      else setError(parseError ?? 'Could not parse recommendations. Try again.');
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
            <p className="text-[11px] text-zinc-600 px-1 pt-1">Recommendations based on 2024+ sends only. Use Publisher Intelligence for full historical data.</p>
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

// ── Content Repository view ───────────────────────────────────────────────────

const TONE_CHIPS = ['All', 'Urgency', 'Educational', 'Social Proof', 'FOMO', 'Curiosity'] as const;
type ToneChip = typeof TONE_CHIPS[number];
type PerfFilter = 'all' | 'converting' | 'underperforming';
type RepoSort = 'roas-desc' | 'date-newest' | 'date-oldest';

const PAGE_SIZE = 50;

function roasColorRepo(roas: number) {
  if (roas > 1.0) return 'text-emerald-400';
  if (roas >= 0.5) return 'text-amber-400';
  return 'text-red-400';
}

function leftBorderClass(roas: number): string {
  if (roas > 1.0) return 'border-l-2 border-l-emerald-500';
  if (roas < 0.5) return 'border-l-2 border-l-red-600';
  return 'border-l-2 border-l-zinc-700';
}

function RepoSkeleton() {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 animate-pulse">
          <div className="flex justify-between mb-2">
            <div className="h-3 w-28 bg-zinc-800 rounded" />
            <div className="h-3 w-20 bg-zinc-800 rounded" />
          </div>
          <div className="h-4 w-3/4 bg-zinc-800 rounded mb-3" />
          <div className="flex gap-2 mb-3">
            <div className="h-5 w-16 bg-zinc-800 rounded-full" />
            <div className="h-5 w-14 bg-zinc-800 rounded-full" />
          </div>
          <div className="h-3 w-full bg-zinc-800 rounded mb-1" />
          <div className="h-3 w-5/6 bg-zinc-800 rounded" />
        </div>
      ))}
    </div>
  );
}

function ContentRepoView() {
  const [rows, setRows] = useState<ContentAnalysisRow[]>([]);
  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState('');
  const [pubFilter, setPubFilter] = useState('');
  const [issuerFilter, setIssuerFilter] = useState('');
  const [toneFilter, setToneFilter] = useState<ToneChip>('All');
  const [perfFilter, setPerfFilter] = useState<PerfFilter>('all');
  const [sortBy, setSortBy] = useState<RepoSort>('roas-desc');
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  useEffect(() => {
    fetch('/api/content-analysis')
      .then(r => r.json())
      .then(d => { setRows(d.rows ?? []); setLoading(false); })
      .catch(() => setLoading(false));
  }, []);

  const publishers = useMemo(() => Array.from(new Set(rows.map(r => r.publisher))).sort(), [rows]);
  const issuers = useMemo(() => Array.from(new Set(rows.map(r => r.issuer).filter(Boolean))).sort(), [rows]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    let out = rows;

    if (q) {
      out = out.filter(r =>
        r.placementText.toLowerCase().includes(q) ||
        r.angle.toLowerCase().includes(q) ||
        r.tone.toLowerCase().includes(q) ||
        r.issuer.toLowerCase().includes(q)
      );
    }
    if (pubFilter) out = out.filter(r => r.publisher === pubFilter);
    if (issuerFilter) out = out.filter(r => r.issuer === issuerFilter);
    if (toneFilter !== 'All') out = out.filter(r => r.tone.toLowerCase().includes(toneFilter.toLowerCase()));
    if (perfFilter === 'converting') out = out.filter(r => r.roas > 1.0);
    if (perfFilter === 'underperforming') out = out.filter(r => r.roas < 0.5);

    return [...out].sort((a, b) => {
      if (sortBy === 'roas-desc') return b.roas - a.roas;
      const da = new Date(a.date).getTime(), db = new Date(b.date).getTime();
      return sortBy === 'date-newest' ? db - da : da - db;
    });
  }, [rows, search, pubFilter, issuerFilter, toneFilter, perfFilter, sortBy]);

  const hasFilters = search || pubFilter || issuerFilter || toneFilter !== 'All' || perfFilter !== 'all';

  function clearAll() {
    setSearch(''); setPubFilter(''); setIssuerFilter('');
    setToneFilter('All'); setPerfFilter('all'); setPage(1);
  }

  // Reset page when filters change
  useEffect(() => { setPage(1); }, [search, pubFilter, issuerFilter, toneFilter, perfFilter, sortBy]);

  const shown = filtered.slice(0, page * PAGE_SIZE);

  function toggleExpand(key: string) {
    setExpanded(prev => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });
  }

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-4 animate-pulse">
          <div className="flex gap-3 flex-wrap">
            <div className="h-9 flex-1 min-w-[200px] bg-zinc-800 rounded-lg" />
            <div className="h-9 w-36 bg-zinc-800 rounded-lg" />
            <div className="h-9 w-36 bg-zinc-800 rounded-lg" />
            <div className="h-9 w-48 bg-zinc-800 rounded-lg" />
          </div>
        </div>
        <RepoSkeleton />
      </div>
    );
  }

  return (
    <div className="space-y-4">

      {/* Search + filters */}
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl px-5 py-4 space-y-3">
        <div className="flex gap-3 flex-wrap">
          {/* Search */}
          <div className="relative flex-1 min-w-[220px]">
            <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-zinc-500 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search placement text, angle, tone…"
              className="w-full bg-zinc-800 border border-zinc-700 rounded-lg pl-8 pr-7 py-2 text-sm text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-cyan-500"
            />
            {search && (
              <button onClick={() => setSearch('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300">×</button>
            )}
          </div>

          {/* Publisher */}
          <select
            value={pubFilter}
            onChange={e => setPubFilter(e.target.value)}
            className="bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-200 focus:outline-none focus:border-cyan-500 cursor-pointer"
          >
            <option value="">All Publishers</option>
            {publishers.map(p => <option key={p} value={p}>{p}</option>)}
          </select>

          {/* Issuer */}
          <select
            value={issuerFilter}
            onChange={e => setIssuerFilter(e.target.value)}
            className="bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-200 focus:outline-none focus:border-cyan-500 cursor-pointer"
          >
            <option value="">All Issuers</option>
            {issuers.map(i => <option key={i} value={i}>{i}</option>)}
          </select>

          {/* Sort */}
          <select
            value={sortBy}
            onChange={e => setSortBy(e.target.value as RepoSort)}
            className="bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-200 focus:outline-none focus:border-cyan-500 cursor-pointer"
          >
            <option value="roas-desc">Sort: ROAS High→Low</option>
            <option value="date-newest">Sort: Date Newest</option>
            <option value="date-oldest">Sort: Date Oldest</option>
          </select>
        </div>

        {/* Tone chips + perf filter + counts */}
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex gap-1.5 flex-wrap">
            {TONE_CHIPS.map(t => (
              <button
                key={t}
                onClick={() => setToneFilter(t)}
                className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${
                  toneFilter === t
                    ? 'bg-cyan-900/60 border-cyan-600 text-cyan-300'
                    : 'bg-zinc-800 border-zinc-700 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {t}
              </button>
            ))}
          </div>

          <div className="w-px h-5 bg-zinc-700 hidden sm:block" />

          <div className="flex gap-1.5">
            {([['all', 'All'], ['converting', 'Converting'], ['underperforming', 'Underperforming']] as const).map(([v, label]) => (
              <button
                key={v}
                onClick={() => setPerfFilter(v)}
                className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${
                  perfFilter === v
                    ? v === 'converting'
                      ? 'bg-emerald-900/60 border-emerald-600 text-emerald-300'
                      : v === 'underperforming'
                        ? 'bg-red-900/40 border-red-700 text-red-400'
                        : 'bg-zinc-700 border-zinc-500 text-zinc-200'
                    : 'bg-zinc-800 border-zinc-700 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="ml-auto flex items-center gap-3">
            <span className="text-xs text-zinc-500">
              Showing {Math.min(shown.length, filtered.length).toLocaleString()} of {filtered.length.toLocaleString()} placements
            </span>
            {hasFilters && (
              <button onClick={clearAll} className="text-xs text-zinc-500 hover:text-zinc-300 bg-zinc-800 border border-zinc-700 px-2.5 py-1 rounded-lg transition-colors">
                Clear all
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Results grid */}
      {filtered.length === 0 ? (
        <div className="flex items-center justify-center py-20">
          <p className="text-sm text-zinc-600">No placements match your filters</p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {shown.map((row, idx) => {
              const key = `${row.pdfUrl}-${idx}`;
              const isExpanded = expanded.has(key);
              const text = row.placementText;
              const truncated = text.length > 150 ? text.slice(0, 150) + '…' : text;

              return (
                <div
                  key={key}
                  className={`bg-zinc-900 border border-zinc-800 rounded-xl p-4 flex flex-col gap-2.5 ${leftBorderClass(row.roas)}`}
                >
                  {/* Top row */}
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="text-xs font-medium text-zinc-300">{row.publisher}</span>
                      {row.date && <span className="text-xs text-zinc-600 ml-1.5">{row.date}</span>}
                    </div>
                    {row.issuer && (
                      <span className="text-xs text-zinc-500 text-right shrink-0 max-w-[40%] truncate">{row.issuer}</span>
                    )}
                  </div>

                  {/* Badges row */}
                  <div className="flex items-center gap-2 flex-wrap">
                    {row.angle && (
                      <span className="text-[10px] px-2 py-0.5 bg-cyan-900/50 border border-cyan-800 text-cyan-300 rounded-full">{row.angle}</span>
                    )}
                    {row.tone && (
                      <span className="text-[10px] px-2 py-0.5 bg-zinc-800 border border-zinc-700 text-zinc-400 rounded-full">{row.tone}</span>
                    )}
                    {row.roas > 0 && (
                      <span className={`text-xs font-semibold ml-auto ${roasColorRepo(row.roas)}`}>
                        {(row.roas * 100).toFixed(0)}% ROAS
                      </span>
                    )}
                  </div>

                  {/* Placement text */}
                  {text && (
                    <div>
                      <p className="text-xs text-zinc-400 leading-relaxed">
                        {isExpanded ? text : truncated}
                      </p>
                      {text.length > 150 && (
                        <button
                          onClick={() => toggleExpand(key)}
                          className="text-[10px] text-cyan-500 hover:text-cyan-300 mt-0.5 transition-colors"
                        >
                          {isExpanded ? 'Show less' : 'Read more'}
                        </button>
                      )}
                    </div>
                  )}

                  {/* Footer */}
                  {row.pdfUrl && (
                    <a
                      href={row.pdfUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[10px] text-zinc-600 hover:text-zinc-400 transition-colors self-start mt-auto"
                    >
                      View Original ↗
                    </a>
                  )}
                </div>
              );
            })}
          </div>

          {shown.length < filtered.length && (
            <div className="flex justify-center pt-2">
              <button
                onClick={() => setPage(p => p + 1)}
                className="text-sm text-zinc-400 hover:text-zinc-200 bg-zinc-900 border border-zinc-700 hover:border-zinc-500 px-5 py-2.5 rounded-lg transition-colors"
              >
                Load more ({filtered.length - shown.length} remaining)
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ── Main DISTab component ─────────────────────────────────────────────────────

export default function DISTab({
  view, onViewChange,
}: {
  view: DISView;
  onViewChange: (v: DISView) => void;
}) {
  const [data, setData] = useState<{ rows: DisRow[]; publishers: string[]; clients: string[] } | null>(null);
  const [ageMatchData, setAgeMatchData] = useState<AgeMatchData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Library view state
  const [publisherSearch, setPublisherSearch] = useState('');
  const [selectedClient, setSelectedClient] = useState('');
  const [selectedPublisher, setSelectedPublisher] = useState<string | null>(null);
  const [savedIssuerState, setSavedIssuerState] = useState<SavedIssuerState | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>('avgRoas');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  // Library-level AI insight
  const [libraryInsight, setLibraryInsight] = useState('');
  const [libraryInsightLoading, setLibraryInsightLoading] = useState(false);
  const libraryAbortRef = useRef<AbortController | null>(null);

  // Publisher detail AI insight
  const [publisherInsight, setPublisherInsight] = useState('');
  const [publisherInsightLoading, setPublisherInsightLoading] = useState(false);
  const publisherAbortRef = useRef<AbortController | null>(null);

  // ── Fetch data ───────────────────────────────────────────────────────────────
  useEffect(() => {
    Promise.all([
      fetch('/api/dis').then(r => r.json()),
      fetch('/api/age-match').then(r => r.json()).catch(() => null),
    ]).then(([disData, ageData]) => {
      setData(disData);
      if (ageData && !ageData.error) setAgeMatchData(ageData);
      setLoading(false);
    }).catch(e => { setError(e.message ?? 'Failed to load'); setLoading(false); });
  }, []);

  // ── Library insight — auto-generates on load, session-cached ─────────────────
  useEffect(() => {
    if (!data || data.rows.length === 0) return;
    const SESSION_KEY = 'dis_library_insight_v1';
    const cached = sessionStorage.getItem(SESSION_KEY);
    if (cached) { setLibraryInsight(cached); return; }

    if (libraryAbortRef.current) libraryAbortRef.current.abort();
    libraryAbortRef.current = new AbortController();
    setLibraryInsightLoading(true);

    const context = buildMatchContext(data.rows);
    streamAnalyze(
      `You are analyzing a historical newsletter partnership database covering ${data.rows.length} sends across 66 clients from 2021–2024. Focus on patterns useful to a partnerships team pitching publishers to issuers.\n\n${context}`,
      'State the single most important, specific insight from this publisher dataset that a partnerships manager needs to know before their next pitch. Include at least one specific publisher name and a number. One sentence only.',
      libraryAbortRef.current.signal,
      txt => setLibraryInsight(txt),
    ).then(acc => {
      if (acc) sessionStorage.setItem(SESSION_KEY, acc);
      setLibraryInsightLoading(false);
    }).catch(() => setLibraryInsightLoading(false));

    return () => { libraryAbortRef.current?.abort(); };
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Publisher insight — triggers when publisher selected ─────────────────────
  useEffect(() => {
    if (!selectedPublisher || !data) { setPublisherInsight(''); return; }

    const pubRows = clientFilteredRows.filter(r => r.publisher === selectedPublisher);
    if (pubRows.length === 0) return;

    if (publisherAbortRef.current) publisherAbortRef.current.abort();
    publisherAbortRef.current = new AbortController();
    setPublisherInsightLoading(true);
    setPublisherInsight('');

    const context = buildPublisherContext(pubRows, selectedPublisher);
    const clients = [...new Set(pubRows.map(r => r.client))].join(', ');

    streamAnalyze(
      `You are analyzing historical newsletter partnership data.\n\n${context}`,
      `You are analyzing historical newsletter partnership data for ${selectedPublisher}. Based on ${pubRows.length} sends across ${clients} from 2021–2024, provide 3 sharp insights a partnerships manager needs to know before pitching this publisher to a new issuer. Focus on: which issuer types this publisher works best for, performance differences across campaign stages (Evergreen vs Final Month/Final Week/Final Day), and any meaningful patterns in ROAS by placement type or day of week. Be specific with numbers. No markdown. No preamble. No bullet points — write in short punchy sentences separated by a line break.`,
      publisherAbortRef.current.signal,
      txt => setPublisherInsight(txt),
    ).then(() => setPublisherInsightLoading(false)).catch(() => setPublisherInsightLoading(false));

    return () => { publisherAbortRef.current?.abort(); };
  }, [selectedPublisher, selectedClient]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Computed ─────────────────────────────────────────────────────────────────
  const clientFilteredRows = useMemo(() => {
    if (!data) return [];
    return selectedClient ? data.rows.filter(r => r.client === selectedClient) : data.rows;
  }, [data, selectedClient]);

  const summary = useMemo(() => {
    const rows = clientFilteredRows;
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
    };
  }, [clientFilteredRows]);

  const publisherStats = useMemo((): PublisherStat[] => {
    const map = new Map<string, DisRow[]>();
    for (const r of clientFilteredRows) {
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
  }, [clientFilteredRows]);

  const displayedStats = useMemo(() => {
    let stats = publisherStats;
    if (publisherSearch.trim()) { const q = publisherSearch.toLowerCase(); stats = stats.filter(p => p.publisher.toLowerCase().includes(q)); }
    return sortStats(stats, sortKey, sortDir);
  }, [publisherStats, publisherSearch, sortKey, sortDir]);

  const detailRows = useMemo(() => {
    if (!selectedPublisher) return [];
    return clientFilteredRows.filter(r => r.publisher === selectedPublisher);
  }, [clientFilteredRows, selectedPublisher]);

  const handleSort = (col: SortKey) => {
    if (col === sortKey) setSortDir(d => d === 'desc' ? 'asc' : 'desc');
    else { setSortKey(col); setSortDir('desc'); }
  };

  const handleViewPublisher = (pub: string, issuerState: SavedIssuerState) => {
    setSavedIssuerState(issuerState);
    onViewChange('library');
    setSelectedPublisher(pub);
  };

  const handleRefreshPublisherInsight = () => {
    if (!selectedPublisher || !data) return;
    const pubRows = clientFilteredRows.filter(r => r.publisher === selectedPublisher);
    if (pubRows.length === 0) return;
    if (publisherAbortRef.current) publisherAbortRef.current.abort();
    publisherAbortRef.current = new AbortController();
    setPublisherInsightLoading(true);
    setPublisherInsight('');
    const context = buildPublisherContext(pubRows, selectedPublisher);
    const clients = [...new Set(pubRows.map(r => r.client))].join(', ');
    streamAnalyze(
      `You are analyzing historical newsletter partnership data.\n\n${context}`,
      `You are analyzing historical newsletter partnership data for ${selectedPublisher}. Based on ${pubRows.length} sends across ${clients} from 2021–2024, provide 3 sharp insights a partnerships manager needs to know before pitching this publisher to a new issuer. Be specific with numbers. No markdown. No preamble. No bullet points — write in short punchy sentences separated by a line break.`,
      publisherAbortRef.current.signal,
      txt => setPublisherInsight(txt),
    ).then(() => setPublisherInsightLoading(false)).catch(() => setPublisherInsightLoading(false));
  };

  const handleRefreshLibraryInsight = () => {
    if (!data) return;
    sessionStorage.removeItem('dis_library_insight_v1');
    if (libraryAbortRef.current) libraryAbortRef.current.abort();
    libraryAbortRef.current = new AbortController();
    setLibraryInsightLoading(true);
    setLibraryInsight('');
    const context = buildMatchContext(data.rows);
    streamAnalyze(
      `You are analyzing a historical newsletter partnership database covering ${data.rows.length} sends across 66 clients from 2021–2024.\n\n${context}`,
      'State the single most important, specific insight from this publisher dataset that a partnerships manager needs to know before their next pitch. Include at least one specific publisher name and a number. One sentence only.',
      libraryAbortRef.current.signal,
      txt => setLibraryInsight(txt),
    ).then(acc => {
      if (acc) sessionStorage.setItem('dis_library_insight_v1', acc);
      setLibraryInsightLoading(false);
    }).catch(() => setLibraryInsightLoading(false));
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
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl px-5 py-4">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <h2 className="text-lg font-semibold text-white flex items-center gap-2">
              <span className="w-2 h-2 bg-amber-400 rounded-full"></span>
              DIS — Dynamic Inventory System
            </h2>
            <p className="text-sm text-zinc-500 mt-0.5">Publisher Intelligence Library · {data?.rows.length.toLocaleString('en-US')} sends · {(() => {
                if (!data?.rows.length) return '2021–2024';
                const years = data.rows.map(r => parseInt(r.year)).filter(y => !isNaN(y));
                if (!years.length) return '2021–2024';
                return `${Math.min(...years)}–${Math.max(...years)}`;
              })()}</p>
          </div>
          <span className="text-xs text-zinc-600 bg-zinc-800 border border-zinc-700 rounded-lg px-2.5 py-1.5">
            Historical data only · Airtable integration pending
          </span>
        </div>
      </div>

      {/* Issuer Match view */}
      {view === 'issuer-match' && (
        <IssuerMatchView
          rows={data?.rows ?? []}
          clients={data?.clients ?? []}
          onViewPublisher={handleViewPublisher}
          initialState={savedIssuerState ?? undefined}
          ageMatchData={ageMatchData}
        />
      )}

      {/* Publisher Match view */}
      {view === 'publisher-match' && (
        <PublisherMatchView rows={data?.rows ?? []} publishers={data?.publishers ?? []} ageMatchData={ageMatchData} />
      )}

      {/* Content Repository view */}
      {view === 'content-repo' && <ContentRepoView />}

      {/* Library view */}
      {view === 'library' && (
        <>
          {/* Filters */}
          <div className="bg-zinc-900 border border-zinc-700 rounded-xl px-5 py-4">
            <div className="flex gap-3 flex-wrap">
              <div className="relative flex-1 min-w-[200px]">
                <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-zinc-500 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                </svg>
                <input
                  type="text"
                  value={publisherSearch}
                  onChange={e => { setPublisherSearch(e.target.value); setSelectedPublisher(null); }}
                  placeholder="Search publishers…"
                  className="w-full bg-zinc-800 border border-zinc-700 rounded-lg pl-8 pr-7 py-2 text-sm text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-cyan-500"
                />
                {publisherSearch && (
                  <button
                    onClick={() => { setPublisherSearch(''); setSelectedPublisher(null); }}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300 transition-colors"
                    aria-label="Clear search"
                  >×</button>
                )}
              </div>
              <select
                value={selectedClient}
                onChange={e => { setSelectedClient(e.target.value); setSelectedPublisher(null); }}
                className="bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-200 focus:outline-none focus:border-cyan-500 cursor-pointer"
              >
                <option value="">All Clients</option>
                {data?.clients.map(c => <option key={c} value={c}>{c}</option>)}
              </select>
              {(publisherSearch || selectedClient) && (
                <button onClick={() => { setPublisherSearch(''); setSelectedClient(''); setSelectedPublisher(null); }}
                  className="text-xs text-zinc-500 hover:text-zinc-300 bg-zinc-800 border border-zinc-700 px-3 py-2 rounded-lg transition-colors">
                  Clear
                </button>
              )}
            </div>
          </div>

          {/* Summary stats */}
          <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
            {[
              { label: 'Total Sends', value: fmtInt(summary.totalSends) },
              { label: 'Sends w/ Conversions', value: fmtInt(summary.withConversions) },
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
          </div>

          {/* Publisher detail or table */}
          {selectedPublisher ? (
            <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5">
              <PublisherDetail
                rows={detailRows}
                publisher={selectedPublisher}
                insight={publisherInsight}
                insightLoading={publisherInsightLoading}
                onRefreshInsight={handleRefreshPublisherInsight}
                onClose={() => { setSelectedPublisher(null); setSavedIssuerState(null); }}
                onBackToIssuerMatch={savedIssuerState ? () => {
                  setSelectedPublisher(null);
                  onViewChange('issuer-match');
                } : undefined}
                ageMatchData={ageMatchData}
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
                      <Th label="Best Client"          col="bestClient"         sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                      <Th label="Best Urgency Lift"    col="bestUrgencyLift"    sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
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
