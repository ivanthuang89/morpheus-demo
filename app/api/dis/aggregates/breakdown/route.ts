import { NextResponse, type NextRequest } from 'next/server';
import { computeBreakdown } from '@/lib/aggregates';
import { isDemoMode } from '@/lib/demo';

// Planning Agent Phase B — spend-weighted ROAS + spend share + send count grouped by
// publisher/category/issuer, with optional exclusions ("ex-[outlier], what's the
// picture") and an optional scope (issuer/publisher/category). See lib/aggregates.ts.

export async function GET(req: NextRequest) {
  if (isDemoMode) {
    return NextResponse.json({ groups: [], totalSpend: 0, totalFundedDollars: 0, trueCorpusSize: null });
  }

  try {
    const dimension = req.nextUrl.searchParams.get('dimension');
    if (dimension !== 'publisher' && dimension !== 'category' && dimension !== 'issuer') {
      return NextResponse.json({ error: 'dimension must be publisher, category, or issuer' }, { status: 400 });
    }
    const excludeParam = req.nextUrl.searchParams.get('exclude') ?? '';
    const exclude = excludeParam.split(',').map(s => s.trim()).filter(Boolean);
    const limitParam = req.nextUrl.searchParams.get('limit');
    const limit = limitParam ? parseInt(limitParam, 10) : undefined;
    const issuer = req.nextUrl.searchParams.get('issuer')?.trim() || undefined;
    const publisher = req.nextUrl.searchParams.get('publisher')?.trim() || undefined;
    const category = req.nextUrl.searchParams.get('category')?.trim() || undefined;

    const result = await computeBreakdown({ dimension, exclude, limit, issuer, publisher, category });
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to compute breakdown' },
      { status: 500 },
    );
  }
}
