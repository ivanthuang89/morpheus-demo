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

    // 1. Check hardcoded accounts first (fast path for Miso and Green Coffee)
    let sheetId = AD_ACCOUNTS.find(a => a.id === accountId)?.partnershipsSheetId;

    // 2. If not found, check the master accounts sheet
    if (!sheetId) {
      const masterAccounts = await buildAccountsList();
      sheetId = masterAccounts.find(a => a.id === accountId)?.partnershipsSheetId;
    }

    // 3. Still no sheet — return empty data, don't fall back to another account's sheet
    if (!sheetId) {
      return NextResponse.json({ data: [] });
    }

    let rows = await buildPartnershipsData(sheetId);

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
    }

    return NextResponse.json({ data: rows });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to fetch partnerships data' },
      { status: 500 }
    );
  }
}
