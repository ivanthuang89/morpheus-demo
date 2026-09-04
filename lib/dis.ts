import { fetchNewsletterData } from './looker';
import { getGoogleAuth } from './google-auth';

export interface DisRow {
  client: string;
  date: string;
  publisher: string;
  placement: string;
  sendCategory?: string;   // Looker int_partnership_metrics.send_category — Committed | Sponsored Content | Ongoing | Remnant | ... | '' (uncategorized)
  pdfUrl?: string;         // hyperlink from col D — Google Drive PDF link, if present
  spend: number;
  traffic: number;
  starts: number;
  tofuCount: number;
  tofuDollars: number;
  funded: number;
  fundedDollars: number;
  cpFunded: number;        // col O: cost per funded investor — client-computed spend/funded (kept as-is; see costPerFunded for the Looker-native equivalent)
  tofuRoas: number;        // col T: TOFU ROAS as a number (e.g. 343 = 343%) — now the real Looker-native tofu_to_spend_ratio*100
  fundedRoas: number;      // col U: Funded ROAS as a number (e.g. 77 = 77%)
  dayOfWeek: string;
  month: string;
  year: string;
  campaignStage: string;   // col AC: Evergreen | Final Month | Final Week | Final Day | closing | key_period | standard | unknown
  isoDate: string;         // raw ISO date — used for campaign stage enrichment
  portalId?: string;       // Looker portal_id — used to fetch critical periods
  // Send Log 19-column parity (see lib/sendMetrics.ts) — Looker-native, not re-derived.
  costPerFunded?:   number; // int_partnership_metrics.cost_per_funded_investor
  tofuToFundedPct?: number; // int_partnership_metrics.tofu_to_funded_percentage * 100
  fundedDollarPct?: number; // int_partnership_metrics.funded_amount_percentage * 100
}

const DIS_SHEET_ID = '1T4zg22aPYhVwl_2a1Pzlv9ZYxYG--ozJKpuA5HqwRds';
const CACHE_TTL = 6 * 60 * 60 * 1000; // 6 hours
let disCache: { data: DisRow[]; ts: number } | null = null;

function parseCampaignStage(v: string | undefined): string {
  const s = (v ?? '').trim();
  if (s === 'Final Month') return 'Final Month';
  if (s === 'Final Week') return 'Final Week';
  if (s === 'Last Day' || s === 'Final Day') return 'Final Day';
  return 'Evergreen'; // 'N/A' or empty → Evergreen
}

function parseNum(v: string | undefined): number {
  if (!v || v.trim() === '' || v.trim() === '-') return 0;
  return parseFloat(v.replace(/[$,%]/g, '').replace(/,/g, '')) || 0;
}

export function getDisAuth(extraScopes: string[] = []) {
  return getGoogleAuth([
    'https://www.googleapis.com/auth/spreadsheets.readonly',
    ...extraScopes,
  ]);
}

export async function fetchDISRows(): Promise<DisRow[]> {
  if (disCache && Date.now() - disCache.ts < CACHE_TTL) return disCache.data;

  console.log('[fetchDISRows] cache miss — fetching newsletter data from Looker (partnership_metrics)');
  let lookerRows: Awaited<ReturnType<typeof fetchNewsletterData>>;
  try {
    lookerRows = await fetchNewsletterData(); // no portalId = cross-portfolio
  } catch (err) {
    console.error('[fetchDISRows] fetchNewsletterData failed — returning empty rows:', err);
    return [];
  }

  const rows: DisRow[] = lookerRows
    .filter(r => r.publisher)
    .map(r => {
      // Derive day-of-week, month, year from the ISO date
      const d = new Date(r.isoDate + 'T00:00:00');
      const valid = !isNaN(d.getTime());
      const dayOfWeek = valid ? d.toLocaleDateString('en-US', { weekday: 'long' }) : '';
      const month     = valid ? d.toLocaleDateString('en-US', { month: 'long' })   : '';
      const year      = valid ? String(d.getFullYear())                              : '';
      // Approximate fundedDollars from spend × ROAS (total_funded_amount not in explore)
      const fundedDollars = r.spend > 0 && r.fundedRoas > 0
        ? r.spend * (r.fundedRoas / 100)
        : 0;
      return {
        client:        r.client,
        date:          r.date,
        isoDate:       r.isoDate,
        portalId:      r.portalId || undefined,
        publisher:     r.publisher,
        placement:     r.placement,
        sendCategory:  r.sendCategory,
        pdfUrl:        undefined,
        spend:         r.spend,
        traffic:       r.traffic,
        starts:        r.starts,
        tofuCount:     r.tofuCount,
        tofuDollars:   r.tofuDollars,
        funded:        r.funded,
        fundedDollars: r.fundedDollars > 0 ? r.fundedDollars : fundedDollars,
        cpFunded:      r.funded > 0 ? r.spend / r.funded : 0,
        tofuRoas:      r.tofuRoas ?? 0,
        fundedRoas:    r.fundedRoas,
        dayOfWeek,
        month,
        year,
        campaignStage: 'Evergreen',
        costPerFunded:   r.costPerFunded,
        tofuToFundedPct: r.tofuToFundedPct,
        fundedDollarPct: r.fundedDollarPct,
      };
    });

  console.log(`[DIS] Looker newsletter rows mapped: ${rows.length}`);
  disCache = { data: rows, ts: Date.now() };
  return rows;
}

