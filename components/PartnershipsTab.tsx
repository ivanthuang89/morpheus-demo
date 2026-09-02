'use client';

import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { PartnershipRow, PartnershipVariant } from '@/lib/sheets';
import type { ContentAnalysisRow } from '@/app/api/content-analysis/route';
import { safeExternalUrl } from '@/lib/safe-url';
import { Card, ControlStrip, PageHeader, DataTable, KPITile, Button, Tab, VariantGroup, roasColor, MultiSelectFilter, Skeleton, useCountUp } from '@/components/ds';
import type { DataTableColumn, VariantGroupItem } from '@/components/ds';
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

interface PartnershipsTabProps {
  dateRange?: string;
  customStart?: string;
  customEnd?: string;
  accountId?: string;
  accountName?: string;
  onOpenPublisherInDIS?: (publisher: string) => void;
}

function fmtC(n: number) { return '$' + Math.round(n).toLocaleString('en-US'); }
function fmtP(n: number) { return n.toFixed(0) + '%'; }
function fmtN(n: number) { return Math.round(n).toLocaleString('en-US'); }

// Reads a Stage 1 design token's resolved value at render time, for the one
// place in this file (the Chart.js config below) that needs an actual color
// string rather than a Tailwind className — Chart.js draws to a <canvas> and
// can't consume classNames or unresolved var() references. The literal here
// is a defensive fallback for the (practically unreachable, since this only
// runs after mount) case getComputedStyle returns nothing — it mirrors the
// token's own value, not a separate style decision.
function cssVar(name: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function parseRowDate(dateStr: string): Date | null {
  if (!dateStr) return null;
  const parts = dateStr.split('/');
  if (parts.length < 2) return null;
  let yr = 2026;
  if (parts.length === 3) {
    const y = parseInt(parts[2]);
    yr = y > 100 ? y : 2000 + y;
  }
  return new Date(yr, parseInt(parts[0]) - 1, parseInt(parts[1]));
}

function resolveRange(dateRange: string, customStart: string, customEnd: string): { start: string; end: string } {
  const today = new Date();
  const toISO = (d: Date) => d.toISOString().slice(0, 10);
  if (dateRange === 'custom' && customStart && customEnd) return { start: customStart, end: customEnd };
  if (dateRange === 'mtd') {
    return { start: toISO(new Date(today.getFullYear(), today.getMonth(), 1)), end: toISO(today) };
  }
  if (dateRange === 'ytd') {
    return { start: toISO(new Date(today.getFullYear(), 0, 1)), end: toISO(today) };
  }
  const days = dateRange === 'last_7d' ? 7 : dateRange === 'last_14d' ? 14 : 30;
  const cutoff = new Date(today); cutoff.setDate(today.getDate() - days);
  return { start: toISO(cutoff), end: toISO(today) };
}

// Filter by START date only — a placement is included if its send date falls within the selected range,
// capped at today to exclude future scheduled sends that have no actuals yet.
function filterByRange(rows: PartnershipRow[], dateRange: string, customStart: string, customEnd: string): PartnershipRow[] {
  const { start: rs, end: re } = resolveRange(dateRange, customStart, customEnd);
  const todayCap    = new Date(); todayCap.setHours(23, 59, 59, 999);
  const rangeStart  = new Date(rs + 'T00:00:00');
  const configuredEnd = new Date(re + 'T23:59:59');
  // Never include future sends — cap at today regardless of selected end date
  const rangeEnd = configuredEnd < todayCap ? configuredEnd : todayCap;
  return rows.filter(r => {
    const d = parseRowDate(r.date);
    if (!d) return false;
    return d >= rangeStart && d <= rangeEnd;
  });
}

type LogSortCol = 'date' | SendLogColumnKey;

// Highlight matching text within a string
function Highlight({ text, query }: { text: string; query: string }) {
  if (!query.trim() || !text) return <>{text}</>;
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`(${escaped})`, 'gi');
  const parts = text.split(regex);
  return (
    <>
      {parts.map((part, i) =>
        regex.test(part)
          ? <mark key={i} className="bg-accent-subtle text-accent rounded-sm px-0.5 not-italic">{part}</mark>
          : part
      )}
    </>
  );
}

// Shape-matched loading placeholder for a KPITile — label bar + big value bar, same
// proportions as the real tile, shimmering (mp-skeleton) instead of a flat pulse.
function SkeletonKPITile() {
  return (
    <Card className="flex flex-col items-center justify-center gap-2 p-4">
      <Skeleton className="h-3 w-14" />
      <Skeleton className="h-7 w-20" />
    </Card>
  );
}

// Shape-matched loading placeholder for one Send Log row — date/publisher/placement cells
// plus a run of metric-column bars, same left-to-right rhythm as the real row.
function SkeletonSendLogRow() {
  return (
    <div className="flex items-center gap-3 px-4 py-3.5 border-b border-border">
      <Skeleton className="h-3.5 w-14" />
      <Skeleton className="h-3.5 w-24" />
      <Skeleton className="h-3.5 flex-1" />
      <Skeleton className="h-3.5 w-16" />
      <Skeleton className="h-3.5 w-16" />
      <Skeleton className="h-3.5 w-16" />
    </div>
  );
}

// TODO: restore Content Intelligence when headline data is available. The AI agent handles content analysis instead.
// const insightsCache: Record<string, string> = {};

// Only the 3 frozen identifier columns are user-resizable (and therefore state) — their widths
// double as the sticky-column left offsets. The 19 metric columns are fixed-width, sized to
// their content (see SEND_LOG_COLUMNS below), matching how a wide data grid like this is meant
// to read: comfortable and un-cramped, not squeezed to fit a drag handle on every column.
const DEFAULT_COL_WIDTHS: Record<string, number> = { date: 96, publisher: 144, placement: 144, sendCategory: 128 };

// Division that treats a missing/zero denominator as "no data" (→ "—", sorts to the bottom)
// rather than a real zero — a real send can have zero traffic/starts/tofu, and showing "$0"
// or "0%" for a ratio that was never actually computable would misrepresent it as a genuine
// zero result instead of "not enough data to compute this."
function safeDiv(num: number | undefined, den: number | undefined): number | null {
  if (!den || den <= 0) return null;
  return (num ?? 0) / den;
}
function safeDivPct(num: number | undefined, den: number | undefined): number | null {
  const v = safeDiv(num, den);
  return v === null ? null : v * 100;
}

type SendLogColumnKey =
  | 'spend' | 'traffic' | 'starts' | 'tofu' | 'tofuAmount' | 'funded' | 'fundedDollars'
  | 'cppv' | 'cpStart' | 'cpTofu' | 'cpFunded'
  | 'startPct' | 'tofuPct' | 'fundedPct' | 'fundedDollarPct'
  | 'tofuRoas' | 'roas'
  | 'avgTofu' | 'avgFunded';

interface SendLogColumn {
  key: SendLogColumnKey;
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
  getValue: (r: PartnershipRow) => number | null;
}

