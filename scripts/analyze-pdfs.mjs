#!/usr/bin/env node
/**
 * scripts/analyze-pdfs.mjs
 * Local PDF analysis pipeline — no Vercel timeouts, runs indefinitely.
 *
 * Processes two queues in order:
 *   1. Rows in Content Analysis sheet where Angle = "analysis_failed" — retried
 *      regardless of why they failed (credit outage, bad JSON, fetch error, etc.)
 *      and updated in place; a retry that fails again is left marked failed
 *   2. Unprocessed rows from the DB | Newsletter sheet — appends new rows
 *
 * Run:  node scripts/analyze-pdfs.mjs
 * Stop: Ctrl+C  (progress is saved; re-run to resume)
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { google } from 'googleapis';
import Anthropic from '@anthropic-ai/sdk';

const __filename = fileURLToPath(import.meta.url);
const __dirname  = path.dirname(__filename);

// ── Load .env.local (optional — CI sets these as real env vars instead) ─────

function loadEnv() {
  const envPath = path.join(__dirname, '..', '.env.local');
  try {
    const text = fs.readFileSync(envPath, 'utf-8');
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
      if (!process.env[key]) process.env[key] = val;
    }
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error('✗ Could not read .env.local:', err.message);
      process.exit(1);
    }
    console.log('[env] No .env.local found — using process.env directly (expected in CI)');
  }
}

loadEnv();

const ANTHROPIC_API_KEY        = process.env.ANTHROPIC_API_KEY;
const CONTENT_ANALYSIS_SHEET_ID = process.env.CONTENT_ANALYSIS_SHEET_ID;

if (!ANTHROPIC_API_KEY)         { console.error('✗ Missing ANTHROPIC_API_KEY in .env.local');         process.exit(1); }
if (!CONTENT_ANALYSIS_SHEET_ID) { console.error('✗ Missing CONTENT_ANALYSIS_SHEET_ID in .env.local'); process.exit(1); }

// ── Google Auth ───────────────────────────────────────────────────────────────

function getAuth(scopes) {
  if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON) {
    const sa = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
    return new google.auth.JWT({ email: sa.client_email, key: sa.private_key, scopes });
  }
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  // Base64-encoded PEM avoids GitHub Actions secret paste mangling \n into literal
  // \\n sequences the decoder can't parse. Falls back to the raw KEY var unchanged
  // so local .env.local runs (which don't hit that paste issue) keep working as-is.
  // The B64 secret was made from the .env.local value, which itself stores literal
  // \n escapes (not real newlines) — so the decoded string still has them and needs
  // the same unescape pass before it's a valid PEM.
  const key = process.env.GOOGLE_SERVICE_ACCOUNT_KEY_B64
    ? Buffer.from(process.env.GOOGLE_SERVICE_ACCOUNT_KEY_B64, 'base64').toString('utf8').replace(/\\n/g, '\n')
    : process.env.GOOGLE_SERVICE_ACCOUNT_KEY?.replace(/\\n/g, '\n');
  if (!email || !key) {
    console.error('✗ Missing GOOGLE_SERVICE_ACCOUNT_JSON (or EMAIL+KEY/KEY_B64 pair) in .env.local');
    process.exit(1);
  }
  return new google.auth.JWT({ email, key, scopes });
}

const WRITE_AUTH = getAuth([
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive.readonly',
]);

// ── Progress file ─────────────────────────────────────────────────────────────

const PROGRESS_FILE = path.join(__dirname, '.analyze-progress.json');

function loadProgress() {
  try { return JSON.parse(fs.readFileSync(PROGRESS_FILE, 'utf-8')); }
  catch { return { totalProcessed: 0 }; }
}

function saveProgress(total) {
  fs.writeFileSync(PROGRESS_FILE, JSON.stringify({ totalProcessed: total, updatedAt: new Date().toISOString() }, null, 2));
}

// ── DIS sheet ─────────────────────────────────────────────────────────────────

const DIS_SHEET_ID = '1T4zg22aPYhVwl_2a1Pzlv9ZYxYG--ozJKpuA5HqwRds';

function parseNum(v) {
  if (!v || v.trim() === '' || v.trim() === '-') return 0;
  return parseFloat(v.replace(/[$,%]/g, '').replace(/,/g, '')) || 0;
}

function parseDateYear(dateStr) {
  const m = dateStr.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  return m ? parseInt(m[3]) : 0;
}

async function fetchDISRows() {
  const auth = getAuth(['https://www.googleapis.com/auth/spreadsheets.readonly']);
  const sheets = google.sheets({ version: 'v4', auth });
  const res = await sheets.spreadsheets.get({
    spreadsheetId: DIS_SHEET_ID,
    ranges: ["'DB | Newsletter'!A1:AC10000"],
    includeGridData: true,
  });
  const gridData = res.data.sheets?.[0]?.data?.[0]?.rowData ?? [];
  const rows = [];
  for (let i = 2; i < gridData.length; i++) {
    const cols = gridData[i]?.values ?? [];
    const getVal = (idx) => cols[idx]?.formattedValue?.trim() ?? '';
    const date = getVal(1);
    const publisher = getVal(2);
    if (!date || !publisher) continue;
    rows.push({
      issuer:     getVal(0),
      date,
      publisher,
      placement:  getVal(3),
      pdfUrl:     cols[3]?.hyperlink || undefined,
      roas:       parseNum(getVal(20)),
    });
  }
  return rows;
}

// ── Content Analysis sheet ────────────────────────────────────────────────────

async function readContentAnalysisSheet() {
  const sheets = google.sheets({ version: 'v4', auth: WRITE_AUTH });
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: CONTENT_ANALYSIS_SHEET_ID,
    range: 'Content Analysis!A:L',
  });
  // A=0 Date, B=1 Publisher, C=2 Issuer, D=3 Placement, E=4 ROAS, F=5 Converted
  // G=6 Angle, H=7 ProofPoints, I=8 CTA, J=9 Tone/Reason, K=10 PDF URL, L=11 Placement Text
  const allRows = res.data.values ?? [];
  const completedUrls     = new Set();
  const failedToReprocess = [];
  const missingData       = [];

  for (let i = 1; i < allRows.length; i++) {
    const row = allRows[i];
    const pdfUrl = row[10]?.toString().trim() ?? '';
    if (!pdfUrl) continue;
    completedUrls.add(pdfUrl);

    const angle         = row[6]?.toString().trim() ?? '';
    const roas          = parseFloat(row[4]?.toString() ?? '0') || 0;
    const placementText = row[11]?.toString().trim() ?? '';

    // Retry every analysis_failed row regardless of stored reason — not just the ones whose
    // reason text mentions credit. The PDF fallback chain in analyzeContent() swallows the
    // real Anthropic error into a generic "All analysis methods failed" at each fallback step,
    // so a credit-outage failure on a PDF placement never had "credit" in its stored reason to
    // begin with. A row that fails again for a genuine (non-outage) reason just gets re-marked
    // analysis_failed in place by writeAnalysisFailed below — never left stuck un-retried.
    if (angle === 'analysis_failed') {
      failedToReprocess.push({
        sheetRow:  i + 1,
        date:      row[0]?.toString() ?? '',
        publisher: row[1]?.toString() ?? '',
        issuer:    row[2]?.toString() ?? '',
        placement: row[3]?.toString() ?? '',
        roas,
        pdfUrl,
      });
    } else if (angle && angle !== 'analysis_failed' && angle !== 'unavailable') {
      // Successfully analyzed row — check for missing ROAS or placement text
      const missingRoas = roas === 0;
      const missingText = !placementText;
      if (missingRoas || missingText) {
        missingData.push({
          sheetRow:       i + 1,
          date:           row[0]?.toString() ?? '',
          publisher:      row[1]?.toString() ?? '',
          issuer:         row[2]?.toString() ?? '',
          placement:      row[3]?.toString() ?? '',
          roas,
          pdfUrl,
          missingRoas,
          missingText,
        });
      }
    }
  }
  return { completedUrls, failedToReprocess, missingData };
}

// ── PDF fetch ─────────────────────────────────────────────────────────────────

function extractDriveFileId(url) {
  const m1 = url.match(/\/d\/([a-zA-Z0-9_-]+)/);
  if (m1) return m1[1];
  const m2 = url.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  return m2 ? m2[1] : null;
}

async function fetchContent(url) {
  const isDrive = url.includes('drive.google.com') || url.includes('docs.google.com');

  if (!isDrive) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, redirect: 'follow' });
      if (!res.ok) return { error: `HTTP ${res.status}` };
      const content = await res.text();
      if (content.length < 100) return { error: `Response too short (${content.length} chars)` };
      return { type: 'html', content };
    } catch (e) { return { error: e.message }; }
  }

  const fileId = extractDriveFileId(url);
  if (!fileId) return { error: `Could not extract file ID from: ${url}` };

  // Google Docs are not binary files — `alt: 'media'` (the Drive-PDF path below) returns
  // either an error or the wrong bytes for a native Doc, which is why these were producing
  // title-only/filename-only extractions. `files.export` is the correct Drive API call for
  // a Doc: it renders the document to a requested format server-side. Falls back to the
  // public unauthenticated export URL on failure — verified live that the authenticated call
  // 403s with SERVICE_DISABLED in this project (Drive API not enabled), the same reason the
  // Drive-PDF path below already needs its own public-URL fallback; the public export URL
  // works for any Doc shared the same way these placements already are (link-viewable).
  const isGoogleDoc = url.includes('docs.google.com/document');
  if (isGoogleDoc) {
    try {
      const drive = google.drive({ version: 'v3', auth: WRITE_AUTH });
      const res = await drive.files.export(
        { fileId, mimeType: 'text/plain' },
        { responseType: 'text' },
      );
      const text = typeof res.data === 'string' ? res.data : String(res.data ?? '');
      if (text.length < 100) throw new Error(`exported text too short (${text.length} chars)`);
      return { type: 'html', content: text };
    } catch (e) {
      process.stdout.write(`[Doc export failed→public] `);
    }

    try {
      const res = await fetch(`https://docs.google.com/document/d/${fileId}/export?format=txt`, {
        headers: { 'User-Agent': 'Mozilla/5.0' }, redirect: 'follow',
      });
      if (res.ok) {
        const text = await res.text();
        if (text.length >= 100) return { type: 'html', content: text };
      }
    } catch { /* fall through */ }

    return { error: `Google Doc export failed (both authenticated and public) for fileId=${fileId}` };
  }

  // Step 1: Authenticated Drive API
  try {
    const drive = google.drive({ version: 'v3', auth: WRITE_AUTH });
    const res = await drive.files.get(
      { fileId, alt: 'media', acknowledgeAbuse: true },
      { responseType: 'arraybuffer' },
    );
    const buf = Buffer.from(res.data);
    if (buf.byteLength < 5 * 1024) return { error: `File too small (${buf.byteLength} bytes)` };
    return { type: 'pdf', data: buf.toString('base64') };
  } catch (e) {
    const status = e.code ?? e.status ?? 'unknown';
    if (status !== 403 && status !== 404) return { error: `Drive API ${status}: ${e.message}` };
    process.stdout.write(`[Drive ${status}→public] `);
  }

  // Step 2: Public export URL
  try {
    const res = await fetch(`https://drive.google.com/uc?export=download&id=${fileId}&confirm=t`, {
      headers: { 'User-Agent': 'Mozilla/5.0' }, redirect: 'follow',
    });
    if (res.ok) {
      const ct = res.headers.get('content-type') ?? '';
      if (!ct.includes('text/html')) {
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.byteLength < 5 * 1024) return { error: `File too small (${buf.byteLength} bytes)` };
        return { type: 'pdf', data: buf.toString('base64') };
      }
    }
    process.stdout.write(`[public→viewpage] `);
  } catch { process.stdout.write(`[public→viewpage] `); }

  // Step 3: Drive view page HTML
  try {
    const res = await fetch(`https://drive.google.com/file/d/${fileId}/view`, {
      headers: { 'User-Agent': 'Mozilla/5.0' }, redirect: 'follow',
    });
    if (res.ok) {
      const html = await res.text();
      if (html.length > 1000) return { type: 'html', content: html };
    }
  } catch { /* fall through */ }

  return { error: `All fetch methods failed for fileId=${fileId}` };
}

