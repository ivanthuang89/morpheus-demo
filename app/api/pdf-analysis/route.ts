import { NextRequest, NextResponse } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';
import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/messages';
import { google } from 'googleapis';
import { fetchDISRows, getDisAuth } from '@/lib/dis';

export const runtime = 'nodejs';
export const maxDuration = 60;

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// ── Helpers ───────────────────────────────────────────────────────────────────

function parseDateYear(dateStr: string): number {
  const m = dateStr.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  return m ? parseInt(m[3]) : 0;
}

function extractDriveFileId(url: string): string | null {
  // Any URL with /d/{fileId}/ — covers drive.google.com/file/d/, docs.google.com/document/d/, etc.
  const m1 = url.match(/\/d\/([a-zA-Z0-9_-]+)/);
  if (m1) return m1[1];
  // https://drive.google.com/open?id={fileId} or ?id= / &id= forms
  const m2 = url.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  return m2 ? m2[1] : null;
}

async function fetchPdfAsBase64(pdfUrl: string): Promise<{ data: string; error?: never } | { data?: never; error: string }> {
  const fileId = extractDriveFileId(pdfUrl);
  if (!fileId) return { error: 'Could not extract file ID from URL' };

  try {
    const auth = getDisAuth([
      'https://www.googleapis.com/auth/drive.readonly',
      'https://www.googleapis.com/auth/spreadsheets',
    ]);
    const drive = google.drive({ version: 'v3', auth });

    console.log(`[pdf-fetch] requesting fileId=${fileId}`);

    const res = await drive.files.get(
      { fileId, alt: 'media', acknowledgeAbuse: true },
      { responseType: 'arraybuffer' },
    );

    console.log(`[pdf-fetch] fileId=${fileId} status=${res.status} bytes=${(res.data as ArrayBuffer)?.byteLength ?? 'unknown'}`);

    const buf = res.data as ArrayBuffer;
    if (!buf || buf.byteLength === 0) return { error: 'Empty response from Drive API' };
    if (buf.byteLength > 20 * 1024 * 1024) return { error: 'PDF exceeds 20MB limit — skipping' };
    if (buf.byteLength < 1024) return { error: 'Response too small to be a valid PDF' };

    return { data: Buffer.from(buf).toString('base64') };
  } catch (e) {
    const err = e as { code?: number; status?: number; message?: string; errors?: unknown[] };
    const status = err.code ?? err.status ?? 'unknown';
    const msg = err.message ?? String(e);
    const details = err.errors ? JSON.stringify(err.errors) : '';
    console.error(`[pdf-fetch] FAILED fileId=${fileId} status=${status} message="${msg}" details=${details}`);
    return { error: `Drive API ${status}: ${msg}` };
  }
}

interface ClaudeAnalysis {
  angle: string;
  proofPoints: string;
  ctaFraming: string;
  tone: string;
  converted: boolean;
  placementText: string;
}

async function analyzeWithClaude(
  pdfBase64: string,
  issuer: string,
  publisher: string,
  placement: string,
  roas: number,
): Promise<ClaudeAnalysis | null> {
  try {
    const converted = roas >= 100;
    const docBlock: ContentBlockParam = {
      type: 'document',
      source: {
        type: 'base64',
        media_type: 'application/pdf',
        data: pdfBase64,
      },
    } as unknown as ContentBlockParam;

    const prompt = `This newsletter contains a sponsored placement for ${issuer} by ${publisher}. The placement is labeled: "${placement}". Funded ROAS was ${roas.toFixed(0)}%.

Find the sponsored placement and extract:
1. angle: The core content angle — what problem or opportunity does it lead with? (1 sentence)
2. proofPoints: Key proof points used — specific numbers, credentials, claims (max 15 words)
3. ctaFraming: How the call to action is framed — what action and why now (max 10 words)
4. tone: Exactly one of: urgency | educational | social-proof | FOMO | curiosity
5. converted: ${converted} (pre-determined from ROAS data — do not change)
6. placementText: The full verbatim text of the sponsored placement as it appears in the newsletter

Return ONLY valid JSON, no markdown fences:
{"angle":"...","proofPoints":"...","ctaFraming":"...","tone":"...","converted":${converted},"placementText":"..."}`;

    const msg = await anthropic.messages.create({
      model: 'claude-sonnet-4-5',
      max_tokens: 4096,
      messages: [
        {
          role: 'user',
          content: [docBlock, { type: 'text', text: prompt }],
        },
      ],
    });

    const text = msg.content[0]?.type === 'text' ? msg.content[0].text.trim() : '';
    const clean = text.replace(/```json\n?/gi, '').replace(/```\n?/gi, '').trim();
    const start = clean.indexOf('{');
    const end = clean.lastIndexOf('}');
    if (start === -1 || end === -1) return null;
    return JSON.parse(clean.substring(start, end + 1)) as ClaudeAnalysis;
  } catch {
    return null;
  }
}

// ── Content Analysis Sheet ────────────────────────────────────────────────────

const HEADERS = ['Date', 'Publisher', 'Issuer', 'Placement', 'ROAS', 'Converted', 'Angle', 'Proof Points', 'CTA Framing', 'Tone', 'PDF URL', 'Placement Text'];

async function getContentAnalysisSheets() {
  const sheetId = process.env.CONTENT_ANALYSIS_SHEET_ID;
  if (!sheetId) return null;
  const auth = getDisAuth(['https://www.googleapis.com/auth/spreadsheets']);
  return { sheets: google.sheets({ version: 'v4', auth }), sheetId };
}

