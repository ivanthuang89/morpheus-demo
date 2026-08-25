'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import type { KeyboardEvent, MouseEvent } from 'react';

// Publisher Hub design system. Type-to-filter combobox for picking one name out of a long
// list (publishers, issuers) — a custom-rendered panel instead of a native <select>, because
// a native select's OPEN dropdown is drawn by the OS/browser chrome and can't be themed to
// match the design tokens (no border-radius, no custom hover, inconsistent dark-mode support
// across browsers). Short fixed-option selects (sort order, date range, send type) don't have
// this problem in practice and stay as plain token-styled <select> elements elsewhere — this
// component is specifically for "search a long list of names" pickers.
//
// Promoted from DISTab.tsx's original Content Repository/Newsletter Library implementation
// (same component, just tokenized) so Placement Performance's issuer picker — previously a
// native <select> that looked visibly different — can use the exact same one instead of a
// copy-pasted second implementation.

export interface SearchableSelectProps {
  options: string[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  /**
   * When true, typing to filter does NOT clear the committed value — onChange only fires
   * when the user actually picks an option (or clears via ×). Default false matches the
   * original filter-field behavior (clears live as you type, so a parent list/view can
   * react to partial input as it's typed). Use true for a single required pick — e.g. an
   * issuer selector gating which whole view renders — where clearing mid-keystroke would
   * unmount/remount that view on every character typed.
   */
  commitOnSelectOnly?: boolean;
}

export default function SearchableSelect({ options, value, onChange, placeholder, className, commitOnSelectOnly = false }: SearchableSelectProps) {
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
    function handleClick(e: globalThis.MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  function select(o: string) { onChange(o); setQuery(o); setOpen(false); setHiIdx(-1); }
  function clear(e: MouseEvent) { e.stopPropagation(); onChange(''); setQuery(''); setOpen(false); }

  function onKeyDown(e: KeyboardEvent) {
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
        onChange={e => { setQuery(e.target.value); if (!commitOnSelectOnly) onChange(''); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        autoComplete="off"
        className="w-full bg-surface-raised border border-border rounded-[var(--radius-sm)] px-3 pr-7 py-2 text-body text-text placeholder-text-tertiary focus:outline-none focus:border-accent"
      />
      {value && (
        <button onMouseDown={clear} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-tertiary hover:text-text transition-colors leading-none">×</button>
      )}
      {open && filtered.length > 0 && (
        <ul ref={listRef} className="absolute z-50 mt-1 w-full bg-surface-raised border border-border rounded-[var(--radius-sm)] shadow-xl max-h-56 overflow-y-auto">
          {filtered.map((o, i) => (
            <li
              key={o}
              title={o}
              onMouseDown={() => select(o)}
              className={`px-3 py-2 text-body cursor-pointer truncate ${i === hiIdx ? 'bg-accent-subtle text-accent' : 'text-text hover:bg-border'}`}
            >
              {o}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