// ── Text extraction (pdfjs fallback) ─────────────────────────────────────────

async function extractTextFromPdf(base64Data) {
  try {
    // pdfjs-dist 6: legacy build for Node.js, and no workerSrc override
    // (see app/api/pdf-analysis/route.ts).
    const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const data = new Uint8Array(Buffer.from(base64Data, 'base64'));
    const pdf = await pdfjsLib.getDocument({ data, useWorkerFetch: false }).promise;
    const parts = [];
    for (let i = 1; i <= Math.min(pdf.numPages, 50); i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      parts.push(content.items.map(it => it.str ?? '').join(' '));
    }
    const text = parts.join('\n').trim();
    return text.length > 50 ? text : null;
  } catch { return null; }
}

// ── Claude analysis ───────────────────────────────────────────────────────────

const anthropic = new Anthropic({ apiKey: ANTHROPIC_API_KEY });
const MAX_PLACEMENT_TEXT = 50_000;

function buildPrompt(issuer, publisher, placement, roas) {
  const converted = roas >= 100;
  return `This newsletter contains a sponsored placement for ${issuer} by ${publisher}. The placement is labeled: "${placement}". Funded ROAS was ${roas.toFixed(0)}%.

Find the sponsored placement and extract:
1. angle: The core content angle — what problem or opportunity does it lead with? (1 sentence)
2. proofPoints: Key proof points used — specific numbers, credentials, claims (max 15 words)
3. ctaFraming: How the call to action is framed — what action and why now (max 10 words)
4. tone: Exactly one of: urgency | educational | social-proof | FOMO | curiosity
5. converted: ${converted} (pre-determined from ROAS data — do not change)
6. placementText: The full verbatim text of the sponsored placement as it appears in the newsletter
7. headline: The exact headline / subject line of the sponsored placement, verbatim, as it literally appears — distinct from the one-sentence angle summary above. Do not paraphrase or summarize it.

Return ONLY valid JSON, no markdown fences:
{"angle":"...","proofPoints":"...","ctaFraming":"...","tone":"...","converted":${converted},"placementText":"...","headline":"..."}`;
}

