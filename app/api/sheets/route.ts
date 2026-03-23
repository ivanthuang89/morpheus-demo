import { NextRequest, NextResponse } from 'next/server';
import { fetchSheetsData, buildAccountsList } from '@/lib/sheets';
import { AD_ACCOUNTS } from '@/lib/accounts';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  try {
    const accountId = req.nextUrl.searchParams.get('accountId') ?? '';

    // 1. Check hardcoded accounts first (fast path)
    let sheetId = AD_ACCOUNTS.find(a => a.id === accountId)?.sheetId;

    // 2. If not found there, check the master accounts sheet (covers dynamically-added accounts)
    if (!sheetId) {
      const masterAccounts = await buildAccountsList();
      sheetId = masterAccounts.find(a => a.id === accountId)?.sheetId;
    }

    console.log(`[sheets/route] incoming accountId="${accountId}" resolved sheetId="${sheetId ?? 'NOT FOUND'}"`);

    // 3. No sheet ID found — return an error instead of falling back to another account's data
    if (!sheetId) {
      console.error(`[sheets/route] no sheetId for accountId="${accountId}" — refusing to fall back`);
      return NextResponse.json(
        { error: `No sheet configured for account "${accountId}"` },
        { status: 404 }
      );
    }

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
