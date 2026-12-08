import { NextRequest, NextResponse } from 'next/server';
import { buildPartnershipsData, buildAccountsList } from '@/lib/sheets';
import { fetchPartnershipsData } from '@/lib/looker';
import { AD_ACCOUNTS } from '@/lib/accounts';
import type { PartnershipRow } from '@/lib/sheets';
import { isDemoMode } from '@/lib/demo';
import { DEMO_PARTNERSHIP_ROWS } from '@/lib/demoData';

export const runtime = 'nodejs';

function filterByDate(rows: PartnershipRow[], startDate: string | null, endDate: string | null): PartnershipRow[] {
  if (!startDate || !endDate) return rows;
  const s = new Date(startDate + 'T00:00:00');
  const e = new Date(endDate   + 'T23:59:59');
  return rows.filter(r => {
    const parts = r.date.split('/');
    if (parts.length < 2) return true;
    const yr = parts.length === 3 ? 2000 + parseInt(parts[2]) : 2026;
    const d = new Date(yr, parseInt(parts[0]) - 1, parseInt(parts[1]));
    return d >= s && d <= e;
  });
}

export async function GET(req: NextRequest) {
  if (isDemoMode) {
    const { searchParams } = req.nextUrl;
    return NextResponse.json({ data: filterByDate(DEMO_PARTNERSHIP_ROWS, searchParams.get('startDate'), searchParams.get('endDate')) });
  }

  try {
    const { searchParams } = req.nextUrl;
    const accountId = searchParams.get('accountId') ?? '';
    const startDate = searchParams.get('startDate');
    const endDate   = searchParams.get('endDate');

    // 1. Try Looker first using portalId — either from the static registry, or (for an
    // issuer with no registry entry) decoded straight off the synthetic `portal_<id>` id
    // /api/accounts assigns via its own syntheticAccount() helper. Without this fallback,
    // any Looker-only issuer resolved correctly everywhere else in the app (the issuer
    // picker, deep links) still landed here with no portalId, skipped the Looker fetch
    // entirely, and fell through to the Sheets path below — which has nothing for a
    // registry-less issuer either — silently showing zero sends regardless of real data.
    const hardcoded = AD_ACCOUNTS.find(a => a.id === accountId);
    const portalId = hardcoded?.portalId ?? accountId.match(/^portal_(.+)$/)?.[1];
    if (portalId) {
      try {
        const lookerRows = await fetchPartnershipsData(portalId);
        if (lookerRows.length > 0) {
          return NextResponse.json({ data: filterByDate(lookerRows, startDate, endDate) });
        }
        console.log(`[partnerships] Looker returned 0 rows for portalId=${portalId}, falling back to Sheets`);
      } catch (err) {
        console.error(`[partnerships] Looker fetch failed for portalId=${portalId}, falling back to Sheets: ${err instanceof Error ? err.message : err}`);
      }
    }

    // 2. Fall back to Google Sheets
    let sheetId = hardcoded?.partnershipsSheetId;
    if (!sheetId) {
      const masterAccounts = await buildAccountsList();
      sheetId = masterAccounts.find(a => a.id === accountId)?.partnershipsSheetId;
    }
    if (!sheetId) {
      return NextResponse.json({ data: [] });
    }

    const rows = await buildPartnershipsData(sheetId);
    return NextResponse.json({ data: filterByDate(rows, startDate, endDate) });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to fetch partnerships data' },
      { status: 500 }
    );
  }
}
