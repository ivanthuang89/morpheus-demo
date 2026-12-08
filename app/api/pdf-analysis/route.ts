import { NextRequest, NextResponse } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';
import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/messages';
import { google } from 'googleapis';
import { fetchDISRows, getDisAuth } from '@/lib/dis';
import { isDemoMode } from '@/lib/demo';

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

type FetchResult =
  | { type: 'pdf'; data: string; error?: never }
  | { type: 'html'; content: string; error?: never }
  | { type?: never; data?: never; content?: never; error: string };

function isDriveUrl(url: string): boolean {
  return url.includes('drive.google.com') || url.includes('docs.google.com');
}

function validateBuffer(buf: ArrayBuffer): string | null {
  if (!buf || buf.byteLength === 0) return 'Empty response';
  if (buf.byteLength > 20 * 1024 * 1024) return 'PDF exceeds 20MB limit — skipping';
  if (buf.byteLength < 5 * 1024) return `File too small (${buf.byteLength} bytes) — likely not a valid PDF`;
  return null;
}

// Extract plain text from a PDF buffer using pdfjs-dist (server-side)
async function extractTextFromPdf(base64Data: string): Promise<string | null> {
  try {
    // pdfjs-dist 6: Node.js must use the `legacy` build, and workerSrc must be
    // left alone (v6 points it at its own pdf.worker.mjs; the old `= ''` now
    // throws "No GlobalWorkerOptions.workerSrc specified"). `isEvalSupported`
    // is gone in v6 along with the eval path it disabled. Kept external and
    // traced explicitly in next.config.ts so the worker ships in the image.
    const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const data = new Uint8Array(Buffer.from(base64Data, 'base64'));
    const pdf = await pdfjsLib.getDocument({ data, useWorkerFetch: false }).promise;
    const parts: string[] = [];
    const maxPages = Math.min(pdf.numPages, 50);
    for (let i = 1; i <= maxPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      parts.push(content.items.map((it: unknown) => (it as { str?: string }).str ?? '').join(' '));
    }
    const text = parts.join('\n').trim();
    console.log(`[pdf-text] extracted ${text.length} chars from ${pdf.numPages} pages`);
    return text.length > 50 ? text : null;
  } catch (e) {
    console.warn(`[pdf-text] extraction failed: ${(e as Error).message}`);
    return null;
  }
}

export async function fetchContentWithTimeout(url: string, timeoutMs: number): Promise<FetchResult> {
  let timeoutId: ReturnType<typeof setTimeout>;
  const timeoutPromise = new Promise<FetchResult>(resolve => {
    timeoutId = setTimeout(() => {
      console.error(`[pdf-fetch] timeout after ${timeoutMs / 1000}s for URL: ${url}`);
      resolve({ error: `Fetch timed out after ${timeoutMs / 1000}s — URL: ${url}` });
    }, timeoutMs);
  });
  try {
    return await Promise.race([fetchContent(url), timeoutPromise]);
  } finally {
    clearTimeout(timeoutId!);
  }
}

