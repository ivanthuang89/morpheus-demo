import type { CSSProperties, ReactNode } from 'react';

// Publisher Hub design system — Stage 2. The single container primitive:
// every other Stage 2 component (ControlStrip, DataTable, KPITile,
// VariantGroup) is built on top of this rather than re-declaring its own
// surface/border/radius. Wired into every migrated tab (Placement
// Performance, Content Repository).

type CardPadding = 'none' | 'sm' | 'md';

const PADDING_CLASS: Record<CardPadding, string> = {
  none: '',
  sm: 'p-3',
  md: 'p-4',
};

export interface CardProps {
  children: ReactNode;
  /** Default 'md' (16px, --space-4). 'none' for cards that manage their own inner spacing (e.g. tables). */
  padding?: CardPadding;
  /** Use --surface-raised instead of --surface — for a card nested inside another card. */
  raised?: boolean;
  /**
   * Use --border-strong instead of --border — for a container that needs to read as more
   * separated/bounded than an ordinary card, e.g. a grouped/comparison unit sitting inside
   * a plain list of flat rows.
   */
  borderStrong?: boolean;
  /**
   * Full-height left rail in the --accent token. Accent is the app's structure/interaction
   * color (not a data-semantic one like ROAS's positive/warning/negative), so this flags
   * "this is a grouped/structural unit" without borrowing a semantic color for a non-semantic
   * meaning.
   */
  accentRail?: boolean;
  /**
   * Opt-in hover lift (translateY -2px + a slightly stronger border,
   * --motion-fast) — for a card that IS the clickable/hoverable unit, not
   * every Card (most are plain structural containers, e.g. a page section or
   * a skeleton wrapper, where a hover lift would be a false affordance).
   */
  interactive?: boolean;
  className?: string;
  /** Escape hatch for layout that can't be expressed as a class, e.g. a viewport-relative calc() height. */
  style?: CSSProperties;
}

export default function Card({ children, padding = 'md', raised = false, borderStrong = false, accentRail = false, interactive = false, className = '', style }: CardProps) {
  return (
    <div
      style={style}
      className={[
        raised ? 'bg-surface-raised' : 'bg-surface',
        'border',
        borderStrong ? 'border-border-strong' : 'border-border',
        accentRail ? 'border-l-4 border-l-accent' : '',
        'rounded-[var(--radius)]',
        interactive ? 'mp-lift' : '',
        PADDING_CLASS[padding],
        className,
      ].filter(Boolean).join(' ')}
    >
      {children}
    </div>
  );
}
