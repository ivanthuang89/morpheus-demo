import { NextResponse } from 'next/server';
import { google } from 'googleapis';

const AGE_BUCKETS = ['18-24', '25-34', '35-44', '45-54', '55-64', '65+'] as const;
const SHEET_ID = process.env.AGE_MATCH_SHEET_ID ?? '11SWzJU9_PqaZ2_r4XkrEBfWqNdAKqViQwtCLQU-uBfo';

function getAuth() {
  return new google.auth.JWT({
    email: 'morpheus-sheets@morpheus-490203.iam.gserviceaccount.com',
    key: '-----BEGIN PRIVATE KEY-----\nMIIEvAIBADANBgkqhkiG9w0BAQEFAASCBKYwggSiAgEAAoIBAQCfPAIWcRStNZJt\nutORbVaRXFWezrVkw5/l3ltSIu0j27pVFsBkznaFUi92djjwvdD6yP+P3eXn7EjS\nidgEgNHLnaOmZ/EY3nErJSUemGcDDpZondbRxcGUyNtucILsRc4k05wzLXB6hi3r\nhTvnvvFXs2YdZr7XPUDMvW3uvepTndz1NpMWgNIW/O6V/akyt8ZNsK/i81xsmrEN\n0X+NMVlCL8rD5ll5TVejayHwi9tHKzVYu9LWEGG2bPg1SCauaNFGwraMMfM8J/hg\nXcXZZsxpIOjO39tlj6ON7mm6wm7JK/oRBsuxn6jZ1RAL+TSNjCqw/UO7rHlaD++A\ndQWYzDN/AgMBAAECggEACj26yKS3NrimVUZZyxWkJq8wlokm43ctdoRJjUvPwqmk\nH0raTuF0f/icMttBqEIdCbQZs7AK1FK/EENrUEbUt2rJFq/Cst3Dm4nFDGWy4mBy\nzgGwykcUvzP34O99jCKlMnslpaj7ffXZSDeGdc4zCXfxTlzIU2GOJFzekCdIxd3c\nWa9AYSGggvf7+s66Nd3JCTOzh1RBT1NisfEPyzT91N+zIdRm9KRup9vIr41gydm2\nZKat7zkOmq83v1OVMIKNDCcoi1ehR1kjz4mgvJQRy6tpq0cZ9HKPVrfJ5MxPr0Qf\npbsfDmW/S+Pe9ETQGHBFOFGBDYLRiYW9YoCLocxsuQKBgQDNWituJ2W4zMrYMPjS\nKouD0ic+gd2tIaXXVSoiO4mxxdnOr1gOKhXPEm4hfrBt5miV0etjkDy38ShrN/MV\nQhr6GYTK8G4Bw1cVYi7PymVgyj3EobLqfdFuNLpyEmawZ7Ewfs2zWTBVHTkPc78A\nMuJm+1JnXzSKyDoACzD8xWS8ZQKBgQDGgfvlUhqyANuacjde6/3sqgP2cuSxcanX\nRaK0NxDYgeQqgsIdVHoz8baThpBl9FEnjU74yKbKR53tV/2EVDU1dMaX8f/Ka5xm\nzvcg7OJNFii5PXdzByw2m2Wco+mIG+NwmkEQeqQQZzSEvxy5xlMtK+AabpNSGCps\njvYKv5nYEwKBgDWXFYRutaYvk7Qtu5GlVrl1C5bNb1tyT4RNjmxWm02Qc5HzwogX\nxY8/oQwOst5LZfnLSaG3D5F1VvX8KOzgTof8RuJrMlo1bzF+aPcDO8exn8MD69w0\nL4aSLiH82V2qAdzFCsuGOA3OTYjRzQOxQ9JaPhwKBX0+WZyPTx54KRzdAoGAAg26\nM2ckC49itjhURlEesWIY5GXP494PKcD4q/Cd5f+CAsaTh4YmNX9cqi4MNGHQrR4T\nIRPCVfljst7kKohMfJ8Wpt/EC64NUir194s71BxUk4YFRFVgqbf11ycC9XuEYNfX\nsHn0VI8cxfrMK0fX+HGpwdw+/exuE+1usjHFP60CgYBTNtWyt4qIXtolBnJSLyj5\nC/fm5kQiuOxWcNcUW0eK6ohtP2FUVaw+CDIulN/MiZci/3K50f494NF1MJFmn4EU\n+V11jO7vylx5LeW+MMaa0jQnsi0UtlGGNLZumS8yO0BlqX52HaGkSD8dzoVJUScg\nfvRHnPYx5KAoeq9pVAr1Yw==\n-----END PRIVATE KEY-----\n',
    scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'],
  });
}

function parsePercent(v: string | undefined): number | null {
  if (!v || v.trim() === '' || v.trim().startsWith('#')) return null;
  const n = parseFloat(v.replace('%', '').replace(',', '.').trim());
  return isNaN(n) ? null : n;
}

export async function GET() {
  try {
    const sheets = google.sheets({ version: 'v4', auth: getAuth() });

    const [dealRes, pubRes, rankRes] = await Promise.all([
      sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: "'Deal Table'!A1:G200" }),
      sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: "'Publisher Table'!A1:G200" }),
      sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: "'Rankings'!A1:ZZ500" }),
    ]);

    // Parse Deal Table — row 0 = header, data from row 1+
    const dealRows = (dealRes.data.values ?? []).slice(1);
    const dealProfiles = dealRows
      .filter(r => r[0]?.trim())
      .map(r => ({
        issuer: r[0].trim(),
        ageDistribution: Object.fromEntries(
          AGE_BUCKETS.map((bucket, i) => [bucket, parsePercent(r[i + 1]) ?? 0]),
        ),
      }))
      .filter(d => Object.values(d.ageDistribution).some(v => v > 0));

    // Parse Publisher Table
    const pubRows = (pubRes.data.values ?? []).slice(1);
    const publisherProfiles = pubRows
      .filter(r => r[0]?.trim())
      .map(r => ({
        publisher: r[0].trim(),
        ageDistribution: Object.fromEntries(
          AGE_BUCKETS.map((bucket, i) => [bucket, parsePercent(r[i + 1]) ?? 0]),
        ),
      }))
      .filter(d => Object.values(d.ageDistribution).some(v => v > 0));

    // Parse Rankings matrix — row 0: [blank, issuer1, issuer2, ...], subsequent rows: [publisher, score, score, ...]
    const rankRawRows = rankRes.data.values ?? [];
    const issuerHeaders = (rankRawRows[0] ?? []).slice(1).map((v: string) => (v ?? '').trim());
    const rankings: { publisher: string; issuer: string; affinityScore: number }[] = [];
    for (const row of rankRawRows.slice(1)) {
      const publisher = (row[0] ?? '').trim();
      if (!publisher) continue;
      issuerHeaders.forEach((issuer, i) => {
        if (!issuer) return;
        const score = parsePercent(row[i + 1]);
        if (score !== null) rankings.push({ publisher, issuer, affinityScore: score });
      });
    }

    return NextResponse.json({ dealProfiles, publisherProfiles, rankings });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to fetch age match data' },
      { status: 500 },
    );
  }
}
