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
}

function alignClassFor<T>(col: DataTableColumn<T>): string {
  if (col.numeric || col.align === 'right') return 'text-right';
  if (col.align === 'center') return 'text-center';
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
}: DataTableProps<T>) {
  return (
    <Card padding="none" className={`overflow-hidden ${className}`}>
      <div className="overflow-x-auto">
        <table className="w-full text-body">
          <thead>
            <tr className="border-b border-border">
              {columns.map(col => {
                const isSorted = sort?.key === col.key;
                return (
                  <th
                    key={col.key}
                    style={col.width ? { width: col.width } : undefined}
                    onClick={col.sortable && onSortChange ? () => onSortChange(col.key) : undefined}
                    className={`px-3 py-2.5 text-label text-text-secondary uppercase ${alignClassFor(col)} ${
                      col.sortable ? 'cursor-pointer select-none hover:text-text' : ''
                    }`}
                  >
                    {col.header}
                    {col.sortable && (
                      <span className="ml-1 text-text-tertiary">
                        {isSorted ? (sort!.direction === 'asc' ? '↑' : '↓') : '↕'}
                      </span>
                    )}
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
              rows.map(row => (
                <tr
                  key={rowKey(row)}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                  className={`transition-colors ${onRowClick ? 'cursor-pointer hover:bg-surface-raised group' : ''}`}
                >
                  {columns.map(col => (
                    <td
                      key={col.key}
                      className={`px-3 py-2.5 text-text ${alignClassFor(col)} ${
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
