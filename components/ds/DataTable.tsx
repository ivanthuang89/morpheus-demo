'use client';

import type { ReactNode } from 'react';
import Card from './Card';

// Publisher Hub design system — Stage 2. Replaces the 10+ hand-rolled tables
// across DISTab.tsx/PartnershipsTab.tsx (each with its own header background,
// row padding, numeric alignment, and truncation approach — some right-
// aligned, some center-aligned, in the same file). One header style (label
// token + --text-secondary), one row height, one hover (--surface-raised),
// one truncation policy, tabular-nums + right-align for numeric columns.

export interface DataTableColumn<T> {
  key: string;
  header: string;
  align?: 'left' | 'right' | 'center';
  /** Applies tabular-nums, right-align, and monospace figures. */
  numeric?: boolean;
  /** Applies the one truncation policy: single-line ellipsis, optionally capped at `width`. */
  truncate?: boolean;
  width?: string;
  sortable?: boolean;
  /** Hover tooltip on the header label — for a column whose meaning isn't obvious from its name alone. */
  tooltip?: string;
  render: (row: T) => ReactNode;
}

export interface DataTableSort {
  key: string;
  direction: 'asc' | 'desc';
}

export interface DataTableProps<T> {
  columns: DataTableColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  sort?: DataTableSort | null;
  onSortChange?: (key: string) => void;
  emptyMessage?: string;
  className?: string;
  /**
   * Opt-in fade+slide-up entrance, staggered per row (--motion-medium, capped
   * at 8 rows' worth of delay so a long table doesn't cascade for seconds).
   * CSS `animation` only plays once per mount, so this naturally replays for
   * rows that are genuinely new (first load, or a filter that changes which
   * rows appear) and does NOT replay for a row that persists across a
   * re-sort — same DOM node, no remount, no re-trigger. Off by default so
   * existing DataTable callers are unaffected until they opt in.
   */
  entranceStagger?: boolean;
  /**
   * Tighter cell padding (8px vertical / 12px horizontal, down from the 10px/12px default) — for
   * dense multi-table surfaces (e.g. New Biz's Team lens) where the default spacing reads as too
   * generous across many stacked tables. Opt-in so every existing DataTable caller is pixel-
   * identical until it asks for this.
   */
  compact?: boolean;
}

function alignClassFor<T>(col: DataTableColumn<T>): string {
  // An explicit `align` always wins — otherwise `numeric` unconditionally forced text-right,
  // which meant a numeric column could never be center-aligned (needed to match Placement
  // Performance's center-aligned metric columns).
  if (col.align === 'center') return 'text-center';
  if (col.align === 'right' || col.numeric) return 'text-right';
  if (col.align === 'left') return 'text-left';
  return 'text-left';
}

export default function DataTable<T>({
  columns,
  rows,
  rowKey,
  onRowClick,
  sort,
  onSortChange,
  emptyMessage = 'No data',
  className = '',
  entranceStagger = false,
  compact = false,
}: DataTableProps<T>) {
  // Only switches the table to a fixed layout (via colgroup) when EVERY column specifies a
  // width — a partial set (e.g. DISTab's single truncate-with-width column today) would make
  // `table-layout: fixed` distribute remaining space across the unsized columns unpredictably,
  // so this stays opt-in-by-completeness rather than opt-in-by-any-width.
  const allColumnsSized = columns.every(c => c.width);
  const cellPaddingY = compact ? 'py-2' : 'py-2.5';

  return (
    <Card padding="none" className={`overflow-hidden ${className}`}>
      <div className="overflow-x-auto">
        <table className="w-full text-body" style={allColumnsSized ? { tableLayout: 'fixed' } : undefined}>
          {allColumnsSized && (
            <colgroup>
              {columns.map(col => <col key={col.key} style={{ width: col.width }} />)}
            </colgroup>
          )}
          <thead>
            <tr className="border-b border-border">
              {columns.map((col, i) => {
                const isSorted = sort?.key === col.key;
                // Faint inter-column divider, same --border token/weight as the row dividers
                // below — omitted after the last column so it doesn't double up against the
                // Card's own right edge.
                const isLastCol = i === columns.length - 1;
                return (
                  <th
                    key={col.key}
                    style={!allColumnsSized && col.width ? { width: col.width } : undefined}
                    onClick={col.sortable && onSortChange ? () => onSortChange(col.key) : undefined}
                    className={`px-3 ${cellPaddingY} text-label text-text-secondary uppercase whitespace-nowrap ${alignClassFor(col)} ${isLastCol ? '' : 'border-r border-border'} ${
                      col.sortable ? 'cursor-pointer select-none hover:text-text' : ''
                    }`}
                  >
                    {/* inline-flex + whitespace-nowrap keeps the label and its sort arrow on
                        one line always — a bare text+span pair can wrap the arrow onto its
                        own line on narrow/tight-width columns. */}
                    <span className="inline-flex items-center gap-1 whitespace-nowrap">
                      {col.tooltip ? (
                        <span className="relative group/thcol">
                          {col.header}
                          <span className="absolute bottom-full left-0 mb-1.5 z-50 invisible group-hover/thcol:visible opacity-0 group-hover/thcol:opacity-100 transition-opacity duration-150 pointer-events-none whitespace-nowrap bg-surface-raised border border-border rounded-[var(--radius-sm)] px-2.5 py-1.5 text-micro text-text shadow-xl font-normal normal-case">
                            {col.tooltip}
                          </span>
                        </span>
                      ) : (
                        <span>{col.header}</span>
                      )}
                      {col.sortable && (
                        <span className="text-text-tertiary shrink-0">
                          {isSorted ? (sort!.direction === 'asc' ? '↑' : '↓') : '↕'}
                        </span>
                      )}
                    </span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="px-3 py-8 text-center text-text-tertiary">
                  {emptyMessage}
                </td>
              </tr>
            ) : (
              rows.map((row, i) => (
                <tr
                  key={rowKey(row)}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                  style={{
                    transitionDuration: 'var(--motion-fast)',
                    ...(entranceStagger ? { animationDelay: `${Math.min(i, 8) * 30}ms` } : {}),
                  }}
                  className={`transition-colors ${entranceStagger ? 'mp-entrance' : ''} ${onRowClick ? 'cursor-pointer hover:bg-surface-raised group' : ''}`}
                >
                  {columns.map((col, i) => (
                    <td
                      key={col.key}
                      className={`px-3 ${cellPaddingY} text-text ${alignClassFor(col)} ${i === columns.length - 1 ? '' : 'border-r border-border'} ${
                        col.numeric ? 'tabular-nums font-mono' : ''
                      }`}
                    >
                      {col.truncate ? (
                        <span className="block truncate" style={col.width ? { maxWidth: col.width } : undefined}>
                          {col.render(row)}
                        </span>
                      ) : (
                        col.render(row)
                      )}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