async function fetchContent(url: string): Promise<FetchResult> {
  // Non-Drive URL — fetch page directly as HTML
  if (!isDriveUrl(url)) {
    console.log(`[pdf-fetch] non-Drive URL, fetching as HTML: ${url}`);
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'text/html,*/*' },
        redirect: 'follow',
      });
      if (!res.ok) return { error: `Web fetch ${res.status} for URL: ${url}` };
      const content = await res.text();
      if (content.length < 100) return { error: `Web page response too short (${content.length} chars): ${url}` };
      console.log(`[pdf-fetch] web OK url=${url} chars=${content.length}`);
      return { type: 'html', content };
    } catch (e) {
      return { error: `Web fetch failed: ${(e as Error).message} — URL: ${url}` };
    }
  }

  const fileId = extractDriveFileId(url);
  if (!fileId) {
    console.error(`[pdf-fetch] could not extract fileId from Drive URL: ${url}`);
    return { error: `Could not extract file ID from URL: ${url}` };
  }

  // Step 1 — authenticated Drive API
  let driveStatus: number | string = 'unknown';
  try {
    const auth = getDisAuth([
      'https://www.googleapis.com/auth/drive.readonly',
      'https://www.googleapis.com/auth/spreadsheets',
    ]);
    const drive = google.drive({ version: 'v3', auth });

    console.log(`[pdf-fetch] step1 Drive API fileId=${fileId}`);
    const res = await drive.files.get(
      { fileId, alt: 'media', acknowledgeAbuse: true },
      { responseType: 'arraybuffer' },
    );
    const buf = res.data as ArrayBuffer;
    const bufErr = validateBuffer(buf);
    if (bufErr) return { error: bufErr };
    console.log(`[pdf-fetch] step1 OK fileId=${fileId} bytes=${buf.byteLength}`);
    return { type: 'pdf', data: Buffer.from(buf).toString('base64') };
  } catch (e) {
    const err = e as { code?: number; status?: number; message?: string };
    driveStatus = err.code ?? err.status ?? 'unknown';
    const msg = err.message ?? String(e);
    console.warn(`[pdf-fetch] step1 FAILED fileId=${fileId} status=${driveStatus} msg="${msg}"`);
    if (driveStatus !== 403 && driveStatus !== 404) {
      return { error: `Drive API ${driveStatus}: ${msg}` };
    }
  }

  // Step 2 — public export URL (confirm=t bypasses virus-scan warning page)
  try {
    const publicUrl = `https://drive.google.com/uc?export=download&id=${fileId}&confirm=t`;
    console.log(`[pdf-fetch] step2 public export fileId=${fileId}`);
    const res = await fetch(publicUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/pdf,*/*' },
      redirect: 'follow',
    });
    if (res.status === 500) {
      console.error(`[pdf-fetch] step2 500 fileId=${fileId} — file unavailable (deleted or restricted)`);
      // fall through to step 3
    } else if (!res.ok) {
      console.error(`[pdf-fetch] step2 FAILED fileId=${fileId} status=${res.status}`);
      // fall through to step 3
    } else {
      const contentType = res.headers.get('content-type') ?? '';
      if (!contentType.includes('text/html')) {
        const buf = await res.arrayBuffer();
        const bufErr = validateBuffer(buf);
        if (bufErr) return { error: bufErr };
        console.log(`[pdf-fetch] step2 OK fileId=${fileId} bytes=${buf.byteLength}`);
        return { type: 'pdf', data: Buffer.from(buf).toString('base64') };
      }
      console.warn(`[pdf-fetch] step2 got HTML for fileId=${fileId} — falling back to view page`);
    }
  } catch (e) {
    console.error(`[pdf-fetch] step2 exception fileId=${fileId} msg="${(e as Error).message}"`);
  }

  // Step 3 — Drive view page HTML (works for some files even without download access)
  try {
    const viewUrl = `https://drive.google.com/file/d/${fileId}/view`;
    console.log(`[pdf-fetch] step3 Drive view page fileId=${fileId}`);
    const res = await fetch(viewUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'text/html,*/*' },
      redirect: 'follow',
    });
    if (res.ok) {
      const html = await res.text();
      if (html.length > 1000) {
        console.log(`[pdf-fetch] step3 OK fileId=${fileId} chars=${html.length}`);
        return { type: 'html', content: html };
      }
    }
    console.error(`[pdf-fetch] step3 FAILED fileId=${fileId} status=${res.status} — all methods exhausted. Original URL: ${url}`);
  } catch (e) {
    console.error(`[pdf-fetch] step3 exception fileId=${fileId} msg="${(e as Error).message}" — Original URL: ${url}`);
  }

  return { error: `All fetch methods failed for fileId=${fileId} (Drive API ${driveStatus}, public export failed, view page failed) — URL: ${url}` };
}

interface ClaudeAnalysis {
  angle: string;
  proofPoints: string;
  ctaFraming: string;
  tone: string;
  converted: boolean;
  placementText: string;
}

type AnalysisResult =
  | { data: ClaudeAnalysis; error?: never }
  | { data?: never; error: string };

