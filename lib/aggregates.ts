import { fetchAggregateSendRows, type AggregateSendRow } from './looker';

// Planning Agent Phase B — pre-computed aggregate endpoints. Deterministic TypeScript
// math over the send corpus so the agent can quote exact, verifiable numbers for
// portfolio-level questions instead of eyeballing ~150 rows of prose (which it can't do
// reliably — spend-weighting and outlier exclusion are not things a model should attempt
// by reading a table). See fetchAggregateSendRows in lib/looker.ts for corpus/coverage
// notes (booked_total_spend, no variant_record_id, single 5,000-row capped call).

export interface CorpusCoverage {
  /** Sends actually used in this computation, after any issuer/publisher/category filters. */
  sendsUsed: number;
  /** Sends in the fetched sample before filters (≤ ~5,000 — see fetchAggregateSendRows). */
  sampledSends: number;
  /** True corpus size from Looker's count measure (no cap), or null if that lookup failed. */
  trueCorpusSize: number | null;
  /** Sends dropped from ROAS math because spend was 0/missing — not real zeros, artifact rows. */
  excludedZeroSpend: number;
  note: string;
}

export interface GroupStats {
  spendWeightedRoas: number | null; // % — sum(fundedDollars)/sum(spend)*100, never avg(per-row ROAS)
  benchmark: string; // Scale | Good | Monitor | Cut | No Data
  spend: number;
  fundedDollars: number;
  sendCount: number; // sends with real spend, counted toward the ROAS figure
}

function isRealSpendRow(r: AggregateSendRow): boolean {
  return r.spend > 0;
}

function matchesLoose(value: string, target: string): boolean {
  const v = value.toLowerCase().trim();
  const t = target.toLowerCase().trim();
  if (!v || !t) return false;
  return v.includes(t) || t.includes(v);
}

function benchmarkLabel(roas: number | null): string {
  if (roas == null) return 'No Data';
  if (roas >= 150) return 'Scale';
  if (roas >= 100) return 'Good';
  if (roas >= 50) return 'Monitor';
  return 'Cut';
}

function groupStats(rows: AggregateSendRow[]): GroupStats {
  const real = rows.filter(isRealSpendRow);
  const spend = real.reduce((s, r) => s + r.spend, 0);
  const fundedDollars = real.reduce((s, r) => s + r.fundedDollars, 0);
  const spendWeightedRoas = spend > 0 ? (fundedDollars / spend) * 100 : null;
  return {
    spendWeightedRoas: spendWeightedRoas != null ? Math.round(spendWeightedRoas * 10) / 10 : null,
    benchmark: benchmarkLabel(spendWeightedRoas),
    spend: Math.round(spend),
    fundedDollars: Math.round(fundedDollars),
    sendCount: real.length,
  };
}

interface ScopeFilters {
  issuer?: string;
  publisher?: string;
  category?: string;
}

function applyScope(rows: AggregateSendRow[], scope: ScopeFilters): AggregateSendRow[] {
  return rows.filter(r =>
    (!scope.issuer || matchesLoose(r.client, scope.issuer)) &&
    (!scope.publisher || matchesLoose(r.publisher, scope.publisher)) &&
    (!scope.category || matchesLoose(r.sendCategory || 'Uncategorized', scope.category))
  );
}

async function loadScoped(scope: ScopeFilters): Promise<{ scoped: AggregateSendRow[]; sample: AggregateSendRow[]; trueCorpusSize: number | null }> {
  const { rows, trueCorpusSize } = await fetchAggregateSendRows();
  return { scoped: applyScope(rows, scope), sample: rows, trueCorpusSize };
}

function buildCoverage(sample: AggregateSendRow[], scoped: AggregateSendRow[], trueCorpusSize: number | null): CorpusCoverage {
  const excludedZeroSpend = scoped.filter(r => !isRealSpendRow(r)).length;
  const pct = trueCorpusSize ? Math.round((sample.length / trueCorpusSize) * 100) : null;
  return {
    sendsUsed: scoped.length - excludedZeroSpend,
    sampledSends: sample.length,
    trueCorpusSize,
    excludedZeroSpend,
    note: pct != null
      ? `Computed over a ${sample.length}-send sample (${pct}% of the true ${trueCorpusSize}-send corpus — this explore's row-level pagination is unreliable, so a single ~5,000-row pull is the safe ceiling). ${excludedZeroSpend} sends in scope had $0/missing spend and were excluded from the ROAS math as artifact rows.`
      : `Computed over a ${sample.length}-send sample. ${excludedZeroSpend} sends in scope had $0/missing spend and were excluded from the ROAS math as artifact rows.`,
  };
}

// ── 1. ROAS trend by period ─────────────────────────────────────────────────────

export interface RoasTrendPoint extends GroupStats {
  period: string; // "2025" or "2025-03" depending on groupBy
}

export interface RoasTrendResult {
  groupBy: 'year' | 'month';
  scope: ScopeFilters;
  points: RoasTrendPoint[];
  coverage: CorpusCoverage;
}