async function callClaude(messageContent) {
  const msg = await anthropic.messages.create({
    model: 'claude-sonnet-5-5',
    max_tokens: 4096,
    // No tool calls happen in this request, so there's nothing for the model to write
    // progress updates between — 'between_tools' is this model's way to turn thinking off.
    // Without it, thinking tokens compete with max_tokens and can crowd out the JSON output.
    thinking: { type: 'between_tools' },
    messages: [{ role: 'user', content: messageContent }],
  });
  // Find the text block by type, not position — a thinking block (when the model emits one)
  // comes first, so content[0] is not reliably the text block.
  const textBlock = msg.content.find(b => b.type === 'text');
  const text = textBlock ? textBlock.text.trim() : '';
  const clean = text.replace(/```json\n?/gi, '').replace(/```\n?/gi, '').trim();
  const start = clean.indexOf('{');
  const end   = clean.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error(`No JSON in response: ${text.slice(0, 100)}`);
  return JSON.parse(clean.substring(start, end + 1));
}

async function analyzeContent(fetched, issuer, publisher, placement, roas) {
  const prompt = buildPrompt(issuer, publisher, placement, roas);

  if (fetched.type === 'html') {
    const truncated = fetched.content.length > 100_000
      ? fetched.content.slice(0, 100_000) + '\n[truncated]'
      : fetched.content;
    return callClaude([{ type: 'text', text: `PAGE CONTENT:\n${truncated}\n\n---\n\n${prompt}` }]);
  }

  // PDF: try document block first
  const pdfBuf   = Buffer.from(fetched.data, 'base64');
  const isRealPdf = pdfBuf.length >= 4 && pdfBuf.slice(0, 4).toString('ascii') === '%PDF';

  try {
    return await callClaude([
      { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: fetched.data } },
      { type: 'text', text: prompt },
    ]);
  } catch (e) {
    process.stdout.write(`[PDF block failed: ${e.message.slice(0, 40)}→text] `);
  }

  // Fallback: extract text
  const tryText = async (text, label) => {
    const printable = (text.match(/[\x20-\x7E\n\r\t]/g) ?? []).length;
    if (printable < 100) return null;
    const truncated = text.length > 100_000 ? text.slice(0, 100_000) + '\n[truncated]' : text;
    try {
      return await callClaude([{ type: 'text', text: `DOCUMENT CONTENT:\n${truncated}\n\n---\n\n${prompt}` }]);
    } catch (e) {
      process.stdout.write(`[${label} failed] `);
      return null;
    }
  };

  if (isRealPdf) {
    const pdfText = await extractTextFromPdf(fetched.data);
    if (pdfText) {
      const r = await tryText(pdfText, 'pdfjs');
      if (r) return r;
    }
  }

  const r = await tryText(pdfBuf.toString('utf-8'), 'plain-text');
  if (r) return r;

  throw new Error('All analysis methods failed');
}

