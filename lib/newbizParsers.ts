// New Biz Command Center — the Sheets-dependent parsers (Tracker, Stage Log, Publisher First
// Run, 2026 MoM Revenue). Split out from lib/newbiz.ts because these import
// parseNewBizHeaderRows from lib/sheets.ts, which imports the (Node-only) `googleapis` package
// — pulling that into a client bundle would be a real problem, not just dead weight, since
// googleapis isn't browser-safe. lib/newbiz.ts's types and pure calc functions (goalGaps,
// weekOverWeek, pipelineByManager, dealsList, newPublishers, cohorts, ...) have no such
// dependency and are safe to import from a 'use client' component (see components/NewBizTab.tsx);
// this file is server-only (imported by app/api/new-biz/route.ts) and must stay that way —
// don't import it from client code.

import { parseNewBizHeaderRows } from './sheets';
import { parseMoneyPercent, parseMonthLabel, parseSheetDateTime } from './newbiz';
import type { TrackerRow, StageLogRow, FirstRunRow, RevenueMonthRow } from './newbiz';

// ── B2: tracker — fixed columns A-O, row 1 header (positional — Apps Script's own schema) ──

export function parseTracker(rawRows: string[][]): TrackerRow[] {
  const { rows } = parseNewBizHeaderRows(rawRows, 0);
  return rows
    .map((r): TrackerRow => {
      const daysRaw = (r[12] ?? '').trim();
      return {
        owner: (r[0] ?? '').trim(),
        publisher: (r[1] ?? '').trim(),
        channel: (r[2] ?? '').trim(),
        stage: (r[3] ?? '').trim(),
        estValue: parseMoneyPercent(r[4]),
        targetGoLive: (r[5] ?? '').trim(),
        targetGoLiveDate: parseMonthLabel(r[5]),
        notes: (r[6] ?? '').trim(),
        lastUpdated: parseSheetDateTime(r[7]),
        updatedBy: (r[8] ?? '').trim(),
        wonFirstLiveMonth: (r[9] ?? '').trim(),
        wonFirstMonthValue: parseMoneyPercent(r[10]),
        closedWonMonth: (r[11] ?? '').trim(),
        closedWonMonthDate: parseMonthLabel(r[11]),
        daysInContractReview: /^\d+$/.test(daysRaw) ? parseInt(daysRaw, 10) : null,
        deadReason: (r[13] ?? '').trim(),
        planningStatus: (r[14] ?? '').trim(),
      };
    })
    .filter(r => r.publisher);
}

// ── B2: stage log — fixed columns A-J, row 1 header ───────────────────────────

export function parseStageLog(rawRows: string[][]): StageLogRow[] {
  const { rows } = parseNewBizHeaderRows(rawRows, 0);
  return rows
    .map((r): StageLogRow => ({
      date: parseSheetDateTime(r[0]),
      publisher: (r[1] ?? '').trim(),
      owner: (r[2] ?? '').trim(),
      from: (r[3] ?? '').trim(),
      to: (r[4] ?? '').trim(),
      channel: (r[5] ?? '').trim(),
      estValue: parseMoneyPercent(r[6]),
      change: (r[7] ?? '').trim(),
      details: (r[8] ?? '').trim(),
      changedBy: (r[9] ?? '').trim(),
    }))
    .filter(r => r.publisher);
}

// ── B2: first run — column layout not spelled out in the spec (unlike tracker/stage log), so
// this reads by EXACT header-label match (case-insensitive) rather than a hardcoded position or
// a substring/regex match — the sheet carries a long instructional cell in one header slot
// ("How this works: first run = earliest paid run in Looker or first Confirmed booking...")
// that itself contains words like "looker" and "confirm", so a substring match resolves to that
// prose column instead of the real data columns it's describing. Exact match sidesteps that.
// The sheet already computes "First-run quarter" itself — including the late-month-activation
// carry-over exception spelled out in that same instructional cell — so this reads that label
// directly rather than re-deriving a quarter from the raw date (which would not know about the
// exception and could disagree with the sheet). Warns (never throws) when an expected column
// can't be found, so a header rename surfaces as a visible log line, not a silently empty field.

