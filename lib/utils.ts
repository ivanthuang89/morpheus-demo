import { AdSetRow, OutcomeType, ThresholdSettings, ConceptRollup, KPISummary, DEFAULT_THRESHOLDS } from './types';

export function detectFunnel(campaignName: string): 'PRO' | 'RTG' | 'Unknown' {
  const upper = campaignName.toUpperCase();
  if (upper.includes('RTG') || upper.includes('RETARG') || upper.includes('RETARGET')) return 'RTG';
  if (upper.includes('PRO') || upper.includes('PROSP') || upper.includes('PROSPECT')) return 'PRO';
  return 'Unknown';
}

export function detectFormat(adSetName: string): 'Video' | 'Static' | 'Mixed' | 'Unknown' {
  const upper = adSetName.toUpperCase();
  const hasVideo = upper.includes('VIDEO') || upper.includes('VID') || upper.includes('REEL') || upper.includes('MOTION');
  const hasStatic = upper.includes('STATIC') || upper.includes('IMAGE') || upper.includes('IMG') || upper.includes('CAROUSEL');
  if (hasVideo && hasStatic) return 'Mixed';
  if (hasVideo) return 'Video';
  if (hasStatic) return 'Static';
  return 'Unknown';
}

export function computeOutcome(
  row: Pick<AdSetRow, 'funnel' | 'spend' | 'revenue' | 'purchases' | 'roas' | 'cpa'>,
  t: ThresholdSettings = DEFAULT_THRESHOLDS
): OutcomeType {
  const { funnel, spend, purchases, roas, cpa } = row;

  // Testing - Low Spend
  if (spend < t.lowSpendThreshold && purchases === 0) return 'Testing - Low Spend';

  // PRO Winner
  if (funnel === 'PRO') {
    if (purchases >= t.minPurchases && (roas > t.proWinnerRoas || cpa < t.proWinnerCpa)) {
      return 'PRO Winner';
    }
    if (spend > t.proLoserSpend && purchases <= 1) return 'Loser - High CPA';
  }

  // RTG Winner
  if (funnel === 'RTG') {
    if (purchases >= t.minPurchases && (roas > t.rtgWinnerRoas || cpa < t.rtgWinnerCpa)) {
      return 'RTG Winner';
    }
    if (spend > t.rtgLoserSpend && purchases === 0) return 'Loser - High CPA';
  }

  // Unknown funnel - use PRO thresholds by default
  if (funnel === 'Unknown') {
    if (purchases >= t.minPurchases && (roas > t.proWinnerRoas || cpa < t.proWinnerCpa)) {
      return 'PRO Winner';
    }
    if (spend > t.proLoserSpend && purchases <= 1) return 'Loser - High CPA';
  }

  return 'Average / Needs Data';
}

export function computeNextStep(outcome: OutcomeType, format: AdSetRow['format']): string {
  if (outcome === 'PRO Winner' || outcome === 'RTG Winner') {
    if (format === 'Video') return 'Scale budget +20%. Iterate with new hooks.';
    if (format === 'Static') return 'Scale budget. Test copy variations.';
    return 'Scale budget +20%. Test new variations.';
  }
  if (outcome === 'Loser - High CPA') return 'Pause. Reallocate to winners.';
  if (outcome === 'Testing - Low Spend') return 'Allow 3-5 more days.';
  return 'Monitor. Cap spend if CPA trends up.';
}

export function computeKPIs(rows: AdSetRow[]): KPISummary {
  const totalSpend = rows.reduce((s, r) => s + r.spend, 0);
  const totalRevenue = rows.reduce((s, r) => s + r.revenue, 0);
  const totalPurchases = rows.reduce((s, r) => s + r.purchases, 0);
  const overallRoas = totalSpend > 0 ? totalRevenue / totalSpend : 0;
  const avgCpa = totalPurchases > 0 ? totalSpend / totalPurchases : 0;
  const avgCtr = rows.length > 0 ? rows.reduce((s, r) => s + r.ctr, 0) / rows.length : 0;
  const winners = rows.filter(r => r.outcome === 'PRO Winner' || r.outcome === 'RTG Winner').length;
  const losers = rows.filter(r => r.outcome === 'Loser - High CPA').length;
  const testing = rows.filter(r => r.outcome === 'Testing - Low Spend').length;
  return { totalSpend, totalRevenue, totalPurchases, overallRoas, avgCpa, avgCtr, winners, losers, testing };
}