// ── Sheet writes ──────────────────────────────────────────────────────────────

function sheetsClient() {
  return google.sheets({ version: 'v4', auth: WRITE_AUTH });
}

async function writeNewRow(data) {
  await sheetsClient().spreadsheets.values.append({
    spreadsheetId: CONTENT_ANALYSIS_SHEET_ID,
    range: 'Content Analysis!A:M',
    valueInputOption: 'RAW',
    requestBody: { values: [[
      data.date, data.publisher, data.issuer, data.placement, data.roas,
      data.converted, data.angle, data.proofPoints, data.ctaFraming, data.tone,
      data.pdfUrl, data.placementText, data.headline ?? '',
    ]] },
  });
}

async function updateRowInPlace(sheetRow, data) {
  // Writes the full row A:M so ROAS, placement, and all analysis fields are complete
  await sheetsClient().spreadsheets.values.update({
    spreadsheetId: CONTENT_ANALYSIS_SHEET_ID,
    range: `Content Analysis!A${sheetRow}:M${sheetRow}`,
    valueInputOption: 'RAW',
    requestBody: { values: [[
      data.date, data.publisher, data.issuer, data.placement, data.roas,
      data.converted, data.angle, data.proofPoints, data.ctaFraming,
      data.tone, data.pdfUrl, data.placementText, data.headline ?? '',
    ]] },
  });
}

