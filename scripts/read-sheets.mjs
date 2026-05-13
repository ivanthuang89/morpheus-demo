import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { google } from 'googleapis';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Load .env.local into process.env if present
try {
  const envText = fs.readFileSync(path.join(__dirname, '..', '.env.local'), 'utf-8');
  for (const line of envText.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (!process.env[key]) process.env[key] = val;
  }
} catch {
  // .env.local optional — env vars may be set externally
}

function makeAuth() {
  if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON) {
    const sa = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
    return new google.auth.JWT({
      email: sa.client_email,
      key: sa.private_key,
      scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'],
    });
  }
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const key = process.env.GOOGLE_SERVICE_ACCOUNT_KEY?.replace(/\\n/g, '\n');
  if (!email || !key) {
    console.error('✗ Missing GOOGLE_SERVICE_ACCOUNT_JSON (or EMAIL+KEY pair) in env/.env.local');
    process.exit(1);
  }
  return new google.auth.JWT({
    email,
    key,
    scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'],
  });
}

const auth = makeAuth();
const sheets = google.sheets({ version: 'v4', auth });

function printRow(headers, row) {
  headers.forEach((h, i) => { if (h && row[i]) console.log(`    ${h}: ${row[i]}`); });
}

// ─── SHEET 1: Historical DB ───────────────────────────────────────────────────
console.log('══════════════════════════════════════════════════════════');
console.log('SHEET 1: Historical DB — "DB | Newsletter"');
console.log('══════════════════════════════════════════════════════════');

const db = await sheets.spreadsheets.values.get({
  spreadsheetId: '1T4zg22aPYhVwl_2a1Pzlv9ZYxYG--ozJKpuA5HqwRds',
  range: "'DB | Newsletter'!A1:Z2500",
});
{
  const rows = db.data.values || [];
  const headers = rows[1] || [];  // row 0 = group labels, row 1 = real headers
  const data = rows.slice(2).filter(r => r[1]);

  console.log(`\nTotal data rows (with date): ${data.length}`);
  console.log(`\nAll column headers (${headers.length}):`);
  headers.forEach((h, i) => { if (h) console.log(`  [${String.fromCharCode(65+i)}] ${h}`); });

  const clients = [...new Set(data.map(r => r[0]).filter(Boolean))].sort();
  console.log(`\nUnique clients (${clients.length}):`);
  clients.forEach(c => console.log(`  - ${c}`));

  const dates = data.map(r => r[1]).filter(Boolean);
  console.log(`\nDate range: ${dates[0]} → ${dates[dates.length-1]}`);

  const withFunded = data.filter(r => r[10] && r[10] !== '$0' && r[10] !== '0');
  console.log(`Rows with Funded $: ${withFunded.length}`);

  console.log('\n3 sample rows (with conversions):');
  withFunded.slice(0, 3).forEach((r, i) => {
    console.log(`\n  --- Sample ${i+1}`);
    printRow(headers, r);
  });
}

// ─── SHEET 2: Planning Sheet ──────────────────────────────────────────────────
console.log('\n\n══════════════════════════════════════════════════════════');
console.log('SHEET 2: Planning Sheet');
console.log('══════════════════════════════════════════════════════════');

const PLAN_ID = '1lPPVhZZsC5EUyKWjGm5VfsOJU7ITfCP-HXqdviPWlwM';
const TABS = ['2025 Planning', '2026 Planning', 'Mar 2026', 'Apr 2026'];

for (const tab of TABS) {
  console.log(`\n── Tab: "${tab}" ──────────────────────────`);
  try {
    const res = await sheets.spreadsheets.values.get({
      spreadsheetId: PLAN_ID,
      range: `'${tab}'!A1:AZ100`,
    });
    const rows = res.data.values || [];
    if (rows.length === 0) { console.log('  (empty)'); continue; }

    // Find first row that looks like headers (has multiple non-empty cells)
    let headerRowIdx = 0;
    for (let i = 0; i < Math.min(5, rows.length); i++) {
      if (rows[i].filter(Boolean).length > 3) { headerRowIdx = i; break; }
    }
    const headers = rows[headerRowIdx] || [];
    const data = rows.slice(headerRowIdx + 1).filter(r => r.some(c => c));

    console.log(`  Header row index: ${headerRowIdx}`);
    console.log(`  Data rows: ${data.length}`);
    console.log(`  Columns (${headers.filter(Boolean).length}):`);
    headers.forEach((h, i) => { if (h) console.log(`    [${i}] ${h}`); });

    // Print first 3 rows with content
    const sampleRows = data.filter(r => r.some(c => c)).slice(0, 3);
    if (sampleRows.length > 0) {
      console.log('\n  Sample rows:');
      sampleRows.forEach((r, i) => {
        console.log(`\n  --- Row ${i+1}`);
        headers.forEach((h, j) => { if (h && r[j]) console.log(`    ${h}: ${r[j]}`); });
      });
    }
  } catch (e) {
    console.log(`  ERROR: ${e.message}`);
  }
}
