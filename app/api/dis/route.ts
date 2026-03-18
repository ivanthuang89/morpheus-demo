import { NextResponse } from 'next/server';
import { fetchDISRows } from '@/lib/dis';

export async function GET() {
  try {
    const rows = await fetchDISRows();
    const publishers = [...new Set(rows.map(r => r.publisher).filter(Boolean))].sort();
    const clients = [...new Set(rows.map(r => r.client).filter(Boolean))].sort();
    return NextResponse.json({ rows, publishers, clients });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to fetch DIS data' },
      { status: 500 }
    );
  }
}
