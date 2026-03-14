'use client';
import { useState, useEffect, useRef } from 'react';
import { SheetRow } from '@/lib/sheets';

type Severity = 'critical' | 'warning' | 'ok';

interface Alert {
  id: string;
  severity: Severity;
  message: string;
  section: 'daily' | 'period';
}

interface AlertPanelProps {
  sheetsData: { daily: SheetRow[]; forecast: SheetRow[] } | null;
  accountId?: string;
  accountName?: string;
  dateRange?: string;
  customStart?: string;
  customEnd?: string;
}

function computeAlerts(
  sheetsData: { daily: SheetRow[]; forecast: SheetRow[] } | null,
  dateRange: string,
  customStart: string,
  customEnd: string,
): Alert[] {
  if (!sheetsData) return [];
  const alerts: Alert[] = [];

  // Parse date from M/D/YY format
  const parseD = (s: string): Date | null => {
    const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/);
    return m ? new Date(2000 + parseInt(m[3]), parseInt(m[1]) - 1, parseInt(m[2])) : null;
  };

  const today = new Date(); today.setHours(23, 59, 59, 999);
  const twoDaysAgo = new Date(today); twoDaysAgo.setDate(today.getDate() - 2);

  // --- DAILY PULSE (last 48 hours from data.daily) ---
  // Get last 2 rows with data
  const recentRows = sheetsData.daily
    .filter(r => { const d = parseD(r.date); return d && d >= twoDaysAgo; })
    .slice(0, 2);

  // 1. Spend >20% above or below daily target
  if (recentRows.length > 0) {
    const latest = recentRows[0];
    const fc = sheetsData.forecast.find(r => r.date === latest.date);
    if (fc && fc.snapshot.spend > 0) {
      const delta = ((latest.actuals.spend - fc.snapshot.spend) / fc.snapshot.spend) * 100;
      if (delta > 20) {
        alerts.push({ id: 'spend-high', severity: 'warning', section: 'daily',
          message: `Daily spend on ${latest.date} is ${delta.toFixed(0)}% above target ($${Math.round(latest.actuals.spend).toLocaleString()} vs $${Math.round(fc.snapshot.spend).toLocaleString()} target).` });
      } else if (delta < -20) {
        alerts.push({ id: 'spend-low', severity: 'critical', section: 'daily',
          message: `Daily spend on ${latest.date} is ${Math.abs(delta).toFixed(0)}% below target ($${Math.round(latest.actuals.spend).toLocaleString()} vs $${Math.round(fc.snapshot.spend).toLocaleString()} target).` });
      }
    }
  }

  // 2. Funded investors = 0 for 2+ consecutive days
  if (recentRows.length >= 2 && recentRows[0].actuals.funded === 0 && recentRows[1].actuals.funded === 0) {
    alerts.push({ id: 'funded-zero', severity: 'critical', section: 'daily',
      message: `No funded investors recorded for 2+ consecutive days (${recentRows[1].date} and ${recentRows[0].date}).` });
  }

  // 3. Previously active channel shows $0 spend today
  if (recentRows.length >= 2) {
    const todayRow = recentRows[0];
    const prevRow  = recentRows[1];
    const prevChannels = Object.keys(prevRow.channels ?? {}).filter(ch => (prevRow.channels[ch]?.spend ?? 0) > 100);
    for (const ch of prevChannels) {
      if ((todayRow.channels?.[ch]?.spend ?? 0) === 0) {
        alerts.push({ id: `channel-zero-${ch}`, severity: 'warning', section: 'daily',
          message: `${ch} had $0 spend on ${todayRow.date} after spending $${Math.round(prevRow.channels[ch].spend).toLocaleString()} on ${prevRow.date}.` });
      }
    }
  }

  // --- PERIOD ALERTS ---
  const filterRows = (rows: SheetRow[]) => {
    if (dateRange === 'custom' && customStart && customEnd) {
      const s = new Date(customStart + 'T00:00:00'); const e = new Date(customEnd + 'T23:59:59');
      return rows.filter(r => { const d = parseD(r.date); return d && d >= s && d <= e; });
    }
    const days = dateRange === 'last_7d' ? 7 : dateRange === 'last_14d' ? 14 : 30;
    const cutoff = new Date(today); cutoff.setDate(today.getDate() - days);
    return rows.filter(r => { const d = parseD(r.date); return d && d >= cutoff; });
  };

  const periodForecast = filterRows(sheetsData.forecast);
  const actualFunded = periodForecast.reduce((s, r) => s + r.actuals.fundedDollars, 0);
  const targetFunded = periodForecast.reduce((s, r) => s + r.snapshot.fundedDollars, 0);

  // 4. Funded $ tracking >15% behind target
  if (targetFunded > 0) {
    const fundedDelta = ((actualFunded - targetFunded) / targetFunded) * 100;
    if (fundedDelta < -15) {
      alerts.push({ id: 'funded-behind', severity: 'critical', section: 'period',
        message: `Funded $ is ${Math.abs(fundedDelta).toFixed(0)}% behind target for the period ($${Math.round(actualFunded).toLocaleString()} actual vs $${Math.round(targetFunded).toLocaleString()} target).` });
    } else if (fundedDelta < -5) {
      alerts.push({ id: 'funded-at-risk', severity: 'warning', section: 'period',
        message: `Funded $ is ${Math.abs(fundedDelta).toFixed(0)}% below target for the period ($${Math.round(actualFunded).toLocaleString()} actual vs $${Math.round(targetFunded).toLocaleString()} target).` });
    } else {
      alerts.push({ id: 'funded-ok', severity: 'ok', section: 'period',
        message: `Funded $ is ${fundedDelta >= 0 ? '+' : ''}${fundedDelta.toFixed(0)}% vs target ($${Math.round(actualFunded).toLocaleString()} of $${Math.round(targetFunded).toLocaleString()} target).` });
    }
  }

  // 5. CP Funded trending worse (last 7d vs prior 7d)
  const dailyRows = sheetsData.daily.filter(r => r.actuals.spend > 0);
  const last7 = dailyRows.slice(0, 7);
  const prior7 = dailyRows.slice(7, 14);
  if (last7.length >= 3 && prior7.length >= 3) {
    const cpLast  = last7.reduce((s,r) => s + r.actuals.spend, 0) / Math.max(1, last7.reduce((s,r) => s + r.actuals.funded, 0));
    const cpPrior = prior7.reduce((s,r) => s + r.actuals.spend, 0) / Math.max(1, prior7.reduce((s,r) => s + r.actuals.funded, 0));
    if (cpPrior > 0 && cpLast > cpPrior * 1.15) {
      alerts.push({ id: 'cp-worse', severity: 'warning', section: 'period',
        message: `Cost per Funded has risen ${(((cpLast - cpPrior) / cpPrior) * 100).toFixed(0)}% over the last 7 days vs the prior 7 days ($${Math.round(cpLast).toLocaleString()} vs $${Math.round(cpPrior).toLocaleString()}).` });
    }
  }

  // 6. FB Pro share of total spend changed >20% vs prior period
  const fbProLast  = last7.reduce((s,r) => s + (r.channels?.['Facebook Prospecting']?.spend ?? 0), 0);
  const totalLast  = last7.reduce((s,r) => s + r.actuals.spend, 0);
  const fbProPrior = prior7.reduce((s,r) => s + (r.channels?.['Facebook Prospecting']?.spend ?? 0), 0);
  const totalPrior = prior7.reduce((s,r) => s + r.actuals.spend, 0);
  if (totalLast > 0 && totalPrior > 0) {
    const shareLast  = (fbProLast / totalLast) * 100;
    const sharePrior = (fbProPrior / totalPrior) * 100;
    const shareChange = shareLast - sharePrior;
    if (Math.abs(shareChange) > 20) {
      alerts.push({ id: 'fbpro-share', severity: 'warning', section: 'period',
        message: `Facebook Prospecting share of total spend has ${shareChange > 0 ? 'increased' : 'decreased'} by ${Math.abs(shareChange).toFixed(0)} percentage points vs the prior 7 days (${shareLast.toFixed(0)}% now vs ${sharePrior.toFixed(0)}% prior).` });
    }
  }

  return alerts.filter(a => a.severity !== 'ok' || alerts.filter(x => x.severity !== 'ok').length === 0);
}

