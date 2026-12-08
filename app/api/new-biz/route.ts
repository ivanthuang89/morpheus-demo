import { NextResponse } from 'next/server';
import { google } from 'googleapis';
import { getGoogleAuth } from '@/lib/google-auth';
import {
  parseReport,
  CURRENT_QUARTER,
  computeBooked,
  computeBookedByManager,
  assertSumsMatch,
  newPublishers,
} from '@/lib/newbiz';
import { parseTracker, parseStageLog, parseFirstRun, parseRevenueMonths } from '@/lib/newbizParsers';
import { fetchNewBizPerformance, fetchSponsoredPerformance } from '@/lib/looker';
import { isDemoMode } from '@/lib/demo';
import {
  DEMO_NEWBIZ_REPORT, DEMO_NEWBIZ_TRACKER, DEMO_NEWBIZ_STAGE_LOG,
  DEMO_NEWBIZ_FIRST_RUN, DEMO_NEWBIZ_REVENUE_MONTHS, DEMO_NEWBIZ_PERF, DEMO_NEWBIZ_SPONSORED,
} from '@/lib/demoData';

export const runtime = 'nodejs';

const HQ_SHEET_ID = '1Zuj7pK8d6kz0kiWypbILx-6gahHyftj8Fr2o_dz_BTs';
const COMMAND_CENTER_SHEET_ID = '1afMWnHEEu9UlCjzL2aTnWByxiNyEkKHPXhnjqSp2Cl0';

type RangeKey = 'report' | 'revenueMonths' | 'tracker' | 'stageLog' | 'firstRun';

const DEFAULT_RANGES: Record<RangeKey, string> = {
  report: "'New Biz Report V2'!A3:D90",
  revenueMonths: "'2026 MoM Revenue'!A4:M16",
  tracker: "'New Biz Tracker V2'!A1:O500",
  stageLog: "'Stage Log'!A1:J2000",
  firstRun: "'Publisher First Run'!A1:L400",
};

// A1 range shape check, e.g. "'New Biz Tracker V2'!A1:O500" or "Sheet1!A1:B2" — guards against
// accepting a Sources-tab cell that isn't actually a range (see isLikelyRange comment below).
const RANGE_PATTERN = /![A-Z]+\d*(:[A-Z]+\d*)?$/i;

function isLikelyRange(value: string): boolean {
  return RANGE_PATTERN.test(value);
}

// Command Center 'Sources' tab overrides the B2 defaults above — label-keyed (col A label, col
// B value), same "read by label, never by position" discipline as the Report sheet itself.
// A missing Command Center sheet, a missing Sources tab, or a missing individual label all fall
// back to that one range's B2 default — this never throws, and a totally absent Sources tab
// falls back to every default silently (console.warn only).
//
// isLikelyRange guards a real failure mode hit live while testing this: a Sources row whose
// col A matched a RangeKey but whose col B was a plain-English description ("New business
// tiles, week over week, active publishers...") of what the dataset is used for, not an A1
// range to read it from — passing that straight to spreadsheets.values.batchGet 500'd the
// whole route. Anything that doesn't look like a real range is skipped (with a warning)
// instead of trusted.
async function resolveRanges(sheets: ReturnType<typeof google.sheets>): Promise<Record<RangeKey, string>> {
  const ranges: Record<RangeKey, string> = { ...DEFAULT_RANGES };
  try {
    const res = await sheets.spreadsheets.values.get({
      spreadsheetId: COMMAND_CENTER_SHEET_ID,
      range: "'Sources'!A:B",
    });
    const rows = res.data.values ?? [];
    for (const row of rows) {
      const key = (row[0] ?? '').toString().trim();
      const value = (row[1] ?? '').toString().trim();
      if (!key || !value) continue;
      if (!(key in ranges)) continue;
      if (!isLikelyRange(value)) {
        console.warn(`[new-biz] Sources tab value for "${key}" doesn't look like an A1 range — ignoring and using the B2 default: "${value}"`);
        continue;
      }
      ranges[key as RangeKey] = value;
    }
  } catch (err) {
    console.warn('[new-biz] Command Center Sources tab unavailable — using B2 default ranges:', err instanceof Error ? err.message : err);
  }
  return ranges;
}

