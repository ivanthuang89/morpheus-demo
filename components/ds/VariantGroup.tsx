'use client';

import type { ReactNode } from 'react';
import Card from './Card';
import { roasColor } from './roas';
import StatRail, { type StatRailStats } from './StatRail';

// Publisher Hub design system — Stage 2. The split-send comparison unit: one
// contained group, one row per variant, winner emphasis, full copy shown
// inline (no expand). Wired into Placement Performance (PartnershipsTab.tsx)
// and, with the optional `stats` field below, Content Repository's stat-rail
// card redesign.

export interface VariantGroupItem {
  id: string;
  /** Short label, e.g. "A" — rendered in a small pill, not the full "Variation A". */
  label: string;
  /** Usually a plain string; accepts ReactNode so callers can wrap it for keyword highlighting. */
  headline: ReactNode;
  subhead?: ReactNode;
  /**
   * null when no ROAS is available for this variant. Ignored when `stats` is
   * set — the rail's own `stats.roas` wins so there's one source of truth.
   */
  roas: number | null;
  /**
   * Full stat-rail breakdown (spend/funded/TOFU) for this variant, not just
   * ROAS. When set, the row renders a StatRail on the right instead of the
   * bare ROAS figure — this is what Content Repository uses so per-variant
   * performance is as comparable here as it is on the single-send card.
   */
  stats?: StatRailStats;
  isWinner?: boolean;
  /** Full article copy, shown inline in the content column at all times — no expand. */
  body?: ReactNode;
  /** Always-visible action (e.g. "View PDF") anchored top-right of THIS item's content column. */
  pdfAction?: ReactNode;
}

export interface VariantGroupProps {
  /** e.g. "Morning Signal · Daily Brew Primary · 8/15/2026". Usually a plain string;
   * accepts ReactNode so callers can append e.g. a send-category pill. */
  title: ReactNode;
  items: VariantGroupItem[];
  /**
   * True variant count for this send (e.g. from Looker), when it's more than
   * `items.length`. Some variants exist but weren't captured as creative —
   * the header pill then reads "2 of 3 variants" instead of just "2 variants",
   * so a partial group never silently passes as a complete one.
   */
  totalCount?: number;
  /** Pass true when nesting this group inside another Card/raised surface (see Card's own `raised`). */
  raised?: boolean;
  className?: string;
}

export default function VariantGroup({ title, items, totalCount, raised = false, className = '' }: VariantGroupProps) {
  const isPartial = !!totalCount && totalCount > items.length;
  return (
    // borderStrong + accentRail make this read as a bounded unit distinct from the flat
    // single-send rows around it in the list — a full-height accent (blue, structural)
    // rail down the WHOLE group, not just the winner, so the group announces itself before
    // you even read the header. Accent, not a new hue: it's the app's structure/interaction
    // color, kept separate from ROAS's semantic positive/warning/negative palette.
    <Card padding="md" raised={raised} borderStrong accentRail interactive className={className}>
      <div className="flex items-center gap-2 flex-wrap mb-3 pb-2.5 border-b border-border">
        {/* Leads the header — the immediate "this is a group" tell, read before the title. */}
        <span
          className="shrink-0 text-micro font-bold px-2 py-1 rounded-[var(--radius-sm)] bg-accent-subtle text-accent uppercase tracking-wide"
          title={isPartial ? `Split-tested — only ${items.length} of ${totalCount} variants have captured creative.` : undefined}
        >
          A/B · {items.length}{isPartial ? ` of ${totalCount}` : ''} variant{(isPartial ? totalCount! : items.length) === 1 ? '' : 's'}
        </span>
        <span className="text-body font-medium text-text truncate">{title}</span>
      </div>
      <div className="space-y-4">
        {items.map(item => (
          <div
            key={item.id}
            // Winner reads as a fill (tint only, no border of its own) — the group's own
            // accentRail is already the left-border signal at this hue; giving the winner
            // a second, smaller border in the same color would read as a redundant nested
            // rail rather than a distinct signal. The tint plus the separate positive-colored
            // "Win" tag below is the internal hierarchy: group = rail, winner = fill + tag.
            className={item.isWinner ? 'bg-accent-subtle rounded-[var(--radius-sm)] -mx-3 px-3 py-2' : ''}
          >
            {/* Exactly two regions — flexible content column, one consistent gutter (gap-6 =
                24px), fixed-width stat box — same structure as the single-send card. */}
            <div className="flex items-start gap-6">
              <div className="flex-1 min-w-0">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="shrink-0 w-6 h-6 flex items-center justify-center text-micro font-bold rounded-full bg-accent-subtle text-accent"
                      title={item.label}
                    >
                      {item.label}
                    </span>
                    {item.isWinner && (
                      <span className="shrink-0 text-micro font-semibold text-positive uppercase tracking-wide">Win</span>
                    )}
                    <p className="text-body text-text leading-snug truncate">{item.headline}</p>
                  </div>
                  {item.pdfAction}
                </div>
                {item.subhead && (
                  <p className="text-micro text-text-secondary italic mt-0.5">{item.subhead}</p>
                )}
                {item.body && (
                  <div className="mt-2">{item.body}</div>
                )}
              </div>
              <div className="shrink-0">
                {item.stats ? (
                  <StatRail stats={item.stats} />
                ) : item.roas === null ? (
                  <span className="text-body font-semibold tabular-nums text-text-tertiary">—</span>
                ) : (
                  <span className={`font-mono tabular-nums ${roasColor(item.roas)} ${item.isWinner ? 'text-section-heading' : 'text-body font-semibold'}`}>
                    {Math.round(item.roas)}%
                  </span>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}
