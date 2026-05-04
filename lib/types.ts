export interface AdSetRow {
  id: string;
  adSetName: string;
  campaignName: string;
  funnel: 'PRO' | 'RTG' | 'Unknown';
  format: 'Video' | 'Static' | 'Mixed' | 'Unknown';
  spend: number;
  revenue: number;
  purchases: number;
  roas: number;
  cpa: number;
  ctr: number;
  impressions: number;
  clicks: number;
  starts?: number;
  outcome: OutcomeType;
  nextStep: string;
  adName?: string;
  thumbnail_url?: string;
}

export type OutcomeType =
  | 'Testing - Low Spend'
  | 'PRO Winner'
  | 'RTG Winner'
  | 'Loser - High CPA'
  | 'Average / Needs Data';

export interface ThresholdSettings {
  proWinnerRoas: number;
  proWinnerCpa: number;
  rtgWinnerRoas: number;
  rtgWinnerCpa: number;
  proLoserSpend: number;
  rtgLoserSpend: number;
  minPurchases: number;
  lowSpendThreshold: number;
}

export const DEFAULT_THRESHOLDS: ThresholdSettings = {
  proWinnerRoas: 1.5,
  proWinnerCpa: 2500,
  rtgWinnerRoas: 2.0,
  rtgWinnerCpa: 1000,
  proLoserSpend: 3000,
  rtgLoserSpend: 1000,
  minPurchases: 2,
  lowSpendThreshold: 500,
};

export interface ConceptRollup {
  concept: string;
  funnel: 'PRO' | 'RTG' | 'Unknown';
  format: 'Video' | 'Static' | 'Mixed' | 'Unknown';
  totalSpend: number;
  totalRevenue: number;
  totalPurchases: number;
  roas: number;
  cpa: number;
  avgCtr: number;
  adSetCount: number;
  outcome: OutcomeType;
  nextStep: string;
}

export interface KPISummary {
  totalSpend: number;
  totalRevenue: number;
  totalPurchases: number;
  overallRoas: number;
  avgCpa: number;
  avgCtr: number;
  winners: number;
  losers: number;
  testing: number;
}

export interface DateRange {
  type: 'last_7d' | 'last_14d' | 'last_30d' | 'mtd' | 'custom';
  startDate?: string;
  endDate?: string;
}

export interface AppData {
  current: AdSetRow[];
  ads?: AdSetRow[];      // ad-level data, lazy-loaded after ad sets
  previous?: AdSetRow[];
  loadedAt?: string;
  source?: 'csv' | 'api';
  accountName?: string;
  accountId?: string;
  dateLabel?: string;
  priorLabel?: string;   // e.g. "vs prior 7d" — shown near KPI cards
}
