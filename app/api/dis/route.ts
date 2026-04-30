import { NextResponse } from 'next/server';
import { fetchDISRows } from '@/lib/dis';

export async function GET() {
  try {
    const rows = await fetchDISRows();
    const publishers = [...new Set(rows.map(r => r.publisher).filter(Boolean))].sort();
    const clients = [...new Set(rows.map(r => r.client).filter(Boolean))].sort();
    console.log(`[/api/dis] rows=${rows.length} publishers=${publishers.length} clients=${clients.length}`);
    console.log(`[/api/dis] sample clients (first 5):`, clients.slice(0, 5));
    console.log(`[/api/dis] sample row client fields (first 3):`, rows.slice(0, 3).map(r => r.client));
    return NextResponse.json({ rows, publishers, clients });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to fetch DIS data' },
      { status: 500 }
    );
  }
}
