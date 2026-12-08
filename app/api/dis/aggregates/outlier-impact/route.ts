import { NextResponse, type NextRequest } from 'next/server';
import { computeOutlierImpact } from '@/lib/aggregates';
import { isDemoMode } from '@/lib/demo';

// Planning Agent Phase B — quantifies how much one issuer/publisher/category drives an
// aggregate: overall vs. with-only-that-member vs. without-it, so the agent can answer
// "how much of the difference is [big issuer]" with an exact number. See lib/aggregates.ts.

export async function GET(req: NextRequest) {
  if (isDemoMode) {
    return NextResponse.json({ overall: 0, memberOnly: 0, withoutMember: 0, delta: 0, trueCorpusSize: null });
  }

  try {
    const dimension = req.nextUrl.searchParams.get('dimension');
    if (dimension !== 'issuer' && dimension !== 'publisher' && dimension !== 'category') {
      return NextResponse.json({ error: 'dimension must be issuer, publisher, or category' }, { status: 400 });
    }
    const member = req.nextUrl.searchParams.get('member')?.trim();
    if (!member) {
      return NextResponse.json({ error: 'member is required' }, { status: 400 });
    }
    const issuer = req.nextUrl.searchParams.get('issuer')?.trim() || undefined;
    const publisher = req.nextUrl.searchParams.get('publisher')?.trim() || undefined;
    const category = req.nextUrl.searchParams.get('category')?.trim() || undefined;

    const result = await computeOutlierImpact({ dimension, member, issuer, publisher, category });
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to compute outlier impact' },
      { status: 500 },
    );
  }
}
