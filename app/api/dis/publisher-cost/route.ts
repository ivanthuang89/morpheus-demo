import { NextResponse, type NextRequest } from 'next/server';
import { fetchNewsletterVariantData } from '@/lib/looker';
import { isDemoMode } from '@/lib/demo';

// Budget-aware Plan a Campaign — per-publisher typical cost-to-book, computed from
// int_partnership_metrics.booked_total_spend (verified real/well-populated; campaign_spend
// is NOT used — verified 99.5-100% empty). fetchNewsletterVariantData is already at variant
// grain and already drops the synthetic null-variant $0 rows, so no double-counting here.
//
// Cost is issuer-specific, not a flat per-placement rate (verified: e.g. Morning Signal's
// "Daily Brew Primary" ranges $19K-$72K depending on issuer, but is internally consistent
// per issuer over time). So for each publisher we prefer THIS issuer's own historical
// bookings; only when that issuer has no direct history at a publisher do we fall back to
// the typical cost across all issuers at that publisher ("similar issuers"), so the agent
// still has a rough number rather than nothing.

export interface PublisherCostResult {
  publisher: string;
  /** Median booked_total_spend, or null when there's no cost history at all for this publisher. */
  typicalCost: number | null;
  /** 'this-issuer' = based on the selected issuer's own bookings; 'similar-issuers' = this
   * issuer has no direct history at this publisher, so this is the typical cost across all
   * issuers instead; 'no-data' = no bookings with a real cost found either way. */
  basis: 'this-issuer' | 'similar-issuers' | 'no-data';
  sampleSize: number;
}

function median(nums: number[]): number {
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export async function GET(req: NextRequest) {
  try {
    const issuer = req.nextUrl.searchParams.get('issuer')?.trim() ?? '';
    const publishersParam = req.nextUrl.searchParams.get('publishers') ?? '';
    const publishers = [...new Set(publishersParam.split(',').map(s => s.trim()).filter(Boolean))];

    if (!issuer || publishers.length === 0) {
      return NextResponse.json({ results: [] as PublisherCostResult[] });
    }

    if (isDemoMode) {
      const results: PublisherCostResult[] = publishers.map(publisher => ({ publisher, typicalCost: null, basis: 'no-data', sampleSize: 0 }));
      return NextResponse.json({ results });
    }

    const variantRows = await fetchNewsletterVariantData();
    const issuerLower = issuer.toLowerCase();

    const results: PublisherCostResult[] = publishers.map(pub => {
      const pubLower = pub.toLowerCase();
      const pubRows = variantRows.filter(r => r.publisher.toLowerCase() === pubLower && r.bookedTotalSpend > 0);
      // Same fuzzy issuer match convention used elsewhere in DIS (normalizeIssuerName-style
      // substring match) — portal names carry deal-type suffixes ("- Reg A", "- Reg CF") that
      // an exact match would miss.
      const issuerRows = pubRows.filter(r => {
        const clientLower = r.client.toLowerCase();
        return clientLower.includes(issuerLower) || issuerLower.includes(clientLower);
      });

      if (issuerRows.length > 0) {
        return {
          publisher: pub,
          typicalCost: median(issuerRows.map(r => r.bookedTotalSpend)),
          basis: 'this-issuer',
          sampleSize: issuerRows.length,
        };
      }
      if (pubRows.length > 0) {
        return {
          publisher: pub,
          typicalCost: median(pubRows.map(r => r.bookedTotalSpend)),
          basis: 'similar-issuers',
          sampleSize: pubRows.length,
        };
      }
      return { publisher: pub, typicalCost: null, basis: 'no-data', sampleSize: 0 };
    });

    return NextResponse.json({ results });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to compute publisher cost stats', results: [] },
      { status: 500 },
    );
  }
}
