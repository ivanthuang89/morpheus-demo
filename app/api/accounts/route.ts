import { NextResponse } from 'next/server';
import { buildAccountsList } from '@/lib/sheets';
import { AD_ACCOUNTS } from '@/lib/accounts';

export const runtime = 'nodejs';

export async function GET() {
  try {
    const accounts = await buildAccountsList();
    console.log('[accounts/route] master list returned:', JSON.stringify(
      accounts.map(a => ({ name: a.name, id: a.id, sheetId: a.sheetId, endDate: a.keyDates?.endDate }))
    ));
    if (accounts.length > 0) {
      return NextResponse.json(accounts, {
        headers: { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=3600' },
      });
    }
  } catch {
    // fall through to hardcoded fallback
  }

  // Always return something — hardcoded accounts as fallback
  return NextResponse.json(AD_ACCOUNTS, {
    headers: { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=3600' },
  });
}
