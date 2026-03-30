import { NextRequest, NextResponse } from 'next/server';
import { fetchSheetsData, buildAccountsList } from '@/lib/sheets';
import { AD_ACCOUNTS } from '@/lib/accounts';

export const runtime = 'nodejs';
export const maxDuration = 60;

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

    // Log master accounts list when resolving a dynamic account
    if (!AD_ACCOUNTS.find(a => a.id === accountId)) {
      const masterAccounts = await buildAccountsList();
      const match = masterAccounts.find(a => a.id === accountId);
      console.log(`[sheets/route] master accounts for "${accountId}":`, JSON.stringify(
        masterAccounts.map(a => ({ name: a.name, id: a.id, sheetId: a.sheetId, endDate: a.keyDates?.endDate }))
      ));
      console.log(`[sheets/route] match found:`, match ? JSON.stringify({ name: match.name, sheetId: match.sheetId }) : 'NONE');
      sheetId = match?.sheetId;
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

    const lightweight = req.nextUrl.searchParams.get('lightweight') === 'true';
    console.log(`[sheets/route] calling fetchSheetsData for accountId="${accountId}" sheetId="${sheetId}" lightweight=${lightweight}`);
    let data;
    try {
      data = await fetchSheetsData(sheetId, lightweight);
    } catch (fetchErr) {
      console.error(`[sheets/route] fetchSheetsData FAILED for accountId="${accountId}" sheetId="${sheetId}":`, fetchErr);
      throw fetchErr;
    }
    return NextResponse.json(data, {
      headers: {
        'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400',
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to fetch sheets data' },
      { status: 500 }
    );
  }
}