async function writeUnavailable(item, reason) {
  // No Claude call happened (fetch failed) — column M (headline) left empty.
  await sheetsClient().spreadsheets.values.append({
    spreadsheetId: CONTENT_ANALYSIS_SHEET_ID,
    range: 'Content Analysis!A:M',
    valueInputOption: 'RAW',
    requestBody: { values: [[
      item.date, item.publisher, item.issuer, '', '', '',
      'unavailable', '', '', '', item.pdfUrl, reason, '',
    ]] },
  });
}

async function writeAnalysisFailed(item, reason) {
  if (item.sheetRow) {
    // Reprocess mode: update the existing row's reason in-place — only G:J,
    // does not touch placementText/headline columns.
    await sheetsClient().spreadsheets.values.update({
      spreadsheetId: CONTENT_ANALYSIS_SHEET_ID,
      range: `Content Analysis!G${item.sheetRow}:J${item.sheetRow}`,
      valueInputOption: 'RAW',
      requestBody: { values: [['analysis_failed', '', '', reason.slice(0, 200)]] },
    });
  } else {
    // New row: append so it's marked and won't be retried as "unprocessed".
    // No Claude analysis succeeded — column M (headline) left empty.
    await sheetsClient().spreadsheets.values.append({
      spreadsheetId: CONTENT_ANALYSIS_SHEET_ID,
      range: 'Content Analysis!A:M',
      valueInputOption: 'RAW',
      requestBody: { values: [[
        item.date, item.publisher, item.issuer, '', '', '',
        'analysis_failed', '', '', reason.slice(0, 200), item.pdfUrl, '', '',
      ]] },
    });
  }
}

// ── Lightweight placement text extraction ────────────────────────────────────

async function extractPlacementText(fetched, issuer, publisher, placement) {
  const prompt = `This newsletter contains a sponsored placement for ${issuer} by ${publisher}. The placement is labeled: "${placement}".

Find the sponsored placement and return ONLY the full verbatim text of that placement as it appears in the newsletter. No commentary, no JSON — just the raw placement text.`;

  let content;
  if (fetched.type === 'html') {
    const truncated = fetched.content.length > 100_000
      ? fetched.content.slice(0, 100_000) + '\n[truncated]'
      : fetched.content;
    content = [{ type: 'text', text: `PAGE CONTENT:\n${truncated}\n\n---\n\n${prompt}` }];
  } else {
    const pdfBuf    = Buffer.from(fetched.data, 'base64');
    const isRealPdf = pdfBuf.length >= 4 && pdfBuf.slice(0, 4).toString('ascii') === '%PDF';

    // Try PDF document block first
    try {
      const msg = await anthropic.messages.create({
        model: 'claude-sonnet-5-5', max_tokens: 4096,
        thinking: { type: 'between_tools' }, // no tool calls here — this turns thinking off
        messages: [{ role: 'user', content: [
          { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: fetched.data } },
          { type: 'text', text: prompt },
        ] }],
      });
      const textBlock = msg.content.find(b => b.type === 'text');
      const text = textBlock ? textBlock.text.trim() : '';
      return text.length > 0 ? text : null;
    } catch { process.stdout.write('[PDF→text] '); }

    // Fallback: text extraction
    let rawText = null;
    if (isRealPdf) rawText = await extractTextFromPdf(fetched.data);
    if (!rawText) {
      const plain = pdfBuf.toString('utf-8');
      const printable = (plain.match(/[\x20-\x7E\n\r\t]/g) ?? []).length;
      if (printable >= 100) rawText = plain;
    }
    if (!rawText) return null;

    const truncated = rawText.length > 100_000 ? rawText.slice(0, 100_000) + '\n[truncated]' : rawText;
    content = [{ type: 'text', text: `DOCUMENT CONTENT:\n${truncated}\n\n---\n\n${prompt}` }];
  }

  const msg = await anthropic.messages.create({
    model: 'claude-sonnet-5-5', max_tokens: 4096,
    thinking: { type: 'between_tools' }, // no tool calls here — this turns thinking off
    messages: [{ role: 'user', content }],
  });
  const textBlock = msg.content.find(b => b.type === 'text');
  const text = textBlock ? textBlock.text.trim() : '';
  return text.length > 0 ? text : null;
}

// ── Google Doc backfill mode ────────────────────────────────────────────────────
// Targets only rows whose source is a docs.google.com link and whose captured
// placementText is title-only (the alt:'media' Drive-PDF path doesn't work on native
// Docs — see the fetchContent branch above). Always overwrites the existing row via
// updateRowInPlace; never appends a new one.

const GOOGLE_DOC_TITLE_ONLY_THRESHOLD = 200; // chars — matches the investigation's heuristic

