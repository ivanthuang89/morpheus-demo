// Shared Send Log 19-column grid — column definitions, formulas, and aggregation, single-
// sourced here so Placement Performance's Send Log and Newsletter Library's per-send/
// per-category tables render the identical format from the identical math. Column set +
// order locked to the Frontieras Partnerships Dashboard "Newsletters" tab (G3:Y3) — do not
// reorder without checking against it again.
//
// Cost/Funded, Funded %, Funded $ %, and TOFU ROAS map Looker-native fields (verified live
// against real rows) rather than re-deriving, so per-row values agree with the source
// dashboard exactly. Funded ROAS keeps its own field (not a shared Looker-native one) so each
// row type's existing fallback logic (see PartnershipRow.roas / the DisRow roas below) still
// flows through unchanged.

export interface SendMetricsRow {
  spend: number;
  traffic?: number;
  starts?: number;
  tofuCount?: number;
  tofuAmount?: number;
  funded?: number;
  fundedDollars: number;
  roas: number;              // Funded $ ÷ Spend, with each row type's own zero-spend fallback
  costPerFunded?: number;    // Looker-native cost_per_funded_investor
  tofuToFundedPct?: number;  // Looker-native tofu_to_funded_percentage * 100
  fundedDollarPct?: number;  // Looker-native funded_amount_percentage * 100
  tofuRoas?: number;         // Looker-native tofu_to_spend_ratio * 100
}

export type SendMetricsColumnKey =
  | 'spend' | 'traffic' | 'starts' | 'tofu' | 'tofuAmount' | 'funded' | 'fundedDollars'
  | 'cppv' | 'cpStart' | 'cpTofu' | 'cpFunded'
  | 'startPct' | 'tofuPct' | 'fundedPct' | 'fundedDollarPct'
  | 'tofuRoas' | 'roas'
  | 'avgTofu' | 'avgFunded';

export interface SendMetricsColumn {
  key: SendMetricsColumnKey;
  label: string;
  tooltip?: string;
  group: string;
  width: number;
  /** 'money' = "$1,234"; 'percent' = "12%"; 'count' = "1,234" (default). */
  format: 'money' | 'percent' | 'count';
  /** Apply roasColor to the value — only the two ROAS columns are a performance-semantic color. */
  roas?: boolean;
  /** Full-emphasis text-text instead of muted text-text-secondary — the raw Totals, not derived math. */
  primary?: boolean;
  getValue: (r: SendMetricsRow) => number | null;
}

// Division that treats a missing/zero denominator as "no data" (→ "—", not a real zero) — a
// real send can have zero traffic/starts/tofu, and showing "$0"/"0%" for a ratio that was
// never actually computable would misrepresent it as a genuine zero result.
export function safeDiv(num: number | undefined, den: number | undefined): number | null {
  if (!den || den <= 0) return null;
  return (num ?? 0) / den;
}
export function safeDivPct(num: number | undefined, den: number | undefined): number | null {
  const v = safeDiv(num, den);
  return v === null ? null : v * 100;
}

