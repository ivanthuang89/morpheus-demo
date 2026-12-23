'use client';

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import type { DisRow } from '@/lib/dis';
import { safeExternalUrl } from '@/lib/safe-url';
import { ANALYZE_ERROR_PREFIX } from '@/lib/types';
import { stripDuplicateHeadline } from '@/lib/articleText';
import type { ContentAnalysisRow } from '@/app/api/content-analysis/route';
import {
  Card, PageHeader, ControlStrip, Button, Tab, TabGroup, VariantGroup, StatRail, SearchableSelect, KPITile, DataTable,
  MultiSelectFilter, Skeleton, useCountUp, SendMetricsTable,
  roasColor as dsRoasColor,
  type VariantGroupItem, type StatRailStats, type DataTableColumn,
  type SendMetricsDisplayRow,
} from '@/components/ds';
import { computeSendMetricsTotals, getSendMetricsValues, sortSendMetricsRows, type SendMetricsRow } from '@/lib/sendMetrics';
import { useDeepLink } from '@/lib/urlState';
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
  // Budget-aware Plan a Campaign — populated only when a budget is set (see IssuerMatchView's
  // handleFind); undefined in the no-budget path, which must behave exactly as before this
  // feature existed. typicalCost is a historical MEDIAN (int_partnership_metrics.
  // booked_total_spend, variant grain) — an estimate, never a quoted/fixed price.
  typicalCost?: number | null;
  costBasis?: 'this-issuer' | 'similar-issuers' | 'no-data';
  costSampleSize?: number;
  overBudget?: boolean;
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

// Volume-confidence gradient (Emerging → Proven), distinct from ROAS's own semantic
// positive/warning/negative tiers even though it borrows the same tokens for the top and
// bottom ends — this is "how much sample size backs this score," not "is this score good."
const CONFIDENCE_STYLES: Record<ConfidenceTier, string> = {
  Emerging:  'bg-surface-raised text-text-tertiary border-border',
  Promising: 'bg-warning/10 text-warning border-warning/30',
  Reliable:  'bg-accent-subtle text-accent border-accent/30',
  Proven:    'bg-positive/10 text-positive border-positive/30',
};

// ── Formatting helpers ────────────────────────────────────────────────────────

// Compact currency for cost ESTIMATES (budget-aware Plan a Campaign) — "~$55K" reads as a
// ballpark, unlike fmtCurrency's exact "$54,896", which would misleadingly suggest a quoted
// price for what's actually a historical median.
function fmtCompactCurrency(n: number): string {
  return '$' + n.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 });
}

function fmtCurrency(n: number): string {
  if (n === 0) return '—';
  return '$' + Math.round(n).toLocaleString('en-US');
}

function fmtRoas(n: number): string {
  if (n === 0) return '—';
  return Math.round(n).toLocaleString('en-US') + '%';
}