async function findGoogleDocTitleOnlyRows() {
  const sheets = google.sheets({ version: 'v4', auth: WRITE_AUTH });
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: CONTENT_ANALYSIS_SHEET_ID,
    range: 'Content Analysis!A:M',
  });
  const allRows = res.data.values ?? [];
  const SKIP = new Set(['unavailable', 'analysis_failed', '']);
  const targets = [];

  for (let i = 1; i < allRows.length; i++) {
    const row = allRows[i];
    const angle = row[6]?.toString().trim() ?? '';
    if (SKIP.has(angle)) continue; // never touched a successful analysis — not this mode's job

    const pdfUrl = row[10]?.toString().trim() ?? '';
    if (!pdfUrl.includes('docs.google.com/document')) continue;

    const placementText = row[11]?.toString().trim() ?? '';
    const headline      = row[12]?.toString().trim() ?? '';
    const titleOnly = placementText.length < GOOGLE_DOC_TITLE_ONLY_THRESHOLD || placementText === headline;
    if (!titleOnly) continue;

    targets.push({
      sheetRow:  i + 1,
      date:      row[0]?.toString() ?? '',
      publisher: row[1]?.toString() ?? '',
      issuer:    row[2]?.toString() ?? '',
      placement: row[3]?.toString() ?? '',
      roas:      parseFloat(row[4]?.toString() ?? '0') || 0,
      pdfUrl,
    });
  }
  return targets;
}

