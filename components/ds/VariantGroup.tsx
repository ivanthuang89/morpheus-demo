'use client';

import Card from './Card';
import { roasColor } from './roas';

// Publisher Hub design system — Stage 2. The split-send comparison unit:
// one contained group, compact column-aligned variant rows (label · headline
// · ROAS), winner emphasis, no full body-text card per variant. Token-only
// rebuild of the comparison view shipped in Content Repository — not wired
// into that tab yet; DISTab.tsx keeps its own RepoVariantRow/matchVariant
// implementation until Stage 3 migrates it onto this component.

export interface VariantGroupItem {
  id: string;
  /** Short label, e.g. "A" — rendered in a small pill, not the full "Variation A". */
  label: string;
  headline: string;
  subhead?: string;
  /** null when no ROAS is available for this variant. */
  roas: number | null;
  isWinner?: boolean;
}

export interface VariantGroupProps {
  /** e.g. "Morning Brew · Daily Brew Primary · 8/15/2026" */
  title: string;
  items: VariantGroupItem[];
  onItemClick?: (item: VariantGroupItem) => void;
  className?: string;
}

export default function VariantGroup({ title, items, onItemClick, className = '' }: VariantGroupProps) {
  return (
    <Card padding="md" className={className}>
      <div className="flex items-center gap-2 flex-wrap mb-3 pb-2.5 border-b border-border">
        <span className="text-body font-medium text-text">{title}</span>
        <span className="ml-auto text-micro font-medium px-1.5 py-0.5 rounded-full bg-accent-subtle text-accent">
          {items.length} variant{items.length === 1 ? '' : 's'}
        </span>
      </div>
      <div className="space-y-2.5">
        {items.map(item => (
          <div
            key={item.id}
            onClick={onItemClick ? () => onItemClick(item) : undefined}
            className={`flex items-center gap-3 ${onItemClick ? 'cursor-pointer' : ''}`}
          >
            <span
              className="shrink-0 w-6 h-6 flex items-center justify-center text-micro font-bold rounded-full bg-accent-subtle text-accent"
              title={item.label}
            >
              {item.label}
            </span>
            <div className="flex-1 min-w-0">
              <p className="text-body text-text leading-snug truncate">{item.headline}</p>
              {item.subhead && (
                <p className="text-micro text-text-secondary italic mt-0.5 truncate">{item.subhead}</p>
              )}
            </div>
            <div className="shrink-0 flex items-center gap-1.5">
              {item.isWinner && (
                <span className="text-micro font-semibold text-positive uppercase tracking-wide">Winner</span>
              )}
              {item.roas === null ? (
                <span className="text-body font-semibold tabular-nums text-text-tertiary">—</span>
              ) : (
                <span className={`font-mono tabular-nums ${roasColor(item.roas)} ${item.isWinner ? 'text-section-heading' : 'text-body font-semibold'}`}>
                  {Math.round(item.roas)}%
                </span>
              )}
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}
