import { NextResponse } from 'next/server';
import { fetchCriticalPeriodsAudit } from '@/lib/looker';

export const runtime = 'nodejs';

export async function GET() {
  try {
    const { rows, model, view } = await fetchCriticalPeriodsAudit();
    return NextResponse.json({ explore: `${model}/${view}`, count: rows.length, rows });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[critical-periods] all attempts failed:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
