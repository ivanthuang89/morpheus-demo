// Required env vars:
//   CRON_SECRET          — set in Vercel dashboard; Vercel sends it automatically as Authorization: Bearer <secret>
//   CONTENT_ANALYSIS_SHEET_ID — the Content Analysis Google Sheet ID
//   ANTHROPIC_API_KEY    — for Claude analysis calls
//   GOOGLE_SERVICE_ACCOUNT_JSON — service account credentials

import { NextRequest, NextResponse } from 'next/server';
import {
  fetchContentWithTimeout,
  analyzeWithClaude,
  getContentAnalysisSheets,
  ensureTabExists,
  MAX_PLACEMENT_TEXT,
} from '@/app/api/pdf-analysis/route';
import { isDemoMode } from '@/lib/demo';

export const runtime = 'nodejs';
export const maxDuration = 300;

const MAX_ROWS_PER_RUN = 50;

export async function GET(req: NextRequest) {
  if (isDemoMode) {
    return NextResponse.json({ processed: 0, skipped: 0, errors: [], message: 'Disabled in demo mode' });
  }

  // Verify CRON_SECRET to prevent unauthorized calls
  const authHeader = req.headers.get('authorization');
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret && authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  if (!process.env.CONTENT_ANALYSIS_SHEET_ID) {
    return NextResponse.json({ error: 'CONTENT_ANALYSIS_SHEET_ID not configured' }, { status: 400 });
  }

  const ctx = await getContentAnalysisSheets();
  if (!ctx) {
    return NextResponse.json({ error: 'Could not connect to Content Analysis sheet' }, { status: 500 });
  }

  await ensureTabExists(ctx.sheets, ctx.sheetId);

  // Read the full sheet
  const res = await ctx.sheets.spreadsheets.values.get({
    spreadsheetId: ctx.sheetId,
    range: 'Content Analysis!A:L',
  });

  const allRows = res.data.values ?? [];
  // cols: A=0 Date, B=1 Publisher, C=2 Issuer, D=3 Placement, E=4 ROAS, F=5 Converted,
  //       G=6 Angle, H=7 ProofPoints, I=8 CTA, J=9 Tone, K=10 PDF URL, L=11 Placement Text

  type PendingRow = {
    sheetRow: number;
    date: string;
    publisher: string;
    issuer: string;
    placement: string;
    roas: number;
    pdfUrl: string;
    reason: 'empty-placementText' | 'analysis_failed';
  };

  const pending: PendingRow[] = [];
  for (let i = 1; i < allRows.length && pending.length < MAX_ROWS_PER_RUN; i++) {
    const row = allRows[i];
    const pdfUrl = row[10]?.toString().trim() ?? '';
    if (!pdfUrl) continue;

    const angle = row[6]?.toString().trim() ?? '';
    const placementText = row[11]?.toString().trim() ?? '';

    if (angle === 'analysis_failed') {
      pending.push({
        sheetRow: i + 1,
        date: row[0]?.toString() ?? '',
        publisher: row[1]?.toString() ?? '',
        issuer: row[2]?.toString() ?? '',
        placement: row[3]?.toString() ?? '',
        roas: parseFloat(row[4]?.toString() ?? '0') || 0,
        pdfUrl,
        reason: 'analysis_failed',
      });
    } else if (!placementText && angle && angle !== 'unavailable') {
      pending.push({
        sheetRow: i + 1,
        date: row[0]?.toString() ?? '',
        publisher: row[1]?.toString() ?? '',
        issuer: row[2]?.toString() ?? '',
        placement: row[3]?.toString() ?? '',
        roas: parseFloat(row[4]?.toString() ?? '0') || 0,
        pdfUrl,
        reason: 'empty-placementText',
      });
    }
  }

  console.log(`[cron/refresh-content-analysis] found ${pending.length} rows to process`);

  if (pending.length === 0) {
    return NextResponse.json({ processed: 0, skipped: 0, errors: [], message: 'Nothing to process' });
  }

  let processed = 0;
  let skipped = 0;
  const errors: string[] = [];

  for (const item of pending) {
    const fetched = await fetchContentWithTimeout(item.pdfUrl, 45_000);

    if (fetched.error) {
      const msg = `${item.publisher} ${item.date}: fetch failed — ${fetched.error}`;
      errors.push(msg);
      console.error(`[cron] skip: ${msg}`);
      skipped++;
      continue;
    }

    const analysisResult = await analyzeWithClaude(
      fetched as { type: 'pdf'; data: string } | { type: 'html'; content: string },
      item.issuer || 'Unknown Issuer',
      item.publisher,
      item.placement,
      item.roas,
    );

    if (analysisResult.error) {
      const msg = `${item.publisher} ${item.date}: analysis failed — ${analysisResult.error}`;
      errors.push(msg);
      console.error(`[cron] skip: ${msg}`);
      // Update the row so it shows the new error reason
      await ctx.sheets.spreadsheets.values.update({
        spreadsheetId: ctx.sheetId,
        range: `Content Analysis!G${item.sheetRow}:J${item.sheetRow}`,
        valueInputOption: 'RAW',
        requestBody: { values: [['analysis_failed', '', '', analysisResult.error.slice(0, 200)]] },
      });
      skipped++;
      continue;
    }

    const analysis = analysisResult.data!;
    const rawText = analysis.placementText ?? '';
    const placementText = rawText.length > MAX_PLACEMENT_TEXT
      ? rawText.slice(0, MAX_PLACEMENT_TEXT) + '[truncated]'
      : rawText;
    const converted = item.roas >= 100 ? 'Y' : 'N';

    // Update cols F–L in place
    await ctx.sheets.spreadsheets.values.update({
      spreadsheetId: ctx.sheetId,
      range: `Content Analysis!F${item.sheetRow}:L${item.sheetRow}`,
      valueInputOption: 'RAW',
      requestBody: {
        values: [[converted, analysis.angle, analysis.proofPoints, analysis.ctaFraming, analysis.tone, item.pdfUrl, placementText]],
      },
    });

    console.log(`[cron] ✓ ${item.publisher} / ${item.issuer} / ${item.date} (reason: ${item.reason})`);
    processed++;
  }

  return NextResponse.json({ processed, skipped, errors });
}
