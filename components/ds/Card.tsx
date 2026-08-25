import type { ReactNode } from 'react';

// Publisher Hub design system — Stage 2. The single container primitive:
// every other Stage 2 component (ControlStrip, DataTable, KPITile,
// VariantGroup) is built on top of this rather than re-declaring its own
// surface/border/radius. Not wired into any tab yet — see Stage 3.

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
  className?: string;
}

export default function Card({ children, padding = 'md', raised = false, className = '' }: CardProps) {
  return (
    <div
      className={`${raised ? 'bg-surface-raised' : 'bg-surface'} border border-border rounded-[var(--radius)] ${PADDING_CLASS[padding]} ${className}`}
    >
      {children}
    </div>
  );
}
