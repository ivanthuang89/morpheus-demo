import { NextRequest, NextResponse } from 'next/server';
import { fetchSheetsData, buildAccountsList } from '@/lib/sheets';
import { AD_ACCOUNTS } from '@/lib/accounts';

export const runtime = 'nodejs';
export const maxDuration = 60;

// Module-level last-known-good cache — survives across requests on a warm instance.
// Key: `${sheetId}:${lightweight ? 'lw' : 'full'}`
const lastKnownGood = new Map<string, unknown>();

export async function GET(req: NextRequest) {
  const accountId = req.nextUrl.searchParams.get('accountId') ?? '';
  const lightweight = req.nextUrl.searchParams.get('lightweight') === 'true';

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

  const cacheKey = `${sheetId}:${lightweight ? 'lw' : 'full'}`;

  console.log(`[sheets/route] calling fetchSheetsData for accountId="${accountId}" sheetId="${sheetId}" lightweight=${lightweight}`);
  try {
    const data = await fetchSheetsData(sheetId, lightweight);
    // Fresh fetch succeeded — update last-known-good
    lastKnownGood.set(cacheKey, data);
    return NextResponse.json(data, {
      headers: {
        'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400',
        'X-Cache': 'fresh',
      },
    });
  } catch (fetchErr) {
    console.error(`[sheets/route] fetchSheetsData FAILED for accountId="${accountId}" sheetId="${sheetId}":`, fetchErr);

    const stale = lastKnownGood.get(cacheKey);
    if (stale) {
      // Return last known good data — stale data beats no data
      console.warn(`[sheets/route] returning stale data for accountId="${accountId}"`);
      return NextResponse.json(stale, {
        headers: {
          'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=3600',
          'X-Cache': 'stale',
        },
      });
    }

    // No cached data at all — this is a true first-load failure
    return NextResponse.json(
      { error: fetchErr instanceof Error ? fetchErr.message : 'Failed to fetch sheets data' },
      { status: 500 }
    );
  }
}
