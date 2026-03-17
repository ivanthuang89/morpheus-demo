import { google } from 'googleapis';

const KEY = `-----BEGIN PRIVATE KEY-----
MIIEvAIBADANBgkqhkiG9w0BAQEFAASCBKYwggSiAgEAAoIBAQCfPAIWcRStNZJt
utORbVaRXFWezrVkw5/l3ltSIu0j27pVFsBkznaFUi92djjwvdD6yP+P3eXn7EjS
idgEgNHLnaOmZ/EY3nErJSUemGcDDpZondbRxcGUyNtucILsRc4k05wzLXB6hi3r
hTvnvvFXs2YdZr7XPUDMvW3uvepTndz1NpMWgNIW/O6V/akyt8ZNsK/i81xsmrEN
0X+NMVlCL8rD5ll5TVejayHwi9tHKzVYu9LWEGG2bPg1SCauaNFGwraMMfM8J/hg
XcXZZsxpIOjO39tlj6ON7mm6wm7JK/oRBsuxn6jZ1RAL+TSNjCqw/UO7rHlaD++A
dQWYzDN/AgMBAAECggEACj26yKS3NrimVUZZyxWkJq8wlokm43ctdoRJjUvPwqmk
H0raTuF0f/icMttBqEIdCbQZs7AK1FK/EENrUEbUt2rJFq/Cst3Dm4nFDGWy4mBy
zgGwykcUvzP34O99jCKlMnslpaj7ffXZSDeGdc4zCXfxTlzIU2GOJFzekCdIxd3c
Wa9AYSGggvf7+s66Nd3JCTOzh1RBT1NisfEPyzT91N+zIdRm9KRup9vIr41gydm2
ZKat7zkOmq83v1OVMIKNDCcoi1ehR1kjz4mgvJQRy6tpq0cZ9HKPVrfJ5MxPr0Qf
pbsfDmW/S+Pe9ETQGHBFOFGBDYLRiYW9YoCLocxsuQKBgQDNWituJ2W4zMrYMPjS
KouD0ic+gd2tIaXXVSoiO4mxxdnOr1gOKhXPEm4hfrBt5miV0etjkDy38ShrN/MV
Qhr6GYTK8G4Bw1cVYi7PymVgyj3EobLqfdFuNLpyEmawZ7Ewfs2zWTBVHTkPc78A
MuJm+1JnXzSKyDoACzD8xWS8ZQKBgQDGgfvlUhqyANuacjde6/3sqgP2cuSxcanX
RaK0NxDYgeQqgsIdVHoz8baThpBl9FEnjU74yKbKR53tV/2EVDU1dMaX8f/Ka5xm
zvcg7OJNFii5PXdzByw2m2Wco+mIG+NwmkEQeqQQZzSEvxy5xlMtK+AabpNSGCps
jvYKv5nYEwKBgDWXFYRutaYvk7Qtu5GlVrl1C5bNb1tyT4RNjmxWm02Qc5HzwogX
xY8/oQwOst5LZfnLSaG3D5F1VvX8KOzgTof8RuJrMlo1bzF+aPcDO8exn8MD69w0
L4aSLiH82V2qAdzFCsuGOA3OTYjRzQOxQ9JaPhwKBX0+WZyPTx54KRzdAoGAAg26
M2ckC49itjhURlEesWIY5GXP494PKcD4q/Cd5f+CAsaTh4YmNX9cqi4MNGHQrR4T
IRPCVfljst7kKohMfJ8Wpt/EC64NUir194s71BxUk4YFRFVgqbf11ycC9XuEYNfX
sHn0VI8cxfrMK0fX+HGpwdw+/exuE+1usjHFP60CgYBTNtWyt4qIXtolBnJSLyj5
C/fm5kQiuOxWcNcUW0eK6ohtP2FUVaw+CDIulN/MiZci/3K50f494NF1MJFmn4EU
+V11jO7vylx5LeW+MMaa0jQnsi0UtlGGNLZumS8yO0BlqX52HaGkSD8dzoVJUScg
fvRHnPYx5KAoeq9pVAr1Yw==
-----END PRIVATE KEY-----`;

const auth = new google.auth.JWT({
  email: 'morpheus-sheets@morpheus-490203.iam.gserviceaccount.com',
  key: KEY,
  scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'],
});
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