async function runGoogleDocBackfill(disRows) {
  console.log('📋  Google Doc Backfill Mode — title-only rows only');
  console.log('    Reading Content Analysis sheet…\n');

  const targets = await findGoogleDocTitleOnlyRows();
  console.log(`  Title-only Google Doc rows found: ${targets.length}\n`);

  if (targets.length === 0) {
    console.log('✓ Nothing to backfill.');
    return { updated: 0, failed: 0, total: 0 };
  }

  // Same ROAS fallback convention as Phase 1's analysis_failed reprocessing: the sheet's own
  // ROAS may be stale/zero, the DIS dashboard is authoritative.
  const disMap = new Map(disRows.filter(r => r.pdfUrl).map(r => [r.pdfUrl, r]));

  let updated = 0;
  const failures = [];

  for (let i = 0; i < targets.length; i++) {
    const item      = targets[i];
    const remaining = targets.length - i - 1;

    if (updated > 0 && updated % 50 === 0) {
      console.log(`\n⏸  Taking a 60s break after ${updated} rows (rate limit precaution)…`);
      await new Promise(r => setTimeout(r, 60_000));
      console.log('   Resuming…\n');
    }

    process.stdout.write(`[${i + 1}/${targets.length}] row ${item.sheetRow} ${item.publisher} ${item.date}… `);

    const fetched = await fetchContent(item.pdfUrl);
    if (fetched.error) {
      console.log(`✗ fetch: ${fetched.error}`);
      failures.push({ sheetRow: item.sheetRow, publisher: item.publisher, date: item.date, reason: `fetch: ${fetched.error}` });
      if (remaining > 0) await new Promise(r => setTimeout(r, 5_000));
      continue;
    }

    const dis  = disMap.get(item.pdfUrl);
    const roas = dis?.roas ?? item.roas;

    let analysis;
    try {
      analysis = await analyzeContent(fetched, item.issuer, item.publisher, item.placement, roas);
    } catch (e) {
      console.log(`✗ analysis: ${e.message}`);
      failures.push({ sheetRow: item.sheetRow, publisher: item.publisher, date: item.date, reason: `analysis: ${e.message}` });
      if (remaining > 0) await new Promise(r => setTimeout(r, 5_000));
      continue;
    }

    const rawText       = analysis.placementText ?? '';
    const placementText = rawText.length > MAX_PLACEMENT_TEXT ? rawText.slice(0, MAX_PLACEMENT_TEXT) + '[truncated]' : rawText;

    // Overwrite in place — never append. This is the only sheet-mutating call in this mode.
    await updateRowInPlace(item.sheetRow, {
      date: item.date, publisher: item.publisher, issuer: item.issuer, placement: item.placement,
      roas, converted: roas >= 100 ? 'Y' : 'N',
      angle: analysis.angle, proofPoints: analysis.proofPoints, ctaFraming: analysis.ctaFraming, tone: analysis.tone,
      pdfUrl: item.pdfUrl, placementText, headline: analysis.headline ?? '',
    });

    console.log(`✓ (${remaining} remaining)`);
    updated++;
    if (remaining > 0) await new Promise(r => setTimeout(r, 5_000));
  }

  console.log(`\n✓ Backfill complete. Updated: ${updated}/${targets.length}, Failed: ${failures.length}`);
  if (failures.length > 0) {
    console.log('\nFailures:');
    for (const f of failures) console.log(`  row ${f.sheetRow} (${f.publisher} ${f.date}): ${f.reason}`);
  }
  return { updated, failed: failures.length, total: targets.length, failures };
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  const onlyMissingData    = process.argv.includes('--only-missing-data');
  const skipPhase2         = process.argv.includes('--skip-missing-data') && !onlyMissingData;
  const backfillGoogleDocs = process.argv.includes('--backfill-google-docs');

  console.log('📋  PDF Analysis Pipeline — Local Mode');
  console.log('    Reading sheets…\n');

  const [disRows, { completedUrls, failedToReprocess, missingData }] = await Promise.all([
    fetchDISRows(),
    readContentAnalysisSheet(),
  ]);

  // Separate mode: targets only the title-only Google Doc rows, ignores the normal Phase
  // 1/2 queues entirely, and returns before any of that logic runs.
  if (backfillGoogleDocs) {
    await runGoogleDocBackfill(disRows);
    return;
  }

  // --only-missing-data (the weekly job): run ONLY the Phase 2 backfill below — never touch
  // new placements or analysis_failed reprocessing, so it can never compete with the daily job.
  const eligible = onlyMissingData ? [] : disRows.filter(r => r.pdfUrl && parseDateYear(r.date) >= 2025);
  const pending  = onlyMissingData ? [] : eligible.filter(r => !completedUrls.has(r.pdfUrl));

  // Build DIS lookup by pdfUrl so reprocessed items get real ROAS + placement
  // (storeAnalysisFailed wrote those columns as empty; the DIS sheet is authoritative)
  const disMap = new Map(disRows.filter(r => r.pdfUrl).map(r => [r.pdfUrl, r]));

  // Queue: analysis_failed reprocesses first, then new unprocessed rows (both empty under
  // --only-missing-data, per the comment above)
  const queue = onlyMissingData ? [] : [
    ...failedToReprocess.map(r => {
      const dis = disMap.get(r.pdfUrl);
      return {
        ...r,
        roas:      dis?.roas      ?? r.roas,
        placement: dis?.placement ?? r.placement,
        issuer:    dis?.issuer    ?? r.issuer,
        mode:      'reprocess',
      };
    }),
    ...pending.map(r => ({ ...r, mode: 'new', sheetRow: null })),
  ];

  const prev = loadProgress();
  console.log(`  analysis_failed to reprocess : ${failedToReprocess.length}`);
  console.log(`  New unprocessed rows         : ${pending.length}`);
  console.log(`  Missing ROAS/placement       : ${missingData.length}`);
  console.log(`  Total queue                  : ${queue.length + missingData.length}`);
  if (prev.totalProcessed) console.log(`  All-time rows processed    : ${prev.totalProcessed}`);
  console.log('');

  // Bug fix: this used to check only queue.length, so a day with zero new/reprocess items
  // (queue empty) but a nonzero missing-data backlog exited here and never reached Phase 2
  // below — regardless of --skip-missing-data. Both must be empty to truly have nothing to do.
  if (queue.length === 0 && missingData.length === 0) {
    console.log('✓ Nothing to process — pipeline is complete!');
    return;
  }

  let sessionCount = 0;

  process.on('SIGINT', () => {
    console.log(`\n\nStopped. Processed ${sessionCount} rows this session.`);
    saveProgress((prev.totalProcessed ?? 0) + sessionCount);
    process.exit(0);
  });

  for (let i = 0; i < queue.length; i++) {
    const item      = queue[i];
    const remaining = queue.length - i - 1;
    const tag       = item.mode === 'reprocess' ? '[reprocess]' : '[new]';

    // Rate limit break every 50 rows
    if (sessionCount > 0 && sessionCount % 50 === 0) {
      console.log(`\n⏸  Taking a 60s break after ${sessionCount} rows (rate limit precaution)…`);
      await new Promise(r => setTimeout(r, 60_000));
      console.log('   Resuming…\n');
    }

    process.stdout.write(`[${i + 1}/${queue.length}] ${tag} ${item.publisher} ${item.date}… `);

    // 1. Fetch content
    const fetched = await fetchContent(item.pdfUrl);
    if (fetched.error) {
      console.log(`✗ fetch: ${fetched.error}`);
      if (item.mode === 'new') await writeUnavailable(item, fetched.error);
      sessionCount++;
      if (remaining > 0) await new Promise(r => setTimeout(r, 5_000));
      continue;
    }

    // 2. Analyze with Claude
    let analysis;
    try {
      analysis = await analyzeContent(fetched, item.issuer, item.publisher, item.placement, item.roas);
    } catch (e) {
      console.log(`✗ analysis: ${e.message}`);
      await writeAnalysisFailed(item, e.message);
      sessionCount++;
      if (remaining > 0) await new Promise(r => setTimeout(r, 5_000));
      continue;
    }

    // 3. Write to sheet
    const rawText      = analysis.placementText ?? '';
    const placementText = rawText.length > MAX_PLACEMENT_TEXT
      ? rawText.slice(0, MAX_PLACEMENT_TEXT) + '[truncated]'
      : rawText;

    const sheetData = {
      date: item.date, publisher: item.publisher, issuer: item.issuer,
      placement: item.placement, roas: item.roas,
      converted:   item.roas >= 100 ? 'Y' : 'N',
      angle:       analysis.angle,
      proofPoints: analysis.proofPoints,
      ctaFraming:  analysis.ctaFraming,
      tone:        analysis.tone,
      pdfUrl:      item.pdfUrl,
      placementText,
      headline:    analysis.headline ?? '',
    };

    if (item.mode === 'reprocess' && item.sheetRow) {
      await updateRowInPlace(item.sheetRow, sheetData);
    } else {
      await writeNewRow(sheetData);
    }

    console.log(`✓ (${remaining} remaining)`);
    sessionCount++;
    saveProgress((prev.totalProcessed ?? 0) + sessionCount);

    if (remaining > 0) await new Promise(r => setTimeout(r, 5_000));
  }

  // ── Phase 2: Fill missing ROAS and placement text ────────────────────────────
  if (skipPhase2 && missingData.length > 0) {
    console.log(`\nSkipping phase 2 (missing-data backfill). ${missingData.length} rows have gaps; run without the flag to fill them.`);
  } else if (!skipPhase2 && missingData.length > 0) {
    console.log(`\n── Phase 2: Filling missing ROAS/placement text (${missingData.length} rows) ──\n`);

    for (let i = 0; i < missingData.length; i++) {
      const item      = missingData[i];
      const remaining = missingData.length - i - 1;

      // Rate limit break every 50 rows
      if (sessionCount > 0 && sessionCount % 50 === 0) {
        console.log(`\n⏸  Taking a 60s break after ${sessionCount} rows (rate limit precaution)…`);
        await new Promise(r => setTimeout(r, 60_000));
        console.log('   Resuming…\n');
      }

      // Enrich ROAS from DIS map (no PDF fetch needed for this field)
      const dis     = disMap.get(item.pdfUrl);
      const realRoas = dis?.roas ?? item.roas;

      process.stdout.write(`Filling missing data [${i + 1}/${missingData.length}] ${item.publisher} ${item.date}… `);

      let placementText = '';
      if (item.missingText) {
        const fetched = await fetchContent(item.pdfUrl);
        if (fetched.error) {
          console.log(`✗ fetch: ${fetched.error}`);
          sessionCount++;
          if (remaining > 0) await new Promise(r => setTimeout(r, 5_000));
          continue;
        }
        try {
          const rawText = await extractPlacementText(fetched, item.issuer, item.publisher, item.placement);
          placementText = rawText
            ? (rawText.length > MAX_PLACEMENT_TEXT ? rawText.slice(0, MAX_PLACEMENT_TEXT) + '[truncated]' : rawText)
            : '';
        } catch (e) {
          console.log(`✗ extraction: ${e.message}`);
          sessionCount++;
          if (remaining > 0) await new Promise(r => setTimeout(r, 5_000));
          continue;
        }
      }

      // Update only the missing columns in place
      const sheets = sheetsClient();
      if (item.missingRoas) {
        await sheets.spreadsheets.values.update({
          spreadsheetId: CONTENT_ANALYSIS_SHEET_ID,
          range: `Content Analysis!E${item.sheetRow}`,
          valueInputOption: 'RAW',
          requestBody: { values: [[realRoas]] },
        });
      }
      if (item.missingText && placementText) {
        await sheets.spreadsheets.values.update({
          spreadsheetId: CONTENT_ANALYSIS_SHEET_ID,
          range: `Content Analysis!L${item.sheetRow}`,
          valueInputOption: 'RAW',
          requestBody: { values: [[placementText]] },
        });
      }

      console.log(`✓ (${remaining} remaining)`);
      sessionCount++;
      saveProgress((prev.totalProcessed ?? 0) + sessionCount);

      if (remaining > 0) await new Promise(r => setTimeout(r, 5_000));
    }
  }

  console.log(`\n✓ Done! Processed ${sessionCount} rows this session.`);
  saveProgress((prev.totalProcessed ?? 0) + sessionCount);
}

// Guard: only auto-run when this file is executed directly (`node scripts/analyze-pdfs.mjs`
// or the GitHub Actions workflow that does the same). Without this, merely importing the
// module for its helpers — e.g. from an investigation script — runs the live pipeline against
// Sheets/Drive/Anthropic as a side effect of the import itself.
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(e => {
    console.error('\n✗ Fatal error:', e.message);
    process.exit(1);
  });
}