async function ensureTabExists(sheets: ReturnType<typeof google.sheets>, sheetId: string): Promise<boolean> {
  try {
    const meta = await sheets.spreadsheets.get({ spreadsheetId: sheetId });
    const exists = meta.data.sheets?.some(s => s.properties?.title === 'Content Analysis');
    if (!exists) {
      await sheets.spreadsheets.batchUpdate({
        spreadsheetId: sheetId,
        requestBody: { requests: [{ addSheet: { properties: { title: 'Content Analysis' } } }] },
      });
      await sheets.spreadsheets.values.update({
        spreadsheetId: sheetId,
        range: 'Content Analysis!A1:L1',
        valueInputOption: 'RAW',
        requestBody: { values: [HEADERS] },
      });
    }
    return true;
  } catch {
    return false;
  }
}

async function getCompletedPdfUrls(): Promise<Set<string>> {
  const ctx = await getContentAnalysisSheets();
  if (!ctx) return new Set();
  try {
    const res = await ctx.sheets.spreadsheets.values.get({
      spreadsheetId: ctx.sheetId,
      range: 'Content Analysis!K:K', // PDF URL column
    });
    return new Set(
      (res.data.values ?? []).slice(1).map(r => r[0]?.toString() ?? '').filter(Boolean)
    );
  } catch {
    return new Set();
  }
}

const MAX_PLACEMENT_TEXT = 50_000;

interface ContentRow {
  date: string; publisher: string; issuer: string; placement: string;
  roas: number; converted: string; angle: string; proofPoints: string;
  ctaFraming: string; tone: string; pdfUrl: string; placementText: string;
}

async function storeRows(rows: ContentRow[]): Promise<void> {
  if (rows.length === 0) return;
  const ctx = await getContentAnalysisSheets();
  if (!ctx) return;
  await ensureTabExists(ctx.sheets, ctx.sheetId);
  await ctx.sheets.spreadsheets.values.append({
    spreadsheetId: ctx.sheetId,
    range: 'Content Analysis!A:L',
    valueInputOption: 'RAW',
    requestBody: {
      values: rows.map(r => [
        r.date, r.publisher, r.issuer, r.placement, r.roas,
        r.converted, r.angle, r.proofPoints, r.ctaFraming, r.tone, r.pdfUrl, r.placementText,
      ]),
    },
  });
}

// ── GET: progress ─────────────────────────────────────────────────────────────

export async function GET() {
  try {
    const allRows = await fetchDISRows();
    const eligible = allRows.filter(r => r.pdfUrl && parseDateYear(r.date) >= 2025);
    const completed = await getCompletedPdfUrls();
    const completedCount = eligible.filter(r => completed.has(r.pdfUrl!)).length;
    const hasSheet = !!process.env.CONTENT_ANALYSIS_SHEET_ID;

    return NextResponse.json({
      totalRows: eligible.length,
      completedRows: completedCount,
      remaining: eligible.length - completedCount,
      hasSheet,
    });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

// ── POST: process next batch ──────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  if (!process.env.CONTENT_ANALYSIS_SHEET_ID) {
    return NextResponse.json({ error: 'CONTENT_ANALYSIS_SHEET_ID env var not set' }, { status: 400 });
  }

  try {
    const { batchSize = 5, publisherName, issuerName } = await req.json().catch(() => ({}));

    const allRows = await fetchDISRows();
    let eligible = allRows.filter(r => r.pdfUrl && parseDateYear(r.date) >= 2025);
    if (publisherName) eligible = eligible.filter(r => r.publisher === publisherName);
    if (issuerName) eligible = eligible.filter(r => r.client === issuerName);

    // Skip already processed rows
    const completed = await getCompletedPdfUrls();
    const pending = eligible.filter(r => !completed.has(r.pdfUrl!));

    if (pending.length === 0) {
      return NextResponse.json({ processed: 0, skipped: 0, errors: [], isDone: true, remaining: 0 });
    }

    const batch = pending.slice(0, 2); // 2 rows per call (~35s each, safely within Vercel's 60s timeout)
    const results: ContentRow[] = [];
    const errors: string[] = [];

    for (const row of batch) {
      const pdfResult = await fetchPdfAsBase64(row.pdfUrl!);
      if (pdfResult.error) {
        errors.push(`${row.publisher} ${row.date}: ${pdfResult.error}`);
        console.log(`[pdf-analysis] skip ${row.publisher} ${row.date}: ${pdfResult.error}`);
        continue;
      }

      const analysis = await analyzeWithClaude(
        pdfResult.data!,
        row.client || 'Unknown Issuer',
        row.publisher,
        row.placement,
        row.fundedRoas,
      );

      if (!analysis) {
        errors.push(`${row.publisher} ${row.date}: Claude analysis failed`);
        continue;
      }

      const rawText = analysis.placementText ?? '';
      const placementText = rawText.length > MAX_PLACEMENT_TEXT
        ? rawText.slice(0, MAX_PLACEMENT_TEXT) + '[truncated]'
        : rawText;

      results.push({
        date: row.date,
        publisher: row.publisher,
        issuer: row.client,
        placement: row.placement,
        roas: row.fundedRoas,
        converted: analysis.converted ? 'Y' : 'N',
        angle: analysis.angle,
        proofPoints: analysis.proofPoints,
        ctaFraming: analysis.ctaFraming,
        tone: analysis.tone,
        pdfUrl: row.pdfUrl!,
        placementText,
      });

      console.log(`[pdf-analysis] ✓ ${row.publisher} / ${row.client} / ${row.date}`);
    }

    await storeRows(results);

    const newRemaining = pending.length - batch.length;
    return NextResponse.json({
      processed: results.length,
      skipped: errors.length,
      errors,
      isDone: newRemaining <= 0,
      remaining: Math.max(0, newRemaining),
    });
  } catch (e) {
    console.error('[pdf-analysis] error:', e);
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