export async function GET() {
  if (isDemoMode) {
    const firstRunForClient = DEMO_NEWBIZ_FIRST_RUN.map(f => ({
      publisher: f.publisher,
      firstRunDate: f.firstRunDate,
      newFrom: f.newFrom,
      newThrough: f.newThrough,
      firstRunQuarterLabel: f.firstRunQuarterLabel,
      lateMonthActivation: f.lateMonthActivation,
      statusThisQuarter: f.statusThisQuarter,
    }));
    return NextResponse.json({
      report: Object.fromEntries(DEMO_NEWBIZ_REPORT),
      tracker: DEMO_NEWBIZ_TRACKER,
      stageLog: DEMO_NEWBIZ_STAGE_LOG,
      firstRun: firstRunForClient,
      revenueMonths: DEMO_NEWBIZ_REVENUE_MONTHS,
      perf: DEMO_NEWBIZ_PERF,
      sponsored: DEMO_NEWBIZ_SPONSORED,
      quarter: CURRENT_QUARTER,
    });
  }

  try {
    const auth = getGoogleAuth(['https://www.googleapis.com/auth/spreadsheets.readonly']);
    const sheets = google.sheets({ version: 'v4', auth });

    const ranges = await resolveRanges(sheets);

    const [hqRes, sponsored, perf] = await Promise.all([
      sheets.spreadsheets.values.batchGet({
        spreadsheetId: HQ_SHEET_ID,
        ranges: [ranges.report, ranges.revenueMonths, ranges.tracker, ranges.stageLog, ranges.firstRun],
      }),
      fetchSponsoredPerformance(),
      fetchNewBizPerformance(),
    ]);

    const [reportRange, revenueRange, trackerRange, stageLogRange, firstRunRange] = hqRes.data.valueRanges ?? [];

    const report = parseReport((reportRange?.values ?? []) as string[][]);
    const revenueMonths = parseRevenueMonths((revenueRange?.values ?? []) as string[][]);
    const tracker = parseTracker((trackerRange?.values ?? []) as string[][]);
    const stageLog = parseStageLog((stageLogRange?.values ?? []) as string[][]);
    const firstRun = parseFirstRun((firstRunRange?.values ?? []) as string[][]);

    const quarter = CURRENT_QUARTER;

    // Self-check (Phase 1 item 5): a manager-split booked total must sum back to the overall
    // booked total — console.warn only, never throws, never blocks the response.
    const booked = computeBooked(tracker, quarter);
    const bookedByManager = computeBookedByManager(tracker, quarter);
    assertSumsMatch('booked by manager vs booked total', booked, Object.values(bookedByManager));

    // Exercises newPublishers() against this request's real data as a second self-check —
    // a thrown error here would mean the parsers and the calc function disagree on shape.
    newPublishers(firstRun, perf.map(p => ({ publisher: p.publisher, cost: p.cost, fundedDollars: p.fundedDollars })), quarter);

    // Strip `raw` before the payload leaves the server — it's the full Publisher First Run row
    // (including the sheet's verbose instructional header cell), useful for debugging the
    // parser but not meant for the client. Listed explicitly rather than destructuring `raw`
    // away, so a future field added to FirstRunRow doesn't reach the client by default.
    const firstRunForClient = firstRun.map(f => ({
      publisher: f.publisher,
      firstRunDate: f.firstRunDate,
      newFrom: f.newFrom,
      newThrough: f.newThrough,
      firstRunQuarterLabel: f.firstRunQuarterLabel,
      lateMonthActivation: f.lateMonthActivation,
      statusThisQuarter: f.statusThisQuarter,
    }));

    return NextResponse.json({
      report: Object.fromEntries(report),
      tracker,
      stageLog,
      firstRun: firstRunForClient,
      revenueMonths,
      perf,
      sponsored,
      quarter,
    });
  } catch (err) {
    console.error('[new-biz] route failed:', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Failed to load New Biz data' }, { status: 500 });
  }
}
