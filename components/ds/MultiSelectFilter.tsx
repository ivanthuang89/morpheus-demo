'use client';

import { useEffect, useMemo, useRef, useState } from 'react';

// Publisher Hub design system. A token-styled multi-select with an Include/Exclude mode,
// for the same "narrow the Send Log to one dimension" slot a plain <select> occupies
// elsewhere (sort order, date range) — this is for the cases where a single value isn't
// enough and the user wants "everything BUT these" as often as "only these" (Looker/Google
// dashboard-style filters). Closed trigger matches the plain <select>'s exact classes so it
// reads as the same control family gaining a capability, not a foreign widget dropped in.

export interface MultiSelectFilterProps {
  /** Raw option values (e.g. publisher names, category names, or 'uncategorized'). */
  options: string[];
  /** Currently selected values. Empty = no filtering on this dimension. */
  selected: string[];
  onChangeSelected: (values: string[]) => void;
  mode: 'include' | 'exclude';
  onChangeMode: (mode: 'include' | 'exclude') => void;
  /** Shown in the trigger when nothing is selected, e.g. "All Publishers". */
  emptyLabel: string;
  /** Optional display override per raw value, e.g. { uncategorized: 'Uncategorized' }. */
  optionLabels?: Record<string, string>;
  /** Placeholder for the in-panel search box — omitted (no search box) for short lists. */
  searchPlaceholder?: string;
  className?: string;
}

export default function MultiSelectFilter({
  options,
  selected,
  onChangeSelected,
  mode,
  onChangeMode,
  emptyLabel,
  optionLabels,
  searchPlaceholder,
  className = '',
}: MultiSelectFilterProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  useEffect(() => {
    function handleClick(e: globalThis.MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  const labelFor = (v: string) => optionLabels?.[v] ?? v;

  const filteredOptions = useMemo(() => {
    if (!query.trim()) return options;
    const q = query.toLowerCase();
    return options.filter(o => labelFor(o).toLowerCase().includes(q));
  }, [options, query]); // eslint-disable-line react-hooks/exhaustive-deps

  function toggle(v: string) {
    onChangeSelected(selected.includes(v) ? selected.filter(s => s !== v) : [...selected, v]);
  }
  function remove(v: string) {
    onChangeSelected(selected.filter(s => s !== v));
  }

  return (
    <div ref={wrapRef} className={`flex items-center gap-1.5 ${className}`}>
      {/* Include/Exclude — a small, quiet mode toggle riding alongside the picker rather than
          inside it, so it stays legible at a glance without competing with the value chips. */}
      <div className="inline-flex items-center rounded-[var(--radius-sm)] border border-border bg-surface-raised overflow-hidden shrink-0 text-micro">
        <button
          type="button"
          onClick={() => onChangeMode('include')}
          className={`px-1.5 py-1 font-medium transition-colors ${mode === 'include' ? 'bg-accent-subtle text-accent' : 'text-text-tertiary hover:text-text'}`}
        >
          Include
        </button>
        <button
          type="button"
          onClick={() => onChangeMode('exclude')}
          className={`px-1.5 py-1 font-medium transition-colors border-l border-border ${mode === 'exclude' ? 'bg-accent-subtle text-accent' : 'text-text-tertiary hover:text-text'}`}
        >
          Exclude
        </button>
      </div>

      <div className="relative">
        <div
          onClick={() => setOpen(o => !o)}
          className="flex items-center flex-wrap gap-1 bg-surface-raised border border-border rounded-[var(--radius-sm)] px-2.5 py-1.5 min-h-[34px] max-w-[360px] text-body text-text focus:outline-none cursor-pointer hover:border-accent/50"
        >
          {selected.length === 0 ? (
            <span className="text-text">{emptyLabel}</span>
          ) : (
            selected.map(v => (
              <span
                key={v}
                className="inline-flex items-center gap-1 text-micro font-medium pl-1.5 pr-1 py-0.5 rounded-full bg-accent-subtle text-accent max-w-[140px]"
              >
                <span className="truncate">{labelFor(v)}</span>
                <button
                  type="button"
                  onClick={e => { e.stopPropagation(); remove(v); }}
                  className="hover:opacity-70 leading-none shrink-0"
                >
                  ×
                </button>
              </span>
            ))
          )}
        </div>

        {open && (
          <div className="absolute z-50 mt-1 min-w-[220px] bg-surface-raised border border-border rounded-[var(--radius-sm)] shadow-xl max-h-64 flex flex-col">
            {searchPlaceholder && (
              <input
                type="text"
                autoFocus
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder={searchPlaceholder}
                className="w-full bg-surface border-b border-border px-3 py-2 text-body text-text placeholder-text-tertiary focus:outline-none"
              />
            )}
            <ul className="overflow-y-auto">
              {filteredOptions.length === 0 ? (
                <li className="px-3 py-2 text-body text-text-tertiary">No matches</li>
              ) : (
                filteredOptions.map(o => (
                  <li
                    key={o}
                    onClick={() => toggle(o)}
                    className="flex items-center gap-2 px-3 py-2 text-body text-text cursor-pointer hover:bg-border truncate"
                  >
                    <input
                      type="checkbox"
                      checked={selected.includes(o)}
                      readOnly
                      className="accent-[var(--color-accent)] shrink-0"
                    />
                    <span className="truncate">{labelFor(o)}</span>
                  </li>
                ))
              )}
            </ul>
            {selected.length > 0 && (
              <button
                type="button"
                onClick={() => onChangeSelected([])}
                className="text-micro text-text-tertiary hover:text-text px-3 py-1.5 border-t border-border text-left shrink-0"
              >
                Clear all
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
