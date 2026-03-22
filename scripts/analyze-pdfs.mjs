#!/usr/bin/env node
/**
 * scripts/analyze-pdfs.mjs
 * Local PDF analysis pipeline — no Vercel timeouts, runs indefinitely.
 *
 * Processes two queues in order:
 *   1. Rows in Content Analysis sheet where Angle = "analysis_failed" and reason
 *      contains "credit balance" — updates those rows in place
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

// ── Load .env.local ───────────────────────────────────────────────────────────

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
  } catch {
    console.error('✗ Could not read .env.local — make sure it exists at the project root');
    process.exit(1);
  }
}

loadEnv();

const ANTHROPIC_API_KEY        = process.env.ANTHROPIC_API_KEY;
const CONTENT_ANALYSIS_SHEET_ID = process.env.CONTENT_ANALYSIS_SHEET_ID;

if (!ANTHROPIC_API_KEY)         { console.error('✗ Missing ANTHROPIC_API_KEY in .env.local');         process.exit(1); }
if (!CONTENT_ANALYSIS_SHEET_ID) { console.error('✗ Missing CONTENT_ANALYSIS_SHEET_ID in .env.local'); process.exit(1); }

// ── Google Auth ───────────────────────────────────────────────────────────────

// Hardcoded service account (same as lib/dis.ts); override with GOOGLE_SERVICE_ACCOUNT_JSON if desired
const SA_EMAIL = 'morpheus-sheets@morpheus-490203.iam.gserviceaccount.com';
const SA_KEY   = '-----BEGIN PRIVATE KEY-----\nMIIEvAIBADANBgkqhkiG9w0BAQEFAASCBKYwggSiAgEAAoIBAQCfPAIWcRStNZJt\nutORbVaRXFWezrVkw5/l3ltSIu0j27pVFsBkznaFUi92djjwvdD6yP+P3eXn7EjS\nidgEgNHLnaOmZ/EY3nErJSUemGcDDpZondbRxcGUyNtucILsRc4k05wzLXB6hi3r\nhTvnvvFXs2YdZr7XPUDMvW3uvepTndz1NpMWgNIW/O6V/akyt8ZNsK/i81xsmrEN\n0X+NMVlCL8rD5ll5TVejayHwi9tHKzVYu9LWEGG2bPg1SCauaNFGwraMMfM8J/hg\nXcXZZsxpIOjO39tlj6ON7mm6wm7JK/oRBsuxn6jZ1RAL+TSNjCqw/UO7rHlaD++A\ndQWYzDN/AgMBAAECggEACj26yKS3NrimVUZZyxWkJq8wlokm43ctdoRJjUvPwqmk\nH0raTuF0f/icMttBqEIdCbQZs7AK1FK/EENrUEbUt2rJFq/Cst3Dm4nFDGWy4mBy\nzgGwykcUvzP34O99jCKlMnslpaj7ffXZSDeGdc4zCXfxTlzIU2GOJFzekCdIxd3c\nWa9AYSGggvf7+s66Nd3JCTOzh1RBT1NisfEPyzT91N+zIdRm9KRup9vIr41gydm2\nZKat7zkOmq83v1OVMIKNDCcoi1ehR1kjz4mgvJQRy6tpq0cZ9HKPVrfJ5MxPr0Qf\npbsfDmW/S+Pe9ETQGHBFOFGBDYLRiYW9YoCLocxsuQKBgQDNWituJ2W4zMrYMPjS\nKouD0ic+gd2tIaXXVSoiO4mxxdnOr1gOKhXPEm4hfrBt5miV0etjkDy38ShrN/MV\nQhr6GYTK8G4Bw1cVYi7PymVgyj3EobLqfdFuNLpyEmawZ7Ewfs2zWTBVHTkPc78A\nMuJm+1JnXzSKyDoACzD8xWS8ZQKBgQDGgfvlUhqyANuacjde6/3sqgP2cuSxcanX\nRaK0NxDYgeQqgsIdVHoz8baThpBl9FEnjU74yKbKR53tV/2EVDU1dMaX8f/Ka5xm\nzvcg7OJNFii5PXdzByw2m2Wco+mIG+NwmkEQeqQQZzSEvxy5xlMtK+AabpNSGCps\njvYKv5nYEwKBgDWXFYRutaYvk7Qtu5GlVrl1C5bNb1tyT4RNjmxWm02Qc5HzwogX\nxY8/oQwOst5LZfnLSaG3D5F1VvX8KOzgTof8RuJrMlo1bzF+aPcDO8exn8MD69w0\nL4aSLiH82V2qAdzFCsuGOA3OTYjRzQOxQ9JaPhwKBX0+WZyPTx54KRzdAoGAAg26\nM2ckC49itjhURlEesWIY5GXP494PKcD4q/Cd5f+CAsaTh4YmNX9cqi4MNGHQrR4T\nIRPCVfljst7kKohMfJ8Wpt/EC64NUir194s71BxUk4YFRFVgqbf11ycC9XuEYNfX\nsHn0VI8cxfrMK0fX+HGpwdw+/exuE+1usjHFP60CgYBTNtWyt4qIXtolBnJSLyj5\nC/fm5kQiuOxWcNcUW0eK6ohtP2FUVaw+CDIulN/MiZci/3K50f494NF1MJFmn4EU\n+V11jO7vylx5LeW+MMaa0jQnsi0UtlGGNLZumS8yO0BlqX52HaGkSD8dzoVJUScg\nfvRHnPYx5KAoeq9pVAr1Yw==\n-----END PRIVATE KEY-----\n';

function getAuth(scopes) {
  if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON) {
    const sa = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
    return new google.auth.JWT({ email: sa.client_email, key: sa.private_key, scopes });
  }
  return new google.auth.JWT({ email: SA_EMAIL, key: SA_KEY, scopes });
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
  const completedUrls = new Set();
  const creditFailed  = [];
  const missingData   = [];

  for (let i = 1; i < allRows.length; i++) {
    const row = allRows[i];
    const pdfUrl = row[10]?.toString().trim() ?? '';
    if (!pdfUrl) continue;
    completedUrls.add(pdfUrl);

    const angle         = row[6]?.toString().trim() ?? '';
    const reason        = row[9]?.toString().trim().toLowerCase() ?? '';
    const roas          = parseFloat(row[4]?.toString() ?? '0') || 0;
    const placementText = row[11]?.toString().trim() ?? '';

    if (angle === 'analysis_failed' && (reason.includes('credit') || reason.includes('too low'))) {
      creditFailed.push({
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
  return { completedUrls, creditFailed, missingData };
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
    const pdfjsLib = await import('pdfjs-dist');
    pdfjsLib.GlobalWorkerOptions.workerSrc = '';
    const data = new Uint8Array(Buffer.from(base64Data, 'base64'));
    const pdf = await pdfjsLib.getDocument({ data, useWorkerFetch: false, isEvalSupported: false }).promise;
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

Return ONLY valid JSON, no markdown fences:
{"angle":"...","proofPoints":"...","ctaFraming":"...","tone":"...","converted":${converted},"placementText":"..."}`;
}

async function callClaude(messageContent) {
  const msg = await anthropic.messages.create({
    model: 'claude-sonnet-4-5',
    max_tokens: 4096,
    messages: [{ role: 'user', content: messageContent }],
  });
  const text = msg.content[0]?.type === 'text' ? msg.content[0].text.trim() : '';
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
    range: 'Content Analysis!A:L',
    valueInputOption: 'RAW',
    requestBody: { values: [[
      data.date, data.publisher, data.issuer, data.placement, data.roas,
      data.converted, data.angle, data.proofPoints, data.ctaFraming, data.tone,
      data.pdfUrl, data.placementText,
    ]] },
  });
}

async function updateRowInPlace(sheetRow, data) {
  // Writes the full row A:L so ROAS, placement, and all analysis fields are complete
  await sheetsClient().spreadsheets.values.update({
    spreadsheetId: CONTENT_ANALYSIS_SHEET_ID,
    range: `Content Analysis!A${sheetRow}:L${sheetRow}`,
    valueInputOption: 'RAW',
    requestBody: { values: [[
      data.date, data.publisher, data.issuer, data.placement, data.roas,
      data.converted, data.angle, data.proofPoints, data.ctaFraming,
      data.tone, data.pdfUrl, data.placementText,
    ]] },
  });
}

async function writeUnavailable(item, reason) {
  await sheetsClient().spreadsheets.values.append({
    spreadsheetId: CONTENT_ANALYSIS_SHEET_ID,
    range: 'Content Analysis!A:L',
    valueInputOption: 'RAW',
    requestBody: { values: [[
      item.date, item.publisher, item.issuer, '', '', '',
      'unavailable', '', '', '', item.pdfUrl, reason,
    ]] },
  });
}

async function writeAnalysisFailed(item, reason) {
  if (item.sheetRow) {
    // Reprocess mode: update the existing row's reason in-place
    await sheetsClient().spreadsheets.values.update({
      spreadsheetId: CONTENT_ANALYSIS_SHEET_ID,
      range: `Content Analysis!G${item.sheetRow}:J${item.sheetRow}`,
      valueInputOption: 'RAW',
      requestBody: { values: [['analysis_failed', '', '', reason.slice(0, 200)]] },
    });
  } else {
    // New row: append so it's marked and won't be retried as "unprocessed"
    await sheetsClient().spreadsheets.values.append({
      spreadsheetId: CONTENT_ANALYSIS_SHEET_ID,
      range: 'Content Analysis!A:L',
      valueInputOption: 'RAW',
      requestBody: { values: [[
        item.date, item.publisher, item.issuer, '', '', '',
        'analysis_failed', '', '', reason.slice(0, 200), item.pdfUrl, '',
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
        model: 'claude-sonnet-4-5', max_tokens: 4096,
        messages: [{ role: 'user', content: [
          { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: fetched.data } },
          { type: 'text', text: prompt },
        ] }],
      });
      const text = msg.content[0]?.type === 'text' ? msg.content[0].text.trim() : '';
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
    model: 'claude-sonnet-4-5', max_tokens: 4096,
    messages: [{ role: 'user', content }],
  });
  const text = msg.content[0]?.type === 'text' ? msg.content[0].text.trim() : '';
  return text.length > 0 ? text : null;
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('📋  PDF Analysis Pipeline — Local Mode');
  console.log('    Reading sheets…\n');

  const [disRows, { completedUrls, creditFailed, missingData }] = await Promise.all([
    fetchDISRows(),
    readContentAnalysisSheet(),
  ]);

  const eligible = disRows.filter(r => r.pdfUrl && parseDateYear(r.date) >= 2025);
  const pending  = eligible.filter(r => !completedUrls.has(r.pdfUrl));

  // Build DIS lookup by pdfUrl so credit-failed items get real ROAS + placement
  // (storeAnalysisFailed wrote those columns as empty; the DIS sheet is authoritative)
  const disMap = new Map(disRows.filter(r => r.pdfUrl).map(r => [r.pdfUrl, r]));

  // Queue: credit-failed reprocesses first, then new unprocessed rows
  const queue = [
    ...creditFailed.map(r => {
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
  console.log(`  Credit-failed to reprocess : ${creditFailed.length}`);
  console.log(`  New unprocessed rows       : ${pending.length}`);
  console.log(`  Missing ROAS/placement     : ${missingData.length}`);
  console.log(`  Total queue                : ${queue.length + missingData.length}`);
  if (prev.totalProcessed) console.log(`  All-time rows processed    : ${prev.totalProcessed}`);
  console.log('');

  if (queue.length === 0) {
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
  if (missingData.length > 0) {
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

main().catch(e => {
  console.error('\n✗ Fatal error:', e.message);
  process.exit(1);
});
