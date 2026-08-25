import Card from './Card';
import { roasColor } from './roas';

// Publisher Hub design system. A tight, self-contained performance box — one
// alignment system throughout: every row is label-left / value-right, ROAS is
// simply the largest row. Meant to sit to the RIGHT of a card's content,
// across a single consistent gutter, so performance numbers never mix with
// creative copy. First built for the Content Repository's card redesign
// (Alex's stat-rail mockup); reusable anywhere a send/variant needs the same
// treatment.
//
// Fixed width + a real border/bg (via Card) gives the box its own clean right
// edge — every row's value right-aligns to that same edge (see StatRow below),
// so the hero ROAS number and the supporting stats never end at different
// points the way a label-above-value grid would.
//
// `confirmed` gates ALL the numbers here, not just ROAS: spend/fundedDollars/
// tofuDollars/funded are populated in the exact same Looker-match branch as
// roas (see app/api/content-analysis/route.ts), so if that match didn't
// happen, none of these are real — they're just the unmatched-row default of
// 0. Checking `value > 0` instead would be wrong: a real send can legitimately
// have $0 spend (e.g. a comped placement) and 0 is not a "missing data" flag
// here the way it's used for the individual funnel counts elsewhere in the app.

function fmtCurrency(n: number): string {
  return '$' + Math.round(n).toLocaleString('en-US');
}

function fmtCount(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

export interface StatRailStats {
  roas: number;
  /** True when roas (and the other fields below) came from a real Looker match. */
  confirmed: boolean;
  spend: number;
  fundedDollars: number;
  tofuDollars: number;
  funded: number;
}

export interface StatRailProps {
  stats: StatRailStats;
  className?: string;
}

function StatRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <span className="text-label text-text-secondary uppercase">{label}</span>
      <span className="text-body text-text tabular-nums font-mono">{value}</span>
    </div>
  );
}

export default function StatRail({ stats, className = '' }: StatRailProps) {
  const { roas, confirmed, spend, fundedDollars, tofuDollars, funded } = stats;

  return (
    <Card padding="sm" raised className={`shrink-0 w-[220px] flex flex-col gap-2 ${className}`}>
      {/* Hero row — same label-left/value-right structure as every row below, just the
          display type size (32px/600) so it reads as the headline figure of the box. */}
      <div className="flex items-baseline justify-between gap-2 pb-2 border-b border-border">
        <span className="text-label text-text-secondary uppercase">ROAS</span>
        {confirmed ? (
          <span className={`text-display tabular-nums ${roasColor(roas)}`}>
            {Math.round(roas)}%
          </span>
        ) : (
          <span className="text-display tabular-nums text-text-tertiary" title="No ROAS data available for this send.">—</span>
        )}
      </div>
      <StatRow label="Spend" value={confirmed ? fmtCurrency(spend) : '—'} />
      <StatRow label="Total Funded" value={confirmed ? fmtCurrency(fundedDollars) : '—'} />
      <StatRow label="TOFU" value={confirmed ? fmtCurrency(tofuDollars) : '—'} />
      <StatRow label="Funded" value={confirmed ? fmtCount(funded) : '—'} />
    </Card>
  );
}