function getStoredDismissals(accountId: string): Record<string, number> {
  try { return JSON.parse(localStorage.getItem(`alerts_dismissed_${accountId}`) ?? '{}'); }
  catch { return {}; }
}
function storeDismissals(accountId: string, d: Record<string, number>) {
  localStorage.setItem(`alerts_dismissed_${accountId}`, JSON.stringify(d));
}

export default function AlertPanel({ sheetsData, accountId = '', accountName = '', dateRange = 'last_30d', customStart = '', customEnd = '' }: AlertPanelProps) {
  const [open, setOpen] = useState(false);
  const [dismissals, setDismissals] = useState<Record<string, number>>({});
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setDismissals(getStoredDismissals(accountId));
  }, [accountId]);

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  const allAlerts = computeAlerts(sheetsData, dateRange, customStart, customEnd);
  const now = Date.now();
  const visibleAlerts = allAlerts.filter(a => {
    const d = dismissals[a.id];
    if (!d) return true;
    if (d === -1) return false;
    return now > d + 24 * 60 * 60 * 1000;
  });

  const dismiss = (id: string) => {
    const next = { ...dismissals, [id]: -1 };
    setDismissals(next);
    storeDismissals(accountId, next);
  };

  const dailyAlerts  = visibleAlerts.filter(a => a.section === 'daily');
  const periodAlerts = visibleAlerts.filter(a => a.section === 'period');

  const severityDot = (s: Severity) =>
    s === 'critical' ? 'bg-red-500' : s === 'warning' ? 'bg-amber-400' : 'bg-emerald-400';

  const bellColor = visibleAlerts.some(a => a.severity === 'critical')
    ? 'text-red-400'
    : visibleAlerts.some(a => a.severity === 'warning')
    ? 'text-amber-400'
    : 'text-emerald-400';

  return (
    <div ref={ref} className="relative">
      {/* Bell button */}
      <button
        onClick={() => setOpen(v => !v)}
        className={`relative p-1.5 transition-colors hover:text-white ${bellColor}`}
        title="Alerts"
      >
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
        </svg>
        {visibleAlerts.length > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 bg-red-500 text-white text-[9px] font-bold rounded-full flex items-center justify-center px-1">
            {visibleAlerts.length > 9 ? '9+' : visibleAlerts.length}
          </span>
        )}
      </button>

      {/* Dropdown panel */}
      {open && (
        <div className="absolute right-0 top-full mt-2 w-[380px] max-h-[480px] bg-zinc-900 border border-zinc-700 rounded-xl shadow-2xl overflow-hidden flex flex-col z-50">
          {/* Header */}
          <div className="px-4 py-2.5 border-b border-zinc-800 flex items-center justify-between">
            <span className="text-xs font-semibold text-zinc-300">Alerts</span>
            {accountName && <span className="text-xs text-zinc-500">{accountName}</span>}
          </div>

          {/* Scrollable content */}
          <div className="overflow-y-auto flex-1">
            {visibleAlerts.length === 0 ? (
              <div className="flex items-center gap-2.5 px-4 py-4">
                <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0"></span>
                <span className="text-xs text-emerald-400 font-medium">All clear{accountName ? ` · ${accountName} is on track` : ''}</span>
              </div>
            ) : (
              <>
                {dailyAlerts.length > 0 && (
                  <div>
                    <div className="px-4 py-2 border-b border-zinc-800/60">
                      <span className="text-[10px] font-semibold text-zinc-500 uppercase tracking-widest">Daily Pulse</span>
                    </div>
                    {dailyAlerts.map(a => (
                      <div key={a.id} className="flex items-start gap-3 px-4 py-3 border-b border-zinc-800/40 hover:bg-zinc-800/30 transition-colors">
                        <span className={`mt-0.5 w-2 h-2 rounded-full shrink-0 ${severityDot(a.severity)}`} />
                        <p className="text-xs text-zinc-300 flex-1 leading-relaxed">{a.message}</p>
                        <button
                          onClick={() => dismiss(a.id)}
                          className="shrink-0 text-[10px] text-zinc-600 hover:text-zinc-400 transition-colors whitespace-nowrap ml-2"
                        >
                          Dismiss
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {periodAlerts.length > 0 && (
                  <div>
                    <div className="px-4 py-2 border-b border-zinc-800/60">
                      <span className="text-[10px] font-semibold text-zinc-500 uppercase tracking-widest">Period Alerts</span>
                    </div>
                    {periodAlerts.map(a => (
                      <div key={a.id} className="flex items-start gap-3 px-4 py-3 border-b border-zinc-800/40 last:border-0 hover:bg-zinc-800/30 transition-colors">
                        <span className={`mt-0.5 w-2 h-2 rounded-full shrink-0 ${severityDot(a.severity)}`} />
                        <p className="text-xs text-zinc-300 flex-1 leading-relaxed">{a.message}</p>
                        <button
                          onClick={() => dismiss(a.id)}
                          className="shrink-0 text-[10px] text-zinc-600 hover:text-zinc-400 transition-colors whitespace-nowrap ml-2"
                        >
                          Dismiss
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
