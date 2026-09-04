'use client';

import { ReactNode, useRef } from 'react';
import {
  SEND_METRICS_COLUMNS,
  SEND_METRICS_GROUPS,
  fmtSendMetricsValue,
  type SendMetricsColumn,
  type SendMetricsColumnKey,
} from '@/lib/sendMetrics';
import { roasColor } from './roas';

function fmtC(n: number) { return '$' + Math.round(n).toLocaleString('en-US'); }
function fmtP(n: number) { return n.toFixed(0) + '%'; }
function fmtN(n: number) { return Math.round(n).toLocaleString('en-US'); }

export interface SendMetricsIdentifierColumn {
  key: string;
  label: string;
  width: number;
  align?: 'left' | 'center';
  /** Frozen/sticky on horizontal scroll. Default true — set false for a column that should
   * scroll normally right after the frozen block (e.g. Send Category after Date/Publisher/
   * Placement in the Send Log). */
  sticky?: boolean;
}

export interface SendMetricsDisplayRow {
  key: string;
  /** One cell per identifierColumns entry, in the same order. */
  identifierCells: ReactNode[];
  /** Raw sortable value per identifierColumns[].key — only needed when sortKey/onSort are used. */
  identifierValues?: Record<string, string | number>;
  values: Record<SendMetricsColumnKey, number | null>;
  onClick?: () => void;
}

export interface SendMetricsTableProps {
  /** Leading identifier columns (Date/Publisher/Placement, or just Category), in order. */
  identifierColumns: SendMetricsIdentifierColumn[];
  /** Banner label spanning the STICKY identifier columns (e.g. "Send" or "Category"). */
  bannerLabel: string;
  rows: SendMetricsDisplayRow[];
  /** Optional sticky footer row — e.g. a grand total across all rows. */
  totals?: { identifierCells: ReactNode[]; values: Record<SendMetricsColumnKey, number | null> };
  totalsLabel?: string;
  maxHeight?: string;
  emptyMessage?: string;
  columns?: SendMetricsColumn[];
  /** Click-to-sort — omit all three to keep headers static (e.g. the Send Log, which sorts
   * itself). When provided, every identifier column with an identifierValues entry AND every
   * metric column becomes clickable, with a DataTable-style ↑/↓/↕ indicator. The caller owns
   * sorting the `rows` it passes in (see sortSendMetricsRows in lib/sendMetrics.ts) — this
   * component only renders the affordance and reports clicks. */
  sortKey?: string;
  sortDir?: 'asc' | 'desc';
  onSort?: (key: string) => void;
}

/** The Send Log's 19-column grid — grouped two-row header (Totals / Cost per Metrics /
 * Conversion Rates / ROAS / Averages), frozen identifier columns, faint dividers, center-
 * aligned data, contained horizontal scroll. Shared by Placement Performance's Send Log and
 * Newsletter Library's per-send/per-category tables so the format is maintained in one place. */