async function callClaudeWithContent(messageContent: ContentBlockParam[], prompt: string): Promise<ClaudeAnalysis> {
  const msg = await anthropic.messages.create({
    model: 'claude-sonnet-5-5',
    max_tokens: 4096,
    // No tool calls happen in this request, so there's nothing for the model to write
    // progress updates between — 'between_tools' is this model's way to turn thinking off.
    // Without it, thinking tokens compete with max_tokens and can crowd out the JSON output.
    // Cast: the installed @anthropic-ai/sdk's ThinkingConfigParam type (0.78.0) only knows
    // 'enabled' | 'disabled' | 'adaptive' — 'between_tools' is real and API-accepted (confirmed
    // live) but the SDK's types haven't caught up yet.
    thinking: { type: 'between_tools' } as any,
    messages: [{ role: 'user', content: messageContent }],
  });
  // Find the text block by type, not position — a thinking block (when the model emits one)
  // comes first, so content[0] is not reliably the text block.
  const textBlock = msg.content.find(b => b.type === 'text');
  const text = textBlock ? textBlock.text.trim() : '';
  const clean = text.replace(/```json\n?/gi, '').replace(/```\n?/gi, '').trim();
  const start = clean.indexOf('{');
  const end = clean.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error(`No JSON in response: ${text.slice(0, 100)}`);
  return JSON.parse(clean.substring(start, end + 1)) as ClaudeAnalysis;
}

export async function analyzeWithClaude(
  fetched: { type: 'pdf'; data: string } | { type: 'html'; content: string },
  issuer: string,
  publisher: string,
  placement: string,
  roas: number,
): Promise<AnalysisResult> {
  const converted = roas >= 100;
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

  if (fetched.type === 'html') {
    const truncated = fetched.content.length > 100_000
      ? fetched.content.slice(0, 100_000) + '\n[content truncated]'
      : fetched.content;
    try {
      const data = await callClaudeWithContent(
        [{ type: 'text', text: `PAGE CONTENT:\n${truncated}\n\n---\n\n${prompt}` }],
        prompt,
      );
      return { data };
    } catch (e) {
      return { error: `HTML analysis failed: ${(e as Error).message}` };
    }
  }

  // PDF: try 1 — document block
  const pdfBuf = Buffer.from(fetched.data, 'base64');
  const pdfBytes = pdfBuf.byteLength;
  console.log(`[claude] analyzing PDF via document block (${pdfBytes} bytes)`);
  try {
    const docBlock: ContentBlockParam = {
      type: 'document',
      source: { type: 'base64', media_type: 'application/pdf', data: fetched.data },
    } as unknown as ContentBlockParam;
    const data = await callClaudeWithContent([docBlock, { type: 'text', text: prompt }], prompt);
    console.log(`[claude] ✓ PDF document block succeeded (${pdfBytes} bytes)`);
    return { data };
  } catch (e) {
    const pdfErr = (e as Error).message ?? String(e);
    console.warn(`[claude] PDF document block failed (${pdfBytes} bytes): ${pdfErr} — trying text fallbacks`);

    const isRealPdf = pdfBuf.length >= 4 && pdfBuf.slice(0, 4).toString('ascii') === '%PDF';
    console.log(`[claude] buffer magic check: isRealPdf=${isRealPdf}`);

    // Helper: attempt to analyze a text string with Claude
    const tryPlainText = async (text: string, source: string): Promise<AnalysisResult | null> => {
      const printable = (text.match(/[\x20-\x7E\n\r\t]/g) ?? []).length;
      if (printable < 100) {
        console.warn(`[claude] ${source}: only ${printable} printable chars — skipping`);
        return null;
      }
      const truncated = text.length > 100_000 ? text.slice(0, 100_000) + '\n[truncated]' : text;
      try {
        const data = await callClaudeWithContent(
          [{ type: 'text', text: `DOCUMENT CONTENT:\n${truncated}\n\n---\n\n${prompt}` }],
          prompt,
        );
        console.log(`[claude] ✓ ${source} fallback succeeded (${printable} printable chars)`);
        return { data };
      } catch (ex) {
        console.warn(`[claude] ${source} analysis failed: ${(ex as Error).message}`);
        return null;
      }
    };

    if (isRealPdf) {
      // Try 2: pdfjs text extraction (proper text layer)
      const pdfText = await extractTextFromPdf(fetched.data);
      if (pdfText) {
        const r = await tryPlainText(pdfText, 'pdfjs-text');
        if (r) return r;
      } else {
        console.warn(`[claude] pdfjs extraction returned no text`);
      }
      // Try 3: raw buffer as UTF-8 (some PDFs embed readable text)
      const r = await tryPlainText(pdfBuf.toString('utf-8'), 'raw-utf8');
      if (r) return r;
    } else {
      // Not a real PDF (Google Doc export, HTML page, etc.) — treat as plain text first
      const r = await tryPlainText(pdfBuf.toString('utf-8'), 'plain-text');
      if (r) return r;
      // Last resort: try pdfjs anyway
      const pdfText = await extractTextFromPdf(fetched.data);
      if (pdfText) {
        const r2 = await tryPlainText(pdfText, 'pdfjs-text');
        if (r2) return r2;
      }
    }

    return { error: `PDF block: ${pdfErr.slice(0, 180)} | All text fallbacks failed (isRealPdf=${isRealPdf})` };
  }
}

