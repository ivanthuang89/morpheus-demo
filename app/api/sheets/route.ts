import { NextResponse } from 'next/server';
import { fetchSheetsData } from '@/lib/sheets';

export async function GET() {
  try {
    const data = await fetchSheetsData();
    return NextResponse.json(data, {
      headers: {
        'Cache-Control': 'public, s-maxage=1800, stale-while-revalidate=300',
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to fetch sheets data' },
      { status: 500 }
    );
  }
}
