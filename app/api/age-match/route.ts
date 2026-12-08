import { NextResponse } from 'next/server';
import { google } from 'googleapis';
import { getGoogleAuth } from '@/lib/google-auth';
import { isDemoMode } from '@/lib/demo';

const AGE_BUCKETS = ['18-24', '25-34', '35-44', '45-54', '55-64', '65+'] as const;
const SHEET_ID = process.env.AGE_MATCH_SHEET_ID ?? '11SWzJU9_PqaZ2_r4XkrEBfWqNdAKqViQwtCLQU-uBfo';

function getAuth() {
  return getGoogleAuth(['https://www.googleapis.com/auth/spreadsheets.readonly']);
}

function parsePercent(v: string | undefined): number | null {
  if (!v || v.trim() === '' || v.trim().startsWith('#')) return null;
  const n = parseFloat(v.replace('%', '').replace(',', '.').trim());
  return isNaN(n) ? null : n;
}

export async function GET() {
  if (isDemoMode) {
    return NextResponse.json({ dealProfiles: [], publisherProfiles: [], rankings: [] });
  }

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