export const SEND_METRICS_COLUMNS: SendMetricsColumn[] = [
  // ── Totals ──────────────────────────────────────────────────────────────────
  { key: 'spend', label: 'Spend', group: 'Totals', width: 104, format: 'money', primary: true, getValue: r => r.spend },
  { key: 'traffic', label: 'Traffic', group: 'Totals', width: 96, format: 'count', primary: true, getValue: r => r.traffic ?? 0 },
  { key: 'starts', label: 'Starts', group: 'Totals', width: 92, format: 'count', primary: true, getValue: r => r.starts ?? 0 },
  { key: 'tofu', label: 'TOFU', group: 'Totals', width: 92, format: 'count', primary: true, getValue: r => r.tofuCount ?? 0 },
  { key: 'tofuAmount', label: 'TOFU $', group: 'Totals', width: 108, format: 'money', primary: true, getValue: r => r.tofuAmount ?? 0 },
  { key: 'funded', label: 'Funded', group: 'Totals', width: 92, format: 'count', primary: true, getValue: r => r.funded ?? 0 },
  { key: 'fundedDollars', label: 'Funded $', group: 'Totals', width: 108, format: 'money', primary: true, getValue: r => r.fundedDollars },
  // ── Cost per Metrics ────────────────────────────────────────────────────────
  { key: 'cppv', label: 'CPPV', tooltip: 'Cost per traffic (pageview): Spend ÷ Traffic', group: 'Cost per Metrics', width: 104, format: 'money', getValue: r => safeDiv(r.spend, r.traffic) },
  { key: 'cpStart', label: 'Cost/Start', tooltip: 'Spend ÷ Starts', group: 'Cost per Metrics', width: 110, format: 'money', getValue: r => safeDiv(r.spend, r.starts) },
  { key: 'cpTofu', label: 'Cost/TOFU', tooltip: 'Spend ÷ TOFU', group: 'Cost per Metrics', width: 110, format: 'money', getValue: r => safeDiv(r.spend, r.tofuCount) },
  { key: 'cpFunded', label: 'Cost/Funded', tooltip: 'Spend ÷ Funded (Looker-native cost_per_funded_investor)', group: 'Cost per Metrics', width: 118, format: 'money', getValue: r => ((r.funded ?? 0) > 0 ? r.costPerFunded ?? null : null) },
  // ── Conversion Rates ────────────────────────────────────────────────────────
  { key: 'startPct', label: 'Start %', tooltip: 'Starts ÷ Traffic', group: 'Conversion Rates', width: 92, format: 'percent', getValue: r => safeDivPct(r.starts, r.traffic) },
  { key: 'tofuPct', label: 'TOFU %', tooltip: 'TOFU ÷ Starts', group: 'Conversion Rates', width: 92, format: 'percent', getValue: r => safeDivPct(r.tofuCount, r.starts) },
  { key: 'fundedPct', label: 'Funded %', tooltip: 'TOFU → Funded conversion (Looker-native tofu_to_funded_percentage)', group: 'Conversion Rates', width: 100, format: 'percent', getValue: r => ((r.tofuCount ?? 0) > 0 ? r.tofuToFundedPct ?? null : null) },
  { key: 'fundedDollarPct', label: 'Funded $ %', tooltip: 'Funded $ ÷ TOFU $ (Looker-native funded_amount_percentage)', group: 'Conversion Rates', width: 106, format: 'percent', getValue: r => ((r.tofuAmount ?? 0) > 0 ? r.fundedDollarPct ?? null : null) },
  // ── ROAS ────────────────────────────────────────────────────────────────────
  { key: 'tofuRoas', label: 'TOFU ROAS', tooltip: 'TOFU $ ÷ Spend (Looker-native tofu_to_spend_ratio)', group: 'ROAS', width: 110, format: 'percent', roas: true, getValue: r => (r.spend > 0 ? r.tofuRoas ?? null : null) },
  { key: 'roas', label: 'Funded ROAS', tooltip: 'Funded $ ÷ Spend', group: 'ROAS', width: 118, format: 'percent', roas: true, getValue: r => r.roas },
  // ── Averages ────────────────────────────────────────────────────────────────
  { key: 'avgTofu', label: 'Avg TOFU $', tooltip: 'TOFU $ ÷ TOFU count', group: 'Averages', width: 110, format: 'money', getValue: r => safeDiv(r.tofuAmount, r.tofuCount) },
  { key: 'avgFunded', label: 'Avg Funded $', tooltip: 'Funded $ ÷ Funded count', group: 'Averages', width: 118, format: 'money', getValue: r => safeDiv(r.fundedDollars, r.funded) },
];

// Category banner spans — consecutive columns sharing a `group` collapse into one colSpan cell,
// in the order SEND_METRICS_COLUMNS already defines (which itself matches the source dashboard).
export const SEND_METRICS_GROUPS: { name: string; count: number }[] = (() => {
  const groups: { name: string; count: number }[] = [];
  for (const col of SEND_METRICS_COLUMNS) {
    const last = groups[groups.length - 1];
    if (last && last.name === col.group) last.count++;
    else groups.push({ name: col.group, count: 1 });
  }
  return groups;
})();

export function fmtSendMetricsValue(col: SendMetricsColumn, value: number | null, fmtC: (n: number) => string, fmtP: (n: number) => string, fmtN: (n: number) => string): string {
  if (value === null) return '—';
  if (col.format === 'money') return fmtC(value);
  if (col.format === 'percent') return fmtP(value);
  return fmtN(value);
}