export async function computeRoasTrend(params: { groupBy: 'year' | 'month' } & ScopeFilters): Promise<RoasTrendResult> {
  const scope: ScopeFilters = { issuer: params.issuer, publisher: params.publisher, category: params.category };
  const { scoped, sample, trueCorpusSize } = await loadScoped(scope);

  const buckets = new Map<string, AggregateSendRow[]>();
  for (const r of scoped) {
    if (!r.isoDate) continue;
    const period = params.groupBy === 'year' ? r.isoDate.slice(0, 4) : r.isoDate.slice(0, 7);
    if (!buckets.has(period)) buckets.set(period, []);
    buckets.get(period)!.push(r);
  }

  const points = [...buckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([period, rows]) => ({ period, ...groupStats(rows) }));

  return { groupBy: params.groupBy, scope, points, coverage: buildCoverage(sample, scoped, trueCorpusSize) };
}

// ── 2. Breakdown by dimension ────────────────────────────────────────────────────

export interface BreakdownRow extends GroupStats {
  group: string;
  spendSharePct: number; // % of total in-scope spend this group represents
}

export interface BreakdownResult {
  dimension: 'publisher' | 'category' | 'issuer';
  scope: ScopeFilters;
  excluded: string[];
  rows: BreakdownRow[];
  coverage: CorpusCoverage;
}

export async function computeBreakdown(params: {
  dimension: 'publisher' | 'category' | 'issuer';
  exclude?: string[];
  limit?: number;
} & ScopeFilters): Promise<BreakdownResult> {
  const scope: ScopeFilters = { issuer: params.issuer, publisher: params.publisher, category: params.category };
  const { scoped: baseScoped, sample, trueCorpusSize } = await loadScoped(scope);
  const exclude = (params.exclude ?? []).map(s => s.toLowerCase().trim()).filter(Boolean);

  const keyFor = (r: AggregateSendRow) =>
    params.dimension === 'publisher' ? r.publisher :
    params.dimension === 'category' ? (r.sendCategory || 'Uncategorized') :
    r.client;

  const scoped = exclude.length
    ? baseScoped.filter(r => !exclude.some(ex => matchesLoose(keyFor(r), ex)))
    : baseScoped;

  const buckets = new Map<string, AggregateSendRow[]>();
  for (const r of scoped) {
    const key = keyFor(r) || 'Unknown';
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key)!.push(r);
  }

  const totalSpend = scoped.filter(isRealSpendRow).reduce((s, r) => s + r.spend, 0);

  let rows = [...buckets.entries()].map(([group, groupRows]) => {
    const stats = groupStats(groupRows);
    return { group, spendSharePct: totalSpend > 0 ? Math.round((stats.spend / totalSpend) * 1000) / 10 : 0, ...stats };
  });
  rows.sort((a, b) => b.spend - a.spend);
  if (params.limit) rows = rows.slice(0, params.limit);

  return { dimension: params.dimension, scope, excluded: params.exclude ?? [], rows, coverage: buildCoverage(sample, scoped, trueCorpusSize) };
}

// ── 3. Outlier isolation (with vs. without a given member) ──────────────────────

export interface OutlierImpactResult {
  dimension: 'issuer' | 'publisher' | 'category';
  member: string;
  scope: ScopeFilters;
  overall: GroupStats;
  memberOnly: GroupStats;
  withoutMember: GroupStats;
  roasDeltaFromRemovingMember: number | null; // withoutMember.spendWeightedRoas - overall.spendWeightedRoas
  memberSpendSharePct: number;
  coverage: CorpusCoverage;
}

export async function computeOutlierImpact(params: {
  dimension: 'issuer' | 'publisher' | 'category';
  member: string;
} & ScopeFilters): Promise<OutlierImpactResult> {
  const scope: ScopeFilters = { issuer: params.issuer, publisher: params.publisher, category: params.category };
  const { scoped, sample, trueCorpusSize } = await loadScoped(scope);

  const keyFor = (r: AggregateSendRow) =>
    params.dimension === 'publisher' ? r.publisher :
    params.dimension === 'category' ? (r.sendCategory || 'Uncategorized') :
    r.client;

  const memberRows = scoped.filter(r => matchesLoose(keyFor(r), params.member));
  const withoutRows = scoped.filter(r => !matchesLoose(keyFor(r), params.member));

  const overall = groupStats(scoped);
  const memberOnly = groupStats(memberRows);
  const withoutMember = groupStats(withoutRows);

  const totalSpend = scoped.filter(isRealSpendRow).reduce((s, r) => s + r.spend, 0);

  return {
    dimension: params.dimension,
    member: params.member,
    scope,
    overall,
    memberOnly,
    withoutMember,
    roasDeltaFromRemovingMember:
      overall.spendWeightedRoas != null && withoutMember.spendWeightedRoas != null
        ? Math.round((withoutMember.spendWeightedRoas - overall.spendWeightedRoas) * 10) / 10
        : null,
    memberSpendSharePct: totalSpend > 0 ? Math.round((memberOnly.spend / totalSpend) * 1000) / 10 : 0,
    coverage: buildCoverage(sample, scoped, trueCorpusSize),
  };
}
