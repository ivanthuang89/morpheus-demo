import { NextRequest, NextResponse } from 'next/server';
import { buildPartnershipsData } from '@/lib/sheets';
import { AD_ACCOUNTS } from '@/lib/accounts';

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = req.nextUrl;
    const accountId = searchParams.get('accountId');
    const startDate = searchParams.get('startDate');
    const endDate   = searchParams.get('endDate');

    const account = AD_ACCOUNTS.find(a => a.id === accountId);
    const sheetId = account?.partnershipsSheetId ?? AD_ACCOUNTS[0].partnershipsSheetId ?? '';

    let rows = await buildPartnershipsData(sheetId);

    // Log every row so we can verify which placements are being served
    const today = new Date().toISOString().slice(0, 10);
    console.log(`[partnerships] ${rows.length} total rows as of ${today} (account: ${accountId ?? 'default'}):`);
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
