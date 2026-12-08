import { NextResponse, type NextRequest } from 'next/server';
import { computeRoasTrend } from '@/lib/aggregates';
import { isDemoMode } from '@/lib/demo';

// Planning Agent Phase B — spend-weighted ROAS trend by year/month, with an optional
// issuer/publisher/category scope. See lib/aggregates.ts for the math (never averages
// per-row ROAS) and coverage notes (capped sample, excluded artifact zero-spend rows).

export async function GET(req: NextRequest) {
  if (isDemoMode) {
    return NextResponse.json({ points: [], trueCorpusSize: null });
  }

  try {
    const groupBy = req.nextUrl.searchParams.get('groupBy') === 'month' ? 'month' : 'year';
    const issuer = req.nextUrl.searchParams.get('issuer')?.trim() || undefined;
    const publisher = req.nextUrl.searchParams.get('publisher')?.trim() || undefined;
    const category = req.nextUrl.searchParams.get('category')?.trim() || undefined;

    const result = await computeRoasTrend({ groupBy, issuer, publisher, category });
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to compute ROAS trend' },
      { status: 500 },
    );
  }
}
