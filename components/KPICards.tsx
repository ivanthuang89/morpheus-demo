'use client';

import { KPISummary } from '@/lib/types';
import { formatCurrency, formatCurrencyFull, formatROAS, formatPercent } from '@/lib/utils';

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
      accent: 'border-blue-800',
    },
    {
      label: 'Total Revenue',
      value: formatCurrencyFull(current.totalRevenue),
      prev: previous?.totalRevenue,
      curr: current.totalRevenue,
      format: formatCurrencyFull,
      icon: '💰',
      accent: 'border-green-800',
    },
    {
      label: 'Overall ROAS',
      value: formatROAS(current.overallRoas),
      prev: previous?.overallRoas,
      curr: current.overallRoas,
      format: formatROAS,
      icon: '📈',
      accent: current.overallRoas >= 1.5 ? 'border-green-700' : current.overallRoas >= 1 ? 'border-yellow-700' : 'border-red-700',
    },
    {
      label: 'Purchases',
      value: current.totalPurchases.toString(),
      prev: previous?.totalPurchases,
      curr: current.totalPurchases,
      format: (n: number) => n.toString(),
      icon: '🛒',
      accent: 'border-purple-800',
    },
    {
      label: 'Avg CPA',
      value: current.avgCpa > 0 ? formatCurrencyFull(current.avgCpa) : '—',
      prev: previous?.avgCpa,
      curr: current.avgCpa,
      format: formatCurrencyFull,
      icon: '🎯',
      accent: 'border-orange-800',
    },
    {
      label: 'Avg CTR',
      value: formatPercent(current.avgCtr),
      prev: previous?.avgCtr,
      curr: current.avgCtr,
      format: formatPercent,
      icon: '👆',
      accent: 'border-cyan-800',
    },
    {
      label: 'Winners',
      value: current.winners.toString(),
      prev: previous?.winners,
      curr: current.winners,
      format: (n: number) => n.toString(),
      icon: '🏆',
      accent: 'border-green-700',
    },
    {
      label: 'Losers',
      value: current.losers.toString(),
      prev: previous?.losers,
      curr: current.losers,
      format: (n: number) => n.toString(),
      icon: '📉',
      accent: 'border-red-700',
    },
  ];

  return (
    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
      {cards.map(card => (
        <div key={card.label} className={`bg-zinc-900 border ${card.accent} rounded-xl p-4`}>
          <div className="flex items-center justify-between mb-1">
            <span className="text-xs text-zinc-500 uppercase tracking-wide">{card.label}</span>
            <span className="text-base">{card.icon}</span>
          </div>
          <div className="text-xl font-bold text-white">{card.value}</div>
          {previous && card.prev !== undefined && (
            <div className="mt-1 flex items-center gap-1.5">
              <Delta curr={card.curr} prev={card.prev} format={card.format} />
              <span className="text-xs text-zinc-600">vs prev</span>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
