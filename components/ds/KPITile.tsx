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
  className?: string;
}

export default function KPITile({ label, value, delta, valueClassName, className = '' }: KPITileProps) {
  return (
    <div
      className={`bg-surface border border-border rounded-[var(--radius)] p-4 text-center flex flex-col items-center justify-center gap-1 ${className}`}
    >
      <p className="text-label text-text-secondary uppercase">{label}</p>
      <p className={`text-display tabular-nums ${valueClassName || 'text-text'}`}>{value}</p>
      {delta && <p className={`text-micro tabular-nums ${TONE_CLASS[delta.tone]}`}>{delta.label}</p>}
    </div>
  );
}