function parseDisDate(s: string): number {
  if (!s) return 0;
  const parts = s.split('/');
  if (parts.length === 3) {
    const yr = parseInt(parts[2]) < 100 ? 2000 + parseInt(parts[2]) : parseInt(parts[2]);
    return new Date(yr, parseInt(parts[0]) - 1, parseInt(parts[1])).getTime();
  }
  const d = new Date(s);
  return isNaN(d.getTime()) ? 0 : d.getTime();
}

export function buildDISIssuerContext(rows: DisRow[], issuerName: string, limit = 150): string {
  if (rows.length === 0) return '';

  const sorted = [...rows]
    .sort((a, b) => parseDisDate(b.date) - parseDisDate(a.date))
    .slice(0, limit);

  const lines = sorted.map(r => {
    const startRate = r.traffic > 0 ? Math.round((r.starts / r.traffic) * 100) : 0;
    return `  [${r.date}] ${r.publisher} | Spend: $${Math.round(r.spend)} | Funded: ${r.funded} | Funded ROAS: ${Math.round(r.fundedRoas)}% | Traffic: ${r.traffic} | Starts: ${r.starts} (${startRate}% start rate)`;
  });

  return `\n\nDIS NEWSLETTER DATA — ${issuerName} (${rows.length} total sends, showing most recent ${sorted.length}):\n${lines.join('\n')}`;
}

export function buildDISContext(rows: DisRow[]): string {
  if (rows.length === 0) return '';

  const pubMap = new Map<string, { spend: number; fundedDollars: number; funded: number; clients: Set<string>; sends: number }>();
  for (const r of rows) {
    if (!r.publisher || r.spend === 0) continue;
    if (!pubMap.has(r.publisher)) pubMap.set(r.publisher, { spend: 0, fundedDollars: 0, funded: 0, clients: new Set(), sends: 0 });
    const p = pubMap.get(r.publisher)!;
    p.spend += r.spend;
    p.fundedDollars += r.fundedDollars;
    p.funded += r.funded;
    p.sends += 1;
    if (r.client) p.clients.add(r.client);
  }

  const top = Array.from(pubMap.entries())
    .map(([pub, d]) => ({ pub, roas: d.spend > 0 ? (d.fundedDollars / d.spend) * 100 : 0, funded: d.funded, clients: Array.from(d.clients) }))
    .filter(p => p.roas > 0 && p.funded > 0)
    .sort((a, b) => b.roas - a.roas)
    .slice(0, 10);

  if (top.length === 0) return '';

  const lines = top.map(p =>
    `  ${p.pub}: ${Math.round(p.roas)}% avg Funded ROAS, ${p.funded} total funded investors, best with: ${p.clients.slice(0, 3).join(', ')}`
  );

  return `\n\nHISTORICAL PUBLISHER INTELLIGENCE (newsletter sends 2021–2024, ${rows.length} total sends across 66 clients):\nTop 10 publishers by Funded ROAS:\n${lines.join('\n')}`;
}
