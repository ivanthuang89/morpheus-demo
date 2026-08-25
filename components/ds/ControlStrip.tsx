import type { ReactNode } from 'react';
import Card from './Card';

// Publisher Hub design system — Stage 2. Replaces the ~6 hand-built filter-row
// containers found across DISTab.tsx/PartnershipsTab.tsx/SnapshotTab.tsx (each
// with its own border shade, padding, and gap). One contained, left-aligned
// row; an optional right-aligned `actions` slot covers the "export button on
// the right" pattern seen in Content Repository and elsewhere.

export interface ControlStripProps {
  /** Left-aligned filter controls (selects, chips, search inputs). */
  children: ReactNode;
  /** Optional right-aligned controls (e.g. an export/primary action button). */
  actions?: ReactNode;
  className?: string;
}

export default function ControlStrip({ children, actions, className = '' }: ControlStripProps) {
  return (
    <Card
      padding="md"
      className={`flex items-center gap-3 flex-wrap ${actions ? 'justify-between' : ''} ${className}`}
    >
      <div className="flex items-center gap-3 flex-wrap">{children}</div>
      {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
    </Card>
  );
}