export default function SendMetricsTable({
  identifierColumns,
  bannerLabel,
  rows,
  totals,
  totalsLabel = 'Total',
  maxHeight = '70vh',
  emptyMessage = 'No sends to show',
  columns = SEND_METRICS_COLUMNS,
  sortKey,
  sortDir,
  onSort,
}: SendMetricsTableProps) {
  const groups = SEND_METRICS_GROUPS.filter(g => columns.some(c => c.group === g.name));
  const stickyIdCols = identifierColumns.filter(c => c.sticky !== false);
  const identifiersWidth = identifierColumns.reduce((s, c) => s + c.width, 0);
  const stickyLeft = (() => {
    const offsets: (number | null)[] = [];
    let acc = 0;
    for (const c of identifierColumns) {
      if (c.sticky === false) { offsets.push(null); continue; }
      offsets.push(acc);
      acc += c.width;
    }
    return offsets;
  })();
  const totalTableWidth = identifiersWidth + columns.reduce((s, c) => s + c.width, 0);
  const tableWrapRef = useRef<HTMLDivElement>(null);

  const sortArrow = (key: string) => {
    if (!onSort) return null;
    return (
      <span className="text-text-tertiary shrink-0">
        {sortKey === key ? (sortDir === 'asc' ? '↑' : '↓') : '↕'}
      </span>
    );
  };

  if (rows.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-text-tertiary gap-2">
        <p className="text-body font-medium text-text-secondary">{emptyMessage}</p>
      </div>
    );
  }

  return (
    <div ref={tableWrapRef} className="thick-scrollbar overflow-auto w-fit max-w-full" style={{ maxHeight }}>
      <table className="text-body" style={{ width: totalTableWidth, tableLayout: 'fixed', borderCollapse: 'separate', borderSpacing: 0 }}>
        <colgroup>
          {identifierColumns.map(c => <col key={c.key} style={{ width: c.width }} />)}
          {columns.map(col => <col key={col.key} style={{ width: col.width }} />)}
        </colgroup>
        <thead style={{ position: 'sticky', top: 0, zIndex: 20 }} className="bg-surface-raised">
          <tr className="bg-surface-raised text-text-secondary font-semibold">
            <th
              colSpan={stickyIdCols.length}
              style={{ position: 'sticky', left: 0, zIndex: 21, width: stickyIdCols.reduce((s, c) => s + c.width, 0) }}
              className="bg-surface-raised text-left px-4 py-2 text-label uppercase border-b border-r-2 border-border border-r-border-strong"
            >
              {bannerLabel}
            </th>
            {identifierColumns.filter(c => c.sticky === false).map(c => (
              <th key={c.key} className="bg-surface-raised border-b border-border" />
            ))}
            {groups.map((g, gi) => (
              <th
                key={g.name}
                colSpan={g.count}
                className={`bg-surface-raised text-center px-3 py-2 text-label uppercase border-b border-border ${gi < groups.length - 1 ? 'border-r' : ''}`}
              >
                {g.name}
              </th>
            ))}
          </tr>
          <tr className="bg-surface-raised text-text-secondary font-medium">
            {identifierColumns.map((c, ci) => {
              const isLast = ci === identifierColumns.length - 1;
              const sticky = c.sticky !== false;
              const sortable = !!onSort;
              return (
                <th
                  key={c.key}
                  onClick={sortable ? () => onSort(c.key) : undefined}
                  style={sticky ? { width: c.width, position: 'sticky', left: stickyLeft[ci]!, zIndex: 21 } : { width: c.width }}
                  className={`bg-surface-raised ${c.align === 'center' ? 'text-center' : 'text-left'} px-3 py-2.5 text-label uppercase select-none whitespace-nowrap border-b border-border ${isLast ? 'border-r-2 border-r-border-strong' : 'border-r'} ${sortable ? 'cursor-pointer hover:text-text' : ''}`}
                >
                  <span className="inline-flex items-center gap-1 whitespace-nowrap">
                    {c.label}
                    {sortArrow(c.key)}
                  </span>
                </th>
              );
            })}
            {columns.map((col, i) => {
              const isLast = i === columns.length - 1;
              const sortable = !!onSort;
              return (
                <th
                  key={col.key}
                  onClick={sortable ? () => onSort(col.key) : undefined}
                  className={`relative bg-surface-raised text-center py-2.5 text-label uppercase select-none whitespace-nowrap border-b border-r border-border ${isLast ? 'pl-3 pr-5' : 'px-3'} ${sortable ? 'cursor-pointer hover:text-text' : ''}`}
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
                    {sortArrow(col.key)}
                  </span>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map(row => {
            const stickyBg = 'bg-surface group-hover:bg-surface-raised';
            return (
              <tr
                key={row.key}
                className={`transition-colors align-middle group hover:bg-surface-raised ${row.onClick ? 'cursor-pointer' : ''}`}
                style={{ transitionDuration: 'var(--motion-fast)' }}
                onClick={row.onClick}
              >
                {identifierColumns.map((c, ci) => {
                  const isLast = ci === identifierColumns.length - 1;
                  const sticky = c.sticky !== false;
                  return (
                    <td
                      key={c.key}
                      style={sticky ? { position: 'sticky', left: stickyLeft[ci]!, zIndex: 10 } : undefined}
                      className={`px-3 py-3.5 text-text ${ci === 0 ? 'font-medium' : ''} overflow-hidden text-ellipsis border-b border-border ${isLast ? 'border-r-2 border-r-border-strong' : 'border-r'} ${sticky ? stickyBg : ''}`}
                    >
                      {row.identifierCells[ci]}
                    </td>
                  );
                })}
                {columns.map((col, ci) => {
                  const isLast = ci === columns.length - 1;
                  const value = row.values[col.key];
                  const colorCls = col.roas
                    ? (value === null ? 'text-text-tertiary' : roasColor(Math.round(value)))
                    : (col.primary ? 'text-text' : 'text-text-secondary');
                  return (
                    <td
                      key={col.key}
                      className={`text-center font-mono tabular-nums py-3.5 border-b border-r border-border ${isLast ? 'pl-3 pr-5' : 'px-3'} ${col.roas ? 'font-semibold' : ''} ${colorCls}`}
                    >
                      {fmtSendMetricsValue(col, value, fmtC, fmtP, fmtN)}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
        {totals && (
          <tfoot style={{ position: 'sticky', bottom: 0, zIndex: 20 }} className="bg-surface-raised">
            <tr className="font-semibold">
              {identifierColumns.map((c, ci) => {
                const isLast = ci === identifierColumns.length - 1;
                const sticky = c.sticky !== false;
                return (
                  <td
                    key={c.key}
                    style={sticky ? { position: 'sticky', left: stickyLeft[ci]!, zIndex: 21 } : undefined}
                    className={`bg-surface-raised px-3 py-3.5 text-text border-t-2 border-t-border-strong ${isLast ? 'border-r-2 border-r-border-strong' : ''}`}
                  >
                    {ci === 0 ? totalsLabel : totals.identifierCells[ci]}
                  </td>
                );
              })}
              {columns.map((col, ci) => {
                const isLast = ci === columns.length - 1;
                const value = totals.values[col.key];
                const colorCls = col.roas
                  ? (value === null ? 'text-text-tertiary' : roasColor(Math.round(value)))
                  : 'text-text';
                return (
                  <td
                    key={col.key}
                    className={`bg-surface-raised text-center font-mono tabular-nums py-3.5 border-t-2 border-t-border-strong border-r border-border ${isLast ? 'pl-3 pr-5' : 'px-3'} ${colorCls}`}
                  >
                    {fmtSendMetricsValue(col, value, fmtC, fmtP, fmtN)}
                  </td>
                );
              })}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}