async function extractPlacementTextOnly(
  fetched: { type: 'pdf'; data: string } | { type: 'html'; content: string },
  issuer: string,
  publisher: string,
  placement: string,
): Promise<string | null> {
  try {
    const prompt = `This newsletter contains a sponsored placement for ${issuer} by ${publisher}. The placement is labeled: "${placement}".

Find the sponsored placement and return ONLY the full verbatim text of that placement as it appears in the newsletter. No commentary, no JSON — just the raw placement text.`;

    let messageContent: ContentBlockParam[];
    if (fetched.type === 'pdf') {
      const docBlock: ContentBlockParam = {
        type: 'document',
        source: { type: 'base64', media_type: 'application/pdf', data: fetched.data },
      } as unknown as ContentBlockParam;
      messageContent = [docBlock, { type: 'text', text: prompt }];
    } else {
      const truncated = fetched.content.length > 100_000
        ? fetched.content.slice(0, 100_000) + '\n[content truncated]'
        : fetched.content;
      messageContent = [{ type: 'text', text: `PAGE CONTENT:\n${truncated}\n\n---\n\n${prompt}` }];
    }

    const msg = await anthropic.messages.create({
      model: 'claude-sonnet-5-5',
      max_tokens: 4096,
      // 'between_tools' is a real, API-accepted value for this model (confirmed live) that the
      // installed @anthropic-ai/sdk's ThinkingConfigParam type (0.78.0) doesn't know about yet —
      // only 'enabled' | 'disabled' | 'adaptive' are typed. Cast until the SDK catches up.
      thinking: { type: 'between_tools' } as any,
      messages: [{ role: 'user', content: messageContent }],
    });

    const textBlock = msg.content.find(b => b.type === 'text');
    const text = textBlock ? textBlock.text.trim() : '';
    return text.length > 0 ? text : null;
  } catch {
    return null;
  }
}

// ── Content Analysis Sheet ────────────────────────────────────────────────────

const HEADERS = ['Date', 'Publisher', 'Issuer', 'Placement', 'ROAS', 'Converted', 'Angle', 'Proof Points', 'CTA Framing', 'Tone', 'PDF URL', 'Placement Text'];

export async function getContentAnalysisSheets() {
  const sheetId = process.env.CONTENT_ANALYSIS_SHEET_ID;
  if (!sheetId) return null;
  const auth = getDisAuth(['https://www.googleapis.com/auth/spreadsheets']);
  return { sheets: google.sheets({ version: 'v4', auth }), sheetId };
}

