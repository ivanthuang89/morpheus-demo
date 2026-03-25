import { NextRequest, NextResponse } from 'next/server';
import { buildPartnershipsData, buildAccountsList } from '@/lib/sheets';
import { AD_ACCOUNTS } from '@/lib/accounts';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = req.nextUrl;
    const accountId = searchParams.get('accountId') ?? '';
    const startDate = searchParams.get('startDate');
    const endDate   = searchParams.get('endDate');

    // 1. Check hardcoded accounts first (fast path)
    let sheetId = AD_ACCOUNTS.find(a => a.id === accountId)?.partnershipsSheetId;

    // 2. If not found, check the master accounts sheet (covers dynamically-added accounts)
    if (!sheetId) {
      const masterAccounts = await buildAccountsList();
      sheetId = masterAccounts.find(a => a.id === accountId)?.partnershipsSheetId;
      console.log(`[partnerships] master accounts lookup for "${accountId}":`,
        masterAccounts.find(a => a.id === accountId)
          ? `found sheetId="${sheetId ?? 'EMPTY'}"`
          : 'NOT FOUND'
      );
    }

    // 3. No sheet ID found — return 404, no fallback
    if (!sheetId) {
      console.error(`[partnerships] no partnershipsSheetId for accountId="${accountId}" — refusing to fall back`);
      return NextResponse.json(
        { error: `No partnerships sheet configured for account "${accountId}"` },
        { status: 404 }
      );
    }

    let rows = await buildPartnershipsData(sheetId);

    // Log every row so we can verify which placements are being served
    const today = new Date().toISOString().slice(0, 10);
    console.log(`[partnerships] ${rows.length} total rows as of ${today} (account: ${accountId}):`);
    for (const r of rows) {
      console.log(`  date=${r.date} publisher="${r.publisher}" spend=${r.spend} funded=${r.fundedDollars} roas=${r.roas}`);
    }

    if (startDate && endDate) {
      const s = new Date(startDate + 'T00:00:00');
      const e = new Date(endDate   + 'T23:59:59');
      rows = rows.filter(r => {
        const parts = r.date.split('/');
        if (parts.length < 2) return true;
        const yr = parts.length === 3 ? 2000 + parseInt(parts[2]) : 2026;
        const d = new Date(yr, parseInt(parts[0]) - 1, parseInt(parts[1]));
        return d >= s && d <= e;
      });
      console.log(`[partnerships] after date filter (${startDate} to ${endDate}): ${rows.length} rows`);
    }

    return NextResponse.json({ data: rows });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to fetch partnerships data' },
      { status: 500 }
    );
  }
}
