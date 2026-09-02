'use client';

import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

// Publisher Hub design system — motion primitive. A row of tabs sharing ONE
// animated indicator that slides to whichever tab is active (--motion-medium),
// rather than each tab independently swapping its own fill. Measures the
// active button's own position/width via refs and animates a positioned pill
// behind it — works for any option list/count without hardcoding widths.

export interface TabGroupOption<T extends string> {
  value: T;
  label: ReactNode;
}

export interface TabGroupProps<T extends string> {
  options: TabGroupOption<T>[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
}

export default function TabGroup<T extends string>({ options, value, onChange, className = '' }: TabGroupProps<T>) {
  const containerRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef<Map<T, HTMLButtonElement>>(new Map());
  const [indicator, setIndicator] = useState<{ left: number; width: number } | null>(null);

  const measure = () => {
    const container = containerRef.current;
    const btn = btnRefs.current.get(value);
    if (!container || !btn) return;
    const cRect = container.getBoundingClientRect();
    const bRect = btn.getBoundingClientRect();
    setIndicator({ left: bRect.left - cRect.left, width: bRect.width });
  };

  // Re-measure on value/option changes, and once more after fonts/layout
  // settle (a font swap or container resize can shift widths post-paint).
  useEffect(() => {
    measure();
    const id = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, options.length]);

  useEffect(() => {
    const onResize = () => measure();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div ref={containerRef} className={`relative inline-flex items-center gap-1 ${className}`}>
      {indicator && (
        <div
          aria-hidden="true"
          className="mp-tab-indicator absolute inset-y-0 rounded-[var(--radius-sm)] bg-surface-raised border border-border-strong"
          style={{ left: indicator.left, width: indicator.width }}
        />
      )}
      {options.map(opt => (
        <button
          key={opt.value}
          ref={el => {
            if (el) btnRefs.current.set(opt.value, el);
            else btnRefs.current.delete(opt.value);
          }}
          onClick={() => onChange(opt.value)}
          style={{ transitionDuration: 'var(--motion-fast)' }}
          className={`relative z-10 px-3 py-1.5 text-body font-medium rounded-[var(--radius-sm)] whitespace-nowrap transition-colors ${
            value === opt.value
              ? 'text-text'
              : 'text-text-secondary hover:text-text hover:bg-surface-raised/60'
          }`}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}
