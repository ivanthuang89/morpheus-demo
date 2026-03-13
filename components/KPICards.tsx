'use client';

import { KPISummary } from '@/lib/types';
import { formatCurrencyFull, formatROAS, formatPercent } from '@/lib/utils';

interface KPICardsProps {
  current: KPISummary;
  previous?: KPISummary;
}

function Delta({ curr, prev, format }: { curr: number; prev: number; format: (n: number) => string }) {
  if (!prev) return null;
  const pct = prev !== 0 ? ((curr - prev) / prev) * 100 : 0;
  const up = pct >= 0;
  return (
    <span className={`text-xs font-medium ${up ? 'text-green-400' : 'text-red-400'}`}>
      {up ? '▲' : '▼'} {Math.abs(pct).toFixed(1)}%
    </span>
  );
}

export default function KPICards({ current, previous }: KPICardsProps) {
  const cards = [
    {
      label: 'Total Spend',
      value: formatCurrencyFull(current.totalSpend),
      prev: previous?.totalSpend,
      curr: current.totalSpend,
      format: formatCurrencyFull,
      icon: '💸',
      accent: 'border-l-blue-600',
    },
    {
      label: 'Total Revenue',
      value: formatCurrencyFull(current.totalRevenue),
      prev: previous?.totalRevenue,
      curr: current.totalRevenue,
      format: formatCurrencyFull,
      icon: '💰',
      accent: 'border-l-green-600',
    },
    {
      label: 'Overall ROAS',
      value: formatROAS(current.overallRoas),
      prev: previous?.overallRoas,
      curr: current.overallRoas,
      format: formatROAS,
      icon: '📈',
      accent: current.overallRoas >= 1.5 ? 'border-l-green-500' : current.overallRoas >= 1 ? 'border-l-yellow-500' : 'border-l-red-500',
    },
    {
      label: 'Purchases',
      value: current.totalPurchases.toString(),
      prev: previous?.totalPurchases,
      curr: current.totalPurchases,
      format: (n: number) => n.toString(),
      icon: '🛒',
      accent: 'border-l-purple-600',
    },
    {
      label: 'Avg CPA',
      value: current.avgCpa > 0 ? formatCurrencyFull(current.avgCpa) : '—',
      prev: previous?.avgCpa,
      curr: current.avgCpa,
      format: formatCurrencyFull,
      icon: '🎯',
      accent: 'border-l-orange-600',
    },
    {
      label: 'Avg CTR',
      value: formatPercent(current.avgCtr),
      prev: previous?.avgCtr,
      curr: current.avgCtr,
      format: formatPercent,
      icon: '👆',
      accent: 'border-l-cyan-600',
    },
    {
      label: 'Winners',
      value: current.winners.toString(),
      prev: previous?.winners,
      curr: current.winners,
      format: (n: number) => n.toString(),
      icon: '🏆',
      accent: 'border-l-green-500',
    },
    {
      label: 'Losers',
      value: current.losers.toString(),
      prev: previous?.losers,
      curr: current.losers,
      format: (n: number) => n.toString(),
      icon: '📉',
      accent: 'border-l-red-600',
    },
  ];

  return (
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
              <Delta curr={card.curr} prev={card.prev} format={card.format} />
            )}
            <span className="text-sm font-semibold text-white tabular-nums">{card.value}</span>
          </div>
        </div>
      ))}
    </div>
  );
}