export function rollupConcepts(rows: AdSetRow[], thresholds: ThresholdSettings = DEFAULT_THRESHOLDS): ConceptRollup[] {
  const map = new Map<string, AdSetRow[]>();
  for (const row of rows) {
    // Extract concept: strip numbers and common suffixes to group similar ad sets
    const concept = extractConcept(row.adSetName);
    const key = `${concept}__${row.funnel}`;
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(row);
  }

  return Array.from(map.entries()).map(([key, adSets]) => {
    const totalSpend = adSets.reduce((s, r) => s + r.spend, 0);
    const totalRevenue = adSets.reduce((s, r) => s + r.revenue, 0);
    const totalPurchases = adSets.reduce((s, r) => s + r.purchases, 0);
    const roas = totalSpend > 0 ? totalRevenue / totalSpend : 0;
    const cpa = totalPurchases > 0 ? totalSpend / totalPurchases : 0;
    const avgCtr = adSets.length > 0 ? adSets.reduce((s, r) => s + r.ctr, 0) / adSets.length : 0;
    const funnel = adSets[0].funnel;

    // Determine predominant format
    const formats = adSets.map(r => r.format);
    const formatCounts = formats.reduce((acc, f) => { acc[f] = (acc[f] || 0) + 1; return acc; }, {} as Record<string, number>);
    const format = Object.entries(formatCounts).sort((a, b) => b[1] - a[1])[0][0] as AdSetRow['format'];

    const syntheticRow = { funnel, spend: totalSpend, revenue: totalRevenue, purchases: totalPurchases, roas, cpa };
    const outcome = computeOutcome(syntheticRow, thresholds);
    const nextStep = computeNextStep(outcome, format);
    const concept = key.split('__')[0];

    return { concept, funnel, format, totalSpend, totalRevenue, totalPurchases, roas, cpa, avgCtr, adSetCount: adSets.length, outcome, nextStep };
  });
}

function extractConcept(adSetName: string): string {
  // For the MMDDYY_Concept_Format_US_... naming convention: take segments
  // from index 1 until hitting a format keyword, replace hyphens with spaces.
  const FORMAT_KW = new Set(['static', 'video', 'ugc', 'image', 'carousel']);
  const parts = adSetName.split('_');
  const taken: string[] = [];
  for (let i = 1; i < parts.length; i++) {
    if (FORMAT_KW.has(parts[i].toLowerCase())) break;
    taken.push(parts[i]);
  }
  if (taken.length === 0) {
    // Fallback: strip version/number suffixes from raw name
    return adSetName
      .replace(/[\s_-]+v\d+$/i, '')
      .replace(/[\s_|-]+\d{1,3}$/i, '')
      .trim();
  }
  return taken.join(' ').replace(/-/g, ' ').trim();
}

export function formatCurrency(value: number): string {
  if (value >= 1000) return `$${(value / 1000).toFixed(1)}k`;
  return `$${value.toFixed(0)}`;
}

/** Full-precision currency with commas — for summary cards, never abbreviated */
export function formatCurrencyFull(value: number): string {
  return '$' + Math.round(value).toLocaleString('en-US');
}

export function formatPercent(value: number): string {
  return `${(value * 100).toFixed(2)}%`;
}

export function formatROAS(value: number): string {
  return `${(value * 100).toFixed(0)}%`;
}

export function roasColor(roas: number, funnel: 'PRO' | 'RTG' | 'Unknown', t: ThresholdSettings = DEFAULT_THRESHOLDS): string {
  const threshold = funnel === 'RTG' ? t.rtgWinnerRoas : t.proWinnerRoas;
  if (roas >= threshold) return 'text-green-400';
  if (roas >= threshold * 0.7) return 'text-yellow-400';
  return 'text-red-400';
}

export function cpaColor(cpa: number, funnel: 'PRO' | 'RTG' | 'Unknown', t: ThresholdSettings = DEFAULT_THRESHOLDS): string {
  if (cpa === 0) return 'text-gray-400';
  const threshold = funnel === 'RTG' ? t.rtgWinnerCpa : t.proWinnerCpa;
  if (cpa <= threshold) return 'text-green-400';
  if (cpa <= threshold * 1.5) return 'text-yellow-400';
  return 'text-red-400';
}

export function outcomeColor(outcome: OutcomeType): string {
  switch (outcome) {
    case 'PRO Winner': return 'bg-green-500/15 text-green-400 border border-green-500/20';
    case 'RTG Winner': return 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/20';
    case 'Loser - High CPA': return 'bg-red-500/15 text-red-400 border border-red-500/20';
    case 'Testing - Low Spend': return 'bg-blue-500/15 text-blue-400 border border-blue-500/20';
    default: return 'bg-zinc-500/15 text-zinc-400 border border-zinc-500/20';
  }
}
