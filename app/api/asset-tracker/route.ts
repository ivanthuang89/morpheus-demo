import { NextRequest, NextResponse } from 'next/server';
import { google } from 'googleapis';
import { getGoogleAuth } from '@/lib/google-auth';
import { isDemoMode } from '@/lib/demo';

export const runtime = 'nodejs';

const FALLBACK_SHEET_ID = '1zoURfFTI5R3ZVG-a5sw4Xb3OlXXiQdzQw2gVoPkYjsI';
const SCOPES = ['https://www.googleapis.com/auth/spreadsheets.readonly'];

export interface AssetItem {
  item: string;     // col A — name or URL
  category: string; // col B
  dueDate: string;  // col E
}

export async function GET(req: NextRequest) {
  if (isDemoMode) {
    return NextResponse.json({ items: [] });
  }

  const sheetId = req.nextUrl.searchParams.get('sheetId') || FALLBACK_SHEET_ID;
  try {
    const auth = getGoogleAuth(SCOPES);
    const sheets = google.sheets({ version: 'v4', auth });

    const res = await sheets.spreadsheets.values.get({
      spreadsheetId: sheetId,
      range: 'A:E',
    });

    const rows: string[][] = (res.data.values ?? []) as string[][];

    const items: AssetItem[] = rows
      .slice(1) // skip header row
      .filter(r => (r[2] ?? '').trim() === 'Waiting on Issuer')
      .map(r => ({
        item:     (r[0] ?? '').trim(),
        category: (r[1] ?? '').trim(),
        dueDate:  (r[4] ?? '').trim(),
      }))
      .sort((a, b) => {
        if (!a.dueDate) return 1;
        if (!b.dueDate) return -1;
        return a.dueDate.localeCompare(b.dueDate);
      });

    return NextResponse.json({ items });
  } catch (err) {
    console.error('[asset-tracker]', err);
    return NextResponse.json({ items: [] }, { status: 500 });
  }
}
