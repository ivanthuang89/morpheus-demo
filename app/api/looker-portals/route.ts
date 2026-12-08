import { NextResponse } from 'next/server';
import { queryLookerExplore } from '@/lib/looker';
import { isDemoMode } from '@/lib/demo';

export const runtime = 'nodejs';
export const maxDuration = 60;

const PORTAL_FIELDS = [
  'dim_deal_portal.company_id',
  'dim_deal_portal.portal_uid',
  'dim_deal_portal.deal_id',
  'dim_deal_portal.deal_id_with_name',
  'dim_deal_portal.portal_current_state',
];

const SEARCHES: { label: string; filter: string }[] = [
  { label: 'EnergyX',              filter: '%EnergyX%' },
  { label: 'Frontieras',           filter: '%Frontieras%' },
  { label: 'TerraCycle',           filter: '%TerraCycle%' },
  { label: 'Bouqs',                filter: '%Bouqs%' },
  { label: 'ART',                  filter: '%Automated Retail%' },
  { label: 'Tipsy Putt',           filter: '%Tipsy%' },
  { label: 'Dit AgTech',           filter: '%DIT AgTech%' },
  { label: 'United States Tungsten', filter: '%Tungsten%' },
];

export async function GET() {
  if (isDemoMode) {
    return NextResponse.json({ count: 0, results: [] });
  }

  try {
const results = await Promise.all(
      SEARCHES.map(async ({ label, filter }) => {
        const rows = await queryLookerExplore(
          'marketing_performance',
          'paid_media_metrics',
          PORTAL_FIELDS,
          { 'dim_deal_portal.deal_id_with_name': filter },
          50,
        );
        console.log(`[looker-portals] ${label}: ${rows.length} rows`);
        return { label, rows };
      }),
    );

    const combined = results.flatMap(({ label, rows }) =>
      rows.map(r => ({ ...r, _search: label })),
    );

    return NextResponse.json({ count: combined.length, results });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[looker-portals] failed: ${msg}`);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
