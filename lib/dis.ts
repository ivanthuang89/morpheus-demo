import { google } from 'googleapis';
import { fetchNewsletterData } from './looker';

export interface DisRow {
  client: string;
  date: string;
  publisher: string;
  placement: string;
  pdfUrl?: string;         // hyperlink from col D — Google Drive PDF link, if present
  spend: number;
  starts: number;
  tofuCount: number;
  tofuDollars: number;
  funded: number;
  fundedDollars: number;
  cpFunded: number;        // col O: cost per funded investor
  tofuRoas: number;        // col T: TOFU ROAS as a number (e.g. 343 = 343%)
  fundedRoas: number;      // col U: Funded ROAS as a number (e.g. 77 = 77%)
  dayOfWeek: string;
  month: string;
  year: string;
  campaignStage: string;   // col AC: Evergreen | Final Month | Final Week | Final Day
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
  return new google.auth.JWT({
    email: 'morpheus-sheets@morpheus-490203.iam.gserviceaccount.com',
    key: '-----BEGIN PRIVATE KEY-----\nMIIEvAIBADANBgkqhkiG9w0BAQEFAASCBKYwggSiAgEAAoIBAQCfPAIWcRStNZJt\nutORbVaRXFWezrVkw5/l3ltSIu0j27pVFsBkznaFUi92djjwvdD6yP+P3eXn7EjS\nidgEgNHLnaOmZ/EY3nErJSUemGcDDpZondbRxcGUyNtucILsRc4k05wzLXB6hi3r\nhTvnvvFXs2YdZr7XPUDMvW3uvepTndz1NpMWgNIW/O6V/akyt8ZNsK/i81xsmrEN\n0X+NMVlCL8rD5ll5TVejayHwi9tHKzVYu9LWEGG2bPg1SCauaNFGwraMMfM8J/hg\nXcXZZsxpIOjO39tlj6ON7mm6wm7JK/oRBsuxn6jZ1RAL+TSNjCqw/UO7rHlaD++A\ndQWYzDN/AgMBAAECggEACj26yKS3NrimVUZZyxWkJq8wlokm43ctdoRJjUvPwqmk\nH0raTuF0f/icMttBqEIdCbQZs7AK1FK/EENrUEbUt2rJFq/Cst3Dm4nFDGWy4mBy\nzgGwykcUvzP34O99jCKlMnslpaj7ffXZSDeGdc4zCXfxTlzIU2GOJFzekCdIxd3c\nWa9AYSGggvf7+s66Nd3JCTOzh1RBT1NisfEPyzT91N+zIdRm9KRup9vIr41gydm2\nZKat7zkOmq83v1OVMIKNDCcoi1ehR1kjz4mgvJQRy6tpq0cZ9HKPVrfJ5MxPr0Qf\npbsfDmW/S+Pe9ETQGHBFOFGBDYLRiYW9YoCLocxsuQKBgQDNWituJ2W4zMrYMPjS\nKouD0ic+gd2tIaXXVSoiO4mxxdnOr1gOKhXPEm4hfrBt5miV0etjkDy38ShrN/MV\nQhr6GYTK8G4Bw1cVYi7PymVgyj3EobLqfdFuNLpyEmawZ7Ewfs2zWTBVHTkPc78A\nMuJm+1JnXzSKyDoACzD8xWS8ZQKBgQDGgfvlUhqyANuacjde6/3sqgP2cuSxcanX\nRaK0NxDYgeQqgsIdVHoz8baThpBl9FEnjU74yKbKR53tV/2EVDU1dMaX8f/Ka5xm\nzvcg7OJNFii5PXdzByw2m2Wco+mIG+NwmkEQeqQQZzSEvxy5xlMtK+AabpNSGCps\njvYKv5nYEwKBgDWXFYRutaYvk7Qtu5GlVrl1C5bNb1tyT4RNjmxWm02Qc5HzwogX\nxY8/oQwOst5LZfnLSaG3D5F1VvX8KOzgTof8RuJrMlo1bzF+aPcDO8exn8MD69w0\nL4aSLiH82V2qAdzFCsuGOA3OTYjRzQOxQ9JaPhwKBX0+WZyPTx54KRzdAoGAAg26\nM2ckC49itjhURlEesWIY5GXP494PKcD4q/Cd5f+CAsaTh4YmNX9cqi4MNGHQrR4T\nIRPCVfljst7kKohMfJ8Wpt/EC64NUir194s71BxUk4YFRFVgqbf11ycC9XuEYNfX\nsHn0VI8cxfrMK0fX+HGpwdw+/exuE+1usjHFP60CgYBTNtWyt4qIXtolBnJSLyj5\nC/fm5kQiuOxWcNcUW0eK6ohtP2FUVaw+CDIulN/MiZci/3K50f494NF1MJFmn4EU\n+V11jO7vylx5LeW+MMaa0jQnsi0UtlGGNLZumS8yO0BlqX52HaGkSD8dzoVJUScg\nfvRHnPYx5KAoeq9pVAr1Yw==\n-----END PRIVATE KEY-----\n',
    scopes: [
      'https://www.googleapis.com/auth/spreadsheets.readonly',
      ...extraScopes,
    ],
  });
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
        publisher:     r.publisher,
        placement:     r.placement,
        pdfUrl:        undefined,
        spend:         r.spend,
        starts:        0,
        tofuCount:     0,
        tofuDollars:   0,
        funded:        r.funded,
        fundedDollars,
        cpFunded:      r.funded > 0 ? r.spend / r.funded : 0,
        tofuRoas:      0,
        fundedRoas:    r.fundedRoas,
        dayOfWeek,
        month,
        year,
        campaignStage: 'Evergreen',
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

export function buildDISIssuerContext(rows: DisRow[], issuerName: string): string {
  if (rows.length === 0) return '';

  const sorted = [...rows]
    .sort((a, b) => parseDisDate(b.date) - parseDisDate(a.date))
    .slice(0, 150);

  const lines = sorted.map(r =>
    `  [${r.date}] ${r.publisher} | Spend: $${Math.round(r.spend)} | Funded: ${r.funded} | Funded ROAS: ${Math.round(r.fundedRoas)}%`
  );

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
