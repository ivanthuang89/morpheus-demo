import { NextRequest, NextResponse } from 'next/server';
import { google } from 'googleapis';
import { fetchDISRows, getDisAuth } from '@/lib/dis';
import { isDemoMode } from '@/lib/demo';

export const runtime = 'nodejs';

function parseDateYear(dateStr: string): number {
  const m = dateStr.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  return m ? parseInt(m[3]) : 0;
}

async function getSheetCtx() {
  const sheetId = process.env.CONTENT_ANALYSIS_SHEET_ID;
  if (!sheetId) return null;
  const auth = getDisAuth(['https://www.googleapis.com/auth/spreadsheets']);
  return { sheets: google.sheets({ version: 'v4', auth }), sheetId };
}

async function getCompletedPdfUrls(): Promise<Set<string>> {
  const ctx = await getSheetCtx();
  if (!ctx) return new Set();
  try {
    const res = await ctx.sheets.spreadsheets.values.get({
      spreadsheetId: ctx.sheetId,
      range: 'Content Analysis!K:K',
    });
    return new Set(
      (res.data.values ?? []).slice(1).map(r => r[0]?.toString() ?? '').filter(Boolean)
    );
  } catch {
    return new Set();
  }
}

// Mark rows as unavailable so the main pipeline skips them permanently
async function markSkipped(rows: { date: string; publisher: string; issuer: string; pdfUrl: string }[]): Promise<void> {
  const ctx = await getSheetCtx();
  if (!ctx) return;
  await ctx.sheets.spreadsheets.values.append({
    spreadsheetId: ctx.sheetId,
    range: 'Content Analysis!A:L',
    valueInputOption: 'RAW',
    requestBody: {
      values: rows.map(r => [
        r.date, r.publisher, r.issuer, '', '', '',
        'unavailable', '', '', '', r.pdfUrl,
        'Skipped by client after repeated timeouts',
      ]),
    },
  });
}

// GET /api/pdf-analysis/skip?count=2
// Finds the next N unprocessed rows and marks them as unavailable without fetching PDFs.
export async function GET(req: NextRequest) {
  if (isDemoMode) {
    return NextResponse.json({ skipped: 0, isDone: true, remaining: 0 });
  }

  if (!process.env.CONTENT_ANALYSIS_SHEET_ID) {
    return NextResponse.json({ error: 'CONTENT_ANALYSIS_SHEET_ID not set' }, { status: 400 });
  }

  const count = Math.min(parseInt(req.nextUrl.searchParams.get('count') ?? '2'), 10);

  try {
    const allRows = await fetchDISRows();
    const eligible = allRows.filter(r => r.pdfUrl && parseDateYear(r.date) >= 2025);
    const completed = await getCompletedPdfUrls();
    const pending = eligible.filter(r => !completed.has(r.pdfUrl!));

    if (pending.length === 0) {
      return NextResponse.json({ skipped: 0, isDone: true });
    }

    const toSkip = pending.slice(0, count);
    await markSkipped(toSkip.map(r => ({
      date: r.date,
      publisher: r.publisher,
      issuer: r.client,
      pdfUrl: r.pdfUrl!,
    })));

    console.log(`[skip] marked ${toSkip.length} rows unavailable: ${toSkip.map(r => `${r.publisher} ${r.date}`).join(', ')}`);

    return NextResponse.json({
      skipped: toSkip.length,
      skippedRows: toSkip.map(r => `${r.publisher} ${r.date}`),
      remaining: pending.length - toSkip.length,
      isDone: pending.length - toSkip.length === 0,
    });
  } catch (e) {
    console.error('[skip] error:', e);
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
