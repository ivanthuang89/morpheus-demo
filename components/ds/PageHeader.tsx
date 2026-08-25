// Publisher Hub design system — Stage 2. Replaces the page-title string
// (`text-lg font-semibold text-white`) that's hand-retyped at the top of
// every tab today (DISTab.tsx, PartnershipsTab.tsx, app/page.tsx) with one
// component reading the page-title token.

export interface PageHeaderProps {
  title: string;
  subtitle?: string;
}

export default function PageHeader({ title, subtitle }: PageHeaderProps) {
  return (
    <div>
      <h2 className="text-page-title text-text">{title}</h2>
      {subtitle && <p className="text-body text-text-secondary mt-1">{subtitle}</p>}
    </div>
  );
}
