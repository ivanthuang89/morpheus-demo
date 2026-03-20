import { NextResponse } from 'next/server';
import { google } from 'googleapis';
import { getDisAuth } from '@/lib/dis';

export const runtime = 'nodejs';

export interface ContentAnalysisRow {
  date: string;
  publisher: string;
  issuer: string;
  placement: string;
  roas: number;
  converted: string;
  angle: string;
  proofPoints: string;
  ctaFraming: string;
  tone: string;
  pdfUrl: string;
  placementText: string;
}

export async function GET() {
  const sheetId = process.env.CONTENT_ANALYSIS_SHEET_ID;
  if (!sheetId) return NextResponse.json({ rows: [] });

  try {
    const auth = getDisAuth(['https://www.googleapis.com/auth/spreadsheets.readonly']);
    const sheets = google.sheets({ version: 'v4', auth });
    const res = await sheets.spreadsheets.values.get({
      spreadsheetId: sheetId,
      range: 'Content Analysis!A:L',
    });

    const rows = (res.data.values ?? []).slice(1); // skip header row
    const data: ContentAnalysisRow[] = rows
      .filter(r => {
        const angle = r[6]?.toString().trim() ?? '';
        const pdfUrl = r[10]?.toString().trim() ?? '';
        return angle && angle !== 'unavailable' && pdfUrl;
      })
      .map(r => ({
        date: r[0]?.toString().trim() ?? '',
        publisher: r[1]?.toString().trim() ?? '',
        issuer: r[2]?.toString().trim() ?? '',
        placement: r[3]?.toString().trim() ?? '',
        roas: parseFloat(r[4]?.toString() ?? '0') || 0,
        converted: r[5]?.toString().trim() ?? '',
        angle: r[6]?.toString().trim() ?? '',
        proofPoints: r[7]?.toString().trim() ?? '',
        ctaFraming: r[8]?.toString().trim() ?? '',
        tone: r[9]?.toString().trim() ?? '',
        pdfUrl: r[10]?.toString().trim() ?? '',
        placementText: r[11]?.toString().trim() ?? '',
      }));

    return NextResponse.json({ rows: data });
  } catch (e) {
    console.error('[content-analysis] GET error:', e);
    return NextResponse.json({ rows: [], error: String(e) });
  }
}
