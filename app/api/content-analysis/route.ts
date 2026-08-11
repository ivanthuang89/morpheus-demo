import { NextResponse } from 'next/server';
import { google } from 'googleapis';
import { getDisAuth } from '@/lib/dis';
import { fetchNewsletterData } from '@/lib/looker';

export const runtime = 'nodejs';

// 10-minute in-memory cache
let cache: { rows: ContentAnalysisRow[]; ts: number } | null = null;
const CACHE_TTL = 10 * 60 * 1000;

export interface ContentAnalysisRow {
  date: string;
  publisher: string;
  issuer: string;
  placement: string;
  roas: number;
  roasConfirmed: boolean; // true when ROAS was matched from Looker (even if 0%)
  converted: string;
  angle: string;
  proofPoints: string;
  ctaFraming: string;
  tone: string;
  pdfUrl: string;
  placementText: string;
  headline: string; // col M — real verbatim headline; empty for rows written before this field existed
}

// Shared fetch path: sheet read + Looker ROAS cross-ref + 10-min cache.
// Used by this route's GET handler AND by /api/content-review-doc — keep this
// the single source of content-analysis data so both surfaces stay in sync.
export async function getContentAnalysisRows(): Promise<ContentAnalysisRow[]> {
  const sheetId = process.env.CONTENT_ANALYSIS_SHEET_ID;
  if (!sheetId) {
    console.warn('[content-analysis] CONTENT_ANALYSIS_SHEET_ID not set — returning empty');
    return [];
  }

  if (cache && Date.now() - cache.ts < CACHE_TTL) {
    return cache.rows;
  }

  let data: ContentAnalysisRow[] = [];
  try {
    const auth = getDisAuth(['https://www.googleapis.com/auth/spreadsheets.readonly']);
    const sheets = google.sheets({ version: 'v4', auth });
    const res = await sheets.spreadsheets.values.get({
      spreadsheetId: sheetId,
      range: 'Content Analysis!A:M',
    });

    const rows = (res.data.values ?? []).slice(1);
    const SKIP = new Set(['unavailable', 'analysis_failed', '']);
    data = rows
      .filter(r => {
        const angle = r[6]?.toString().trim() ?? '';
        const pdfUrl = r[10]?.toString().trim() ?? '';
        return !SKIP.has(angle) && pdfUrl;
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
        roasConfirmed: false,
        pdfUrl: r[10]?.toString().trim() ?? '',
        placementText: r[11]?.toString().trim() ?? '',
        headline: r[12]?.toString().trim() ?? '',
      }));
  } catch (sheetsError) {
    console.error('[content-analysis] sheets fetch error:', sheetsError);
    return [];
  }

  // Cross-reference ROAS with Looker partnership_metrics
  try {
    const lookerRows = await fetchNewsletterData();
    // Build a lookup keyed by isoDate+publisher (lowercased) for fast access
    const byDatePub = new Map<string, typeof lookerRows>();
    for (const lr of lookerRows) {
      const key = `${lr.isoDate}|${lr.publisher.toLowerCase()}`;
      if (!byDatePub.has(key)) byDatePub.set(key, []);
      byDatePub.get(key)!.push(lr);
    }

    const parseSheetDate = (s: string): Date | null => {
      if (!s) return null;
      // ISO: YYYY-MM-DD
      if (/^\d{4}-\d{2}-\d{2}/.test(s)) return new Date(s.slice(0, 10));
      // M/D/YYYY or M/D/YY
      const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
      if (m) {
        const yr = m[3].length === 2 ? 2000 + parseInt(m[3]) : parseInt(m[3]);
        return new Date(yr, parseInt(m[1]) - 1, parseInt(m[2]));
      }
      const d = new Date(s);
      return isNaN(d.getTime()) ? null : d;
    };

    const toIso = (d: Date) => d.toISOString().slice(0, 10);

    let matched = 0;
    for (const row of data) {
      const sheetDate = parseSheetDate(row.date);
      if (!sheetDate) continue;
      const pubLower = row.publisher.toLowerCase();
      const issuerLower = row.issuer.toLowerCase();

      // Try exact date, then ±1 day
      let best: typeof lookerRows[0] | null = null;
      for (let delta = 0; delta <= 1 && !best; delta++) {
        for (const sign of [0, 1, -1]) {
          if (delta === 0 && sign !== 0) continue;
          const d = new Date(sheetDate);
          d.setDate(d.getDate() + sign * delta);
          const candidates = byDatePub.get(`${toIso(d)}|${pubLower}`) ?? [];
          best = candidates.find(lr =>
            lr.client.toLowerCase().includes(issuerLower) ||
            issuerLower.includes(lr.client.toLowerCase())
          ) ?? null;
          if (best) break;
        }
      }

      if (best) {
        row.roas = best.fundedRoas;
        row.roasConfirmed = true;
        matched++;
      }
    }
    console.log(`[content-analysis] ROAS cross-ref: ${matched}/${data.length} rows matched from Looker`);
  } catch (lookerErr) {
    console.warn('[content-analysis] ROAS cross-ref skipped (Looker error):', lookerErr);
  }

  cache = { rows: data, ts: Date.now() };
  return data;
}

export async function GET() {
  try {
    const rows = await getContentAnalysisRows();
    return NextResponse.json({ rows });
  } catch (error) {
    console.error('[content-analysis] fatal error:', error);
    return NextResponse.json({ rows: [], error: String(error) }, { status: 500 });
  }
}