// Two-decimal variants for CPPV/Start % — those two are small enough (typically single- or
// low-double-digit dollars/percent) that rounding to whole units loses the precision that
// actually distinguishes publishers. fmtCurrency/fmtRoas stay whole-number for every other
// (larger-magnitude) use across this file.
function fmtCurrency2(n: number): string {
  if (n === 0) return '—';
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtPct2(n: number): string {
  if (n === 0) return '—';
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%';
}

// A genuine 0% (a publisher that never cleared a bar) is real, meaningful data — unlike
// fmtRoas/fmtPct2 above, this does NOT collapse 0 to "—"; only a non-finite result (which
// shouldn't occur once totalSends is guaranteed >= 1) does.
function fmtSharePct(n: number): string {
  if (!isFinite(n)) return '—';
  return Math.round(n) + '%';
}

// Consistency lens — Share >150%/>200% color tiers. Same semantic tokens ROAS coloring uses
// (positive/warning/negative), applied to "share of sends that beat a ROAS bar" since that's a
// performance-quality metric of the same kind — not a new color axis. >200% is a harder bar to
// clear than >150%, so its cutoffs sit lower. Tune here.
const SHARE_150_THRESHOLDS = { positive: 60, warning: 30 };
const SHARE_200_THRESHOLDS = { positive: 40, warning: 20 };

function shareColorClass(sharePct: number, totalSends: number, thresholds: { positive: number; warning: number }): string {
  // No sends at all = no data to judge, not a performance failure — neutral, never negative.
  // A publisher WITH sends that cleared the bar zero times is real, meaningfully bad data and
  // correctly falls through to negative below.
  if (totalSends === 0) return 'text-text-tertiary';
  if (sharePct >= thresholds.positive) return 'text-positive';
  if (sharePct >= thresholds.warning) return 'text-warning';
  return 'text-negative';
}

function fmtInt(n: number): string {
  return n.toLocaleString('en-US');
}

function fmtLift(lift: number | null): { text: string; cls: string } {
  if (lift === null) return { text: '—', cls: 'text-text-tertiary' };
  const sign = lift >= 0 ? '+' : '';
  const cls = lift >= 5 ? 'text-positive' : lift <= -5 ? 'text-negative' : 'text-warning';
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

// DIS rows use a 2-digit-year date ("9/18/26"); content-analysis rows come from a Sheets column
// with a 4-digit year ("1/3/2025"). Join on parsed calendar date, not the raw string, so the two
// sources actually match instead of silently missing every row.
function buildSendKey(publisher: string, placement: string, dateStr: string): string {
  const d = parseDisDate(dateStr);
  const dateKey = d ? `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}` : dateStr;
  return `${publisher}||${placement}||${dateKey}`;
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
  // Publisher-aggregate versions of Placement Performance's CPPV/Start % — computed from this
  // publisher's SUMMED totals (spend/traffic/starts), not averaged per-row, same convention as
  // PartnershipsTab's computeSendLogTotals.
  cppv: number;
  startPct: number;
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

// Publisher drill-in's Send Category breakdown — always computed from the publisher's FULL
// row set (every category), independent of whatever Send Category filter is active at the
// list level, so the blending Send Category exists to fix stays visible even when a user
// hasn't (yet, or ever) applied that filter. 'Uncategorized' is the display label for a blank
// sendCategory, same convention as the list-level filter's 'uncategorized' synthetic value.
interface CategoryStat {
  category: string;
  sendRows: DisRow[];
}

function computeCategoryStats(rows: DisRow[]): CategoryStat[] {
  const map = new Map<string, DisRow[]>();
  for (const r of rows) {
    const cat = (r.sendCategory ?? '').trim() || 'Uncategorized';
    if (!map.has(cat)) map.set(cat, []);
    map.get(cat)!.push(r);
  }
  return Array.from(map.entries())
    .map(([category, sendRows]) => ({ category, sendRows }))
    .sort((a, b) => b.sendRows.reduce((s, r) => s + r.spend, 0) - a.sendRows.reduce((s, r) => s + r.spend, 0));
}

// Send Log 19-column grid parity (lib/sendMetrics.ts) needs a `roas` field with the same
// zero-spend fallback PartnershipRow's own roas already applies — DisRow stores fundedRoas
// (Looker-native funded_to_spend_ratio) separately, so this adapts the shape rather than
// changing DisRow itself, which many other consumers in this file depend on unchanged.
function disRowToSendMetrics(r: DisRow): SendMetricsRow {
  return {
    spend: r.spend,
    traffic: r.traffic,
    starts: r.starts,
    tofuCount: r.tofuCount,
    tofuAmount: r.tofuDollars,
    funded: r.funded,
    fundedDollars: r.fundedDollars,
    roas: r.spend > 0 ? (r.fundedDollars / r.spend) * 100 : (r.funded > 0 ? r.fundedRoas : 0),
    costPerFunded: r.costPerFunded,
    tofuToFundedPct: r.tofuToFundedPct,
    fundedDollarPct: r.fundedDollarPct,
    tofuRoas: r.tofuRoas,
  };
}

const DOW_ORDER = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

// ── Aggregation helpers ───────────────────────────────────────────────────────

function aggregatePublisher(rows: DisRow[]): Omit<PublisherStat, 'publisher'> {
  const totalSpend = rows.reduce((s, r) => s + r.spend, 0);
  const totalFundedDollars = rows.reduce((s, r) => s + r.fundedDollars, 0);
  const totalFunded = rows.reduce((s, r) => s + r.funded, 0);
  const totalTraffic = rows.reduce((s, r) => s + (r.traffic ?? 0), 0);
  const totalStarts = rows.reduce((s, r) => s + (r.starts ?? 0), 0);
  const sendsWithConversions = rows.filter(r => r.funded > 0).length;
  const avgRoas = totalSpend > 0 ? (totalFundedDollars / totalSpend) * 100 : 0;
  const cpa = totalFunded > 0 ? totalSpend / totalFunded : 0;
  const cppv = totalTraffic > 0 ? totalSpend / totalTraffic : 0;
  const startPct = totalTraffic > 0 ? (totalStarts / totalTraffic) * 100 : 0;
  return { totalSends: rows.length, sendsWithConversions, totalSpend, totalFundedDollars, totalFunded, avgRoas, cpa, cppv, startPct };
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

type SortKey = 'publisher' | 'totalSends' | 'totalSpend' | 'totalFundedDollars' | 'avgRoas' | 'cppv' | 'startPct';

function sortStats(stats: PublisherStat[], key: SortKey, dir: 'asc' | 'desc'): PublisherStat[] {
  return [...stats].sort((a, b) => {
    const cmp = key === 'publisher' ? a[key].localeCompare(b[key]) : (a[key] as number) - (b[key] as number);
    return dir === 'asc' ? cmp : -cmp;
  });
}

// ── Consistency lens — publisher reliability against fixed ROAS bars ───────────
// "How often does this publisher clear 150%/200% Funded ROAS," not "what's their average" —
// a publisher with a huge outlier send and otherwise-mediocre performance scores very
// differently here than on the Performance table's avgRoas.

interface ConsistencyStat {
  publisher: string;
  totalSends: number;
  over150: number;
  over200: number;
  share150: number; // 0-100
  share200: number; // 0-100
}

function computeConsistencyStats(rows: DisRow[]): ConsistencyStat[] {
  // Group by a case-insensitive key so casing variants of the same publisher ("Ai Report" /
  // "AI Report") collapse into one row, per spec — the Performance table groups by exact
  // string and is intentionally left alone; this normalization is scoped to this view only.
  const groups = new Map<string, { rows: DisRow[]; nameCounts: Map<string, number> }>();
  for (const r of rows) {
    const name = r.publisher?.trim();
    if (!name) continue;
    if (!r.year || isNaN(parseInt(r.year, 10))) continue; // skip rows with no valid year
    const key = name.toLowerCase();
    if (!groups.has(key)) groups.set(key, { rows: [], nameCounts: new Map() });
    const g = groups.get(key)!;
    g.rows.push(r);
    g.nameCounts.set(name, (g.nameCounts.get(name) ?? 0) + 1);
  }

  return Array.from(groups.values()).map(({ rows: pubRows, nameCounts }) => {
    // Canonical display name = whichever exact casing appears most often for this publisher.
    const publisher = Array.from(nameCounts.entries()).sort((a, b) => b[1] - a[1])[0][0];
    const totalSends = pubRows.length;
    const over150 = pubRows.filter(r => r.fundedRoas >= 150).length;
    const over200 = pubRows.filter(r => r.fundedRoas >= 200).length;
    return {
      publisher,
      totalSends,
      over150,
      over200,
      share150: totalSends > 0 ? (over150 / totalSends) * 100 : 0,
      share200: totalSends > 0 ? (over200 / totalSends) * 100 : 0,
    };
  });
}

type ConsistencySortKey = 'publisher' | 'totalSends' | 'over150' | 'over200' | 'share150' | 'share200';

function sortConsistencyStats(stats: ConsistencyStat[], key: ConsistencySortKey, dir: 'asc' | 'desc'): ConsistencyStat[] {
  return [...stats].sort((a, b) => {
    const cmp = key === 'publisher' ? a[key].localeCompare(b[key]) : (a[key] as number) - (b[key] as number);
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
          ? <mark key={i} className="not-italic rounded-sm px-0.5 bg-accent-subtle text-accent">{part}</mark>
          : part
      )}
    </>
  );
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

function toStatRailStats(row: ContentAnalysisRow): StatRailStats {
  return {
    roas: row.roas,
    confirmed: row.roasConfirmed,
    spend: row.spend,
    fundedDollars: row.fundedDollars,
    tofuDollars: row.tofuDollars,
    funded: row.funded,
  };
}

// Reusable "View PDF" link — solid accent-blue fill (--color-accent), same weight as the
// ds Button primary variant, since it's always visible on every card and needs to read
// clearly rather than blend into the row. Token-styled replacement for the hex-hardcoded
// button (#00897B/#00695C with manual JS hover handlers) previously duplicated here.
function ViewPdfLink({ pdfUrl, className = '' }: { pdfUrl: string; className?: string }) {
  return (
    <a
      href={safeExternalUrl(pdfUrl)}
      target="_blank"
      rel="noopener noreferrer"
      onClick={e => e.stopPropagation()}
      className={`inline-flex items-center gap-1 text-micro font-semibold text-white bg-accent hover:bg-accent-hover rounded-[var(--radius-sm)] px-2 py-1 transition-colors no-underline whitespace-nowrap ${className}`}
    >
      ↗ View PDF
    </a>
  );
}

// Send Category pill — same quiet, neutral treatment as the identical pill in Placement
// Performance's Send Log (PartnershipsTab.tsx): surface-raised bg + text-secondary for a real
// category, plain text-tertiary "Uncategorized" for null. Reads as context, not decoration.
// For an A/B group this is rendered ONCE on the group (see the VariantGroup title below), not
// per variant — send_category is a placement-level dimension, identical across every variant.
function SendCategoryPill({ category }: { category?: string }) {
  const trimmed = category?.trim();
  return trimmed ? (
    <span className="text-micro font-medium px-1.5 py-0.5 rounded-full bg-surface-raised text-text-secondary">
      {trimmed}
    </span>
  ) : (
    <span className="text-micro text-text-tertiary">Uncategorized</span>
  );
}

// One card's content (headline, angle, full placement text — no expand) on the left,
// its performance StatRail on the right, across one consistent gutter — content never
// mixes with performance numbers. Used for standalone (non-split, or singleton-group) cards.
function RepoRowBody({ row, keyword }: {
  row: ContentAnalysisRow;
  keyword: string;
}) {
  const headline = resolveCardHeadline(row);
  const text = stripDuplicateHeadline(headline, row.placementText);
  const showAngleSubtitle = !!row.angle && row.angle !== headline;

  return (
    // Exactly two regions — flexible content column, one consistent gutter (gap-6 = 24px),
    // fixed-width stat box — no third region, no dead space between them.
    <div className="flex flex-col md:flex-row items-start gap-6 *:max-md:w-full">
      <div className="flex-1 min-w-0">
        {/* Meta line + View PDF share the top row — PDF anchored top-right of THIS content
            column (not the stat box), always visible, never gated behind a click. */}
        <div className="flex items-start justify-between gap-3">
          <p className="text-micro text-text-tertiary">
            <span className="text-text font-medium">{row.publisher}</span>
            {row.issuer && <><span className="mx-1.5 text-border-strong">·</span><span>{row.issuer}</span></>}
            {row.placement && <><span className="mx-1.5 text-border-strong">·</span><span>{row.placement}</span></>}
            <span className="ml-1.5"><SendCategoryPill category={row.sendCategory} /></span>
            {row.isSplit && (
              // This placement IS a split test in Looker, but this specific sheet row is
              // the only variant whose creative got captured — say so plainly instead of
              // rendering an unqualified "A/B" tag (or silently dropping the split status).
              // A genuine multi-row group renders via VariantGroup below instead.
              <span
                className="ml-1.5 text-micro font-semibold px-1.5 py-0.5 rounded-full bg-accent-subtle text-accent"
                title={`Split-tested — only 1 of ${row.variantCount} variants has captured creative.`}
              >
                A/B test · 1 of {row.variantCount} captured
              </span>
            )}
            {row.date && <><span className="mx-1.5 text-border-strong">·</span><span>{row.date}</span></>}
          </p>
          {row.pdfUrl && <ViewPdfLink pdfUrl={row.pdfUrl} className="shrink-0" />}
        </div>
        {/* Headline */}
        <p className="text-body font-medium text-text leading-snug mt-1">
          <RepoHighlight text={headline} query={keyword} />
        </p>
        {/* Angle summary — secondary context, only shown when distinct from the headline */}
        {showAngleSubtitle && (
          <p className="text-micro text-text-tertiary italic mt-0.5 leading-snug">
            <RepoHighlight text={row.angle} query={keyword} />
          </p>
        )}
        {/* Full placement text, always shown — no truncation/expand, no max-width — runs
            the full content column width so lines wrap late and cards stay short. */}
        {text && (
          <p className="mt-2 text-micro text-text-secondary leading-relaxed">
            <RepoHighlight text={text} query={keyword} />
          </p>
        )}
      </div>
      <StatRail stats={toStatRailStats(row)} />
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

function ContentRepoView({ caStats, disRows }: {
  caStats: { placements: number; publishers: number; issuers: number; yearRange: string } | null;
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
  const [repoDateFilter, setRepoDateFilter] = useState<'all' | '2025' | '2026' | 'custom'>('all');
  const [repoCustomStart, setRepoCustomStart] = useState('');
  const [repoCustomEnd, setRepoCustomEnd] = useState('');
  const [repoSortOrder, setRepoSortOrder] = useState<'newest' | 'oldest' | 'roas_desc' | 'roas_asc'>('newest');
  const [sendTypeFilter, setSendTypeFilter] = useState<'all' | 'split' | 'standard'>('all');
  // Send Category filter — Include/Exclude, same convention as Placement Performance's
  // pp_category and Newsletter Library's nl_category.
  const [selectedSendCategories, setSelectedSendCategories] = useState<string[]>([]);
  const [sendCategoryFilterMode, setSendCategoryFilterMode] = useState<'include' | 'exclude'>('include');
  const [exportingDoc, setExportingDoc] = useState(false);
  const [exportError, setExportError] = useState('');
  const [exportReady, setExportReady] = useState(false);
  const [showExportConfirm, setShowExportConfirm] = useState(false);

  // ── Content Repository URL deep-linking, via the shared UrlState layer ──────────────────────
  // cr_publisher/cr_placement/cr_issuer read their raw initialValue directly rather than using
  // useDeepLink's own one-shot onRestore — this view's placement/issuer options CASCADE off
  // pubFilter (placements is `[]` until pubFilter is set, issuers narrows by both), so a target
  // value isn't valid to apply until its own dependent list actually contains it. That waiting
  // logic (Phase 2/3 below) already existed before this layer did; only the value SOURCE moved
  // off initialDeepParams onto this layer's initialParams — same synchronous-at-first-render
  // guarantee (a lazy useState initializer at the provider's construction), so the timing this
  // cascade already depended on is unchanged.
  const { initialValue: crPublisherInitial, setValue: setCrPublisherParam } = useDeepLink('cr_publisher', () => {});
  const { initialValue: crPlacementInitial, setValue: setCrPlacementParam } = useDeepLink('cr_placement', () => {});
  const { initialValue: crIssuerInitial, setValue: setCrIssuerParam } = useDeepLink('cr_issuer', () => {});
  const { setValue: setCrSortParam } = useDeepLink('cr_sort', raw => {
    if (['newest', 'oldest', 'roas_desc', 'roas_asc'].includes(raw)) setRepoSortOrder(raw as typeof repoSortOrder);
  });
  const { setValue: setCrTypeParam } = useDeepLink('cr_type', raw => {
    if (raw === 'all' || raw === 'split' || raw === 'standard') setSendTypeFilter(raw);
  });
  const { setValue: setCrViewParam } = useDeepLink('cr_view', raw => {
    if (raw === 'sends' || raw === 'insights') setCrView(raw);
  });
  const { setValue: setCrYearParam } = useDeepLink('cr_year', raw => {
    if (raw === 'all' || raw === '2025' || raw === '2026' || raw === 'custom') setRepoDateFilter(raw);
  });
  const { setValue: setCrStartParam } = useDeepLink('cr_start', raw => setRepoCustomStart(raw));
  const { setValue: setCrEndParam } = useDeepLink('cr_end', raw => setRepoCustomEnd(raw));
  const { setValue: setCrSearchParam } = useDeepLink('cr_search', raw => setKeyword(raw));
  // cr_category — Send Category Include/Exclude, same leading-`!`-for-exclude +
  // comma-joined encoding as Placement Performance's pp_category / Newsletter Library's nl_category.
  const { setValue: setCrCategoryParam } = useDeepLink('cr_category', raw => {
    const exclude = raw.startsWith('!');
    const list = (exclude ? raw.slice(1) : raw).split(',').map(s => s.trim()).filter(Boolean);
    if (list.length > 0) { setSelectedSendCategories(list); setSendCategoryFilterMode(exclude ? 'exclude' : 'include'); }
  });

  // Refs for URL restore (immutable after mount — store target values from URL)
  const refPlacement = useRef('');
  const refIssuer = useRef('');
  const hasRestoredRef = useRef(false);

  // ── Phase 1: store URL target values in refs, set publisher on mount ────────
  // Marking the whole cascade "done" whenever cr_publisher is absent would skip Phase 3 below
  // even when cr_issuer was independently restorable — `issuers` only narrows by pubFilter, it
  // doesn't require one (unlike `placements`, which is always publisher-scoped by nature of
  // the UI). Only short-circuit when there's genuinely nothing left in the group to restore.
  useEffect(() => {
    refPlacement.current = crPlacementInitial ?? '';
    refIssuer.current    = crIssuerInitial ?? '';
    if (crPublisherInitial) {
      setPubFilter(crPublisherInitial);
      if (!refPlacement.current && !refIssuer.current) hasRestoredRef.current = true;
    } else if (!refPlacement.current && !refIssuer.current) {
      hasRestoredRef.current = true;
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Sync filter changes to URL ────────────────────────────────────────────
  useEffect(() => {
    setCrPublisherParam(pubFilter || null);
    setCrPlacementParam(placementFilter || null);
    setCrIssuerParam(issuerFilter || null);
    setCrSortParam(repoSortOrder !== 'newest' ? repoSortOrder : null);
    setCrTypeParam(sendTypeFilter !== 'all' ? sendTypeFilter : null);
    setCrViewParam(crView !== 'sends' ? crView : null);
    setCrYearParam(repoDateFilter !== 'all' ? repoDateFilter : null);
    setCrStartParam(repoDateFilter === 'custom' && repoCustomStart ? repoCustomStart : null);
    setCrEndParam(repoDateFilter === 'custom' && repoCustomEnd ? repoCustomEnd : null);
    setCrSearchParam(keyword || null);
    setCrCategoryParam(selectedSendCategories.length > 0 ? (sendCategoryFilterMode === 'exclude' ? '!' : '') + selectedSendCategories.join(',') : null);
  }, [pubFilter, placementFilter, issuerFilter, repoSortOrder, sendTypeFilter, crView, repoDateFilter, repoCustomStart, repoCustomEnd, keyword, selectedSendCategories, sendCategoryFilterMode]); // eslint-disable-line react-hooks/exhaustive-deps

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

  const isFiltering = pubFilter || issuerFilter || placementFilter || placementSearch.trim() || keyword.trim() || sendTypeFilter !== 'all' || selectedSendCategories.length > 0;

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
    if (selectedSendCategories.length > 0) {
      lines.push({ label: sendCategoryFilterMode === 'exclude' ? 'Excluding category' : 'Send category', value: selectedSendCategories.join(', ') });
    }
    const timeRange = repoDateFilter === 'all'
      ? 'All Time'
      : repoDateFilter === 'custom'
      ? `${repoCustomStart || '…'} to ${repoCustomEnd || '…'}`
      : repoDateFilter;
    lines.push({ label: 'Time range', value: timeRange });
    return lines;
  }, [pubFilter, issuerFilter, placementFilter, placementSearch, keyword, sendTypeFilter, selectedSendCategories, sendCategoryFilterMode, repoDateFilter, repoCustomStart, repoCustomEnd]);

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

  // Send Category filter options — derived from the date-filtered (but not yet
  // category-filtered) period, same convention as Placement Performance/Newsletter Library,
  // so every category that exists in the period stays selectable regardless of what's
  // currently chosen.
  const { sendCategoriesInPeriod, hasUncategorizedInPeriod } = useMemo(() => {
    const set = new Set<string>();
    let hasUncategorized = false;
    for (const r of dateFilteredRows) {
      const c = (r.sendCategory ?? '').trim();
      if (c) set.add(c); else hasUncategorized = true;
    }
    return { sendCategoriesInPeriod: Array.from(set).sort(), hasUncategorizedInPeriod: hasUncategorized };
  }, [dateFilteredRows]);

  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    let out = dateFilteredRows;
    if (pubFilter) out = out.filter(r => r.publisher === pubFilter);
    if (placementFilter) out = out.filter(r => normalizePlacement(r.placement) === placementFilter);
    if (placementSearch.trim()) { const psq = placementSearch.trim().toLowerCase(); out = out.filter(r => (r.placement ?? '').toLowerCase().includes(psq)); }
    if (issuerFilter) out = out.filter(r => r.issuer === issuerFilter);
    if (sendTypeFilter === 'split') out = out.filter(r => r.isSplit);
    else if (sendTypeFilter === 'standard') out = out.filter(r => !r.isSplit);
    if (selectedSendCategories.length > 0) {
      out = out.filter(r => {
        const key = (r.sendCategory ?? '').trim() || 'uncategorized';
        const isSelected = selectedSendCategories.includes(key);
        return sendCategoryFilterMode === 'include' ? isSelected : !isSelected;
      });
    }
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
  }, [dateFilteredRows, pubFilter, placementFilter, placementSearch, issuerFilter, sendTypeFilter, selectedSendCategories, sendCategoryFilterMode, keyword, repoSortOrder]);

  // Reset page on filter change
  useEffect(() => { setPage(1); }, [pubFilter, placementFilter, placementSearch, issuerFilter, sendTypeFilter, selectedSendCategories, sendCategoryFilterMode, keyword, repoDateFilter, repoCustomStart, repoCustomEnd, repoSortOrder]);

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

  function clearFilters() { setPubFilter(''); setPlacementFilter(''); setPlacementSearch(''); setIssuerFilter(''); setKeyword(''); setSendTypeFilter('all'); setSelectedSendCategories([]); setSendCategoryFilterMode('include'); }

  async function exportReviewDoc() {
    setExportingDoc(true);
    setExportError('');
    setExportReady(false);
    // Open the tab SYNCHRONOUSLY, before the await below — a window.open() called
    // after an awaited fetch is no longer inside the click's call stack and popup
    // blockers will silently kill it. Opening blank first, then writing into it
    // once the fetch resolves, is the same pattern IssuerReportModal's own
    // "Generate Report" PDF export uses.
    const win = window.open('', '_blank');
    try {
      const res = await fetch('/api/content-review-doc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pubFilter, issuerFilter, placementFilter, placementSearch, keyword, sendTypeFilter,
          selectedSendCategories, sendCategoryFilterMode,
          repoDateFilter, repoCustomStart, repoCustomEnd, repoSortOrder,
        }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.error || `Export failed (${res.status})`);
      }
      const html = await res.text();
      if (!win) throw new Error('Pop-up blocked — allow pop-ups for this site and try again.');
      win.document.open();
      win.document.write(html);
      win.document.close();
      setExportReady(true);
    } catch (err) {
      win?.close();
      setExportError((err as Error).message || 'Export failed');
    } finally {
      setExportingDoc(false);
    }
  }

  if (!loaded) {
    // Shape-matched shimmer (motion system — same Skeleton primitive Placement Performance
    // uses), sized like a real send card: meta line, headline, one line of copy.
    return (
      <div className="space-y-3">
        {Array.from({ length: 6 }).map((_, i) => (
          <Card key={i}>
            <Skeleton className="h-3 w-1/3 mb-2" />
            <Skeleton className="h-4 w-2/3 mb-2" />
            <Skeleton className="h-3 w-full" />
          </Card>
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-4">

      <PageHeader
        title="Content Repository"
        subtitle={caStats ? `${caStats.placements.toLocaleString()} placements across ${caStats.publishers} publishers · ${caStats.yearRange}` : undefined}
        actions={
          <Button
            variant="primary"
            onClick={() => setShowExportConfirm(true)}
            disabled={exportingDoc || filtered.length === 0}
            className="whitespace-nowrap"
          >
            {exportingDoc ? 'Preparing download…' : 'Export review doc'}
          </Button>
        }
      />

      {/* Filters — sticky below nav. bg-bg (opaque, matches the page backdrop) covers the
          FULL sticky box — including the gaps between ControlStrip/count-line/export-status —
          so scrolled card text is fully hidden behind it instead of bleeding through the gaps. */}
      <div className="sticky top-14 z-20 bg-bg pt-3 pb-2 space-y-2">
        <ControlStrip>
          {/* View toggle: Sends / Insights — motion system: same sliding TabGroup used for
              Newsletter Library's lens toggle and the Publisher Hub nav. */}
          <TabGroup
            className="shrink-0"
            options={[
              { value: 'sends' as const, label: 'Sends' },
              { value: 'insights' as const, label: 'Insights' },
            ]}
            value={crView}
            onChange={setCrView}
          />

          {/* Date filter chips */}
          {(['all', '2025', '2026', 'custom'] as const).map(f => (
            <Tab key={f} active={repoDateFilter === f} onClick={() => setRepoDateFilter(f)}>
              {f === 'all' ? 'All Time' : f === 'custom' ? 'Custom' : f}
            </Tab>
          ))}
          {repoDateFilter === 'custom' && (
            <>
              <input
                type="date"
                value={repoCustomStart}
                onChange={e => setRepoCustomStart(e.target.value)}
                className="bg-surface-raised border border-border rounded-[var(--radius-sm)] px-2.5 py-1.5 text-body text-text focus:outline-none focus:border-accent [color-scheme:dark]"
              />
              <span className="text-text-tertiary text-body">to</span>
              <input
                type="date"
                value={repoCustomEnd}
                onChange={e => setRepoCustomEnd(e.target.value)}
                className="bg-surface-raised border border-border rounded-[var(--radius-sm)] px-2.5 py-1.5 text-body text-text focus:outline-none focus:border-accent [color-scheme:dark]"
              />
            </>
          )}

          {/* Sort */}
          <select
            value={repoSortOrder}
            onChange={e => setRepoSortOrder(e.target.value as typeof repoSortOrder)}
            className="bg-surface-raised border border-border rounded-[var(--radius-sm)] px-2.5 py-1.5 text-body text-text-secondary focus:outline-none focus:border-accent cursor-pointer"
          >
            <option value="newest">Newest First</option>
            <option value="oldest">Oldest First</option>
            <option value="roas_desc">ROAS: High to Low</option>
            <option value="roas_asc">ROAS: Low to High</option>
          </select>

          {(sendCategoriesInPeriod.length > 0 || hasUncategorizedInPeriod) && (
            <MultiSelectFilter
              options={hasUncategorizedInPeriod ? [...sendCategoriesInPeriod, 'uncategorized'] : sendCategoriesInPeriod}
              selected={selectedSendCategories}
              onChangeSelected={setSelectedSendCategories}
              mode={sendCategoryFilterMode}
              onChangeMode={setSendCategoryFilterMode}
              emptyLabel="All categories"
              optionLabels={{ uncategorized: 'Uncategorized' }}
            />
          )}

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
              className="w-full bg-surface-raised border border-border rounded-[var(--radius-sm)] px-2.5 pr-7 py-2 text-body text-text placeholder-text-tertiary focus:outline-none focus:border-accent"
            />
            {placementSearch && (
              <button onClick={() => setPlacementSearch('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-tertiary hover:text-text transition-colors">×</button>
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
            className="min-w-[180px] flex-1 bg-surface-raised border border-border rounded-[var(--radius-sm)] px-2.5 py-2 text-body text-text focus:outline-none focus:border-accent cursor-pointer"
          >
            <option value="all">All sends</option>
            <option value="split">Split / A/B tests only</option>
            <option value="standard">Standard sends only</option>
          </select>
          <div className="relative flex-1 min-w-[200px]">
            <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-text-tertiary pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
            <input
              type="text"
              value={keyword}
              onChange={e => setKeyword(e.target.value)}
              placeholder="Search headlines, copy, angles…"
              className="w-full bg-surface-raised border border-border rounded-[var(--radius-sm)] pl-8 pr-7 py-2 text-body text-text placeholder-text-tertiary focus:outline-none focus:border-accent"
            />
            {keyword && (
              <button onClick={() => setKeyword('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-tertiary hover:text-text transition-colors">×</button>
            )}
          </div>
        </ControlStrip>

        <div className="flex items-center justify-between gap-2 px-1">
          <span className="text-micro text-text-tertiary">
            Showing {Math.min(shownRowCount, filtered.length).toLocaleString()} of {filtered.length.toLocaleString()} placements
          </span>
          {isFiltering && (
            <Button variant="ghost" className="text-micro" onClick={clearFilters}>Clear filters</Button>
          )}
        </div>
        {(exportError || exportReady) && (
          <div className="flex items-center justify-end px-1">
            {exportError && <span className="text-micro text-negative">{exportError}</span>}
            {!exportError && exportReady && (
              <span className="text-micro text-positive">Opened in a new tab — use Print to save as PDF</span>
            )}
          </div>
        )}
      </div>

      {/* Insights view */}
      {crView === 'insights' && <CreativeIntelligenceView rows={filtered} disRows={disRows} />}

      {/* Results */}
      {crView === 'sends' && <Card padding="none" className="overflow-hidden">
        {filtered.length === 0 ? (
          <p className="px-5 py-10 text-body text-text-tertiary text-center">No placements match your filters.</p>
        ) : (
          <>
            <div className="divide-y divide-border">
              {shownDisplay.map((item, i) => {
                if (item.kind === 'single') {
                  const row = item.row;
                  const key = `single-${i}-${row.pdfUrl}`;
                  // row.isSplit here means this placement WAS a split test in Looker but
                  // only this one variant's creative got captured (see groupedFiltered's
                  // group-of-one demotion above) — give it the same bounded/rail treatment
                  // as a real VariantGroup so a partial split reads as "part of a group",
                  // not a plain send. Genuine non-split sends stay flat, no change.
                  return (
                    <div key={key} className="mp-entrance px-5 py-4" style={{ animationDelay: `${Math.min(i, 8) * 30}ms` }}>
                      {row.isSplit ? (
                        <Card padding="md" raised borderStrong accentRail interactive>
                          <RepoRowBody row={row} keyword={keyword} />
                        </Card>
                      ) : (
                        <RepoRowBody row={row} keyword={keyword} />
                      )}
                    </div>
                  );
                }

                // Grouped split send — VariantGroup is the bounded comparison unit; each
                // variant gets its own StatRail so performance stays comparable across
                // variants, same as it would on a standalone card.
                const first = item.rows[0];
                const confirmedRows = item.rows.filter(r => r.roasConfirmed);
                const maxRoas = confirmedRows.length > 1 ? Math.max(...confirmedRows.map(r => r.roas)) : null;
                // No winner on an exact tie — don't attribute a win the data doesn't support.
                const winnerCount = maxRoas !== null ? confirmedRows.filter(r => r.roas === maxRoas).length : 0;
                // Looker can know about more variants than we have captured creative for —
                // surface that honestly instead of the header implying a complete set.
                const trueVariantCount = Math.max(item.rows.length, ...item.rows.map(r => r.variantCount));

                const vgItems: VariantGroupItem[] = item.rows.map((row, vi) => {
                  const rowKey = `group-${i}-${vi}-${row.pdfUrl}`;
                  const headline = resolveCardHeadline(row);
                  const showAngleSubtitle = !!row.angle && row.angle !== headline;
                  return {
                    id: rowKey,
                    label: shortVariantLabel(row.variantLabel),
                    headline: <RepoHighlight text={headline} query={keyword} />,
                    subhead: showAngleSubtitle ? <RepoHighlight text={row.angle} query={keyword} /> : undefined,
                    roas: null,
                    stats: toStatRailStats(row),
                    isWinner: winnerCount === 1 && row.roasConfirmed && row.roas === maxRoas,
                    // Always-visible, anchored top-right of this variant's content column.
                    pdfAction: row.pdfUrl ? <ViewPdfLink pdfUrl={row.pdfUrl} className="shrink-0" /> : undefined,
                    // Full copy shown inline, no expand, no max-width — fills the content column.
                    body: row.placementText ? (
                      <p className="text-micro text-text-secondary leading-relaxed">
                        <RepoHighlight text={stripDuplicateHeadline(headline, row.placementText)} query={keyword} />
                      </p>
                    ) : undefined,
                  };
                });

                return (
                  <div key={item.key} className="mp-entrance px-5 py-4" style={{ animationDelay: `${Math.min(i, 8) * 30}ms` }}>
                    <VariantGroup
                      title={
                        <>
                          {first.publisher}{first.issuer ? ` · ${first.issuer}` : ''} · {first.groupPlacement || first.placement} · {first.date}
                          {' '}
                          <SendCategoryPill category={first.sendCategory} />
                        </>
                      }
                      items={vgItems}
                      totalCount={trueVariantCount}
                      raised
                    />
                  </div>
                );
              })}
            </div>

            {shownRowCount < filtered.length && (
              <div className="px-5 py-3 border-t border-border">
                <Button
                  variant="ghost"
                  className="text-micro"
                  onClick={e => { e.stopPropagation(); setPage(p => p + 1); }}
                >
                  Load more — {filtered.length - shownRowCount} remaining
                </Button>
              </div>
            )}
          </>
        )}
      </Card>}

      {showExportConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm" onClick={() => setShowExportConfirm(false)}>
          <div className="bg-surface border border-border rounded-2xl shadow-2xl w-full max-w-md mx-4" onClick={e => e.stopPropagation()}>
            <div className="px-5 py-4 border-b border-border">
              <p className="text-body font-semibold text-text">Export review doc?</p>
            </div>
            <div className="px-5 py-4 space-y-3">
              <div className="space-y-1.5">
                {exportFilterLines.map(l => (
                  <div key={l.label} className="flex items-baseline justify-between gap-3 text-micro">
                    <span className="text-text-tertiary">{l.label}</span>
                    <span className="text-text text-right truncate">{l.value}</span>
                  </div>
                ))}
              </div>
              <div className="pt-2 border-t border-border text-body text-text-secondary">
                <span className="text-text font-semibold">{filtered.length.toLocaleString()}</span> send{filtered.length === 1 ? '' : 's'} will be included in the doc.
              </div>
            </div>
            <div className="px-5 py-4 border-t border-border flex items-center justify-end gap-2">
              <Button variant="ghost" onClick={() => setShowExportConfirm(false)}>Cancel</Button>
              <Button variant="primary" onClick={() => { setShowExportConfirm(false); exportReviewDoc(); }}>Export</Button>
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
2. When showing publisher send counts in any recommendation or analysis, always clarify the scope. Never show a raw send count without attribution. Write "2 sends for Bouqs" or "441 sends across all issuers" — not "441 sends" alone. If a count mixes issuer-specific and cross-issuer data, say so explicitly.

COMPUTED AGGREGATE TOOLS: You have three tools for exact, computed portfolio-level math — get_roas_trend (spend-weighted ROAS by year/month), get_breakdown (spend-weighted ROAS + spend share by publisher/category/issuer, with optional exclusions), and get_outlier_impact (isolates how much one issuer/publisher/category drives an aggregate: with it, without it, and the delta). Use these for ANY question involving a trend over time, a portfolio-wide breakdown, or "how much of X is driven by Y" — do not attempt that math yourself from the RECENT SENDS rows below; you cannot spend-weight or exclude outliers reliably by eyeballing a row list. When a tool returns a number, quote it exactly as given, including its coverage note (sample size vs. true corpus, excluded artifact rows) if the user's question is about precision or completeness.`;

// Hard cap on individual sends embedded in the planner's context — keeps the
// system prompt small enough that a huge context doesn't stall the model's
// prefill and trip Cloudflare's proxy timeout (524) before any tokens stream back.
const MAX_AGENT_SEND_ROWS = 150;

// Safe ceiling on total article-text characters injected across all matched sends in one query —
// leaves comfortable room in claude-sonnet-5-5's 1M-token window for the system prompt and the
// other context blocks (pacing, partnerships, etc.) that share the same call. Rows are already
// relevance-sorted by filterRowsByQuery, so the most relevant matched sends get full text first;
// once the budget is spent, remaining matched sends fall back to a longer excerpt (not the old
// 200-char snippet) instead of silently blowing past the window.
const AGENT_ARTICLE_TEXT_TOKEN_BUDGET = 40_000;
const AGENT_ARTICLE_TEXT_CHAR_BUDGET = AGENT_ARTICLE_TEXT_TOKEN_BUDGET * 4; // ~4 chars/token
const ARTICLE_TEXT_EXCERPT_CHARS = 800;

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
    <div
      className={`${dim} rounded-full flex items-center justify-center shrink-0 bg-accent-subtle text-accent ${size === 'xl' ? 'border-2 border-accent/30 shadow-[0_0_20px_4px_var(--color-accent-subtle)]' : ''}`}
    >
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
      <div className="rounded-2xl rounded-tl-sm px-4 py-3 flex items-center gap-1.5 bg-surface-raised border border-border">
        <span className="w-1.5 h-1.5 bg-text-tertiary rounded-full animate-bounce [animation-delay:0ms]" />
        <span className="w-1.5 h-1.5 bg-text-tertiary rounded-full animate-bounce [animation-delay:150ms]" />
        <span className="w-1.5 h-1.5 bg-text-tertiary rounded-full animate-bounce [animation-delay:300ms]" />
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
          className={`relative group/bubble rounded-2xl px-4 py-3 text-body leading-relaxed ${
            isUser ? 'bg-accent text-white rounded-tr-sm' : 'bg-surface-raised border border-border text-text rounded-tl-sm'
          }`}
        >
          {isUser
            ? <span className="whitespace-pre-wrap">{message.content}</span>
            : <div dangerouslySetInnerHTML={{ __html: renderMdDIS(message.content) }} />
          }
          {streaming && <span className="inline-block w-1.5 h-4 bg-accent ml-0.5 animate-pulse rounded-sm align-text-bottom" />}
          {!isUser && !streaming && message.content && (
            <button
              onClick={() => navigator.clipboard.writeText(message.content).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}
              className="absolute top-2 right-2 opacity-0 group-hover/bubble:opacity-100 transition-opacity duration-150 p-0.5 rounded text-text-tertiary hover:text-text-secondary"
            >
              {copied
                ? <svg className="w-3.5 h-3.5 text-positive" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" /></svg>
                : <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" /></svg>
              }
            </button>
          )}
        </div>
      </div>
      {isUser && (
        <div className="w-7 h-7 rounded-full bg-surface-raised border border-border flex items-center justify-center shrink-0 mt-0.5">
          <svg className="w-3.5 h-3.5 text-text-secondary" fill="none" stroke="currentColor" viewBox="0 0 24 24">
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
    const ca = caLookup.get(buildSendKey(r.publisher, r.placement, r.date));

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
            caLookup.set(buildSendKey(r.publisher, r.placement, r.date), r);
          }
        }
      } catch { /* CA fetch is optional */ }
      caRowsRef.current = caLookup;
    }

    const relevantRows = filterRowsByQuery(rows, caRowsRef.current, query);

    let matchedCount = 0;
    let articleTextCharsUsed = 0;
    let fullTextCount = 0;
    let excerptCount = 0;
    const lines = relevantRows.map(r => {
      const ca = caRowsRef.current!.get(buildSendKey(r.publisher, r.placement, r.date));
      const angle = ca?.angle ? ` | angle: ${ca.angle}` : '';
      let text = '';
      if (ca?.placementText) {
        matchedCount++;
        const full = ca.placementText;
        const fitsFullText = articleTextCharsUsed + full.length <= AGENT_ARTICLE_TEXT_CHAR_BUDGET;
        const body = fitsFullText || full.length <= ARTICLE_TEXT_EXCERPT_CHARS
          ? full
          : full.slice(0, ARTICLE_TEXT_EXCERPT_CHARS) + '…';
        if (body === full && full.length > ARTICLE_TEXT_EXCERPT_CHARS) fullTextCount++; else if (body !== full) excerptCount++;
        articleTextCharsUsed += body.length;
        text = ` | "${body}"`;
      }
      const roas = r.spend > 0 ? Math.round((r.fundedDollars / r.spend) * 100) : 0;
      const startRate = r.traffic > 0 ? Math.round((r.starts / r.traffic) * 100) : 0;
      return `${r.date} | ${r.publisher} | ${r.client || '—'} | ${r.placement.slice(0, 60)} | ${roas}% ROAS | $${Math.round(r.spend)} spend | ${r.funded} funded | ${r.traffic} traffic | ${r.starts} starts (${startRate}% start rate)${angle}${text}`;
    });

    console.log(
      `[dis-chat] CA join: ${matchedCount}/${relevantRows.length} sends matched to content-analysis ` +
      `(${fullTextCount} full text, ${excerptCount} excerpt-capped), ${articleTextCharsUsed.toLocaleString()} article-text chars ` +
      `(~${Math.round(articleTextCharsUsed / 4).toLocaleString()} tokens) of ${AGENT_ARTICLE_TEXT_TOKEN_BUDGET.toLocaleString()} budget`
    );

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
        body: JSON.stringify({ adSets: [], thresholds: {}, systemPrompt: systemContext, messages: nextMessages, accountName: issuerName || '', enableAggregateTools: true }),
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
      // Server sends this sentinel-prefixed instead of assistant text when the
      // Anthropic call failed before any content streamed — show the real error
      // instead of leaving an empty assistant bubble.
      if (acc.startsWith(ANALYZE_ERROR_PREFIX)) {
        setError(acc.slice(ANALYZE_ERROR_PREFIX.length));
        setMessages(prev => prev.slice(0, -1));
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
    <div className="space-y-4">
      <PageHeader title="Planning Agent" subtitle="Ask about publishers, angles, and campaign planning across all issuers" />
      <Card padding="none" className="flex flex-col overflow-hidden" style={{ height: 'calc(100vh - 18rem)' }}>

        {/* Context label strip — always visible */}
        {contextCount > 0 && (
          <div className="shrink-0 px-4 py-1.5 text-micro text-text-tertiary text-center border-b border-border">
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
                <p className="text-text font-semibold text-body">Ad Network Planner</p>
                <p className="text-text-secondary text-body mt-1.5">Ask about publishers, angles, and campaign planning</p>
              </div>
              <div className="flex flex-wrap gap-2 justify-center max-w-lg">
                {PLANNER_STARTERS.map(p => (
                  <button
                    key={p}
                    onClick={() => sendMessage(p)}
                    disabled={streaming}
                    className="text-micro border border-border bg-surface-raised hover:bg-border text-text-secondary hover:text-text px-3 py-1.5 rounded-full transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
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
            <div className="rounded-[var(--radius)] px-4 py-3 text-body text-negative bg-negative/10 border border-negative/30">
              {error}
            </div>
          )}

          {/* Follow-up chips */}
          {!streaming && followUpsLoading && (
            <div className="flex flex-wrap gap-2 pt-1">
              {[160, 200, 175].map((w, i) => (
                <div key={i} className="h-11 rounded-[var(--radius-sm)] bg-surface-raised border-l-4 border-accent/30 animate-pulse" style={{ width: `${w}px` }} />
              ))}
            </div>
          )}
          {!streaming && !followUpsLoading && followUps.length > 0 && (
            <div className="flex flex-wrap gap-2 pt-1">
              {followUps.map((q, i) => (
                <button
                  key={i}
                  onClick={() => sendMessage(q)}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-[var(--radius-sm)] text-left text-body text-text bg-surface-raised hover:bg-border border-l-4 border-accent transition-colors group/chip"
                  style={{ minWidth: '160px', maxWidth: '280px' }}
                >
                  <span className="leading-snug">{q}</span>
                  <span className="text-accent shrink-0 opacity-60 group-hover/chip:opacity-100 transition-opacity">→</span>
                </button>
              ))}
            </div>
          )}

          <div ref={bottomRef} />
        </div>

        {/* Input bar */}
        <div className="shrink-0 px-4 py-3 border-t border-border">
          <div className="flex gap-2 items-end">
            <textarea
              ref={inputRef}
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(input); } }}
              placeholder="Ask about publishers, angles, or campaign planning… (Enter to send)"
              disabled={streaming}
              rows={1}
              className="flex-1 bg-surface-raised border border-border rounded-[var(--radius)] px-3 py-2.5 text-text text-body placeholder-text-tertiary focus:outline-none focus:border-accent resize-none disabled:opacity-50 disabled:cursor-not-allowed"
              style={{ maxHeight: '120px', overflowY: 'auto' }}
              onInput={e => { const t = e.currentTarget; t.style.height = 'auto'; t.style.height = `${Math.min(t.scrollHeight, 120)}px`; }}
            />
            {messages.length > 0 && !streaming && (
              <button
                onClick={() => { abortRef.current?.abort(); followUpAbortRef.current?.abort(); setMessages([]); setError(''); setFollowUps([]); setFollowUpsLoading(false); }}
                className="w-9 h-9 rounded-[var(--radius)] flex items-center justify-center transition-colors bg-surface-raised border border-border text-text-tertiary hover:text-negative"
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
                className="shrink-0 w-9 h-9 bg-negative hover:opacity-90 rounded-[var(--radius)] flex items-center justify-center transition-opacity"
                title="Stop"
              >
                <svg className="w-3.5 h-3.5 text-white" fill="currentColor" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="1" /></svg>
              </button>
            ) : (
              <button
                onClick={() => sendMessage(input)}
                disabled={!input.trim()}
                className={`shrink-0 w-9 h-9 rounded-[var(--radius)] flex items-center justify-center transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${input.trim() ? 'bg-accent hover:bg-accent-hover' : 'bg-surface-raised'}`}
                title="Send"
              >
                <svg className="w-4 h-4 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
                </svg>
              </button>
            )}
          </div>
        </div>
      </Card>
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
                                    // Computed from the SAME dr.spend/dr.fundedDollars shown in the two
                                    // cells right below, not r.roas — that field comes from a separate,
                                    // stricter Looker match that can fail (leaving it unconfirmed) even
                                    // when this looser dr match succeeded and produced real numbers.
                                    const drSpend = dr?.spend ?? 0;
                                    const drFundedDollars = dr?.fundedDollars ?? 0;
                                    const rowRoas = drSpend > 0 ? (drFundedDollars / drSpend) * 100 : null;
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
                                          <td className={`px-4 py-2 text-right font-semibold tabular-nums ${rowRoas === null ? 'text-zinc-600' : rowRoas >= 150 ? 'text-teal-400' : rowRoas >= 100 ? 'text-amber-400' : 'text-red-400'}`}>
                                            {rowRoas === null ? '—' : `${Math.round(rowRoas)}%`}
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

// Chart.js draws to canvas and needs real color strings, not classNames — same pattern
// used for Placement Performance's chart (PartnershipsTab.tsx).
function cssVar(name: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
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

  // Resolved from design tokens (see cssVar above) — accent for the primary ratio metric
  // (ROAS), neutral-data for the cost line (Spend, same choice PartnershipsTab's own chart
  // makes for its Spend line), positive for the outcome-$ line (Funded $) — no invented hue.
  const axisColor = cssVar('--color-text-tertiary', '#5E666D');
  const gridColor = cssVar('--color-border', '#262B30');
  const roasLineColor = cssVar('--color-accent', '#3B82F6');
  const breakevenColor = cssVar('--color-border-strong', '#363C42');
  const spendLineColor = cssVar('--color-neutral-data', '#6B7987');
  const fundedLineColor = cssVar('--color-positive', '#3FB27F');
  const tooltipBg = cssVar('--color-surface-raised', '#1C2024');
  const tooltipBorder = cssVar('--color-border-strong', '#363C42');
  const tooltipTitle = cssVar('--color-text', '#E8EBED');
  const tooltipBody = cssVar('--color-text-secondary', '#9BA3AA');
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
        borderColor: roasLineColor,
        backgroundColor: roasLineColor,
        pointBackgroundColor: roasLineColor,
        pointRadius: pt,
        tension: 0.3,
        fill: false,
        yAxisID: 'yRoas',
        order: 1,
      },
      {
        label: '100% Breakeven',
        data: buckets.map(() => 100),
        borderColor: breakevenColor,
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
        borderColor: spendLineColor,
        backgroundColor: spendLineColor,
        pointBackgroundColor: spendLineColor,
        pointRadius: pt,
        tension: 0.3,
        fill: false,
        yAxisID: 'yDollar',
        order: 2,
      },
      {
        label: 'Total Funded $',
        data: buckets.map(b => Math.round(b.fundedDollars)),
        borderColor: fundedLineColor,
        backgroundColor: fundedLineColor,
        pointBackgroundColor: fundedLineColor,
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
          color: axisColor,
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
        backgroundColor: tooltipBg,
        borderColor: tooltipBorder,
        borderWidth: 1,
        titleColor: tooltipTitle,
        bodyColor: tooltipBody,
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
        ticks: { color: roasLineColor, font: { size: 10 }, callback: (v: unknown) => `${v}%` },
        grid: { color: gridColor },
        border: { color: gridColor },
      },
      yDollar: {
        type: 'linear' as const,
        position: 'right' as const,
        ticks: { color: spendLineColor, font: { size: 10 }, callback: fmtDollar },
        grid: { drawOnChartArea: false },
        border: { color: gridColor },
      },
    },
  };

  return (
    <Card padding="md">
      <div className="mb-1">
        <h4 className="text-section-heading text-text">Portfolio Trend</h4>
        <p className="text-micro text-text-tertiary mt-0.5">
          Blended {useWeeks ? 'weekly' : 'monthly'} · {filteredCount.toLocaleString('en-US')} sends
        </p>
      </div>
      <div style={{ height: '200px' }}>
        <Line data={chartData} options={chartOptions} />
      </div>
    </Card>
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
  rows, allCategoryRows, publisher, dateRangeLabel, onAskMorpheus, onClose, onBackToIssuerMatch, ageMatchData, contentRows,
}: {
  rows: DisRow[];
  /** Same publisher's rows, but WITHOUT the list-level Send Category filter applied — feeds
   * the category breakdown table below so the Committed/Sponsored Content/etc. blend stays
   * visible even when `rows` itself has already been narrowed to one category. */
  allCategoryRows: DisRow[];
  publisher: string; dateRangeLabel: string;
  onAskMorpheus: (query: string) => void;
  onClose: () => void;
  onBackToIssuerMatch?: () => void;
  ageMatchData: AgeMatchData | null;
  contentRows: ContentAnalysisRow[];
}) {
  const agg = useMemo(() => aggregatePublisher(rows), [rows]);
  const stageStats = useMemo(() => computeStageRoas(rows), [rows]);
  const bestUrgencyLift = useMemo(() => computeBestUrgencyLift(rows), [rows]);
  const categoryStats = useMemo(() => computeCategoryStats(allCategoryRows), [allCategoryRows]);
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
  const [selectedPlacement, setSelectedPlacement] = useState('');
  const [placementSearch, setPlacementSearch] = useState('');
  const [selectedIssuer, setSelectedIssuer] = useState('');
  const [sendSortKey, setSendSortKey] = useState<string>('date');
  const [sendSortDir, setSendSortDir] = useState<'asc' | 'desc'>('desc');
  const handleSendSort = (key: string) => {
    if (key === sendSortKey) setSendSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setSendSortKey(key); setSendSortDir('desc'); }
  };
  // Category table default (spend desc) matches computeCategoryStats' own default ordering.
  const [catSortKey, setCatSortKey] = useState<string>('spend');
  const [catSortDir, setCatSortDir] = useState<'asc' | 'desc'>('desc');
  const handleCatSort = (key: string) => {
    if (key === catSortKey) setCatSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setCatSortKey(key); setCatSortDir('desc'); }
  };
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

  // Derived from `rows` (this publisher's full send set), not filteredSendRows — the dropdown
  // always lists every real issuer for this publisher, regardless of whatever's currently
  // selected/searched, same convention `placements` above already follows.
  const issuers = useMemo(() => {
    const seen = new Set<string>();
    for (const r of rows) if (r.client) seen.add(r.client);
    return Array.from(seen).sort();
  }, [rows]);

  const filteredSendRows = useMemo(() => {
    let out = selectedPlacement ? rows.filter(r => normalizePlacement(r.placement) === selectedPlacement) : rows;
    if (selectedIssuer) out = out.filter(r => r.client === selectedIssuer);
    if (placementSearch.trim()) {
      const q = placementSearch.trim().toLowerCase();
      out = out.filter(r => (r.placement ?? '').toLowerCase().includes(q));
    }
    return out;
  }, [rows, selectedPlacement, selectedIssuer, placementSearch]);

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

  // Built once per filteredSendRows change (each row keeps a `dr` back-reference to its source
  // DisRow for CSV export and any other raw-field use), then sorted generically via
  // sortSendMetricsRows — single source of truth for both the rendered grid and the export.
  const sendDisplayRows = useMemo(() => {
    const built = filteredSendRows.map((r, i): SendMetricsDisplayRow & { dr: DisRow } => ({
      key: `${r.date}||${r.client}||${r.placement}||${i}`,
      dr: r,
      identifierCells: [
        <span key="date" className="whitespace-nowrap">{r.date}</span>,
        <span key="client">{r.client}</span>,
        <span key="placement" title={r.placement} className="truncate block">{r.placement}</span>,
        r.sendCategory?.trim() ? (
          <span key="cat" className="inline-block max-w-full truncate align-bottom text-micro font-medium px-1.5 py-0.5 rounded-full bg-surface-raised text-text-secondary" title={r.sendCategory}>{r.sendCategory}</span>
        ) : (
          <span key="cat" className="text-micro text-text-tertiary">Uncategorized</span>
        ),
      ],
      identifierValues: {
        date: parseDisDate(r.date)?.getTime() ?? 0,
        client: r.client.toLowerCase(),
        placement: (r.placement ?? '').toLowerCase(),
        sendCategory: (r.sendCategory ?? '').toLowerCase(),
      },
      values: getSendMetricsValues(disRowToSendMetrics(r)),
    }));
    return sortSendMetricsRows(built, sendSortKey, sendSortDir);
  }, [filteredSendRows, sendSortKey, sendSortDir]);

  const sortedSendRows = useMemo(() => sendDisplayRows.map(r => r.dr), [sendDisplayRows]);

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

      {/* Send-level table — placed directly below the page filters/KPIs, with its own local
          filters (placement, issuer) immediately above it, so selecting a filter and seeing
          the effect are adjacent — no scrolling past an unrelated aggregate section first. */}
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
          {issuers.length > 1 && (
            <select
              value={selectedIssuer}
              onChange={e => setSelectedIssuer(e.target.value)}
              className="text-xs bg-zinc-800 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-200 focus:outline-none focus:border-cyan-500"
            >
              <option value="">All Issuers</option>
              {issuers.map(iss => (
                <option key={iss} value={iss}>{iss}</option>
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
        <SendMetricsTable
          bannerLabel="Send"
          maxHeight="480px"
          emptyMessage="No sends"
          identifierColumns={[
            { key: 'date', label: 'Date', width: 96, align: 'left' },
            { key: 'client', label: 'Issuer', width: 140, align: 'left' },
            { key: 'placement', label: 'Placement', width: 176, align: 'left' },
            { key: 'sendCategory', label: 'Send Category', width: 128, align: 'center', sticky: false },
          ]}
          sortKey={sendSortKey}
          sortDir={sendSortDir}
          onSort={handleSendSort}
          rows={sendDisplayRows}
        />
      </div>

      {/* Send Category breakdown — an aggregate OVERVIEW, not touched by All Sends' local
          filters above (deliberately: it surfaces the blending problem those filters exist to
          fix, so it always reflects every category for this publisher regardless of whatever's
          selected there — allCategoryRows). Reads as a summary section below the detail table,
          not wedged between the page filters and the thing they actually affect. */}
      {categoryStats.length > 1 && (
        <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-800">
            <h4 className="text-sm font-semibold text-white">Performance by Send Category</h4>
            <p className="text-[11px] text-zinc-500 mt-0.5">
              How this publisher&apos;s spend and ROAS split across send types — the KPI cards above blend all of these together. Each row is a category aggregate: the 7 raw totals are summed across its sends, every other column is recomputed from those sums (never averaged) — same law as the Total row below.
            </p>
          </div>
          <SendMetricsTable
            bannerLabel="Category"
            identifierColumns={[{ key: 'category', label: 'Category', width: 176, align: 'left' }]}
            sortKey={catSortKey}
            sortDir={catSortDir}
            onSort={handleCatSort}
            rows={sortSendMetricsRows(
              categoryStats.map((c): SendMetricsDisplayRow => ({
                key: c.category,
                identifierCells: [
                  c.category === 'Uncategorized'
                    ? <span key="cat" className="text-text-tertiary">Uncategorized</span>
                    : <span key="cat" className="text-micro font-medium px-1.5 py-0.5 rounded-full bg-surface-raised text-text-secondary">{c.category}</span>,
                ],
                identifierValues: { category: c.category.toLowerCase() },
                values: computeSendMetricsTotals(c.sendRows.map(disRowToSendMetrics)),
              })),
              catSortKey,
              catSortDir,
            )}
            totals={{
              identifierCells: [],
              values: computeSendMetricsTotals(allCategoryRows.map(disRowToSendMetrics)),
            }}
          />
        </div>
      )}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Issuer breakdown */}
        <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-800">
            <h4 className="text-sm font-semibold text-white">Performance by Issuer</h4>
          </div>
          <div className="overflow-auto max-h-64">
            <table className="w-full text-xs">
              <thead className="bg-zinc-900 sticky top-0 border-b border-zinc-800">
                <tr>
                  <th className="px-3 py-2 text-left font-medium text-zinc-400">Issuer</th>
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
      <span className={`text-micro font-semibold border rounded px-1.5 py-0.5 cursor-default ${CONFIDENCE_STYLES[tier]}`}>
        {tier}
      </span>
      <span className="absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 z-50 invisible group-hover/badge:visible opacity-0 group-hover/badge:opacity-100 transition-opacity duration-150 pointer-events-none whitespace-nowrap bg-surface-raised border border-border rounded-[var(--radius-sm)] px-2.5 py-1.5 text-micro text-text shadow-xl">
        {CONFIDENCE_TOOLTIPS[tier]}
      </span>
    </span>
  );
}

// ── Audience fit badge ────────────────────────────────────────────────────────

function AudienceFitBadge({ score, issuerName }: { score: number; issuerName: string }) {
  const cls = score >= 75
    ? 'bg-positive/10 text-positive border-positive/30'
    : score >= 50
    ? 'bg-warning/10 text-warning border-warning/30'
    : 'bg-negative/10 text-negative border-negative/30';
  return (
    <span className="relative group/fit inline-flex">
      <span className={`text-micro font-semibold border rounded px-1.5 py-0.5 cursor-default ${cls}`}>
        Audience Fit: {Math.round(score)}%
      </span>
      <span className="absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 z-50 invisible group-hover/fit:visible opacity-0 group-hover/fit:opacity-100 transition-opacity duration-150 pointer-events-none whitespace-nowrap bg-surface-raised border border-border rounded-[var(--radius-sm)] px-2.5 py-1.5 text-micro text-text shadow-xl">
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
            <span className="text-micro text-text-secondary leading-none">{pct > 0 ? `${Math.round(pct)}%` : ''}</span>
            <div className="relative flex items-end w-full" style={{ height: 40 }}>
              <div
                // Plain distribution data, not a semantic metric — neutral-data, not accent/warning.
                className="w-full rounded-sm bg-neutral-data"
                style={{ height: h || 2 }}
                title={`${bucket}: ${pct}%`}
              />
            </div>
            <span className="text-micro text-text-tertiary leading-none">{bucket}</span>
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
        className="text-body text-accent hover:text-accent-hover transition-colors flex items-center gap-1 font-medium"
      >
        How matches are ranked
        <span className="text-micro">{open ? '↑' : '→'}</span>
      </button>
      {open && (
        <div className="mt-2.5 border-l-2 border-accent bg-surface border border-border rounded-r-xl p-4 space-y-3">
          <div>
            <p className="text-body font-semibold text-text mb-0.5">Weighted Score</p>
            <p className="text-body text-text-secondary leading-relaxed">Historical Funded ROAS (60%) + Audience Age Affinity (40%) <span className="text-negative text-micro">(Pending)</span></p>
          </div>
          <div>
            <p className="text-body font-semibold text-text mb-0.5">Volume Confidence</p>
            <p className="text-body text-text-secondary leading-relaxed">Proven 11+ sends · Reliable 6–10 · Promising 3–5 · Emerging 1–2. Publishers with more sends carry more weight.</p>
          </div>
          <div>
            <p className="text-body font-semibold text-text mb-0.5">Recency Weighting</p>
            <p className="text-body text-text-secondary leading-relaxed">2024+ sends carry full weight. Earlier years are progressively discounted — 2023 at 85%, 2022 at 70%, 2021 and earlier at 55% — to account for market changes and cost inflation.</p>
          </div>
          <div>
            <p className="text-body font-semibold text-text mb-0.5">Campaign Stage Filtering</p>
            <p className="text-body text-text-secondary leading-relaxed">Sends are matched to your selected campaign stage — Evergreen (standard periods), Key Period (incentive/perk windows), or Closing (final campaign phase). This ensures recommendations reflect the specific urgency context.</p>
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
    <Card padding="none" className="flex flex-col overflow-hidden" style={{ height: 'calc(100vh - 260px)', minHeight: 520 }}>
      {/* Header */}
      <div className="px-4 py-3 border-b border-border shrink-0">
        <h3 className="text-body font-semibold text-text">Ask about these matches</h3>
        <p className="text-micro text-text-tertiary mt-0.5 leading-snug">Ask why a publisher was recommended, compare two, or dig into historical performance</p>
      </div>

      {/* Messages */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-3 space-y-3">
        {messages.length === 0 ? (
          <div className="space-y-2 pt-1">
            {suggestedQuestions.map((q, i) => (
              <button
                key={i}
                onClick={() => submitQuestion(q)}
                className="w-full text-left text-body text-text-secondary hover:text-text bg-surface-raised hover:bg-border border border-border hover:border-border-strong rounded-[var(--radius-sm)] px-3 py-2.5 transition-colors leading-snug"
              >
                {q}
              </button>
            ))}
          </div>
        ) : (
          messages.map(m => (
            <div key={m.id} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
              {m.role === 'user' ? (
                <div className="max-w-[85%] bg-accent text-white text-body rounded-2xl rounded-tr-sm px-3 py-2 leading-relaxed">
                  {m.text}
                </div>
              ) : (
                <div className="max-w-[98%] bg-surface-raised border border-border rounded-2xl rounded-tl-sm px-3 py-2.5 group relative">
                  {m.text ? (
                    <>
                      <p className="text-body text-text leading-relaxed pr-8">{m.text}</p>
                      {m.id !== lastAgentId || !streaming ? (
                        <button
                          onClick={() => { navigator.clipboard.writeText(m.text); setCopiedId(m.id); setTimeout(() => setCopiedId(null), 1500); }}
                          className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 text-micro text-text-tertiary hover:text-text-secondary transition-all"
                        >
                          {copiedId === m.id ? 'copied' : 'copy'}
                        </button>
                      ) : (
                        <span className="absolute top-2.5 right-2.5 inline-block w-1 h-3 bg-accent animate-pulse rounded-sm" />
                      )}
                    </>
                  ) : (
                    <div className="flex items-center gap-1 py-0.5">
                      <span className="w-1.5 h-1.5 bg-text-tertiary rounded-full animate-bounce [animation-delay:0ms]" />
                      <span className="w-1.5 h-1.5 bg-text-tertiary rounded-full animate-bounce [animation-delay:150ms]" />
                      <span className="w-1.5 h-1.5 bg-text-tertiary rounded-full animate-bounce [animation-delay:300ms]" />
                    </div>
                  )}
                </div>
              )}
            </div>
          ))
        )}
      </div>

      {/* Input */}
      <div className="px-3 py-3 border-t border-border shrink-0">
        <div className="flex gap-2">
          <input
            type="text"
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask a question…"
            disabled={streaming}
            className="flex-1 bg-surface-raised border border-border rounded-[var(--radius-sm)] px-3 py-2 text-body text-text placeholder-text-tertiary focus:outline-none focus:border-accent disabled:opacity-50"
          />
          <Button variant="primary" onClick={() => submitQuestion(input)} disabled={!input.trim() || streaming} className="shrink-0">
            →
          </Button>
        </div>
      </div>
    </Card>
  );
}

// ── Match decision card ───────────────────────────────────────────────────────
// A match result reimagined as "a recommendation with evidence," not a functional row: the
// name + weighted fit score are the hero (mirroring how ROAS is the hero on Content
// Repository's StatRail), and the supporting signals — confidence, historical ROAS, sample
// size — sit in a contained evidence rail beside it instead of scattered badges. The #1 result
// (both views already sort by weightedScore descending, so this is always index 0) gets the
// same "bounded, important unit" treatment VariantGroup uses for its own winner: an accent
// rail + stronger border, not a semantic (ROAS) color, since being the top pick is a ranking
// fact, not a performance judgment.
//
// Audience/day-of-week fit is deliberately NOT in the rail yet: affinityScore is still wired
// to a hardcoded `[]` rankings array (see the "TODO: restore age affinity scoring" comments in
// IssuerMatchView/PublisherMatchView), so it always resolves to the neutral 50 fallback —
// showing it here would render the exact same number on every single card, which is worse
// than showing nothing. Restoring the real Age Match integration is a separate, logic-level
// task; this pass is presentation-only.
function MatchResultCard({
  rank, isTop, name, weightedScore, confidence, predictedRoas, sends, secondaryNote, reasoning, contentBrief, onClick, onAskWhy,
  typicalCost, costBasis, costSampleSize, overBudget, budget,
}: {
  rank: number;
  isTop: boolean;
  name: string;
  weightedScore: number;
  confidence: ConfidenceTier;
  predictedRoas: number;
  sends: number;
  secondaryNote?: string;
  reasoning?: string;
  contentBrief?: { label: string; angle: string; avgRoas: number; count: number } | null;
  onClick?: () => void;
  onAskWhy: () => void;
  // Budget-aware Plan a Campaign — all undefined together when no budget is set, so the
  // no-budget path renders identically to before this feature existed. typicalCost is a
  // historical MEDIAN (booked_total_spend, variant grain) — an ESTIMATE, never a quote.
  typicalCost?: number | null;
  costBasis?: 'this-issuer' | 'similar-issuers' | 'no-data';
  costSampleSize?: number;
  overBudget?: boolean;
  budget?: number;
}) {
  const hasCostContext = typicalCost !== undefined;
  // No cost history at all (for this issuer or any other) — can't be confirmed over OR under
  // budget, so it's never demoted (see IssuerMatchView's re-ranking). That silence read as a
  // confident "affordable" pick, which it isn't — flag it as unconfirmed instead.
  const costUnknown = hasCostContext && costBasis === 'no-data';
  return (
    <div
      onClick={onClick}
      className={`mp-lift rounded-[var(--radius)] p-4 flex gap-4 items-start transition-colors border ${onClick ? 'cursor-pointer' : ''} ${
        overBudget
          ? 'bg-surface border-warning/30'
          : isTop
          ? 'bg-surface-raised border-border-strong border-l-4 border-l-accent'
          : 'bg-surface border-border hover:border-border-strong hover:bg-surface-raised'
      }`}
    >
      <div className="text-2xl font-bold text-text-tertiary w-8 shrink-0 text-right leading-none pt-0.5">{rank}</div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <p className={`text-section-heading font-semibold ${overBudget ? 'text-text-secondary' : 'text-text'}`}>{name}</p>
          {isTop && (
            <span className="text-micro font-semibold text-accent uppercase tracking-wide bg-accent-subtle border border-accent/30 rounded-full px-2 py-0.5">
              Top Pick
            </span>
          )}
          {overBudget && (
            <span className="text-micro font-semibold text-warning uppercase tracking-wide bg-warning/10 border border-warning/30 rounded-full px-2 py-0.5">
              Over Budget
            </span>
          )}
          {costUnknown && (
            <span
              className="text-micro font-semibold text-text-tertiary uppercase tracking-wide bg-surface-raised border border-border rounded-full px-2 py-0.5"
              title="No booking history to estimate cost from — this isn't confirmed affordable, just unverified."
            >
              Cost Unknown
            </span>
          )}
        </div>
        {secondaryNote && <p className="text-micro text-text-tertiary mt-1">{secondaryNote}</p>}
        {reasoning && <p className="text-micro text-text-secondary mt-2 leading-relaxed">{reasoning}</p>}
        {/* Budget-fit note — transparent, not silent: WHY this publisher was de-prioritized,
            phrased as an estimate ("typically ~$X"), never a quoted/fixed price. Only renders
            when a budget is actually set and this publisher has real cost history to cite. */}
        {overBudget && typicalCost != null && budget != null && (
          <p className="text-micro text-warning mt-1.5 leading-relaxed">
            {name}: typically {fmtCompactCurrency(typicalCost)}
            {costBasis === 'similar-issuers' ? ' for issuers like this one' : ' for this issuer'}
            {costSampleSize ? ` (${costSampleSize} send${costSampleSize === 1 ? '' : 's'})` : ''}
            , over your {fmtCompactCurrency(budget)} budget.
          </p>
        )}
        {contentBrief && (
          <div className="mt-2.5 pt-2.5 border-t border-border">
            <p className="text-micro text-text-tertiary">
              <span className="text-text-secondary">{contentBrief.label}:</span>{' '}
              <span className="text-text">{contentBrief.angle}</span>{' '}
              <span className="text-accent font-semibold">— {Math.round(contentBrief.avgRoas)}% avg ROAS</span>{' '}
              <span className="text-text-tertiary">across {contentBrief.count} sends</span>
            </p>
          </div>
        )}
        <div className="flex justify-end mt-2">
          <button
            onClick={e => { e.stopPropagation(); onAskWhy(); }}
            className="text-micro text-accent hover:text-accent-hover transition-colors"
          >
            Ask why →
          </button>
        </div>
      </div>

      {/* Evidence rail — the "here's why" companion to the hero pick, same nested-card
          convention (`raised`) StatRail uses for sitting beside a row's content column. */}
      <Card padding="sm" raised className="shrink-0 w-[200px] flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-2 pb-2 border-b border-border">
          <span className="text-label text-text-secondary uppercase">Projected Fit</span>
          <span className={`text-page-title tabular-nums ${dsRoasColor(weightedScore)}`}>{fmtRoas(weightedScore)}</span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-label text-text-secondary uppercase">Confidence</span>
          <span className={`text-micro font-semibold border rounded px-1.5 py-0.5 ${CONFIDENCE_STYLES[confidence]}`}>{confidence}</span>
        </div>
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-label text-text-secondary uppercase">Hist. ROAS</span>
          <span className="text-body text-text tabular-nums font-mono">{fmtRoas(predictedRoas)}</span>
        </div>
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-label text-text-secondary uppercase">Sends</span>
          <span className="text-body text-text tabular-nums font-mono">{sends}</span>
        </div>
        {/* Est. Cost — only rendered when a budget was actually set (typicalCost !== undefined
            in that path); the no-budget rail is otherwise unchanged. "Est." + "typically ~$X"
            phrasing throughout, never a bare number, since this is a historical median, not a
            quote (booked_total_spend is issuer-specific, verified $19K-$72K range for the same
            placement across different issuers). */}
        {hasCostContext && (
          <div className="flex items-baseline justify-between gap-2 pt-2 border-t border-border">
            <span className="text-label text-text-secondary uppercase" title="Historical median booked_total_spend — an estimate, not a quoted price">Est. Cost</span>
            {typicalCost != null ? (
              <span className={`text-body tabular-nums font-mono ${overBudget ? 'text-warning font-semibold' : 'text-text'}`}>
                ~{fmtCompactCurrency(typicalCost)}
              </span>
            ) : (
              <span
                className="text-micro font-semibold text-text-tertiary italic"
                title="No booking history to estimate cost from — unconfirmed, not confirmed affordable"
              >
                Cost unknown
              </span>
            )}
          </div>
        )}
        {hasCostContext && typicalCost != null && costBasis === 'similar-issuers' && (
          <p className="text-micro text-text-tertiary -mt-1.5">for issuers like this one</p>
        )}
      </Card>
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
  // Budget-aware Plan a Campaign — optional. Left blank, Find Best Publishers behaves exactly
  // as it did before this feature existed (no cost fetch, no re-ranking). A raw string (not a
  // number) so an empty input reads as "no budget" rather than 0.
  const [budgetInput, setBudgetInput] = useState('');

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

      // Budget-aware — optional, additive. The AI isn't asked for (or trusted with) actual cost
      // numbers; it's only nudged to keep a spread of price points in its candidate list so a
      // tight budget still has real options after the deterministic cost re-ranking below runs.
      // The real cost numbers come from booked_total_spend (fetched after scoring, once we know
      // which publishers to look up).
      const budgetNum = parseFloat(budgetInput);
      const hasBudget = budgetInput.trim() !== '' && isFinite(budgetNum) && budgetNum > 0;
      const budgetSection = hasBudget
        ? `\n\nBUDGET CONTEXT FOR ${issuerName}:\nTotal campaign budget: ~$${Math.round(budgetNum).toLocaleString()}. This is a smaller/constrained budget — make sure your top 10 includes a real mix of publisher price points (not only the biggest/most expensive publishers), so there are viable options even after cost filtering. Do not include a cost figure yourself; cost is looked up separately from verified booking history.`
        : '';

      const acc = await streamAnalyze(
        `You are a newsletter partnerships expert. You have historical performance data below. Return ONLY a valid JSON array. No markdown, no backticks, no explanation, no preamble. Start your response with [ and end with ].\n\n${context}${campaignStageSection}${budgetSection}`,
        `Based on newsletter partnership data from 2024 onwards, recommend the top 10 publishers for ${issuerName}. Rank by predicted ROAS. Return ONLY a valid JSON array with these exact fields: publisher (string), predictedRoas (number, e.g. 350 means 350%), relevantSends (number), bestPlacement (string), reasoning (string). Example: [{"publisher":"Morning Signal","predictedRoas":185,"relevantSends":12,"bestPlacement":"Daily Primary","reasoning":"Strong performer for tech clients"}]`,
        abortRef.current.signal,
        () => {},
        issuerName,
      );
      console.log('[DIS] firing analyze — issuer:', issuerName);
      console.log('[DIS] agent response length:', acc.length, 'first 200 chars:', acc.slice(0, 200));
      // Sentinel-prefixed means the Anthropic call itself failed — show the real
      // error instead of treating the empty/missing body as a malformed response.
      if (acc.startsWith(ANALYZE_ERROR_PREFIX)) {
        setError(acc.slice(ANALYZE_ERROR_PREFIX.length));
        return;
      }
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
        let scored = scoreIssuerResults(enriched.slice(0, 10), issuerName, /* ageMatchData?.rankings ?? */ []);

        // Budget-aware re-ranking — only runs when a budget is actually set, so the no-budget
        // path (below) never fires this fetch and behaves exactly as it did before this feature.
        if (hasBudget) {
          try {
            const pubList = scored.map(r => r.publisher).join(',');
            const costRes = await fetch(`/api/dis/publisher-cost?issuer=${encodeURIComponent(issuerName)}&publishers=${encodeURIComponent(pubList)}`, { signal: abortRef.current.signal });
            const costData: { results: { publisher: string; typicalCost: number | null; basis: 'this-issuer' | 'similar-issuers' | 'no-data'; sampleSize: number }[] } = await costRes.json();
            const costByPublisher = new Map(costData.results.map(c => [c.publisher, c]));
            scored = scored.map(r => {
              const cost = costByPublisher.get(r.publisher);
              if (!cost) return r;
              // 'no-data' (no booking history at all, for this issuer or any other) can't be
              // confirmed unaffordable — give it the benefit of the doubt rather than penalize
              // absence of evidence. Only a real, populated typicalCost above budget demotes.
              const overBudget = cost.typicalCost !== null && cost.typicalCost > budgetNum;
              return { ...r, typicalCost: cost.typicalCost, costBasis: cost.basis, costSampleSize: cost.sampleSize, overBudget };
            });
            // Stable bucket sort: affordable/unconfirmed first (by weightedScore desc), THEN
            // over-budget (also by weightedScore desc) — de-prioritized, never dropped, so an
            // over-budget publisher stays visible with its flag rather than silently vanishing.
            scored = [...scored].sort((a, b) => {
              const aOver = a.overBudget ? 1 : 0;
              const bOver = b.overBudget ? 1 : 0;
              if (aOver !== bOver) return aOver - bOver;
              return b.weightedScore - a.weightedScore;
            });
          } catch (costErr) {
            console.error('[DIS] budget cost lookup failed — showing unranked-by-cost results:', costErr);
          }
        }

        setResults(scored);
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
    const pub1 = results[0]?.publisher ?? 'Morning Signal';
    const pub2 = results[1]?.publisher ?? 'Daily Brief Media';
    return [
      `Why was ${pub1} recommended for ${issuerName || 'this issuer'}?`,
      `How has ${pub2} performed historically for similar issuers?`,
      `Compare ${pub1} vs ${pub2} for ${issuerName || 'this issuer'}`,
    ];
  }, [results, issuerName]);

  // For display only (MatchResultCard's budget-fit note) — the actual filtering/re-ranking
  // already happened in handleFind and is baked into each result's overBudget/typicalCost.
  const displayBudgetNum = parseFloat(budgetInput);
  const hasDisplayBudget = budgetInput.trim() !== '' && isFinite(displayBudgetNum) && displayBudgetNum > 0;

  return (
    <div className="flex flex-col lg:flex-row gap-4 items-start *:max-lg:w-full">
      {/* Left: form + results (60%) */}
      <div className="lg:flex-[3] min-w-0 space-y-4">
        <div>
          <h3 className="text-section-heading text-text">Find Best Publishers for an Issuer</h3>
          <p className="text-micro text-text-tertiary mt-0.5">
            Select an issuer to get AI-ranked publisher recommendations based on 2024+ send history. Scores are weighted by send volume confidence.
          </p>
        </div>
        <ControlStrip>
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
                className="bg-surface-raised border border-border rounded-[var(--radius-sm)] px-3 py-2 text-body text-text focus:outline-none focus:border-accent cursor-pointer"
              >
                {opts.map(([val, label]) => {
                  // Evergreen always available; Key Period / Closing only when sends exist
                  const hasData = val === 'Evergreen' || !issuerName || stagesWithData.has(val);
                  return (
                    <option key={val} value={val} disabled={!hasData}>
                      {hasData ? label : `${label} (no data)`}
                    </option>
                  );
                })}
              </select>
            );
          })()}
          {/* Budget-aware Plan a Campaign — optional. Blank = no budget filtering, Find Best
              Publishers behaves exactly as before this existed. */}
          <div className="relative">
            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-body text-text-tertiary pointer-events-none">$</span>
            <input
              type="number"
              min="0"
              step="1000"
              inputMode="numeric"
              value={budgetInput}
              onChange={e => setBudgetInput(e.target.value)}
              placeholder="Budget (optional)"
              title="Total campaign budget — when set, publishers whose typical cost for this issuer exceeds it are flagged and de-prioritized, not dropped."
              className="mp-no-spinner w-40 bg-surface-raised border border-border rounded-[var(--radius-sm)] pl-6 pr-2.5 py-2 text-body text-text placeholder-text-tertiary focus:outline-none focus:border-accent"
            />
          </div>
          <Button variant="primary" onClick={handleFind} disabled={!issuerName.trim() || loading}>
            {loading ? (
              <span className="flex items-center gap-2">
                <svg className="animate-spin w-3.5 h-3.5" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                </svg>
                Analyzing…
              </span>
            ) : 'Find Best Publishers'}
          </Button>
        </ControlStrip>
        {error && <p className="text-body text-negative">{error}</p>}
        {hasSearched && !loading && !error && parseFailure && (
          <div className="rounded-[var(--radius)] border border-negative/30 bg-surface-raised px-5 py-6 text-center">
            <p className="text-body text-text-secondary">The AI response couldn&apos;t be parsed.</p>
            <p className="text-micro text-text-tertiary mt-2 max-w-sm mx-auto">The model returned a malformed response. Please try again — this usually resolves on retry.</p>
          </div>
        )}
        {hasSearched && !loading && !error && !parseFailure && results.length === 0 && (
          <div className="rounded-[var(--radius)] border border-accent/30 bg-surface-raised px-5 py-6 text-center">
            <p className="text-body text-text-secondary">No matches found for <span className="text-text font-medium">{issuerName || 'this issuer'}</span>.</p>
            <p className="text-micro text-text-tertiary mt-2 max-w-sm mx-auto">Try a different issuer or there may not be enough send history to generate recommendations.</p>
          </div>
        )}

        <MethodologyPanel />

        {results.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between px-1 flex-wrap gap-1">
              <h4 className="text-micro text-text-tertiary font-medium">
                Top publishers for <span className="text-text-secondary">{issuerName}</span>
              </h4>
              {stageMatchedCount !== null && (
                <span className="text-micro text-text-tertiary">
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
                // Wrapper owns the entrance animation (fade+slide) — MatchResultCard's own root
                // owns the hover-lift transform; same two-element split KPITile uses, since a
                // CSS animation's fill-forward end state would otherwise permanently override a
                // :hover transition targeting the same `transform` property.
                <div key={i} className="mp-entrance" style={{ animationDelay: `${Math.min(i, 8) * 30}ms` }}>
                <MatchResultCard
                  rank={i + 1}
                  isTop={i === 0}
                  name={r.publisher}
                  weightedScore={r.weightedScore}
                  confidence={r.confidence}
                  predictedRoas={r.predictedRoas}
                  sends={r.relevantSends}
                  secondaryNote={r.bestPlacement ? `Best: ${r.bestPlacement}` : undefined}
                  reasoning={r.reasoning}
                  contentBrief={contentBrief}
                  onClick={() => onViewPublisher(r.publisher, { issuerName, campaignStage, results })}
                  onAskWhy={() => setChatPendingQ(`Why was ${r.publisher} recommended for ${issuerName}?`)}
                  typicalCost={r.typicalCost}
                  costBasis={r.costBasis}
                  costSampleSize={r.costSampleSize}
                  overBudget={r.overBudget}
                  budget={hasDisplayBudget ? displayBudgetNum : undefined}
                />
                </div>
              );
            })}
            <p className="text-micro text-text-tertiary px-1 pt-1">Recommendations based on 2024+ sends only. Use Newsletter Library for full historical data.</p>
          </div>
        )}
      </div>

      {/* Right: chat panel (40%) */}
      <div className="lg:flex-[2] lg:sticky lg:top-4">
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
      // Sentinel-prefixed means the Anthropic call itself failed — show the real
      // error instead of treating the empty/missing body as a malformed response.
      if (acc.startsWith(ANALYZE_ERROR_PREFIX)) {
        setError(acc.slice(ANALYZE_ERROR_PREFIX.length));
        return;
      }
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
    <div className="flex flex-col lg:flex-row gap-4 items-start *:max-lg:w-full">
      {/* Left: form + results (60%) */}
      <div className="lg:flex-[3] min-w-0 space-y-4">
        <div>
          <h3 className="text-section-heading text-text">Find Best Issuers for a Publisher</h3>
          <p className="text-micro text-text-tertiary mt-0.5">
            Select a publisher and optional send date to get AI-ranked issuer recommendations. When a date is provided, predictions are based on historical performance for that day of week.
          </p>
        </div>
        <ControlStrip>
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
              className="bg-surface-raised border border-border rounded-[var(--radius-sm)] px-3 py-2 text-body text-text focus:outline-none focus:border-accent [color-scheme:dark]"
            />
            {dateLabel && (
              <span className="text-micro text-accent font-medium px-1">
                Available: {dateLabel.day}, {dateLabel.formatted}
              </span>
            )}
          </div>
          <Button variant="primary" onClick={handleFind} disabled={!matchPublisher.trim() || loading} className="self-start">
            {loading ? (
              <span className="flex items-center gap-2">
                <svg className="animate-spin w-3.5 h-3.5" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                </svg>
                Analyzing…
              </span>
            ) : 'Find Best Issuers'}
          </Button>
        </ControlStrip>
        {error && <p className="text-body text-negative">{error}</p>}
        {hasSearched && !loading && !error && parseFailure && (
          <div className="rounded-[var(--radius)] border border-negative/30 bg-surface-raised px-5 py-6 text-center">
            <p className="text-body text-text-secondary">The AI response couldn&apos;t be parsed.</p>
            <p className="text-micro text-text-tertiary mt-2 max-w-sm mx-auto">The model returned a malformed response. Please try again — this usually resolves on retry.</p>
          </div>
        )}
        {hasSearched && !loading && !error && !parseFailure && results.length === 0 && (
          <div className="rounded-[var(--radius)] border border-accent/30 bg-surface-raised px-5 py-6 text-center">
            <p className="text-body text-text-secondary">No issuer matches found for <span className="text-text font-medium">{matchPublisher || 'this publisher'}</span>{dateLabel && <> on <span className="text-text font-medium">{dateLabel.formatted}</span></>}</p>
            <p className="text-micro text-text-tertiary mt-2 max-w-sm mx-auto">Try a different date or check if this publisher has recent send history.</p>
          </div>
        )}

        <MethodologyPanel />

        {/* Day of week performance panel — shown when publisher selected */}
        {dowTable && matchPublisher && (
          <Card padding="md">
            <div className="flex items-center justify-between mb-3">
              <h4 className="text-body font-semibold text-text">Day of Week Performance — {matchPublisher}</h4>
              <p className="text-micro text-text-tertiary">Day of week is the best available proxy for future send performance</p>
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
                          isSelected ? 'bg-accent ring-1 ring-accent-hover' :
                          isTop ? 'bg-accent/60' : 'bg-neutral-data'
                        }`}
                        style={{ height: h || 2 }}
                        title={`${d.day}: ${fmtRoas(d.roas)} avg ROAS (${d.sends} sends)`}
                      />
                    </div>
                    <span className={`text-micro leading-none font-medium ${isSelected ? 'text-accent' : 'text-text-tertiary'}`}>{d.day.slice(0, 2)}</span>
                    {d.roas > 0 && <span className={`text-micro leading-none ${isSelected ? 'text-accent' : 'text-text-tertiary'}`}>{Math.round(d.roas)}%</span>}
                    {d.sends > 0 && <span className="text-micro text-text-tertiary leading-none">{d.sends}x</span>}
                  </div>
                );
              })}
            </div>
            {dateLabel && (
              <p className="text-micro text-text-tertiary mt-2">
                {dateLabel.day} highlighted — selected date falls on a {dateLabel.day}
              </p>
            )}
          </Card>
        )}

        {/* Publisher audience profile */}
        {matchPublisher && ageMatchData && (() => {
          const profile = ageMatchData.publisherProfiles.find(
            p => p.publisher.toLowerCase() === matchPublisher.toLowerCase(),
          );
          if (!profile) return null;
          return (
            <Card padding="md">
              <h4 className="text-body font-semibold text-text mb-1">Publisher Audience — {matchPublisher}</h4>
              <p className="text-micro text-text-tertiary mb-3">Age distribution of this publisher&apos;s audience</p>
              <AgeBars distribution={profile.ageDistribution} />
            </Card>
          );
        })()}

        {results.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between px-1">
              <h4 className="text-micro text-text-tertiary font-medium">
                Best issuer fits for <span className="text-text-secondary">{matchPublisher}</span>
              </h4>
              {dowMeta && (
                <span className="text-micro text-text-tertiary">
                  {dowMeta.usedDow
                    ? `Predicted ROAS based on historical ${dowMeta.selectedDay} performance (${dowMeta.dowSends} sends)`
                    : `Limited ${dowMeta.selectedDay} data (${dowMeta.dowSends} sends) — showing overall average`}
                </span>
              )}
            </div>
            {results.map((r, i) => (
              <div key={i} className="mp-entrance" style={{ animationDelay: `${Math.min(i, 8) * 30}ms` }}>
              <MatchResultCard
                rank={i + 1}
                isTop={i === 0}
                name={r.client}
                weightedScore={r.weightedScore}
                confidence={r.confidence}
                predictedRoas={r.predictedRoas}
                sends={r.historicalSends}
                secondaryNote={r.campaignStageNote}
                reasoning={r.reasoning}
                onAskWhy={() => setChatPendingQ(`Why was ${r.client} recommended for ${matchPublisher}?`)}
              />
              </div>
            ))}
            <p className="text-micro text-text-tertiary px-1 pt-1">Recommendations based on 2024+ sends only. Use Newsletter Library for full historical data.</p>
          </div>
        )}
      </div>

      {/* Right: chat panel (40%) */}
      <div className="lg:flex-[2] lg:sticky lg:top-4">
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
  // Was `useState(initialState ? 'issuer' : 'issuer')` — both ternary branches were the same
  // value, a dead condition that always evaluated to 'issuer' regardless of props. That meant
  // a ?dis_publisher= deep link (meant to land on Fill a Placement) silently stayed on Plan a
  // Campaign — the value round-tripped and pre-filled correctly once you manually switched
  // modes, but the mode itself never followed. Restored via dis_mode below now that URL state
  // owns it directly; the plain default here only matters pre-restore.
  const [mode, setMode] = useState<'issuer' | 'publisher'>('issuer');
  const { initialValue: disModeInitial, setValue: setDisModeParam } = useDeepLink('dis_mode', raw => {
    if (raw === 'issuer' || raw === 'publisher') setMode(raw);
  });
  // No explicit dis_mode — infer it from which selection is actually present, so an old-style
  // ?dis_publisher= link (pre-dating dis_mode) still lands on Fill a Placement instead of
  // silently staying on Plan a Campaign, the exact bug being fixed here.
  useEffect(() => {
    if (!disModeInitial && initialDisPublisher) setMode('publisher');
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setDisModeParam(mode !== 'issuer' ? mode : null);
  }, [mode]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="space-y-4">
      <PageHeader title="Dynamic Inventory System" subtitle="Match issuers to publishers, or publishers to issuers, using historical send performance" />

      {/* Prominent segmented control — a big decision point (which direction to plan from),
          not a small nav toggle, so this stays its own bespoke card-button pair rather than
          the compact ds/Tab component; only the colors are tokenized. */}
      <div className="grid grid-cols-2 gap-2">
        <button
          onClick={() => setMode('issuer')}
          className={`mp-lift mp-press flex items-center gap-3 px-5 py-4 rounded-[var(--radius)] border-2 transition-all text-left ${
            mode === 'issuer'
              ? 'bg-accent border-accent text-white'
              : 'bg-surface border-border text-accent hover:border-accent'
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
            <p className={`text-body font-bold leading-tight ${mode === 'issuer' ? 'text-white' : 'text-text'}`}>Plan a Campaign</p>
            <p className={`text-micro mt-0.5 leading-snug ${mode === 'issuer' ? 'text-white/80' : 'text-text-tertiary'}`}>Start with an issuer → get publisher recommendations</p>
          </div>
        </button>
        <button
          onClick={() => setMode('publisher')}
          className={`mp-lift mp-press flex items-center gap-3 px-5 py-4 rounded-[var(--radius)] border-2 transition-all text-left ${
            mode === 'publisher'
              ? 'bg-accent border-accent text-white'
              : 'bg-surface border-border text-accent hover:border-accent'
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
            <p className={`text-body font-bold leading-tight ${mode === 'publisher' ? 'text-white' : 'text-text'}`}>Fill a Placement</p>
            <p className={`text-micro mt-0.5 leading-snug ${mode === 'publisher' ? 'text-white/80' : 'text-text-tertiary'}`}>Start with a publisher date → get issuer recommendations</p>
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
}: {
  view: DISView;
  onViewChange: (v: DISView) => void;
  initialPublisher?: string | null;
  onInitialPublisherConsumed?: () => void;
  libraryResetKey?: number;
}) {
  const [data, setData] = useState<{ rows: DisRow[]; publishers: string[]; clients: string[] } | null>(null);
  const [ageMatchData, setAgeMatchData] = useState<AgeMatchData | null>(null);
  const [caStats, setCaStats] = useState<{ placements: number; publishers: number; issuers: number; yearRange: string } | null>(null);
  const [contentRows, setContentRows] = useState<ContentAnalysisRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Library view state
  const [publisherSearch, setPublisherSearch] = useState('');
  const [selectedPublisher, setSelectedPublisher] = useState<string | null>(null);
  const [savedIssuerState, setSavedIssuerState] = useState<SavedIssuerState | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>('avgRoas');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [dateFilter, setDateFilter] = useState<'all' | '2024' | '2025' | '2026' | 'custom'>('2026');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  // Consistency lens — second angle on the same filtered dataset (see the shared
  // ControlStrip/dateFilter above), own sort state since its columns are unrelated to
  // Performance's.
  const [libraryLens, setLibraryLens] = useState<'performance' | 'consistency'>('performance');
  const [consistencySortKey, setConsistencySortKey] = useState<ConsistencySortKey>('share200');
  const [consistencySortDir, setConsistencySortDir] = useState<'asc' | 'desc'>('desc');
  // Send Category filter — Include/Exclude, same convention as Placement Performance's
  // pp_category. Feeds the SAME aggregation both lenses read (categoryFilteredRows below),
  // so filtering to e.g. "Committed only" re-scopes the publisher table, tiles, AND
  // Consistency's counts/shares consistently, not just one of them.
  const [selectedSendCategories, setSelectedSendCategories] = useState<string[]>([]);
  const [sendCategoryFilterMode, setSendCategoryFilterMode] = useState<'include' | 'exclude'>('include');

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

  // ── Matchmaker (dis_*) URL deep-linking, via the shared UrlState layer ──────────────────────
  // dis_issuer/dis_stage restore together (a stage without an issuer means nothing), so this
  // reads both raw initialValues directly rather than two independent one-shot onRestore
  // callbacks — applying either alone would build a half-formed SavedIssuerState.
  const { initialValue: disIssuerInitial, setValue: setDisIssuerParam } = useDeepLink('dis_issuer', () => {});
  const { initialValue: disStageInitial, setValue: setDisStageParam } = useDeepLink('dis_stage', () => {});
  const { initialValue: disPublisherInitial, setValue: setDisPublisherParam } = useDeepLink('dis_publisher', () => {});
  useEffect(() => {
    if (disIssuerInitial) {
      setSavedIssuerState({ issuerName: disIssuerInitial, campaignStage: urlToStage(disStageInitial ?? ''), results: [] });
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Newsletter Library URL deep-linking, via the shared UrlState layer ──────────────────────
  // nl_lens is a first-class param: nl_sort's column set is interpreted against whichever lens
  // the URL itself names (nlLensInitial, the raw string) rather than the `libraryLens` React
  // state — that state hasn't re-rendered yet from nl_lens's OWN restore below when nl_sort's
  // restore runs, since both are separate mount effects firing within the same initial commit.
  const { initialValue: nlLensInitial, setValue: setNlLensParam } = useDeepLink('nl_lens', raw => {
    if (raw === 'performance' || raw === 'consistency') setLibraryLens(raw);
  });
  const { setValue: setNlPublisherParam } = useDeepLink('nl_publisher', raw => { setPublisherSearch(raw); setSelectedPublisher(raw); });
  const { setValue: setNlYearParam } = useDeepLink('nl_year', raw => setDateFilter(raw as 'all' | '2024' | '2025' | '2026' | 'custom'));
  const { setValue: setNlStartParam } = useDeepLink('nl_start', raw => setCustomStart(raw));
  const { setValue: setNlEndParam } = useDeepLink('nl_end', raw => setCustomEnd(raw));
  const { setValue: setNlSortParam } = useDeepLink('nl_sort', raw => {
    const last_ = raw.lastIndexOf('_');
    if (last_ <= 0) return;
    const key = raw.slice(0, last_);
    const dir = raw.slice(last_ + 1);
    if (dir !== 'asc' && dir !== 'desc') return;
    if (nlLensInitial === 'consistency') { setConsistencySortKey(key as ConsistencySortKey); setConsistencySortDir(dir); }
    else { setSortKey(key as SortKey); setSortDir(dir); }
  });
  // nl_category — Send Category Include/Exclude, same leading-`!`-for-exclude +
  // comma-joined encoding as Placement Performance's pp_category.
  const { setValue: setNlCategoryParam } = useDeepLink('nl_category', raw => {
    const exclude = raw.startsWith('!');
    const list = (exclude ? raw.slice(1) : raw).split(',').map(s => s.trim()).filter(Boolean);
    if (list.length > 0) { setSelectedSendCategories(list); setSendCategoryFilterMode(exclude ? 'exclude' : 'include'); }
  });
  // nl_detail — the drilled-into publisher. `data.publishers` loads async (a fetch, not
  // available on mount), so this can't validate in a one-shot restore the way the other nl_*
  // keys do: it reads the raw initialValue directly and a SEPARATE effect (below, keyed on
  // `data`) applies it once the publisher list actually exists, same race-safe pattern as
  // pp_issuer's name match against the async accounts list in app/page.tsx. If the name isn't
  // found once data has loaded, selectedPublisher simply never gets set — falls back to the
  // list with no error, per spec.
  const { initialValue: nlDetailInitial, setValue: setNlDetailParam } = useDeepLink('nl_detail', () => {});
  const nlDetailAppliedRef = useRef(false);
  useEffect(() => {
    if (nlDetailAppliedRef.current || !nlDetailInitial || !data) return;
    nlDetailAppliedRef.current = true;
    if (data.publishers.includes(nlDetailInitial)) setSelectedPublisher(nlDetailInitial);
  }, [data, nlDetailInitial]);

  useEffect(() => {
    setNlPublisherParam(publisherSearch || null);
    setNlLensParam(libraryLens !== 'performance' ? libraryLens : null);
    setNlYearParam(dateFilter !== 'all' ? dateFilter : null);
    setNlStartParam(dateFilter === 'custom' && customStart ? customStart : null);
    setNlEndParam(dateFilter === 'custom' && customEnd ? customEnd : null);
    setNlCategoryParam(selectedSendCategories.length > 0 ? (sendCategoryFilterMode === 'exclude' ? '!' : '') + selectedSendCategories.join(',') : null);
    if (selectedPublisher) {
      setNlDetailParam(selectedPublisher);
    } else if (!nlDetailInitial || nlDetailAppliedRef.current) {
      // Only clear nl_detail once there's nothing left to restore — either the URL never had
      // one, or the async restore above already ran (found or not). Otherwise this fires on
      // mount with selectedPublisher still null (the `data` fetch it depends on hasn't
      // resolved yet) and would blank a valid ?nl_detail= out of the address bar before the
      // restore ever gets a chance to apply it — skip so paramsRef's already-seeded initial
      // value rides through untouched until the restore effect resolves one way or the other.
      setNlDetailParam(null);
    }
    if (libraryLens === 'consistency') {
      const isDefault = consistencySortKey === 'share200' && consistencySortDir === 'desc';
      setNlSortParam(isDefault ? null : `${consistencySortKey}_${consistencySortDir}`);
    } else {
      setNlSortParam((sortKey !== 'avgRoas' || sortDir !== 'desc') ? `${sortKey}_${sortDir}` : null);
    }
  }, [publisherSearch, libraryLens, dateFilter, customStart, customEnd, selectedPublisher, sortKey, sortDir, consistencySortKey, consistencySortDir, selectedSendCategories, sendCategoryFilterMode, nlDetailInitial, data]); // eslint-disable-line react-hooks/exhaustive-deps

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
  const dateFilteredRows = useMemo(() => {
    const rows = data?.rows ?? [];
    if (dateFilter === 'all') return rows;
    if (dateFilter === 'custom') {
      const start = customStart ? parseDisDate(customStart) : null;
      const end   = customEnd   ? parseDisDate(customEnd)   : null;
      if (!start && !end) return rows;
      return rows.filter(r => {
        const d = parseDisDate(r.date);
        if (!d) return true;
        const dTs = d.getTime();
        if (start && dTs < start.getTime()) return false;
        if (end   && dTs > end.getTime())   return false;
        return true;
      });
    }
    const year = parseInt(dateFilter);
    return rows.filter(r => parseInt(r.year) === year);
  }, [data, dateFilter, customStart, customEnd]);

  // Send Category filter options — derived from the date-filtered (but not yet
  // category-filtered) period, same convention as Placement Performance's
  // sendCategoriesInPeriod, so every category that exists in the period stays selectable
  // regardless of what's currently chosen.
  const { sendCategoriesInPeriod, hasUncategorizedInPeriod } = useMemo(() => {
    const set = new Set<string>();
    let hasUncategorized = false;
    for (const r of dateFilteredRows) {
      const c = (r.sendCategory ?? '').trim();
      if (c) set.add(c); else hasUncategorized = true;
    }
    return { sendCategoriesInPeriod: Array.from(set).sort(), hasUncategorizedInPeriod: hasUncategorized };
  }, [dateFilteredRows]);

  // Send Category-filtered rows — the SAME aggregation base for the publisher table, the
  // summary tiles, AND the Consistency lens's counts/shares, so choosing e.g. "Committed
  // only" (or excluding Sponsored Content) re-scopes all three consistently instead of just
  // one. Empty selection never filters, in either mode.
  const categoryFilteredRows = useMemo(() => {
    if (selectedSendCategories.length === 0) return dateFilteredRows;
    return dateFilteredRows.filter(r => {
      const cat = (r.sendCategory ?? '').trim();
      const key = cat || 'uncategorized';
      const isSelected = selectedSendCategories.includes(key);
      return sendCategoryFilterMode === 'include' ? isSelected : !isSelected;
    });
  }, [dateFilteredRows, selectedSendCategories, sendCategoryFilterMode]);

  const summary = useMemo(() => {
    const rows = categoryFilteredRows;
    const totalSpend = rows.reduce((s, r) => s + r.spend, 0);
    const totalFundedDollars = rows.reduce((s, r) => s + r.fundedDollars, 0);
    const totalFunded = rows.reduce((s, r) => s + r.funded, 0);
    const totalTraffic = rows.reduce((s, r) => s + (r.traffic ?? 0), 0);
    const totalStarts = rows.reduce((s, r) => s + (r.starts ?? 0), 0);
    return {
      totalSends: rows.length,
      withConversions: rows.filter(r => r.funded > 0).length,
      avgRoas: totalSpend > 0 ? (totalFundedDollars / totalSpend) * 100 : 0,
      cpa: totalFunded > 0 ? totalSpend / totalFunded : 0,
      // Filter-reactive, recomputed from the filtered set's own totals — never averaged from
      // per-row values — same convention as Placement Performance's computeSendLogTotals.
      cppv: totalTraffic > 0 ? totalSpend / totalTraffic : 0,
      startPct: totalTraffic > 0 ? (totalStarts / totalTraffic) * 100 : 0,
      totalFunded,
      totalFundedDollars,
      totalSpend,
    };
  }, [categoryFilteredRows]);

  // Motion system: KPI tile count-up, same treatment as Placement Performance's reference
  // implementation — animates each tile from its previous value to the new one on load AND on
  // every filter change, feeding the fractional mid-flight number through the same
  // Math.round-based formatters (fmtInt/fmtCurrency/fmtRoas/etc.) the final value already uses.
  const summaryTotalSendsAnim        = useCountUp(summary.totalSends);
  const summaryTotalSpendAnim        = useCountUp(summary.totalSpend);
  const summaryTotalFundedDollarsAnim = useCountUp(summary.totalFundedDollars);
  const summaryAvgRoasAnim           = useCountUp(summary.avgRoas);
  const summaryCppvAnim              = useCountUp(summary.cppv);
  const summaryStartPctAnim          = useCountUp(summary.startPct);
  // Remounts the KPI tile block (replaying its .mp-entrance stagger) whenever a filter genuinely
  // changes `summary`'s inputs — not on every count-up animation frame.
  const libraryKpiEntranceKey = [
    dateFilter, customStart, customEnd, publisherSearch,
    selectedSendCategories.join(','), sendCategoryFilterMode,
  ].join('|');

  const publisherStats = useMemo((): PublisherStat[] => {
    const map = new Map<string, DisRow[]>();
    for (const r of categoryFilteredRows) {
      if (!r.publisher) continue;
      if (!map.has(r.publisher)) map.set(r.publisher, []);
      map.get(r.publisher)!.push(r);
    }
    return Array.from(map.entries()).map(([publisher, rows]) => ({ publisher, ...aggregatePublisher(rows) }));
  }, [categoryFilteredRows]);

  const displayedStats = useMemo(() => {
    let stats = publisherStats;
    if (publisherSearch.trim()) { const q = publisherSearch.toLowerCase(); stats = stats.filter(p => p.publisher.toLowerCase().includes(q)); }
    return sortStats(stats, sortKey, sortDir);
  }, [publisherStats, publisherSearch, sortKey, sortDir]);

  // Consistency lens — same categoryFilteredRows (year filter + client search + Send Category
  // filter already applied) as the Performance table, just a different aggregation over it —
  // so a category filter re-scopes its counts/shares exactly like it does the publisher table.
  const consistencyStats = useMemo(() => computeConsistencyStats(categoryFilteredRows), [categoryFilteredRows]);

  const displayedConsistencyStats = useMemo(() => {
    let stats = consistencyStats;
    if (publisherSearch.trim()) { const q = publisherSearch.toLowerCase(); stats = stats.filter(p => p.publisher.toLowerCase().includes(q)); }
    return sortConsistencyStats(stats, consistencySortKey, consistencySortDir);
  }, [consistencyStats, publisherSearch, consistencySortKey, consistencySortDir]);

  // Publisher drill-in rows — Send Category-filtered, consistent with the table/tiles/
  // Consistency above (drilling into a publisher after filtering to "Committed only" shows
  // Committed-only numbers, same scope the user just chose).
  const detailRows = useMemo(() => {
    if (!selectedPublisher) return [];
    return categoryFilteredRows.filter(r => r.publisher === selectedPublisher);
  }, [categoryFilteredRows, selectedPublisher]);

  // Publisher drill-in's Send Category breakdown source — deliberately NOT Send
  // Category-filtered (unlike detailRows above), so PublisherDetail's "Performance by Send
  // Category" table always shows every category for this publisher, making the blending
  // visible even when no category filter (or a different one) is currently active.
  const detailRowsAllCategories = useMemo(() => {
    if (!selectedPublisher) return [];
    return dateFilteredRows.filter(r => r.publisher === selectedPublisher);
  }, [dateFilteredRows, selectedPublisher]);

  const handleSort = (col: SortKey) => {
    if (col === sortKey) setSortDir(d => d === 'desc' ? 'asc' : 'desc');
    else { setSortKey(col); setSortDir('desc'); }
  };

  const handleConsistencySort = (col: ConsistencySortKey) => {
    if (col === consistencySortKey) setConsistencySortDir(d => d === 'desc' ? 'asc' : 'desc');
    else { setConsistencySortKey(col); setConsistencySortDir('desc'); }
  };

  const handleViewPublisher = (pub: string, issuerState: SavedIssuerState) => {
    setSavedIssuerState(issuerState);
    onViewChange('library');
    setSelectedPublisher(pub);
  };

  // Highest Performing Placement (Urgency / Non-Urgency split) is NOT here — blocked pending
  // data. It needs a per-send urgency classification, and the only field that exists at this
  // grain (DisRow.campaignStage) is empirically 100% "Evergreen" across the live dataset (every
  // row, verified live via /api/dis) — the sheet column it's sourced from carries no real
  // signal today. The only WORKING urgency classifier (computeStage, using Looker critical
  // periods) is fetched per-issuer on demand elsewhere (IssuerMatchView) and was never wired up
  // for a bulk, all-issuers view like this one. Faking a split off a field that's always one
  // value would be strictly worse than not shipping it.
  const publisherColumns: DataTableColumn<PublisherStat>[] = [
    { key: 'publisher', header: 'Publisher', sortable: true, render: p => <span className="font-medium">{p.publisher}</span> },
    { key: 'totalSends', header: 'Sends', numeric: true, align: 'center', sortable: true, render: p => fmtInt(p.totalSends) },
    { key: 'totalSpend', header: 'Total Spend', numeric: true, align: 'center', sortable: true, render: p => fmtCurrency(p.totalSpend) },
    { key: 'totalFundedDollars', header: 'Total Funded $', numeric: true, align: 'center', sortable: true, render: p => fmtCurrency(p.totalFundedDollars) },
    { key: 'avgRoas', header: 'Avg Funded ROAS', numeric: true, align: 'center', sortable: true, render: p => <span className={`font-medium ${dsRoasColor(p.avgRoas)}`}>{fmtRoas(p.avgRoas)}</span> },
    {
      key: 'cppv', header: 'CPPV', numeric: true, align: 'center', sortable: true,
      tooltip: 'Cost per traffic (pageview): total spend ÷ total traffic',
      render: p => fmtCurrency2(p.cppv),
    },
    {
      key: 'startPct', header: 'Start %', numeric: true, align: 'center', sortable: true,
      tooltip: 'Total starts ÷ total traffic',
      render: p => fmtPct2(p.startPct),
    },
  ];

  // Consistency lens columns — same DataTable, same header/row/hover treatment, different
  // question: how RELIABLY does this publisher clear the 150%/200% Funded ROAS bar, not what's
  // their average (a single outlier send can't carry this the way it carries avgRoas).
  const consistencyColumns: DataTableColumn<ConsistencyStat>[] = [
    { key: 'publisher', header: 'Publisher', sortable: true, render: p => <span className="font-medium">{p.publisher}</span> },
    { key: 'totalSends', header: 'Total Sends', numeric: true, align: 'center', sortable: true, render: p => fmtInt(p.totalSends) },
    {
      key: 'over150', header: '>150% ROAS', numeric: true, align: 'center', sortable: true,
      tooltip: 'Count of sends with Funded ROAS ≥ 150%',
      render: p => fmtInt(p.over150),
    },
    {
      key: 'over200', header: '>200% ROAS', numeric: true, align: 'center', sortable: true,
      tooltip: 'Count of sends with Funded ROAS ≥ 200%',
      render: p => fmtInt(p.over200),
    },
    {
      key: 'share150', header: 'Share >150%', numeric: true, align: 'center', sortable: true,
      tooltip: '>150% ROAS sends ÷ total sends',
      // Not roasColor here — that scale's thresholds (≥200 / ≥100) are calibrated for ROAS
      // values, not a 0-100% reliability share. Own thresholds via shareColorClass instead,
      // same tokens (text-positive/warning/negative), text-only — no background fill.
      render: p => <span className={`font-medium ${shareColorClass(p.share150, p.totalSends, SHARE_150_THRESHOLDS)}`}>{fmtSharePct(p.share150)}</span>,
    },
    {
      key: 'share200', header: 'Share >200%', numeric: true, align: 'center', sortable: true,
      tooltip: '>200% ROAS sends ÷ total sends',
      render: p => <span className={`font-medium ${shareColorClass(p.share200, p.totalSends, SHARE_200_THRESHOLDS)}`}>{fmtSharePct(p.share200)}</span>,
    },
  ];

  // ── Loading / error states ────────────────────────────────────────────────
  // Shape-matched shimmer (Newsletter Library's own shape — the default view of the three this
  // gate covers) instead of a spinner. Motion system reference: same Skeleton primitive
  // Placement Performance uses.
  if (loading) {
    return (
      <div className="space-y-4">
        <div>
          <Skeleton className="h-5 w-40 mb-2" />
          <Skeleton className="h-3 w-56" />
        </div>
        <div className="grid grid-cols-3 gap-2">
          {[0, 1, 2].map(i => <Skeleton key={i} className="h-16" />)}
        </div>
        <Card padding="none">
          {[0, 1, 2, 3, 4, 5].map(i => (
            <div key={i} className="flex items-center gap-3 px-4 py-3.5 border-b border-border">
              <Skeleton className="h-3.5 w-32" />
              <Skeleton className="h-3.5 w-16" />
              <Skeleton className="h-3.5 w-20" />
              <Skeleton className="h-3.5 flex-1" />
              <Skeleton className="h-3.5 w-16" />
            </div>
          ))}
        </Card>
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

      {/* Matchmaker view — kept mounted (CSS-hidden) across tab switches instead of
          unmounted, same reasoning as the Agents view below: unmounting was resetting
          this view's own state and re-triggering work on every return visit. */}
      <div className={view !== 'matchmaker' ? 'hidden' : ''}>
        <MatchmakerView
          rows={data?.rows ?? []}
          clients={data?.clients ?? []}
          publishers={data?.publishers ?? []}
          onViewPublisher={handleViewPublisher}
          initialState={savedIssuerState ?? undefined}
          ageMatchData={ageMatchData}
          onIssuerStateChange={(issuerName, stage) => { setDisIssuerParam(issuerName || null); setDisStageParam(issuerName ? stageToUrl(stage) : null); }}
          onPublisherChange={(pub) => setDisPublisherParam(pub || null)}
          initialDisPublisher={disPublisherInitial}
        />
      </div>

      {/* Content Repository view — kept mounted (CSS-hidden) across tab switches. Previously
          unmounted on every switch away, which reset every filter/search/expanded-row and
          re-ran its own /api/content-analysis fetch (measured ~9s end-to-end) on every return
          visit — the likely source of "switching tabs feels unresponsive." */}
      <div className={view !== 'content-repo' ? 'hidden' : ''}>
        <ContentRepoView caStats={caStats} disRows={data?.rows ?? []} />
      </div>

      {/* Agents view — always mounted to persist chat state across sub-tab switches */}
      <div className={view !== 'agents' ? 'hidden' : ''}>
        <AgentsChatView
          rows={data?.rows ?? []}
          externalQuery={agentPrefill}
          issuerName={savedIssuerState?.issuerName || disIssuerInitial || undefined}
        />
      </div>

      {/* Library view — kept mounted (CSS-hidden) across tab switches, same reasoning as above. */}
      <div className={view !== 'library' ? 'hidden' : ''}>
        <div className="space-y-4">
          <PageHeader
            title="Newsletter Library"
            subtitle={data ? `${data.publishers.length.toLocaleString()} publishers · ${categoryFilteredRows.length.toLocaleString()} sends in range` : undefined}
          />

          {/* Filters — sticky below nav. bg-bg covers the full sticky box so scrolled
              content underneath is fully hidden, not bleeding through the gaps between
              rows (same fix as Content Repository's filter strip). */}
          <div className="sticky top-14 z-20 bg-bg pt-3 pb-2 space-y-2">
            {/* Always visible and functional, drilled into a publisher or not — every filter
                here (lens/year/category/publisher search) stays live and toggleable regardless
                of selectedPublisher. No issuer search here: Newsletter Library is a publisher-
                level view, issuer-first analysis belongs in Placement Performance, and the only
                issuer control in this tab is the drill-in's own All Sends issuer filter. */}
            <ControlStrip
              actions={publisherSearch ? (
                <Button variant="ghost" className="text-micro" onClick={() => { setPublisherSearch(''); setSelectedPublisher(null); }}>
                  Clear
                </Button>
              ) : undefined}
            >
              {/* Lens toggle — motion system: sliding active-tab indicator (--motion-medium) +
                  fading hover bg (--motion-fast), same TabGroup primitive as every other tab/
                  lens toggle in Publisher Hub (Placement Performance's own nav, DIS's mode
                  toggle), so this feels identical rather than its own one-off pill. */}
              <TabGroup
                className="shrink-0"
                options={[
                  { value: 'performance' as const, label: 'Performance' },
                  { value: 'consistency' as const, label: 'Consistency' },
                ]}
                value={libraryLens}
                onChange={setLibraryLens}
              />
              {(['all', '2024', '2025', '2026', 'custom'] as const).map(f => (
                <Tab key={f} active={dateFilter === f} onClick={() => setDateFilter(f)}>
                  {f === 'all' ? 'All Time' : f === 'custom' ? 'Custom' : f}
                </Tab>
              ))}
              {dateFilter === 'custom' && (
                <>
                  <input
                    type="date"
                    value={customStart}
                    onChange={e => setCustomStart(e.target.value)}
                    className="bg-surface-raised border border-border rounded-[var(--radius-sm)] px-2.5 py-1.5 text-body text-text focus:outline-none focus:border-accent [color-scheme:dark]"
                  />
                  <span className="text-text-tertiary text-body">to</span>
                  <input
                    type="date"
                    value={customEnd}
                    onChange={e => setCustomEnd(e.target.value)}
                    className="bg-surface-raised border border-border rounded-[var(--radius-sm)] px-2.5 py-1.5 text-body text-text focus:outline-none focus:border-accent [color-scheme:dark]"
                  />
                </>
              )}
              {(sendCategoriesInPeriod.length > 0 || hasUncategorizedInPeriod) && (
                <MultiSelectFilter
                  options={hasUncategorizedInPeriod ? [...sendCategoriesInPeriod, 'uncategorized'] : sendCategoriesInPeriod}
                  selected={selectedSendCategories}
                  onChangeSelected={setSelectedSendCategories}
                  mode={sendCategoryFilterMode}
                  onChangeMode={setSendCategoryFilterMode}
                  emptyLabel="All categories"
                  optionLabels={{ uncategorized: 'Uncategorized' }}
                />
              )}
              <SearchableSelect
                options={data?.publishers ?? []}
                value={publisherSearch}
                onChange={v => { setPublisherSearch(v); if (v) setSelectedPublisher(v); else setSelectedPublisher(null); }}
                placeholder="Search publishers…"
                className="w-[180px] shrink-0"
              />
            </ControlStrip>
          </div>

          {/* Portfolio trend chart — hidden when publisher detail is open, and on the
              Consistency lens (it's a spend/ROAS-over-time chart; it doesn't answer "how
              reliably does this publisher clear the ROAS bar," so it'd just be dead space
              above a table it has nothing to do with). */}
          {!selectedPublisher && libraryLens === 'performance' && <PortfolioTrendChart rows={categoryFilteredRows} />}

          {/* Summary tiles — hidden when publisher detail is open. Same 3-col/6-tile layout
              PartnershipsTab's own KPI row uses, for a consistent look across tabs. All filter-
              reactive and recomputed from the filtered set's own totals (never averaged from
              per-row values) — see the `summary` useMemo above. */}
          {!selectedPublisher && (
            <div key={libraryKpiEntranceKey} className="space-y-2">
              <div className="grid grid-cols-3 gap-2">
                <KPITile className="mp-entrance" style={{ animationDelay: '0ms' }} label="Total Sends" value={fmtInt(summaryTotalSendsAnim)} />
                <KPITile className="mp-entrance" style={{ animationDelay: '30ms' }} label="Total Spend" value={fmtCurrency(summaryTotalSpendAnim)} />
                <KPITile className="mp-entrance" style={{ animationDelay: '60ms' }} label="Total Funded $" value={fmtCurrency(summaryTotalFundedDollarsAnim)} />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <KPITile className="mp-entrance" style={{ animationDelay: '90ms' }} label="Average ROAS" value={fmtRoas(summaryAvgRoasAnim)} valueClassName={dsRoasColor(summary.avgRoas)} />
                <KPITile className="mp-entrance" style={{ animationDelay: '120ms' }} label="CPPV" value={fmtCurrency2(summaryCppvAnim)} />
                <KPITile className="mp-entrance" style={{ animationDelay: '150ms' }} label="Start %" value={fmtPct2(summaryStartPctAnim)} />
              </div>
            </div>
          )}

          {/* Publisher detail, Performance table, or Consistency table — switching lenses
              never navigates away from this shell, it just swaps which table renders below
              the same header/filters/tiles. */}
          {selectedPublisher && libraryLens === 'performance' ? (
            <Card padding="md">
              <PublisherDetail
                rows={detailRows}
                allCategoryRows={detailRowsAllCategories}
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
            </Card>
          ) : libraryLens === 'performance' ? (
            <div className="space-y-2">
              <div>
                <h3 className="text-section-heading text-text">Publisher Performance</h3>
                <p className="text-micro text-text-tertiary mt-0.5">
                  {publisherSearch.trim()
                    ? `Showing ${displayedStats.length} of ${publisherStats.length} publishers`
                    : `${displayedStats.length} publishers`}
                  {dateFilter !== 'all' && (
                    <span className="ml-1.5 text-accent">
                      · {dateFilter === 'custom'
                        ? `${customStart || '?'} – ${customEnd || '?'}`
                        : `${dateFilter} only`} ({categoryFilteredRows.length.toLocaleString('en-US')} sends)
                    </span>
                  )}
                </p>
              </div>
              <DataTable
                columns={publisherColumns}
                rows={displayedStats}
                rowKey={p => p.publisher}
                onRowClick={p => { setSelectedPublisher(p.publisher); setSavedIssuerState(null); }}
                sort={{ key: sortKey, direction: sortDir }}
                onSortChange={key => handleSort(key as SortKey)}
                emptyMessage="No publishers match your search"
                entranceStagger
              />
            </div>
          ) : (
            <div className="space-y-2">
              <div>
                <h3 className="text-section-heading text-text">Publisher Consistency</h3>
                <p className="text-micro text-text-tertiary mt-0.5">
                  How consistently each publisher clears the 150%/200% Funded ROAS bar — a
                  reliability read, not an average, so one outlier send can&apos;t carry a score.
                  {' '}
                  {publisherSearch.trim()
                    ? `Showing ${displayedConsistencyStats.length} of ${consistencyStats.length} publishers`
                    : `${displayedConsistencyStats.length} publishers`}
                  {dateFilter !== 'all' && (
                    <span className="ml-1.5 text-accent">
                      · {dateFilter === 'custom'
                        ? `${customStart || '?'} – ${customEnd || '?'}`
                        : `${dateFilter} only`} ({categoryFilteredRows.length.toLocaleString('en-US')} sends)
                    </span>
                  )}
                </p>
              </div>
              <DataTable
                columns={consistencyColumns}
                rows={displayedConsistencyStats}
                rowKey={p => p.publisher}
                sort={{ key: consistencySortKey, direction: consistencySortDir }}
                onSortChange={key => handleConsistencySort(key as ConsistencySortKey)}
                emptyMessage="No publishers match your search"
                entranceStagger
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
