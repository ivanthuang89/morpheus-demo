import { NextResponse, type NextRequest } from 'next/server';
import { fetchDISRows } from '@/lib/dis';
import { fetchCriticalPeriods, getCampaignStage } from '@/lib/looker';
import { isDemoMode } from '@/lib/demo';
import { DEMO_DIS_ROWS, DEMO_DIS_PUBLISHERS, DEMO_DIS_CLIENTS } from '@/lib/demoData';

// Strip all deal-type, year, round, and entity suffixes from the END of a
// portal name so that multiple portals for the same issuer collapse to a
// single entry in the clients dropdown.
//
// Strips (repeatedly until stable):
//   - Reg / Regulation A / A+ / CF / D / S
//   - 506c / 506b
//   - Years 2021–2026
//   - Round N / (Round N)
//   - Dollar amounts like $13.00
//   - Words: Offering, Direct, Launch, Live
//   - Parentheticals: (US), (Canada), (Round N)
//   - Entity suffixes: Ltd., Inc., Corp., LLC
//   - Leading/trailing " - " separators and whitespace
const SUFFIX_PATTERNS = [
  /\s*[-–]\s*$/,                                                    // trailing dash
  /\s*\(Round\s*\d+\)\s*$/i,                                       // (Round N)
  /\s*Round\s*\d+\s*$/i,                                           // Round N
  /\s*\((?:US|Canada|CA|UK)\)\s*$/i,                               // (US) (Canada) etc.
  /\s*\b(?:Ltd|Inc|Corp|LLC)\.?\s*$/i,                             // entity suffixes
  /\s*\$\d+(?:\.\d+)?\s*$/,                                        // dollar amounts
  /\s*\b20(?:2[1-6])\b\s*$/,                                       // years 2021–2026
  /\s*\b(?:Reg(?:ulation)?\s*(?:A\+?|CF|D|S)|506[bc])\b.*$/i,     // reg types + anything after
  /\s*\bCF\b\s*$/i,                                                // bare "CF" (e.g. "Aura Health CF")
  /\s*\b(?:Offering|Direct|Launch|Live)\s*$/i,                     // trailing keywords
  /\s*[-–]\s*$/,                                                    // trailing dash (second pass)
];

export function stripDealType(name: string): string {
  let s = name.trim();
  let prev = '';
  while (s !== prev) {
    prev = s;
    for (const re of SUFFIX_PATTERNS) s = s.replace(re, '').trim();
  }
  return s;
}

export async function GET(request: NextRequest) {
  if (isDemoMode) {
    return NextResponse.json({ rows: DEMO_DIS_ROWS, publishers: DEMO_DIS_PUBLISHERS, clients: DEMO_DIS_CLIENTS });
  }

  try {
    const portalId = request.nextUrl.searchParams.get('portalId');
    const rows = await fetchDISRows();
    const publishers = [...new Set(rows.map(r => r.publisher).filter(Boolean))].sort();
    const clients = [...new Set(rows.map(r => r.client).filter(Boolean).map(stripDealType))].sort();

    if (portalId) {
      const periods = await fetchCriticalPeriods(portalId);
      console.log(`[critical-periods] portalId=${portalId} — ${periods.length} periods found`);
      periods.forEach(p => console.log(`  [critical-periods] ${p.startDate} to ${p.endDate} (${p.urgencyPeriodType || 'no type'})`));
      const enriched = rows.map(r => ({
        ...r,
        campaignStage: getCampaignStage(r.isoDate, periods),
      }));
      const stageCounts = enriched.reduce<Record<string, number>>((acc, r) => {
        acc[r.campaignStage] = (acc[r.campaignStage] ?? 0) + 1;
        return acc;
      }, {});
      console.log(`[critical-periods] portalId=${portalId} — send classification:`, stageCounts);
      return NextResponse.json({ rows: enriched, publishers, clients, criticalPeriods: periods });
    }

    return NextResponse.json({ rows, publishers, clients });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to fetch DIS data' },
      { status: 500 }
    );
  }
}