// Column set + definitions locked to the Frontieras Partnerships Dashboard "Newsletters" tab
// (G3:Y3). Order matches that sheet exactly — do not reorder without checking against it again.
// Cost/Funded, Funded %, Funded $ %, and TOFU ROAS map Looker-native fields (verified live
// against real rows to match the derivation shown in each comment) rather than re-deriving, so
// they agree with the source dashboard exactly instead of independently reproducing its math.
const SEND_LOG_COLUMNS: SendLogColumn[] = [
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
// in the order SEND_LOG_COLUMNS already defines (which itself matches the source dashboard).
const SEND_LOG_GROUPS: { name: string; count: number }[] = (() => {
  const groups: { name: string; count: number }[] = [];
  for (const col of SEND_LOG_COLUMNS) {
    const last = groups[groups.length - 1];
    if (last && last.name === col.group) last.count++;
    else groups.push({ name: col.group, count: 1 });
  }
  return groups;
})();

function fmtSendLogValue(col: SendLogColumn, value: number | null): string {
  if (value === null) return '—';
  if (col.format === 'money') return fmtC(value);
  if (col.format === 'percent') return fmtP(value);
  return fmtN(value);
}

// Send Log grand-total row. The 7 Totals columns are plain sums; every derived column (cost-
// per, %, ROAS, averages) is RECOMPUTED from those summed raw totals using the exact same
// formula/scaling its per-row cell uses (see the tooltips in SEND_LOG_COLUMNS) — never summed
// or averaged from the per-row values. This matters most for cpFunded/fundedPct/fundedDollarPct/
// tofuRoas, whose per-row values come straight from Looker-native fields (costPerFunded,
// tofuToFundedPct, fundedDollarPct, tofuRoas) that have no meaningful sum/average of their own;
// their totals must go back through the raw counts instead.
function computeSendLogTotals(rows: PartnershipRow[]): Record<SendLogColumnKey, number | null> {
  const sum = (f: (r: PartnershipRow) => number) => rows.reduce((s, r) => s + f(r), 0);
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

function ptIsWeekly(dateRange: string, customStart: string, customEnd: string): boolean {
  if (dateRange === 'ytd') return true;
  if (dateRange === 'custom' && customStart && customEnd)
    return new Date(customEnd + 'T00:00:00').getTime() - new Date(customStart + 'T00:00:00').getTime() > 30 * 86400000;
  return false;
}

function ptGetMondayKey(d: Date): string {
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  const mon = new Date(d);
  mon.setDate(d.getDate() + diff);
  return mon.toISOString().slice(0, 10);
}

// "Variation A" → "A" — VariantGroup's label pill wants a short form; the raw
// variant_label from Looker ("Variation A"/"Variation B") is too long for it. Also used to
// pair a Looker variant with whichever content-analysis row captured that side's creative,
// since the two datasets don't share an id — only this normalized label.
function shortVariantLabel(label: string): string {
  const m = label.trim().match(/([A-Za-z0-9])$/);
  return m ? m[1].toUpperCase() : (label.trim() || '?');
}

// Send Log row-click detail modal — an isolated reading canvas, deliberately outside the
// table's frozen-column/horizontal-scroll layout (which is what made the old inline
// expanded-row panel awkward). ROAS is deliberately NOT repeated here for a single send —
// it's already the row's own dedicated column in the table underneath. Split sends are the
// exception: each variant's own ROAS is the whole point of the comparison.
function SendDetailModal({ row, caRow, variantCaRows, issuer, onClose }: {
  row: PartnershipRow;
  caRow: ContentAnalysisRow | null;
  variantCaRows: ContentAnalysisRow[];
  issuer: string;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const text = caRow?.placementText ?? '';
  const headline = row.headline || caRow?.angle || '';
  const displayIssuer = caRow?.issuer || variantCaRows[0]?.issuer || issuer;
  const variants = row.variants ?? [];
  const isSplit = variants.length > 1;

  // Per-variant comparison data — Looker's variants (row.variants) are authoritative on which
  // variants exist, their headline, and their stats; content-analysis rows only ever supply
  // the full article copy + PDF, when that side's creative was captured. Paired by normalized
  // label since the two datasets don't share an id.
  const confirmed = variants.filter(v => v.roas > 0);
  const maxRoas = confirmed.length > 1 ? Math.max(...confirmed.map(v => v.roas)) : null;
  const winnerCount = maxRoas !== null ? confirmed.filter(v => v.roas === maxRoas).length : 0;

  const vgItems: VariantGroupItem[] = variants.map((v: PartnershipVariant) => {
    const vLabel = shortVariantLabel(v.variantLabel || v.variantRecordId);
    const match = variantCaRows.find(r => shortVariantLabel(r.variantLabel || '') === vLabel);
    return {
      id: v.variantRecordId,
      label: vLabel,
      headline: v.headline || match?.angle || '(no headline captured)',
      subhead: `Spend ${fmtC(v.spend)} · Traffic ${v.traffic > 0 ? fmtN(v.traffic) : '—'} · Starts ${v.starts > 0 ? fmtN(v.starts) : '—'} · TOFU ${v.tofuAmount > 0 ? fmtC(v.tofuAmount) : '—'} · Funded ${v.funded > 0 ? fmtN(v.funded) : '—'} (${fmtC(v.fundedDollars)})`,
      roas: v.roas > 0 ? v.roas : null,
      isWinner: winnerCount === 1 && v.roas === maxRoas,
      pdfAction: match?.pdfUrl ? (
        <a
          href={safeExternalUrl(match.pdfUrl)}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 shrink-0 text-micro font-semibold text-white bg-accent hover:bg-accent-hover rounded-[var(--radius-sm)] px-2 py-1 transition-colors no-underline"
        >
          ↗ View PDF
        </a>
      ) : undefined,
      body: match?.placementText ? (
        <p className="max-w-[72ch] text-body text-text leading-relaxed whitespace-pre-line">{match.placementText}</p>
      ) : (
        <p className="max-w-[72ch] text-body text-text-tertiary">No article copy captured for this variant.</p>
      ),
    };
  });

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[720px] max-h-[85vh] overflow-y-auto bg-surface border border-border-strong rounded-[var(--radius)] shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 px-6 py-5 border-b border-border">
          <p className="text-section-heading text-text flex items-center flex-wrap gap-x-1.5 min-w-0">
            <span>{row.publisher}</span>
            {displayIssuer && <><span className="text-text-tertiary">·</span><span>{displayIssuer}</span></>}
            <span className="text-text-tertiary">·</span>
            <span>{row.placement}</span>
            <span className="text-text-tertiary">·</span>
            <span>{row.date}</span>
            {row.sendCategory?.trim() ? (
              <span className="text-micro font-medium px-1.5 py-0.5 rounded-full bg-surface-raised text-text-secondary">
                {row.sendCategory}
              </span>
            ) : (
              <span className="text-micro text-text-tertiary">Uncategorized</span>
            )}
            {isSplit && (
              <span className="text-micro font-semibold px-1.5 py-0.5 rounded-full bg-accent-subtle text-accent">
                {variants.length === 2 ? 'A/B' : `${variants.length}V`}
              </span>
            )}
          </p>
          <button
            onClick={onClose}
            aria-label="Close"
            className="shrink-0 text-text-tertiary hover:text-text transition-colors text-body leading-none p-1 rounded-[var(--radius-sm)] hover:bg-surface-raised"
          >
            ✕
          </button>
        </div>
        <div className="px-6 py-6">
          {isSplit ? (
            <VariantGroup title={row.placement} items={vgItems} raised />
          ) : (
            <>
              {headline && <p className="text-section-heading text-text mb-3">{headline}</p>}
              {caRow ? (
                <div className="max-w-[72ch]">
                  {text ? (
                    <p className="text-body text-text leading-relaxed whitespace-pre-line">{text}</p>
                  ) : (
                    <p className="text-body text-text-tertiary">No article copy captured for this send.</p>
                  )}
                  {caRow.pdfUrl && (
                    <a
                      href={safeExternalUrl(caRow.pdfUrl)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 mt-5 text-body font-medium text-white bg-accent hover:bg-accent-hover rounded-[var(--radius-sm)] px-3 py-1.5 transition-colors no-underline"
                    >
                      ↗ View PDF
                    </a>
                  )}
                </div>
              ) : (
                <p className="max-w-[72ch] text-body text-text-tertiary">Article Not Available</p>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function PartnershipsTrendChart({ rows, dateRange, customStart, customEnd, rangeLabel }: {
  rows: PartnershipRow[];
  dateRange: string;
  customStart: string;
  customEnd: string;
  rangeLabel: string;
}) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);

  const points = useMemo(() => {
    const weekly = ptIsWeekly(dateRange, customStart, customEnd);
    const map = new Map<string, { spend: number; fundedDollars: number }>();
    for (const r of rows) {
      const parts = r.date.split('/');
      if (parts.length < 2) continue;
      const yr = parts.length === 3 ? (parseInt(parts[2]) > 100 ? parseInt(parts[2]) : 2000 + parseInt(parts[2])) : 2026;
      const d = new Date(yr, parseInt(parts[0]) - 1, parseInt(parts[1]));
      if (isNaN(d.getTime())) continue;
      const key = weekly ? ptGetMondayKey(d) : d.toISOString().slice(0, 10);
      if (!map.has(key)) map.set(key, { spend: 0, fundedDollars: 0 });
      const e = map.get(key)!;
      e.spend += r.spend;
      e.fundedDollars += r.fundedDollars;
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, d]) => ({
        label: new Date(key + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
        spend: d.spend,
        roas: d.spend > 0 ? (d.fundedDollars / d.spend) * 100 : 0,
      }));
  }, [rows, dateRange]);

  if (!mounted || points.length < 2) return null;

  // Resolved from design tokens (see cssVar above) — Chart.js draws to canvas
  // and needs real color strings, not classNames.
  const axisColor = cssVar('--color-text-tertiary', '#5E666D');
  const gridColor = cssVar('--color-border', '#262B30');
  const roasLineColor = cssVar('--color-accent', '#3B82F6');
  const spendLineColor = cssVar('--color-neutral-data', '#6B7987');

  const chartData = {
    labels: points.map(p => p.label),
    datasets: [
      { label: 'Funded ROAS %', data: points.map(p => parseFloat(p.roas.toFixed(1))), borderColor: roasLineColor, backgroundColor: roasLineColor, pointBackgroundColor: roasLineColor, tension: 0.3, yAxisID: 'yRoas' },
      { label: 'Spend $', data: points.map(p => Math.round(p.spend)), borderColor: spendLineColor, backgroundColor: spendLineColor, pointBackgroundColor: spendLineColor, tension: 0.3, yAxisID: 'ySpend' },
    ],
  };
  const options = {
    responsive: true, maintainAspectRatio: false,
    plugins: {
      legend: { position: 'top' as const, labels: { color: axisColor, boxWidth: 12, font: { size: 11 } } },
      tooltip: { mode: 'index' as const, intersect: false },
    },
    scales: {
      x: { ticks: { color: axisColor, font: { size: 10 } }, grid: { color: gridColor }, border: { color: gridColor } },
      yRoas: { type: 'linear' as const, position: 'left' as const, ticks: { color: roasLineColor, font: { size: 10 }, callback: (v: unknown) => `${v}%` }, grid: { color: gridColor }, border: { color: gridColor } },
      ySpend: { type: 'linear' as const, position: 'right' as const, ticks: { color: spendLineColor, font: { size: 10 }, callback: (v: unknown) => `$${Number(v).toLocaleString('en-US', { notation: 'compact' })}` }, grid: { drawOnChartArea: false }, border: { color: gridColor } },
    },
  };
  return (
    <Card>
      <div className="mb-3">
        <h4 className="text-section-heading text-text">Ad Network Performance</h4>
        <p className="text-micro text-text-tertiary">{rangeLabel}</p>
      </div>
      <div style={{ height: '220px' }}><Line data={chartData} options={options} /></div>
    </Card>
  );
}

interface PublisherAggregate {
  publisher: string;
  sends: number;
  spend: number;
  fundedDollars: number;
  starts: number;
  traffic: number;
  avgRoas: number;
}

export default function PartnershipsTab({ dateRange = 'last_30d', customStart = '', customEnd = '', accountId = '', accountName = '', onOpenPublisherInDIS }: PartnershipsTabProps) {
  const [allRows, setAllRows]   = useState<PartnershipRow[]>([]);
  const [loading, setLoading]   = useState(true);
  const [error, setError]       = useState('');

  // TODO: restore Content Intelligence when headline data is available. The AI agent handles content analysis instead.
  // const [insights, setInsights] = useState('');
  // const [insLoading, setInsLoading] = useState(false);

  // TODO: restore digest generation — parked for later.
  // const [digestOpen, setDigestOpen] = useState(false);
  // const [digestRange, setDigestRange] = useState<'7d' | '30d' | 'custom'>('7d');
  // const [digestStart, setDigestStart] = useState('');
  // const [digestEnd, setDigestEnd] = useState('');
  // const [digestStatus, setDigestStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  // const [digestHtmlUrl, setDigestHtmlUrl] = useState<string | null>(null);
  // const [digestError, setDigestError] = useState('');

  // Send Log state — Publisher and Send Category are multi-select with an Include/Exclude
  // mode (Looker/Google-dashboard style): empty array = no filtering on that dimension;
  // Include shows only the selected values, Exclude shows everything but them. 'uncategorized'
  // is a synthetic value in selectedSendCategories standing in for "no send_category".
  const [selectedPublishers, setSelectedPublishers] = useState<string[]>([]);
  const [publisherFilterMode, setPublisherFilterMode] = useState<'include' | 'exclude'>('include');
  const [selectedSendCategories, setSelectedSendCategories] = useState<string[]>([]);
  const [sendCategoryFilterMode, setSendCategoryFilterMode] = useState<'include' | 'exclude'>('include');
  const [logSort, setLogSort] = useState<{ col: LogSortCol; dir: 'desc' | 'asc'; cycle: 1 | 2 } | null>(null);
  const [logSearch, setLogSearch] = useState('');
  const [modalRow, setModalRow] = useState<PartnershipRow | null>(null);
  const [groupByPublisher, setGroupByPublisher] = useState(false);

  // ── URL deep-linking (pp_* params, via the shared UrlState layer — lib/urlState.ts) ────────
  // Each filter restores once on mount (never a lazy initializer) and pushes its own changes
  // back to the URL. Publisher/Send Category encode BOTH the selected list and the
  // include/exclude mode into one param: a leading `!` marks exclude, values are comma-joined
  // (publisher/category names in this dataset never contain commas — same assumption
  // Pacing's channel_status already makes for its own comma-joined param).
  const { setValue: setPpPublisherParam } = useDeepLink('pp_publisher', raw => {
    const exclude = raw.startsWith('!');
    const list = (exclude ? raw.slice(1) : raw).split(',').map(s => s.trim()).filter(Boolean);
    if (list.length > 0) { setSelectedPublishers(list); setPublisherFilterMode(exclude ? 'exclude' : 'include'); }
  });
  useEffect(() => {
    setPpPublisherParam(selectedPublishers.length > 0 ? (publisherFilterMode === 'exclude' ? '!' : '') + selectedPublishers.join(',') : null);
  }, [selectedPublishers, publisherFilterMode]); // eslint-disable-line react-hooks/exhaustive-deps

  const { setValue: setPpCategoryParam } = useDeepLink('pp_category', raw => {
    const exclude = raw.startsWith('!');
    const list = (exclude ? raw.slice(1) : raw).split(',').map(s => s.trim()).filter(Boolean);
    if (list.length > 0) { setSelectedSendCategories(list); setSendCategoryFilterMode(exclude ? 'exclude' : 'include'); }
  });
  useEffect(() => {
    setPpCategoryParam(selectedSendCategories.length > 0 ? (sendCategoryFilterMode === 'exclude' ? '!' : '') + selectedSendCategories.join(',') : null);
  }, [selectedSendCategories, sendCategoryFilterMode]); // eslint-disable-line react-hooks/exhaustive-deps

  const { setValue: setPpSearchParam } = useDeepLink('pp_search', raw => setLogSearch(raw));
  useEffect(() => {
    setPpSearchParam(logSearch || null);
  }, [logSearch]); // eslint-disable-line react-hooks/exhaustive-deps

  const { setValue: setPpSortParam } = useDeepLink('pp_sort', raw => {
    const parts = raw.split('_');
    if (parts.length !== 3) return;
    const [col, dir, cycleRaw] = parts;
    const validCol = col === 'date' || SEND_LOG_COLUMNS.some(c => c.key === col);
    if (!validCol || (dir !== 'asc' && dir !== 'desc')) return;
    const cycle = cycleRaw === '2' ? 2 : 1;
    setLogSort({ col: col as LogSortCol, dir, cycle });
  });
  useEffect(() => {
    setPpSortParam(logSort ? `${logSort.col}_${logSort.dir}_${logSort.cycle}` : null);
  }, [logSort]); // eslint-disable-line react-hooks/exhaustive-deps

  const { setValue: setPpGroupParam } = useDeepLink('pp_group', raw => { if (raw === '1') setGroupByPublisher(true); });
  useEffect(() => {
    setPpGroupParam(groupByPublisher ? '1' : null);
  }, [groupByPublisher]); // eslint-disable-line react-hooks/exhaustive-deps

  // Content Analysis data (from PDF pipeline)
  const [contentRows, setContentRows] = useState<ContentAnalysisRow[]>([]);

  // Resizable column widths (persisted to localStorage)
  const [colWidths, setColWidths] = useState<Record<string, number>>(() => {
    if (typeof window === 'undefined') return DEFAULT_COL_WIDTHS;
    try { const s = localStorage.getItem('sendlog_col_widths'); return s ? { ...DEFAULT_COL_WIDTHS, ...JSON.parse(s) } : DEFAULT_COL_WIDTHS; }
    catch { return DEFAULT_COL_WIDTHS; }
  });
  const resizeRef = useRef<{ col: string; startX: number; startW: number } | null>(null);

  const abortRef   = useRef<AbortController | null>(null);
  const hasFetched = useRef(false);

  // Single scroll container for the Send Log grid — both axes, one native scrollbar each.
  // (Previously mirrored a separate top/bottom scrollbar div via a scroll-sync effect; that's
  // what produced the double-horizontal-scrollbar bug, so it's gone rather than fixed in place.)
  const tableWrapRef = useRef<HTMLDivElement>(null);

  // Re-fetch when date range changes; spinner only on initial load
  useEffect(() => {
    if (!hasFetched.current) { setLoading(true); hasFetched.current = true; }
    setError('');
    fetch(`/api/partnerships?accountId=${encodeURIComponent(accountId ?? '')}`)
      .then(r => r.json())
      .then(d => { setAllRows(d.data ?? []); setLoading(false); })
      .catch(() => { setError('Failed to load partnerships data'); setLoading(false); });
  }, [dateRange, customStart, customEnd, accountId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fetch Content Analysis data once on mount
  useEffect(() => {
    fetch('/api/content-analysis')
      .then(r => r.json())
      .then(d => setContentRows(d.rows ?? []))
      .catch(() => {/* non-critical, fail silently */});
  }, []);

  // Parse any date string to ISO YYYY-MM-DD for cross-format matching
  const toIsoDate = (s: string): string => {
    if (!s) return '';
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
    if (m) {
      const yr = m[3].length === 2 ? 2000 + parseInt(m[3]) : parseInt(m[3]);
      return `${yr}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
    }
    const d = new Date(s);
    return isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
  };

  // Build lookup map: "isoDate|publisher_lower|placement_lower|issuer_lower" → ContentAnalysisRow
  // Issuer is included to prevent cross-issuer bleed when multiple issuers share the same
  // publisher/placement on the same date.
  const issuerLower = accountName.trim().toLowerCase();
  const contentMap = useMemo(() => {
    const map = new Map<string, ContentAnalysisRow>();
    for (const r of contentRows) {
      const key = `${toIsoDate(r.date)}|${r.publisher.toLowerCase()}|${r.placement.toLowerCase()}|${r.issuer.toLowerCase()}`;
      if (!map.has(key)) map.set(key, r);
    }
    return map;
  }, [contentRows]); // eslint-disable-line react-hooks/exhaustive-deps

  // Helper: look up a PartnershipRow in the content map, matching on issuer via fuzzy substring
  const lookupCaRow = (row: PartnershipRow): ContentAnalysisRow | null => {
    if (!issuerLower) return null;
    // Try exact issuer match first, then substring both ways
    const base = `${toIsoDate(row.date)}|${row.publisher.toLowerCase()}|${row.placement.toLowerCase()}`;
    for (const [key, val] of contentMap) {
      if (!key.startsWith(base + '|')) continue;
      const caIssuer = val.issuer.toLowerCase();
      if (caIssuer === issuerLower || caIssuer.includes(issuerLower) || issuerLower.includes(caIssuer)) {
        return val;
      }
    }
    return null;
  };

  // For a split send's modal: every captured content-analysis row for this send's date +
  // publisher + issuer, regardless of the sheet's per-variant placement text (which differs
  // per side, e.g. "... - Half Send A" vs "... - Half Send B"). The modal pairs these to
  // Looker's own variants (row.variants) by normalized label — see shortVariantLabel below.
  const lookupVariantCaRows = (row: PartnershipRow): ContentAnalysisRow[] => {
    if (!issuerLower) return [];
    const iso = toIsoDate(row.date);
    return contentRows.filter(r => {
      if (toIsoDate(r.date) !== iso) return false;
      if (r.publisher.toLowerCase() !== row.publisher.toLowerCase()) return false;
      const caIssuer = r.issuer.toLowerCase();
      return caIssuer === issuerLower || caIssuer.includes(issuerLower) || issuerLower.includes(caIssuer);
    });
  };

  // Reset publisher/category filters + search when date range ACTUALLY changes — compares
  // against the last-seen value rather than a "have I mounted yet" boolean flag, because a
  // boolean flag breaks under React Strict Mode's dev-only double-invoke-on-mount (effect
  // runs, flips the flag, "cleanup" runs, effect runs AGAIN — the second run sees the flag
  // already flipped and resets anyway). A value comparison is invocation-count-proof: it only
  // fires on a genuine transition, so it can't wipe out what the pp_publisher/pp_category/
  // pp_search deep-link restores above just set from the URL before the user ever touched the
  // date range.
  const lastDateKeyRef = useRef(`${dateRange}|${customStart}|${customEnd}`);
  useEffect(() => {
    const key = `${dateRange}|${customStart}|${customEnd}`;
    if (lastDateKeyRef.current === key) return;
    lastDateKeyRef.current = key;
    setSelectedPublishers([]);
    setPublisherFilterMode('include');
    setSelectedSendCategories([]);
    setSendCategoryFilterMode('include');
    setLogSearch('');
    if (abortRef.current) { abortRef.current.abort(); abortRef.current = null; }
  }, [dateRange, customStart, customEnd]);

  // Date-filtered rows
  const filtered = useMemo(() =>
    filterByRange(allRows, dateRange, customStart, customEnd),
    [allRows, dateRange, customStart, customEnd]
  );

  // Publisher filter options from filtered rows
  const publishersInPeriod = useMemo(() =>
    Array.from(new Set(filtered.map(r => r.publisher))).sort(),
    [filtered]
  );

  // Send Category filter options — derived from whatever values are actually present in the
  // filtered (date-range) period, never hardcoded, since Looker's send_category is a free-form
  // dimension that can gain/lose values over time. hasUncategorized tracks whether any row in
  // the period has no category, so that option only appears when it's actually meaningful.
  const { sendCategoriesInPeriod, hasUncategorizedInPeriod } = useMemo(() => {
    const set = new Set<string>();
    let hasUncategorized = false;
    for (const r of filtered) {
      const c = (r.sendCategory ?? '').trim();
      if (c) set.add(c); else hasUncategorized = true;
    }
    return { sendCategoriesInPeriod: Array.from(set).sort(), hasUncategorizedInPeriod: hasUncategorized };
  }, [filtered]);

  // Apply publisher + send-category filters — each is Include (show only selected) or
  // Exclude (show everything but selected); empty selection never filters, in either mode.
  const displayRows = useMemo(() =>
    filtered.filter(r => {
      if (selectedPublishers.length > 0) {
        const isSelected = selectedPublishers.includes(r.publisher);
        if (publisherFilterMode === 'include' ? !isSelected : isSelected) return false;
      }
      if (selectedSendCategories.length > 0) {
        const cat = (r.sendCategory ?? '').trim();
        const key = cat || 'uncategorized';
        const isSelected = selectedSendCategories.includes(key);
        if (sendCategoryFilterMode === 'include' ? !isSelected : isSelected) return false;
      }
      return true;
    }),
    [filtered, selectedPublishers, publisherFilterMode, selectedSendCategories, sendCategoryFilterMode]
  );

  // Sort Send Log — null = date desc (default)
  const sorted = useMemo(() => {
    const base = [...displayRows];
    const dateMs = (r: PartnershipRow) => parseRowDate(r.date)?.getTime() ?? 0;
    if (!logSort || logSort.col === 'date') {
      const dir = logSort?.dir === 'asc' ? 1 : -1; // default desc (newest first)
      return base.sort((a, b) => (dateMs(a) - dateMs(b)) * dir);
    }
    const dir = logSort.dir === 'desc' ? -1 : 1;
    const col = SEND_LOG_COLUMNS.find(c => c.key === logSort.col);
    if (!col) return base; // unreachable — logSort.col is always 'date' | SendLogColumnKey
    // getValue() returning null means "no data" (safeDiv's zero-denominator case, or a
    // Looker-native field with no underlying volume) — sorts to the bottom regardless of
    // direction, same as the original cpVal helper this generalizes.
    const val = (r: PartnershipRow) => { const v = col.getValue(r); return v === null ? (dir < 0 ? Infinity : -Infinity) : v; };
    return base.sort((a, b) => (val(a) - val(b)) * dir);
  }, [displayRows, logSort]);

  // Apply keyword search across Send Log (including content analysis fields)
  const searchFiltered = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    if (!q) return sorted;
    return sorted.filter(row => {
      const ca = lookupCaRow(row);
      return (
        row.publisher.toLowerCase().includes(q) ||
        (row.placement ?? '').toLowerCase().includes(q) ||
        (ca?.angle ?? '').toLowerCase().includes(q) ||
        (ca?.tone ?? '').toLowerCase().includes(q) ||
        (ca?.placementText ?? '').toLowerCase().includes(q)
      );
    });
  }, [sorted, logSearch, contentMap, issuerLower]); // eslint-disable-line react-hooks/exhaustive-deps

  // Single source of truth for "what's actually visible in the Send Log right now" — date
  // range, publisher filter, and search all apply through `searchFiltered` already. In grouped-
  // by-publisher mode the publisher/search controls are hidden (there's nothing left to narrow
  // beyond the date range), so the table falls back to `filtered`. The KPI tiles and the Send
  // Log's own totals row both read from this exact set, so they can never disagree.
  const effectiveRows = groupByPublisher ? filtered : searchFiltered;

  // Sticky-column left offsets, derived from the (user-resizable) identifier widths — Publisher
  // sits right of Date, Placement right of both. Recomputed on every resize automatically since
  // it just reads colWidths directly, no separate state to keep in sync.
  const stickyLeft = { date: 0, publisher: colWidths.date, placement: colWidths.date + colWidths.publisher };
  const identifiersWidth = stickyLeft.placement + colWidths.placement;
  const metricsWidth = SEND_LOG_COLUMNS.reduce((s, c) => s + c.width, 0);
  // Send Category is a normal scrolling column (not frozen) — its width sits outside both the
  // frozen identifiersWidth and the 19-metric metricsWidth, so it needs its own term here.
  const totalTableWidth = identifiersWidth + colWidths.sendCategory + metricsWidth;

  // KPI totals — same computation, same input, as the Send Log's own grand-total row below.
  // Derived figures (ROAS) are recalculated from the summed raw totals, never averaged from
  // per-row values (see computeSendLogTotals).
  const sendLogTotals = useMemo(() => computeSendLogTotals(effectiveRows), [effectiveRows]);
  const totalSpend       = sendLogTotals.spend ?? 0;
  const totalFunded      = sendLogTotals.fundedDollars ?? 0;
  const totalTraffic     = sendLogTotals.traffic ?? 0;
  const totalStarts      = sendLogTotals.starts ?? 0;
  const totalTofuAmount  = sendLogTotals.tofuAmount ?? 0;
  const totalFundedCount = sendLogTotals.funded ?? 0;
  const overallRoas      = sendLogTotals.roas ?? 0;

  // KPI tile count-up — animates each tile's displayed number from its previous value to the
  // new one (on load AND whenever filters/date range change the totals above), --motion-medium.
  // Feeds the fractional mid-flight number straight into the same fmtC/fmtN/fmtP formatters the
  // final value already uses (all Math.round-based), so there's no separate rounding step and
  // no float artifacts, mid-count or at rest.
  const totalSpendAnim       = useCountUp(totalSpend);
  const totalFundedAnim      = useCountUp(totalFunded);
  const totalTrafficAnim     = useCountUp(totalTraffic);
  const totalStartsAnim      = useCountUp(totalStarts);
  const totalTofuAmountAnim  = useCountUp(totalTofuAmount);
  const totalFundedCountAnim = useCountUp(totalFundedCount);
  const overallRoasAnim      = useCountUp(overallRoas);

  // Remounts the KPI tile block (and therefore replays its .mp-entrance stagger) whenever a
  // filter genuinely changes the totals above — every input computeSendLogTotals' source
  // (effectiveRows) actually depends on. Deliberately NOT keyed on the animated *Anim values
  // themselves, which change every animation frame — only on the filter inputs.
  const kpiEntranceKey = [
    dateRange, customStart, customEnd,
    selectedPublishers.join(','), publisherFilterMode,
    selectedSendCategories.join(','), sendCategoryFilterMode,
    groupByPublisher, logSearch,
  ].join('|');

  // Publisher aggregates — used for grouped Send Log view and Top Publishers sidebar
  const publisherAggregates = useMemo(() => {
    const map = new Map<string, { sends: number; spend: number; fundedDollars: number; starts: number; traffic: number }>();
    for (const r of filtered) {
      if (!map.has(r.publisher)) map.set(r.publisher, { sends: 0, spend: 0, fundedDollars: 0, starts: 0, traffic: 0 });
      const p = map.get(r.publisher)!;
      p.sends++; p.spend += r.spend; p.fundedDollars += r.fundedDollars;
      p.starts += r.starts ?? 0; p.traffic += r.traffic ?? 0;
    }
    return Array.from(map.entries()).map(([publisher, d]) => ({
      publisher,
      sends: d.sends,
      spend: d.spend,
      fundedDollars: d.fundedDollars,
      starts: d.starts,
      traffic: d.traffic,
      avgRoas: d.spend > 0 ? (d.fundedDollars / d.spend) * 100 : 0,
    })).sort((a, b) => b.avgRoas - a.avgRoas);
  }, [filtered]);


  // Send Log sort — date: asc→desc→reset; metrics: desc→asc→reset
  const handleLogSort = (col: LogSortCol) => {
    setLogSort(prev => {
      if (col === 'date') {
        if (!prev || prev.col !== 'date') return { col: 'date', dir: 'asc', cycle: 1 };
        if (prev.cycle === 1) return { col: 'date', dir: 'desc', cycle: 2 };
        return null;
      }
      if (!prev || prev.col !== col) return { col, dir: 'desc', cycle: 1 };
      if (prev.cycle === 1) return { col, dir: 'asc', cycle: 2 };
      return null;
    });
  };

  const logSortArrow = (col: LogSortCol) => {
    // Date column: when null (default) show ↓ since default is date desc
    if (col === 'date') {
      if (!logSort || logSort.col !== 'date') return <span className="text-text-tertiary ml-0.5">↓</span>;
      return <span className="text-accent ml-0.5">{logSort.dir === 'asc' ? '↑' : '↓'}</span>;
    }
    if (!logSort || logSort.col !== col) return <span className="text-text-tertiary ml-0.5">↕</span>;
    return <span className="text-accent ml-0.5">{logSort.dir === 'desc' ? '↓' : '↑'}</span>;
  };

  function startResize(col: string, e: React.MouseEvent) {
    e.preventDefault();
    resizeRef.current = { col, startX: e.clientX, startW: colWidths[col] ?? 100 };
    const onMove = (ev: MouseEvent) => {
      if (!resizeRef.current) return;
      const { col: c, startX, startW } = resizeRef.current;
      const newW = Math.max(48, startW + (ev.clientX - startX));
      setColWidths(prev => { const next = { ...prev, [c]: newW }; localStorage.setItem('sendlog_col_widths', JSON.stringify(next)); return next; });
    };
    const onUp = () => { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp); resizeRef.current = null; };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }

  // TODO: restore Content Intelligence when headline data is available. The AI agent handles content analysis instead.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const generateInsights = useCallback(async (force = false) => { void force; /* commented out */ }, []);
  /*
  const _generateInsights_DISABLED = useCallback(async (force = false) => {
    if (filtered.length === 0) return;
    const cacheKey = `${dateRange}|${customStart}|${customEnd}|${filtered.map(r => r.headline).join('|').slice(0, 200)}`;
    if (!force && insightsCache[cacheKey]) { setInsights(insightsCache[cacheKey]); return; }

    if (abortRef.current) abortRef.current.abort();
    abortRef.current = new AbortController();
    setInsLoading(true);
    setInsights('');

    // Check how many filtered rows have content analysis data with placement text
    const enrichedRows = filtered.filter(r => {
      const ca = contentMap.get(`${r.date}|${r.publisher}`);
      return ca?.placementText && ca.placementText.trim().length > 0;
    });
    const useRichPrompt = enrichedRows.length >= 10;

    let dataStr: string;
    let systemPrompt: string;

    if (useRichPrompt) {
      dataStr = filtered.map(r => {
        const ca = contentMap.get(`${r.date}|${r.publisher}`);
        const base = `Publisher: ${r.publisher} | Headline: "${r.headline}" | ROAS: ${r.roas.toFixed(0)}% | Spend: $${Math.round(r.spend).toLocaleString('en-US')} | Funded $: $${Math.round(r.fundedDollars).toLocaleString('en-US')}`;
        if (!ca) return base;
        return `${base} | Angle: ${ca.angle} | Tone: ${ca.tone} | Placement Text: ${ca.placementText.slice(0, 300)}`;
      }).join('\n\n');
      systemPrompt = `Analyze these newsletter partnership results including full placement text, content angles, tones, and ROAS data. Identify 3 distinct content intelligence insights that would help a partnerships team brief future placements. For each insight cover: the pattern observed, why it works or doesn't, and a specific actionable recommendation. Reference actual angles, tones, and ROAS figures. No markdown, no hashtags, no preamble.

Return exactly 3 insights in this format for each:
Pattern: [one sentence describing the content pattern observed]
Why: [one sentence on why this approach works or doesn't based on the data]
Recommendation: [one specific actionable recommendation for future placements]

Rules: No markdown. No hashtags. No preamble. Each insight must be different. Reference specific ROAS numbers, tones, or angle types from the data.`;
    } else {
      dataStr = filtered.map(r =>
        `Publisher: ${r.publisher} | Headline: "${r.headline}" | ROAS: ${r.roas.toFixed(0)}% | Spend: $${Math.round(r.spend).toLocaleString('en-US')} | Funded $: $${Math.round(r.fundedDollars).toLocaleString('en-US')}`
      ).join('\n');
      systemPrompt = `Analyze these newsletter partnership results and identify 3 distinct headline patterns that explain performance differences. Each pattern must be different — do not repeat the same theme, publisher, or angle across cards. Focus on what makes headlines work or fail: specificity, urgency, curiosity, celebrity/authority, dollar figures, future vs present framing, question vs statement format.

Return exactly 3 patterns in this format for each:
Pattern: [one sentence describing the pattern]
Why: [one sentence on why it works or doesn't]
Recommendation: [one specific actionable recommendation]

Rules: No markdown. No hashtags. No preamble. Each pattern must reference a different headline. Patterns must be actionable — a media buyer should be able to use them to brief a future placement.`;
    }

    try {
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: abortRef.current.signal,
        body: JSON.stringify({
          adSets: [],
          thresholds: {},
          systemPromptOverride: systemPrompt,
          messages: [{ role: 'user', content: dataStr }],
          _useRichPrompt: useRichPrompt, // carried through for cache key awareness
        }),
      });
      const reader = res.body?.getReader();
      if (!reader) throw new Error('No body');
      const dec = new TextDecoder();
      let acc = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        acc += dec.decode(value, { stream: true });
        setInsights(acc);
      }
      insightsCache[cacheKey] = acc;
    } catch (err) {
      if ((err as Error).name !== 'AbortError') setInsights('Unable to generate insights.');
    } finally { setInsLoading(false); }
  }, [filtered, dateRange, customStart, customEnd, contentMap]); // eslint-disable-line react-hooks/exhaustive-deps
  */

  // TODO: restore digest generation — parked for later.
  // const handleGenerateDigest = async () => { ... };

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map(i => <SkeletonKPITile key={i} />)}
        </div>
        <Card padding="none">
          {[0, 1, 2, 3, 4, 5].map(i => <SkeletonSendLogRow key={i} />)}
        </Card>
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-negative/10 border border-negative/30 rounded-[var(--radius)] px-4 py-3 text-negative text-body">{error}</div>
    );
  }

  // Grouped-by-publisher table columns
  const canNav = !!onOpenPublisherInDIS;
  const publisherColumns: DataTableColumn<PublisherAggregate>[] = [
    {
      key: 'publisher',
      header: 'Publisher',
      render: p => (
        <span className="flex items-center gap-1.5">
          {p.publisher}
          {canNav && <span className="text-text-tertiary opacity-0 group-hover:opacity-100 transition-opacity">→ View in Newsletter Library</span>}
        </span>
      ),
    },
    { key: 'sends', header: 'Sends', numeric: true, render: p => p.sends },
    { key: 'spend', header: 'Spend', numeric: true, render: p => fmtC(p.spend) },
    { key: 'avgRoas', header: 'Avg ROAS', numeric: true, render: p => <span className={`font-semibold ${roasColor(p.avgRoas)}`}>{fmtP(p.avgRoas)}</span> },
    { key: 'fundedDollars', header: 'Funded $', numeric: true, render: p => fmtC(p.fundedDollars) },
    { key: 'starts', header: 'Starts', numeric: true, render: p => p.starts > 0 ? fmtN(p.starts) : '—' },
    { key: 'traffic', header: 'Traffic', numeric: true, render: p => p.traffic > 0 ? fmtN(p.traffic) : '—' },
  ];

  return (
    <div className="space-y-6">

      {/* Header */}
      <PageHeader title="Placement Performance" subtitle="Send performance and trends across all placements" />

      {/* Partnership Performance chart */}
      {filtered.length >= 2 && (() => {
        const today = new Date();
        const mtdLabel = `${today.getMonth() + 1}/1 — ${today.getMonth() + 1}/${today.getDate()}`;
        const rangeLabel = dateRange === 'last_7d' ? 'Last 7 Days'
          : dateRange === 'last_14d' ? 'Last 14 Days'
          : dateRange === 'mtd' ? `MTD (${mtdLabel})`
          : dateRange === 'ytd' ? `YTD ${today.getFullYear()}`
          : dateRange === 'custom' && customStart && customEnd ? `${customStart} — ${customEnd}`
          : 'Last 30 Days';
        return (
          <PartnershipsTrendChart
            rows={filtered}
            dateRange={dateRange}
            customStart={customStart ?? ''}
            customEnd={customEnd ?? ''}
            rangeLabel={rangeLabel}
          />
        );
      })()}

      {/* KPI tiles — ordered to match the Send Log's own column order (Totals group, then
          ROAS): Spend/Traffic/Starts, then TOFU $/Funded/Funded $, then ROAS alone as the
          full-width hero tile. Each tile's number counts up (useCountUp above) on every render
          of this block. The block itself is keyed on the active filters so a genuine filter
          change remounts it — a fresh mount is what replays the .mp-entrance fade+slide-up
          stagger; without this the 7 tiles are permanent DOM nodes that would only ever
          animate in once, on first load. */}
      <div key={kpiEntranceKey} className="space-y-2">
        <div className="grid grid-cols-3 gap-2">
          <KPITile className="mp-entrance" style={{ animationDelay: '0ms' }} label="Spend" value={fmtC(totalSpendAnim)} />
          <KPITile className="mp-entrance" style={{ animationDelay: '30ms' }} label="Traffic" value={fmtN(totalTrafficAnim)} />
          <KPITile className="mp-entrance" style={{ animationDelay: '60ms' }} label="Starts" value={fmtN(totalStartsAnim)} />
        </div>
        <div className="grid grid-cols-3 gap-2">
          <KPITile className="mp-entrance" style={{ animationDelay: '90ms' }} label="TOFU $" value={totalTofuAmount > 0 ? fmtC(totalTofuAmountAnim) : '—'} />
          <KPITile className="mp-entrance" style={{ animationDelay: '120ms' }} label="Funded" value={fmtN(totalFundedCountAnim)} />
          <KPITile className="mp-entrance" style={{ animationDelay: '150ms' }} label="Funded $" value={fmtC(totalFundedAnim)} />
        </div>
        <div className="grid grid-cols-3 gap-2">
          <KPITile className="mp-entrance col-span-3" style={{ animationDelay: '180ms' }} label="ROAS" value={fmtP(overallRoasAnim)} valueClassName={roasColor(overallRoas)} />
        </div>
      </div>

      {/* TODO: restore Content Intelligence when headline data is available. The AI agent handles content analysis instead. */}

      {/* Send Log */}
      <div>
        <h3 className="text-section-heading text-text">Send Log</h3>
        <p className="text-micro text-text-tertiary mt-0.5">
          {groupByPublisher
            ? `${publisherAggregates.length} publishers in selected period`
            : logSearch.trim()
              ? `Showing ${searchFiltered.length} of ${displayRows.length} sends`
              : `${displayRows.length} sends${selectedPublishers.length > 0 ? ` · ${publisherFilterMode === 'exclude' ? 'excluding ' : ''}${selectedPublishers.join(', ')}` : ' in selected period'}`}
        </p>
      </div>

      {/* Send Log controls — one filter row: the group toggle, publisher select
          (individual-row mode), and search (individual-row mode) */}
      <ControlStrip>
        <Tab active={groupByPublisher} onClick={() => setGroupByPublisher(g => !g)}>
          Group by Publisher
        </Tab>
        {!groupByPublisher && publishersInPeriod.length > 1 && (
          <MultiSelectFilter
            options={publishersInPeriod}
            selected={selectedPublishers}
            onChangeSelected={setSelectedPublishers}
            mode={publisherFilterMode}
            onChangeMode={setPublisherFilterMode}
            emptyLabel="All Publishers"
            searchPlaceholder={publishersInPeriod.length > 8 ? 'Search publishers…' : undefined}
          />
        )}
        {!groupByPublisher && (sendCategoriesInPeriod.length > 0 || hasUncategorizedInPeriod) && (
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
        {!groupByPublisher && (
          <div className="relative flex-1 min-w-[200px]">
            <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-text-tertiary pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
            <input
              type="text"
              value={logSearch}
              onChange={e => setLogSearch(e.target.value)}
              placeholder="Search placements, publishers…"
              className="w-full bg-surface-raised border border-border rounded-[var(--radius-sm)] pl-8 pr-8 py-1.5 text-body text-text placeholder-text-tertiary focus:outline-none focus:border-accent"
            />
            {logSearch && (
              <button
                onClick={() => setLogSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-tertiary hover:text-text transition-colors text-body leading-none"
              >×</button>
            )}
          </div>
        )}
      </ControlStrip>

      {groupByPublisher ? (
        /* Grouped: publisher-level aggregates */
        <DataTable
          columns={publisherColumns}
          rows={publisherAggregates}
          rowKey={p => p.publisher}
          onRowClick={canNav ? (p => onOpenPublisherInDIS!(p.publisher)) : undefined}
          entranceStagger
        />
      ) : (
        <Card padding="none">
          {displayRows.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-text-tertiary gap-2">
              <p className="text-body font-medium text-text-secondary">No sends in this date range</p>
              <p className="text-micro">Try a wider date range</p>
            </div>
          ) : searchFiltered.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-text-tertiary gap-2">
              <p className="text-body font-medium text-text-secondary">No sends match &ldquo;{logSearch}&rdquo;</p>
              <Button variant="ghost" className="text-micro" onClick={() => setLogSearch('')}>Clear search</Button>
            </div>
          ) : (
            // Single scroll container, both axes — one native scrollbar per axis (no more
            // separate top/bottom mirror divs, which is what produced two horizontal
            // scrollbars). Bounded height means the horizontal scrollbar sits at a fixed,
            // always-reachable position at the bottom of THIS box regardless of row count —
            // Google Sheets behavior — instead of at the bottom of the whole page.
            // w-fit + max-w-full: the scroll container hugs the table's actual rendered width
            // (identifiersWidth + metricsWidth) instead of always stretching to the Card's full
            // available width. Without this, whenever the table is narrower than the page (e.g.
            // after the trailing chevron column was removed), the container stayed page-wide and
            // the leftover space showed up as dead gutter between the last column and the
            // vertical scrollbar. max-w-full still lets it shrink to the viewport and scroll
            // horizontally when the table IS wider than the page.
            <div ref={tableWrapRef} className="thick-scrollbar overflow-auto max-h-[70vh] w-fit max-w-full">
              <table className="text-body" style={{ width: totalTableWidth, tableLayout: 'fixed', borderCollapse: 'separate', borderSpacing: 0 }}>
                {/* Explicit per-column widths via colgroup — with a spanning banner row as the
                    table's first row, table-layout:fixed has no single-column width to read
                    from row 1, which let rendered column widths drift out of sync with the
                    sticky `left` offsets computed below (the Placement-column-shifts bug).
                    colgroup is unambiguous regardless of header row spans. */}
                <colgroup>
                  <col style={{ width: colWidths.date }} />
                  <col style={{ width: colWidths.publisher }} />
                  <col style={{ width: colWidths.placement }} />
                  <col style={{ width: colWidths.sendCategory }} />
                  {SEND_LOG_COLUMNS.map(col => <col key={col.key} style={{ width: col.width }} />)}
                </colgroup>
                {/* The whole <thead> sticks as ONE unit (rather than each row computing its own
                    `top` offset independently) — the two header rows are then guaranteed to sit
                    flush against each other with zero seam, regardless of the banner row's actual
                    rendered height. A hardcoded per-row offset drifted from the real height by a
                    pixel or two, which is what let body content bleed through the gap. An explicit
                    background here is the only thing masking rows scrolling up underneath. */}
                <thead style={{ position: 'sticky', top: 0, zIndex: 20 }} className="bg-surface-raised">
                  {/* Category banner row — mirrors the source dashboard's grouped header. The
                      frozen identifier columns sit under one "Send" banner; each metric group
                      gets its own spanning cell with a separator after it. Only the left-frozen
                      "Send" cell needs its own `position: sticky` (for the horizontal freeze) —
                      vertical stickiness now comes from the <thead> itself. */}
                  <tr className="bg-surface-raised text-text-secondary font-semibold">
                    <th
                      colSpan={3}
                      style={{ position: 'sticky', left: 0, zIndex: 21, width: identifiersWidth }}
                      className="bg-surface-raised text-left px-4 py-2 text-label uppercase border-b border-r-2 border-border border-r-border-strong"
                    >
                      Send
                    </th>
                    {/* Blank banner cell over the Send Category column — it isn't part of the
                        "Send" identifier group (that's frozen-only now) and isn't one of the 19
                        metric columns' groups either, so it gets no label here. */}
                    <th className="bg-surface-raised border-b border-border" />
                    {SEND_LOG_GROUPS.map((g, gi) => (
                      <th
                        key={g.name}
                        colSpan={g.count}
                        className={`bg-surface-raised text-center px-3 py-2 text-label uppercase border-b border-border ${gi < SEND_LOG_GROUPS.length - 1 ? 'border-r' : ''}`}
                      >
                        {g.name}
                      </th>
                    ))}
                  </tr>
                  {/* Column-label row */}
                  <tr className="bg-surface-raised text-text-secondary font-medium">
                    <th
                      onClick={() => handleLogSort('date')}
                      style={{ width: colWidths.date, position: 'sticky', left: stickyLeft.date, zIndex: 21 }}
                      className="bg-surface-raised text-left px-4 py-2.5 text-label uppercase cursor-pointer hover:text-text select-none whitespace-nowrap border-b border-r border-border"
                    >
                      <span className="inline-flex items-center whitespace-nowrap">Date {logSortArrow('date')}</span>
                      <div onMouseDown={e => startResize('date', e)} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-accent/30 z-10" />
                    </th>
                    <th
                      style={{ width: colWidths.publisher, position: 'sticky', left: stickyLeft.publisher, zIndex: 21 }}
                      className="bg-surface-raised text-left px-3 py-2.5 text-label uppercase select-none whitespace-nowrap border-b border-r border-border"
                    >
                      Publisher
                      <div onMouseDown={e => startResize('publisher', e)} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-accent/30 z-10" />
                    </th>
                    <th
                      style={{ width: colWidths.placement, position: 'sticky', left: stickyLeft.placement, zIndex: 21 }}
                      className="bg-surface-raised text-left px-3 py-2.5 text-label uppercase select-none whitespace-nowrap border-b border-r-2 border-border border-r-border-strong"
                      title="Placement name — hover any truncated row value below for the full text"
                    >
                      Placement
                      <div onMouseDown={e => startResize('placement', e)} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-accent/30 z-10" />
                    </th>
                    {/* First scrollable column — not frozen, just a normal column immediately
                        after the frozen Placement, so category context reads before the metrics. */}
                    <th
                      style={{ width: colWidths.sendCategory }}
                      className="relative bg-surface-raised text-center px-3 py-2.5 text-label uppercase select-none whitespace-nowrap border-b border-border"
                    >
                      Send Category
                      <div onMouseDown={e => startResize('sendCategory', e)} className="absolute right-0 top-0 h-full w-2 cursor-col-resize hover:bg-accent/30 z-10" />
                    </th>
                    {SEND_LOG_COLUMNS.map((col, i) => {
                      const isLast = i === SEND_LOG_COLUMNS.length - 1;
                      return (
                        <th
                          key={col.key}
                          onClick={() => handleLogSort(col.key)}
                          // Faint inter-column divider on every column now, not just group
                          // boundaries — same --border token/weight as the horizontal row
                          // dividers, so the grid reads as one consistent, understated whole.
                          className={`relative bg-surface-raised text-center py-2.5 text-label uppercase cursor-pointer hover:text-text select-none whitespace-nowrap border-b border-r border-border ${isLast ? 'pl-3 pr-5' : 'px-3'}`}
                        >
                          <span className="inline-flex items-center justify-center gap-1 whitespace-nowrap">
                            {col.tooltip ? (
                              <span className="relative group/thcol">
                                {col.label}
                                <span className="absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 z-50 invisible group-hover/thcol:visible opacity-0 group-hover/thcol:opacity-100 transition-opacity duration-150 pointer-events-none whitespace-nowrap bg-surface-raised border border-border rounded-[var(--radius-sm)] px-2.5 py-1.5 text-micro text-text shadow-xl font-normal normal-case">
                                  {col.tooltip}
                                </span>
                              </span>
                            ) : col.label}
                            {logSortArrow(col.key)}
                          </span>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {searchFiltered.map((row, i) => {
                    const rowKey = `${row.date}|${row.publisher}|${row.placement}|${i}`;
                    // Sticky cells need an explicit, opaque background — a sticky cell's own
                    // background is the only thing masking the metric columns of ITS OWN row
                    // sliding underneath during horizontal scroll; the <tr>'s background does
                    // not paint through to cover that on its own.
                    const stickyBg = 'bg-surface group-hover:bg-surface-raised';

                    return (
                      <tr
                        key={rowKey}
                        style={{ transitionDuration: 'var(--motion-fast)', animationDelay: `${Math.min(i, 8) * 30}ms` }}
                        className="mp-entrance transition-colors align-middle cursor-pointer group hover:bg-surface-raised"
                        onClick={() => setModalRow(row)}
                      >
                        <td style={{ position: 'sticky', left: stickyLeft.date, zIndex: 10 }} className={`px-4 py-3.5 text-text-secondary whitespace-nowrap overflow-hidden text-ellipsis border-b border-r border-border ${stickyBg}`}>{row.date}</td>
                        <td style={{ position: 'sticky', left: stickyLeft.publisher, zIndex: 10 }} className={`px-3 py-3.5 text-text font-medium overflow-hidden border-b border-r border-border ${stickyBg}`}>
                          <div className="truncate"><Highlight text={row.publisher} query={logSearch} /></div>
                        </td>
                        <td style={{ position: 'sticky', left: stickyLeft.placement, zIndex: 10 }} className={`px-3 py-3.5 text-text-secondary overflow-hidden border-b border-r-2 border-border border-r-border-strong ${stickyBg}`}>
                          <div className="truncate flex items-center gap-1.5" title={row.placement}>
                            <Highlight text={row.placement} query={logSearch} />
                            {row.variants && row.variants.length > 1 && (
                              <span
                                className="shrink-0 text-micro font-semibold px-1.5 py-0.5 rounded-full bg-accent-subtle text-accent"
                                title={`Split-tested — ${row.variants.length} variants`}
                              >
                                {row.variants.length === 2 ? 'A/B' : `${row.variants.length}V`}
                              </span>
                            )}
                          </div>
                        </td>
                        {/* Not frozen — a normal scrolling column, first after Placement. Single
                            neutral pill style regardless of which category it is: this is context
                            for the reader to interpret, not a signal the app is coloring/judging. */}
                        <td className="px-3 py-3.5 text-center overflow-hidden border-b border-border">
                          {row.sendCategory?.trim() ? (
                            <span
                              className="inline-block max-w-full truncate align-bottom text-micro font-medium px-1.5 py-0.5 rounded-full bg-surface-raised text-text-secondary"
                              title={row.sendCategory}
                            >
                              {row.sendCategory}
                            </span>
                          ) : (
                            <span className="text-micro text-text-tertiary">Uncategorized</span>
                          )}
                        </td>
                        {SEND_LOG_COLUMNS.map((col, ci) => {
                          const isLast = ci === SEND_LOG_COLUMNS.length - 1;
                          const value = col.getValue(row);
                          const colorCls = col.roas
                            ? (value === null ? 'text-text-tertiary' : roasColor(Math.round(value)))
                            : (col.primary ? 'text-text' : 'text-text-secondary');
                          return (
                            <td
                              key={col.key}
                              className={`text-center font-mono tabular-nums py-3.5 border-b border-r border-border ${isLast ? 'pl-3 pr-5' : 'px-3'} ${col.roas ? 'font-semibold' : ''} ${colorCls}`}
                            >
                              {fmtSendLogValue(col, value)}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
                {/* Grand-total row, pinned to the bottom of the scroll viewport — same
                    construction as the sticky <thead> above (a whole sticky section, not
                    per-row `top`/`bottom` offsets computed by hand), so it's frozen on both
                    axes: `position: sticky; bottom: 0` on the <tfoot> pins it vertically, and
                    the frozen identifier cell keeps its own `left: 0` sticky for the horizontal
                    freeze. Borders live on the cells, not the <tr> — under `border-collapse:
                    separate` (required for the sticky header not to bleed), a <tr>'s own border
                    never paints. z-index 20 matches the header's own sticky layer so body rows
                    scrolling underneath either edge are correctly covered by both. */}
                  <tfoot style={{ position: 'sticky', bottom: 0, zIndex: 20 }} className="bg-surface-raised">
                    <tr className="font-semibold">
                      <td
                        colSpan={3}
                        style={{ position: 'sticky', left: 0, zIndex: 21 }}
                        className="bg-surface-raised px-4 py-3.5 text-text border-t-2 border-r-2 border-t-border-strong border-r-border-strong"
                      >
                        Total
                      </td>
                      {/* Send Category has no meaningful total — left blank, same treatment as
                          the rest of this row otherwise. */}
                      <td className="bg-surface-raised px-3 py-3.5 border-t-2 border-t-border-strong" />
                      {SEND_LOG_COLUMNS.map((col, ci) => {
                        const isLast = ci === SEND_LOG_COLUMNS.length - 1;
                        const value = sendLogTotals[col.key];
                        const colorCls = col.roas
                          ? (value === null ? 'text-text-tertiary' : roasColor(Math.round(value)))
                          : 'text-text';
                        return (
                          <td
                            key={col.key}
                            className={`bg-surface-raised text-center font-mono tabular-nums py-3.5 border-t-2 border-t-border-strong border-r border-border ${isLast ? 'pl-3 pr-5' : 'px-3'} ${colorCls}`}
                          >
                            {fmtSendLogValue(col, value)}
                          </td>
                        );
                      })}
                    </tr>
                  </tfoot>
                </table>
            </div>
          )}
        </Card>
      )}

      {modalRow && (
        <SendDetailModal
          row={modalRow}
          caRow={lookupCaRow(modalRow)}
          variantCaRows={modalRow.variants && modalRow.variants.length > 1 ? lookupVariantCaRows(modalRow) : []}
          issuer={accountName}
          onClose={() => setModalRow(null)}
        />
      )}
    </div>
  );
}