function findHeaderIndexExact(headers: string[], label: string): number {
  const needle = label.trim().toLowerCase();
  return headers.findIndex(h => h.trim().toLowerCase() === needle);
}

export function parseFirstRun(rawRows: string[][]): FirstRunRow[] {
  const { headers, rows } = parseNewBizHeaderRows(rawRows, 0);
  if (headers.length === 0) {
    console.warn('[newbiz] parseFirstRun: no header row found');
    return [];
  }

  const pubIdx = findHeaderIndexExact(headers, 'Publisher');
  const firstRunIdx = findHeaderIndexExact(headers, 'First run');
  const newFromIdx = findHeaderIndexExact(headers, 'New from');
  const newThroughIdx = findHeaderIndexExact(headers, 'New through');
  const quarterLabelIdx = findHeaderIndexExact(headers, 'First-run quarter');
  const lateMonthIdx = findHeaderIndexExact(headers, 'Late-month activation');
  const statusIdx = findHeaderIndexExact(headers, 'Status (this quarter)');
  if (pubIdx < 0) console.warn('[newbiz] parseFirstRun: no "Publisher" column found in headers', headers);
  if (firstRunIdx < 0) console.warn('[newbiz] parseFirstRun: no "First run" column found in headers', headers);
  if (quarterLabelIdx < 0) console.warn('[newbiz] parseFirstRun: no "First-run quarter" column found in headers', headers);

  return rows
    .map((r): FirstRunRow => {
      const raw: Record<string, string> = {};
      headers.forEach((h, i) => { if (h) raw[h] = (r[i] ?? '').trim(); });

      return {
        publisher: pubIdx >= 0 ? (r[pubIdx] ?? '').trim() : '',
        firstRunDate: firstRunIdx >= 0 ? parseSheetDateTime(r[firstRunIdx]) : null,
        newFrom: newFromIdx >= 0 ? parseSheetDateTime(r[newFromIdx]) : null,
        newThrough: newThroughIdx >= 0 ? parseSheetDateTime(r[newThroughIdx]) : null,
        firstRunQuarterLabel: quarterLabelIdx >= 0 ? (r[quarterLabelIdx] ?? '').trim() : '',
        lateMonthActivation: lateMonthIdx >= 0 ? !!(r[lateMonthIdx] ?? '').trim() : false,
        statusThisQuarter: statusIdx >= 0 ? (r[statusIdx] ?? '').trim() : '',
        raw,
      };
    })
    .filter(r => r.publisher);
}

// ── B2: revenue months — '2026 MoM Revenue'!A4:M16, row 4 (first fetched row) is header:
// col A = month name, cols B-M = one revenue category per column (Committed, Remnant NL,
// Affiliate, Ongoing, Sponsored/Article, OLV/CTV, "New Biz (new pubs)", Other, Total, Net
// Revenue, Total MoM %, Net new) — rows are months, not publishers. "Net new" is this sheet's
// own column for the Executive lens's "Net new revenue by month" chart (B7 #5). ──

export function parseRevenueMonths(rawRows: string[][]): RevenueMonthRow[] {
  const { headers, rows } = parseNewBizHeaderRows(rawRows, 0);
  if (headers.length === 0) {
    console.warn('[newbiz] parseRevenueMonths: no header row found');
    return [];
  }
  const categoryHeaders = headers.slice(1);
  return rows
    .map((r): RevenueMonthRow => {
      const month = (r[0] ?? '').trim();
      const categories: Record<string, number> = {};
      categoryHeaders.forEach((h, i) => { if (h) categories[h] = parseMoneyPercent(r[i + 1]); });
      return { month, categories };
    })
    .filter(r => r.month);
}