export async function ensureTabExists(sheets: ReturnType<typeof google.sheets>, sheetId: string): Promise<boolean> {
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

export const MAX_PLACEMENT_TEXT = 50_000;

interface ContentRow {
  date: string; publisher: string; issuer: string; placement: string;
  roas: number; converted: string; angle: string; proofPoints: string;
  ctaFraming: string; tone: string; pdfUrl: string; placementText: string;
}

async function appendToSheet(values: unknown[][]): Promise<void> {
  const ctx = await getContentAnalysisSheets();
  if (!ctx) return;
  await ensureTabExists(ctx.sheets, ctx.sheetId);
  await ctx.sheets.spreadsheets.values.append({
    spreadsheetId: ctx.sheetId,
    range: 'Content Analysis!A:L',
    valueInputOption: 'RAW',
    requestBody: { values },
  });
}

async function storeRows(rows: ContentRow[]): Promise<void> {
  if (rows.length === 0) return;
  await appendToSheet(rows.map(r => [
    r.date, r.publisher, r.issuer, r.placement, r.roas,
    r.converted, r.angle, r.proofPoints, r.ctaFraming, r.tone, r.pdfUrl, r.placementText,
  ]));
}

interface UnavailableRow { date: string; publisher: string; issuer: string; pdfUrl: string; reason: string; }

async function storeUnavailable(rows: UnavailableRow[]): Promise<void> {
  if (rows.length === 0) return;
  // Write the PDF URL into col K so deduplication skips these rows on all future runs.
  // angle col gets 'unavailable' as a marker; reason goes in placementText col.
  await appendToSheet(rows.map(r => [
    r.date, r.publisher, r.issuer, '', '', '', 'unavailable', '', '', '', r.pdfUrl, r.reason,
  ]));
}

interface AnalysisFailedRow { date: string; publisher: string; issuer: string; pdfUrl: string; reason: string; }

async function storeAnalysisFailed(rows: AnalysisFailedRow[]): Promise<void> {
  if (rows.length === 0) return;
  // angle = 'analysis_failed'; tone = truncated reason for diagnosis; URL in col K for dedup
  await appendToSheet(rows.map(r => [
    r.date, r.publisher, r.issuer, '', '', '', 'analysis_failed', '', '', r.reason.slice(0, 200), r.pdfUrl, '',
  ]));
}

// ── GET: progress ─────────────────────────────────────────────────────────────

async function getCreditFailedCount(): Promise<number> {
  const ctx = await getContentAnalysisSheets();
  if (!ctx) return 0;
  try {
    const res = await ctx.sheets.spreadsheets.values.get({
      spreadsheetId: ctx.sheetId,
      range: 'Content Analysis!G:J', // angle (G) and tone/reason (J)
    });
    const rows = (res.data.values ?? []).slice(1);
    return rows.filter(r => {
      const angle = r[0]?.toString().trim() ?? '';
      const reason = r[3]?.toString().trim().toLowerCase() ?? '';
      return angle === 'analysis_failed' && (reason.includes('credit') || reason.includes('too low'));
    }).length;
  } catch {
    return 0;
  }
}

export async function GET() {
  if (isDemoMode) {
    return NextResponse.json({ totalRows: 0, completedRows: 0, remaining: 0, hasSheet: false, creditFailed: 0 });
  }

  try {
    const [allRows, creditFailed] = await Promise.all([
      fetchDISRows(),
      getCreditFailedCount(),
    ]);
    const eligible = allRows.filter(r => r.pdfUrl && parseDateYear(r.date) >= 2025);
    const completed = await getCompletedPdfUrls();
    const completedCount = eligible.filter(r => completed.has(r.pdfUrl!)).length;
    const hasSheet = !!process.env.CONTENT_ANALYSIS_SHEET_ID;

    return NextResponse.json({
      totalRows: eligible.length,
      completedRows: completedCount,
      remaining: eligible.length - completedCount,
      hasSheet,
      creditFailed,
    });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

// ── Reprocess credit-failed rows ──────────────────────────────────────────────

async function reprocessFailedBatch(): Promise<{ processed: number; skipped: number; errors: string[]; isDone: boolean; remaining: number }> {
  const ctx = await getContentAnalysisSheets();
  if (!ctx) return { processed: 0, skipped: 0, errors: ['Sheet not configured'], isDone: false, remaining: 0 };

  const res = await ctx.sheets.spreadsheets.values.get({
    spreadsheetId: ctx.sheetId,
    range: 'Content Analysis!A:L',
  });

  const allRows = res.data.values ?? [];
  // cols: A=0 Date, B=1 Publisher, C=2 Issuer, D=3 Placement, E=4 ROAS, F=5 Converted,
  //       G=6 Angle, H=7 ProofPoints, I=8 CTA, J=9 Tone/Reason, K=10 PDF URL, L=11 Placement Text
  type FailedItem = {
    sheetRow: number; date: string; publisher: string; issuer: string;
    placement: string; roas: number; pdfUrl: string;
  };

  const failed: FailedItem[] = [];
  for (let i = 1; i < allRows.length; i++) {
    const row = allRows[i];
    const angle = row[6]?.toString().trim() ?? '';
    const reason = row[9]?.toString().trim().toLowerCase() ?? '';
    const pdfUrl = row[10]?.toString().trim() ?? '';
    if (angle === 'analysis_failed' && (reason.includes('credit') || reason.includes('too low')) && pdfUrl) {
      failed.push({
        sheetRow: i + 1, // 1-indexed
        date: row[0]?.toString() ?? '',
        publisher: row[1]?.toString() ?? '',
        issuer: row[2]?.toString() ?? '',
        placement: row[3]?.toString() ?? '',
        roas: parseFloat(row[4]?.toString() ?? '0') || 0,
        pdfUrl,
      });
    }
  }

  if (failed.length === 0) return { processed: 0, skipped: 0, errors: [], isDone: true, remaining: 0 };

  const batch = failed.slice(0, 2);
  const remaining = failed.length - batch.length;
  let processed = 0;
  let skipped = 0;
  const errors: string[] = [];

  for (const item of batch) {
    const fetched = await fetchContentWithTimeout(item.pdfUrl, 45_000);
    if (fetched.error) {
      errors.push(`${item.publisher} ${item.date}: fetch failed — ${fetched.error}`);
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
      const reason = analysisResult.error;
      errors.push(`${item.publisher} ${item.date}: analysis failed — ${reason}`);
      // Update reason in place so we know it's a different error now
      await ctx.sheets.spreadsheets.values.update({
        spreadsheetId: ctx.sheetId,
        range: `Content Analysis!G${item.sheetRow}:J${item.sheetRow}`,
        valueInputOption: 'RAW',
        requestBody: { values: [['analysis_failed', '', '', reason.slice(0, 200)]] },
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

    // Update cols F–L in place (converted, angle, proofPoints, ctaFraming, tone, pdfUrl, placementText)
    await ctx.sheets.spreadsheets.values.update({
      spreadsheetId: ctx.sheetId,
      range: `Content Analysis!F${item.sheetRow}:L${item.sheetRow}`,
      valueInputOption: 'RAW',
      requestBody: { values: [[converted, analysis.angle, analysis.proofPoints, analysis.ctaFraming, analysis.tone, item.pdfUrl, placementText]] },
    });

    console.log(`[reprocess] ✓ ${item.publisher} / ${item.issuer} / ${item.date}`);
    processed++;
  }

  return { processed, skipped, errors, isDone: remaining <= 0, remaining: Math.max(0, remaining) };
}

// ── Fill missing placementText ────────────────────────────────────────────────

async function fillMissingBatch(): Promise<{ processed: number; skipped: number; errors: string[]; isDone: boolean; remaining: number }> {
  const ctx = await getContentAnalysisSheets();
  if (!ctx) return { processed: 0, skipped: 0, errors: ['Sheet not configured'], isDone: false, remaining: 0 };

  await ensureTabExists(ctx.sheets, ctx.sheetId);

  const res = await ctx.sheets.spreadsheets.values.get({
    spreadsheetId: ctx.sheetId,
    range: 'Content Analysis!A:L',
  });

  const allRows = res.data.values ?? [];
  // cols: A=0 Date, B=1 Publisher, C=2 Issuer, D=3 Placement, E=4 ROAS, F=5 Converted,
  //       G=6 Angle, H=7 ProofPoints, I=8 CTA, J=9 Tone, K=10 PDF URL, L=11 Placement Text
  type FillItem = { sheetRow: number; date: string; publisher: string; issuer: string; pdfUrl: string; placement: string };
  const needsFill: FillItem[] = [];

  for (let i = 1; i < allRows.length; i++) {
    const row = allRows[i];
    const angle = row[6]?.toString().trim() ?? '';
    const pdfUrl = row[10]?.toString().trim() ?? '';
    const placementText = row[11]?.toString().trim() ?? '';
    if (angle && angle !== 'unavailable' && pdfUrl && !placementText) {
      needsFill.push({
        sheetRow: i + 1, // 1-indexed
        date: row[0]?.toString() ?? '',
        publisher: row[1]?.toString() ?? '',
        issuer: row[2]?.toString() ?? '',
        placement: row[3]?.toString() ?? '',
        pdfUrl,
      });
    }
  }

  if (needsFill.length === 0) {
    return { processed: 0, skipped: 0, errors: [], isDone: true, remaining: 0 };
  }

  const batch = needsFill.slice(0, 2);
  const remaining = needsFill.length - batch.length;
  let processed = 0;
  let skipped = 0;
  const errors: string[] = [];

  for (const item of batch) {
    const fetched = await fetchContentWithTimeout(item.pdfUrl, 45_000);
    if (fetched.error != null) {
      errors.push(`${item.publisher} ${item.date}: ${fetched.error}`);
      skipped++;
      continue;
    }

    const rawText = await extractPlacementTextOnly(
      fetched as { type: 'pdf'; data: string } | { type: 'html'; content: string },
      item.issuer, item.publisher, item.placement,
    );

    if (!rawText) {
      errors.push(`${item.publisher} ${item.date}: extraction failed`);
      skipped++;
      continue;
    }

    const truncated = rawText.length > MAX_PLACEMENT_TEXT
      ? rawText.slice(0, MAX_PLACEMENT_TEXT) + '[truncated]'
      : rawText;

    await ctx.sheets.spreadsheets.values.update({
      spreadsheetId: ctx.sheetId,
      range: `Content Analysis!L${item.sheetRow}`,
      valueInputOption: 'RAW',
      requestBody: { values: [[truncated]] },
    });

    console.log(`[fill-missing] ✓ ${item.publisher} ${item.date} row=${item.sheetRow}`);
    processed++;
  }

  return { processed, skipped, errors, isDone: remaining <= 0, remaining: Math.max(0, remaining) };
}

// ── POST: process next batch ──────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  if (isDemoMode) {
    return NextResponse.json({ processed: 0, skipped: 0, errors: [], isDone: true, remaining: 0 });
  }

  if (!process.env.CONTENT_ANALYSIS_SHEET_ID) {
    return NextResponse.json({ error: 'CONTENT_ANALYSIS_SHEET_ID env var not set' }, { status: 400 });
  }

  try {
    const { mode, publisherName, issuerName } = await req.json().catch(() => ({}));

    if (mode === 'fill-missing') {
      const result = await fillMissingBatch();
      return NextResponse.json(result);
    }

    if (mode === 'reprocess-failed') {
      const result = await reprocessFailedBatch();
      return NextResponse.json(result);
    }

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
    let processed = 0;
    const errors: string[] = [];

    for (const row of batch) {
      const fetched = await fetchContentWithTimeout(row.pdfUrl!, 45_000);
      if (fetched.error != null) {
        const reason = fetched.error;
        errors.push(`${row.publisher} ${row.date}: ${reason}`);
        console.log(`[pdf-analysis] unavailable ${row.publisher} ${row.date} url=${row.pdfUrl}: ${reason}`);
        // Write immediately — don't batch. If Vercel kills the function on the next row,
        // this row is already marked and won't be retried on the next run.
        await storeUnavailable([{ date: row.date, publisher: row.publisher, issuer: row.client, pdfUrl: row.pdfUrl!, reason }]);
        continue;
      }

      const analysisResult = await analyzeWithClaude(
        fetched as { type: 'pdf'; data: string } | { type: 'html'; content: string },
        row.client || 'Unknown Issuer',
        row.publisher,
        row.placement,
        row.fundedRoas,
      );

      if (analysisResult.error) {
        const reason = analysisResult.error;
        errors.push(`${row.publisher} ${row.date}: analysis failed — ${reason}`);
        console.error(`[pdf-analysis] analysis_failed ${row.publisher} ${row.date}: ${reason}`);
        await storeAnalysisFailed([{ date: row.date, publisher: row.publisher, issuer: row.client, pdfUrl: row.pdfUrl!, reason }]);
        continue;
      }

      const analysis = analysisResult.data!;

      const rawText = analysis.placementText ?? '';
      const placementText = rawText.length > MAX_PLACEMENT_TEXT
        ? rawText.slice(0, MAX_PLACEMENT_TEXT) + '[truncated]'
        : rawText;

      await storeRows([{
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
      }]);
      processed++;

      console.log(`[pdf-analysis] ✓ ${row.publisher} / ${row.client} / ${row.date}`);
    }

    const newRemaining = pending.length - batch.length;
    return NextResponse.json({
      processed,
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
