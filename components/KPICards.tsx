'use client';

import { KPISummary } from '@/lib/types';
import { formatCurrencyFull, formatROAS, formatPercent } from '@/lib/utils';

interface KPICardsProps {
  current: KPISummary;
  previous?: KPISummary;
  priorLabel?: string;
}

function Delta({ curr, prev, neutral, invert }: {
  curr: number;
  prev: number | undefined;
  neutral?: boolean;
  invert?: boolean;  // true when lower is better (e.g. CPA, Losers)
}) {
  if (prev === undefined || prev === null) return null;
  if (curr === 0 && prev === 0) return null;
  if (prev === 0) return <span className="text-xs text-zinc-500">N/A</span>;

  const pct = ((curr - prev) / prev) * 100;
  const improved = invert ? pct <= 0 : pct >= 0;
  const sign = pct >= 0 ? '+' : '';

  if (neutral) {
    return (
      <span className="text-xs text-zinc-500">
        {sign}{pct.toFixed(1)}%
      </span>
    );
  }

  return (
    <span className={`text-xs font-medium ${improved ? 'text-green-400' : 'text-red-400'}`}>
      {improved ? '▲' : '▼'} {sign}{pct.toFixed(1)}%
    </span>
  );
}

export default function KPICards({ current, previous, priorLabel }: KPICardsProps) {
  const cards = [
    {
      label: 'Total Spend',
      value: formatCurrencyFull(current.totalSpend),
      prev: previous?.totalSpend,
      curr: current.totalSpend,
      icon: '💸',
      accent: 'border-l-blue-600',
      neutral: true,
    },
    {
      label: 'Total Revenue',
      value: formatCurrencyFull(current.totalRevenue),
      prev: previous?.totalRevenue,
      curr: current.totalRevenue,
      icon: '💰',
      accent: 'border-l-green-600',
    },
    {
      label: 'Overall ROAS',
      value: formatROAS(current.overallRoas),
      prev: previous?.overallRoas,
      curr: current.overallRoas,
      icon: '📈',
      accent: current.overallRoas >= 1.5 ? 'border-l-green-500' : current.overallRoas >= 1 ? 'border-l-yellow-500' : 'border-l-red-500',
    },
    {
      label: 'Purchases',
      value: current.totalPurchases.toString(),
      prev: previous?.totalPurchases,
      curr: current.totalPurchases,
      icon: '🛒',
      accent: 'border-l-purple-600',
    },
    {
      label: 'Avg CPA',
      value: current.avgCpa > 0 ? formatCurrencyFull(current.avgCpa) : '—',
      prev: previous?.avgCpa,
      curr: current.avgCpa,
      icon: '🎯',
      accent: 'border-l-orange-600',
      invert: true,
    },
    {
      label: 'Avg CTR',
      value: formatPercent(current.avgCtr),
      prev: previous?.avgCtr,
      curr: current.avgCtr,
      icon: '👆',
      accent: 'border-l-cyan-600',
    },
    {
      label: 'Winners',
      value: current.winners.toString(),
      prev: previous?.winners,
      curr: current.winners,
      icon: '🏆',
      accent: 'border-l-green-500',
    },
    {
      label: 'Losers',
      value: current.losers.toString(),
      prev: previous?.losers,
      curr: current.losers,
      icon: '📉',
      accent: 'border-l-red-600',
      invert: true,
    },
  ];

  return (
    <div className="space-y-1.5">
      {previous && priorLabel && (
        <p className="text-xs text-zinc-600 text-right">{priorLabel}</p>
      )}
      <div className="grid grid-cols-2 gap-1.5">
        {cards.map(card => (
          <div
            key={card.label}
            className={`bg-zinc-900 border border-zinc-800 border-l-2 ${card.accent} rounded-lg px-3 py-2 flex items-center justify-between gap-3`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-sm shrink-0">{card.icon}</span>
              <span className="text-xs text-zinc-400 truncate">{card.label}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {previous && card.prev !== undefined && (
                <Delta
                  curr={card.curr}
                  prev={card.prev}
                  neutral={card.neutral}
                  invert={card.invert}
                />
              )}
              <span className="text-sm font-semibold text-white tabular-nums">{card.value}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
