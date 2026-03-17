import { NextRequest, NextResponse } from 'next/server';
import { fetchSheetsData } from '@/lib/sheets';
import { AD_ACCOUNTS } from '@/lib/accounts';

const DEFAULT_SHEET_ID = '16ODUD7ZuXzVjZW4cFGBbNZVnuxUs-lTtYEz-0mNd_nM';

export async function GET(req: NextRequest) {
  try {
    const accountId = req.nextUrl.searchParams.get('accountId');
    const account = AD_ACCOUNTS.find(a => a.id === accountId);
    const sheetId = account?.sheetId ?? DEFAULT_SHEET_ID;

    const data = await fetchSheetsData(sheetId);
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
