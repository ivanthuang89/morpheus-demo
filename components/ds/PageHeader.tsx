// Publisher Hub design system — Stage 2. Replaces the page-title string
// (`text-lg font-semibold text-white`) that's hand-retyped at the top of
// every tab today (DISTab.tsx, PartnershipsTab.tsx, app/page.tsx) with one
// component reading the page-title token.

import type { ReactNode } from 'react';

export interface PageHeaderProps {
  title: string;
  subtitle?: string;
  /** Optional right-aligned page-level action (e.g. an export button), same row as the subtitle
   * (not the title) — sits below the title, right-aligned against wherever the subtitle would be.
   * If subtitle hasn't resolved yet, the row still renders (an empty spacer takes subtitle's
   * place) so the action doesn't jump position once subtitle text arrives. */
  actions?: ReactNode;
}

export default function PageHeader({ title, subtitle, actions }: PageHeaderProps) {
  return (
    <div>
      <h2 className="text-page-title text-text">{title}</h2>
      {(subtitle || actions) && (
        <div className="flex items-center justify-between gap-3 mt-1">
          {subtitle ? <p className="text-body text-text-secondary">{subtitle}</p> : <span />}
          {actions && <div className="shrink-0">{actions}</div>}
        </div>
      )}
    </div>
  );
}