// Aggregate (grand-total / per-category) row. The 7 Totals columns are plain sums; every
// derived column (cost-per, %, ROAS, averages) is RECOMPUTED from those summed raw totals
// using the exact same formula/scaling its per-row cell uses — never summed or averaged from
// the per-row values. This matters most for cpFunded/fundedPct/fundedDollarPct/tofuRoas, whose
// per-row values come straight from Looker-native fields that have no meaningful sum of their
// own; their totals must go back through the raw counts instead.
export function computeSendMetricsTotals(rows: SendMetricsRow[]): Record<SendMetricsColumnKey, number | null> {
  const sum = (f: (r: SendMetricsRow) => number) => rows.reduce((s, r) => s + f(r), 0);
  const totalSpend = sum(r => r.spend);
  const totalTraffic = sum(r => r.traffic ?? 0);
  const totalStarts = sum(r => r.starts ?? 0);
  const totalTofuCount = sum(r => r.tofuCount ?? 0);
  const totalTofuAmount = sum(r => r.tofuAmount ?? 0);
  const totalFundedCount = sum(r => r.funded ?? 0);
  const totalFundedDollars = sum(r => r.fundedDollars);

  return {
    spend: totalSpend,
    traffic: totalTraffic,
    starts: totalStarts,
    tofu: totalTofuCount,
    tofuAmount: totalTofuAmount,
    funded: totalFundedCount,
    fundedDollars: totalFundedDollars,
    cppv: safeDiv(totalSpend, totalTraffic),
    cpStart: safeDiv(totalSpend, totalStarts),
    cpTofu: safeDiv(totalSpend, totalTofuCount),
    cpFunded: safeDiv(totalSpend, totalFundedCount),
    startPct: safeDivPct(totalStarts, totalTraffic),
    tofuPct: safeDivPct(totalTofuCount, totalStarts),
    fundedPct: safeDivPct(totalFundedCount, totalTofuCount),
    fundedDollarPct: safeDivPct(totalFundedDollars, totalTofuAmount),
    tofuRoas: safeDivPct(totalTofuAmount, totalSpend),
    roas: safeDivPct(totalFundedDollars, totalSpend),
    avgTofu: safeDiv(totalTofuAmount, totalTofuCount),
    avgFunded: safeDiv(totalFundedDollars, totalFundedCount),
  };
}

/** Per-row values for a single SendMetricsRow, keyed the same way computeSendMetricsTotals is —
 * lets per-send tables and per-category tables render through one shared value-lookup shape. */
export function getSendMetricsValues(row: SendMetricsRow): Record<SendMetricsColumnKey, number | null> {
  const out = {} as Record<SendMetricsColumnKey, number | null>;
  for (const col of SEND_METRICS_COLUMNS) out[col.key] = col.getValue(row);
  return out;
}

/** Generic sort for any table built on SEND_METRICS_COLUMNS — one of the 19 metric keys sorts
 * on its numeric `values[key]` (nulls always sink to the bottom, regardless of direction, same
 * as "—" reads as "no data" rather than a real zero); any other key is treated as an identifier
 * column and looked up in `identifierValues` (numbers compare numerically — e.g. a date stored
 * as a timestamp — strings compare alphabetically). */
export function sortSendMetricsRows<
  T extends { identifierValues?: Record<string, string | number>; values: Record<SendMetricsColumnKey, number | null> }
>(rows: T[], sortKey: string, sortDir: 'asc' | 'desc'): T[] {
  const isMetric = SEND_METRICS_COLUMNS.some(c => c.key === sortKey);
  return [...rows].sort((a, b) => {
    if (isMetric) {
      const av = a.values[sortKey as SendMetricsColumnKey];
      const bv = b.values[sortKey as SendMetricsColumnKey];
      if (av === null && bv === null) return 0;
      if (av === null) return 1;
      if (bv === null) return -1;
      return sortDir === 'asc' ? av - bv : bv - av;
    }
    const av = a.identifierValues?.[sortKey];
    const bv = b.identifierValues?.[sortKey];
    if (av === undefined && bv === undefined) return 0;
    if (av === undefined) return 1;
    if (bv === undefined) return -1;
    if (typeof av === 'number' && typeof bv === 'number') return sortDir === 'asc' ? av - bv : bv - av;
    const as = String(av), bs = String(bv);
    return sortDir === 'asc' ? as.localeCompare(bs) : bs.localeCompare(as);
  });
}
