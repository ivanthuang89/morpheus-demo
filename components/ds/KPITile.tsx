import type { CSSProperties } from 'react';

// Publisher Hub design system — Stage 2. Replaces the four+ divergent
// "stat tile" implementations found across PartnershipsTab.tsx, PacingTab.tsx,
// and DISTab.tsx (different backgrounds, different label colors, dynamic vs.
// fixed value font size, monospace on some but not others). One shape: the
// number is the hero (display token, tabular), label below, optional
// semantic delta line.

export type DeltaTone = 'positive' | 'warning' | 'negative' | 'neutral';

const TONE_CLASS: Record<DeltaTone, string> = {
  positive: 'text-positive',
  warning: 'text-warning',
  negative: 'text-negative',
  neutral: 'text-neutral-data',
};

export interface KPITileDelta {
  label: string;
  tone: DeltaTone;
}

export interface KPITileProps {
  label: string;
  value: string | number;
  /** Optional secondary line below the value — e.g. "+12% vs prior period". */
  delta?: KPITileDelta;
  /**
   * Overrides the value's color class — e.g. pass roasColor(roas) from ds/roas.ts
   * when the number itself (not a separate delta line) needs semantic coloring.
   * Defaults to the neutral text token.
   */
  valueClassName?: string;
  /** Applies to the OUTER wrapper (grid sizing like col-span-3, entrance animation) — see the
   * two-element split below for why this isn't on the same node as the hover lift. */
  className?: string;
  /** Escape hatch for styles a class can't express, e.g. a per-tile entrance-stagger delay. */
  style?: CSSProperties;
}

export default function KPITile({ label, value, delta, valueClassName, className = '', style }: KPITileProps) {
  return (
    // Two elements, not one: a CSS *animation* (the entrance fade/slide, applied via
    // className — e.g. "mp-entrance") permanently wins the cascade for any property it
    // touches over a plain :hover *transition* rule for that same property, even after the
    // animation finishes (animation-fill-mode: both keeps enforcing its end state). Since
    // both the entrance and the hover lift animate `transform`, putting them on the same
    // element would let entrance permanently lock out the hover lift the moment content
    // first mounts. Splitting them onto outer (entrance)/inner (lift) nodes gives each its
    // own `transform` to own.
    <div style={style} className={className}>
      <div className="mp-lift bg-surface border border-border rounded-[var(--radius)] p-4 text-center flex flex-col items-center justify-center gap-1 h-full">
        <p className="text-label text-text-secondary uppercase">{label}</p>
        <p className={`text-display tabular-nums ${valueClassName || 'text-text'}`}>{value}</p>
        {delta && <p className={`text-micro tabular-nums ${TONE_CLASS[delta.tone]}`}>{delta.label}</p>}
      </div>
    </div>
  );
}
