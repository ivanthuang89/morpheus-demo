// New Biz Command Center — typed Sheets parsers and pure calc functions.
// Source of truth: the AdNetwork New Biz Command Center port spec (Parts A/B), pasted into chat
// when this was built — not checked into the repo. Every function below is pure/unit-testable;
// the Looker/Sheets IO itself lives in lib/looker.ts (fetchNewBizPerformance,
// fetchSponsoredPerformance) and lib/sheets.ts (parseNewBizHeaderRows).

import { parseNewBizHeaderRows } from './sheets';

// ── Shared parse helpers (B2: "$1,234 and 12% text become numbers") ──────────

export function parseMoneyPercent(raw: string | undefined): number {
  if (!raw) return 0;
  const s = raw.trim();
  if (!s || s === '-' || s === '—') return 0;
  const n = parseFloat(s.replace(/[$,%]/g, ''));
  return isNaN(n) ? 0 : n;
}

// "Oct 2026" -> first of month. Returns null for anything that isn't a bare "Mon YYYY" label
// (e.g. "Not in planning", blank, or a full date) so callers can tell "not a month label" apart
// from "unparseable".
export function parseMonthLabel(raw: string | undefined): Date | null {
  const s = (raw ?? '').trim();
  if (!s) return null;
  const m = s.match(/^([A-Za-z]{3,9})\.?\s+(\d{4})$/);
  if (!m) return null;
  const monthIdx = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
    .indexOf(m[1].slice(0, 3).toLowerCase());
  if (monthIdx < 0) return null;
  return new Date(parseInt(m[2]), monthIdx, 1);
}

// Sheets values.get returns formattedValue strings, whose format depends on the source cell's
// number format — tries a plain Date parse first (covers ISO), then falls back to M/D/YYYY[
// H:MM[:SS][ AM/PM]] (covers Apps Script's default stamp format for Tracker col H / Stage Log
// col A).
export function parseSheetDateTime(raw: string | undefined): Date | null {
  const s = (raw ?? '').trim();
  if (!s) return null;
  const direct = new Date(s);
  if (!isNaN(direct.getTime())) return direct;
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?$/i);
  if (!m) return null;
  const year = m[3].length === 2 ? 2000 + parseInt(m[3]) : parseInt(m[3]);
  let hour = m[4] ? parseInt(m[4]) : 0;
  if (m[7]?.toUpperCase() === 'PM' && hour < 12) hour += 12;
  if (m[7]?.toUpperCase() === 'AM' && hour === 12) hour = 0;
  return new Date(year, parseInt(m[1]) - 1, parseInt(m[2]), hour, m[5] ? parseInt(m[5]) : 0, m[6] ? parseInt(m[6]) : 0);
}

function daysBetween(a: Date, b: Date): number {
  return Math.round((a.getTime() - b.getTime()) / 86_400_000);
}

// ── B1: fiscal quarter bounds — single config constant, derived from today ───
// Fiscal year starts April 1: Apr-Jun Q1, Jul-Sep Q2, Oct-Dec Q3, Jan-Mar Q4. FY = calendar
// year + 1 for Apr-Dec (so Oct-Dec 2026 is FY27 Q3; Jan-Mar 2027 is still FY27 Q4 — no carry
// into FY28 until next April). Entirely date-derived: FY27 Q4 on Jan 1, 2027 needs no code change.

export interface QuarterBounds {
  fy: number;             // 27 for FY27
  quarter: 1 | 2 | 3 | 4;
  label: string;          // "FY27 Q3"
  start: Date;            // inclusive, local midnight
  end: Date;              // inclusive, end of day
}

export function computeQuarterBounds(today: Date = new Date()): QuarterBounds {
  const month = today.getMonth(); // 0-11
  const year = today.getFullYear();
  let quarter: 1 | 2 | 3 | 4;
  let fyBaseYear: number; // calendar year the FY "counts from" for its Apr-Dec portion
  if (month >= 3 && month <= 5) { quarter = 1; fyBaseYear = year; }
  else if (month >= 6 && month <= 8) { quarter = 2; fyBaseYear = year; }
  else if (month >= 9 && month <= 11) { quarter = 3; fyBaseYear = year; }
  else { quarter = 4; fyBaseYear = year - 1; } // Jan-Mar is the tail of the FY that started last April

  const fy = (fyBaseYear + 1) % 100;
  const startMonth = [3, 6, 9, 0][quarter - 1];
  const startYear = quarter === 4 ? fyBaseYear + 1 : fyBaseYear;
  const start = new Date(startYear, startMonth, 1, 0, 0, 0, 0);
  const end = new Date(startYear, startMonth + 3, 0, 23, 59, 59, 999); // day 0 of the month after = last day of the quarter's 3rd month
  return { fy, quarter, label: `FY${fy} Q${quarter}`, start, end };
}

export const CURRENT_QUARTER: QuarterBounds = computeQuarterBounds();

export function isInQuarter(d: Date | null, quarter: QuarterBounds = CURRENT_QUARTER): boolean {
  if (!d) return false;
  return d >= quarter.start && d <= quarter.end;
}

// Inverse of computeQuarterBounds — reconstructs start/end from a "FY27 Q3"-style label, e.g.
// Publisher First Run's own "First-run quarter" column (see parseFirstRun) so that
// sheet-computed quarter already applies its late-month-activation carry-over exception
// instead of this file re-deriving (and potentially disagreeing with) that exception from a
// raw date. Assumes the 2000s century — safe for this app's actual data range (FY22-FY30ish).
export function quarterBoundsFromLabel(label: string): QuarterBounds | null {
  const m = label.trim().match(/^FY(\d+)\s+Q([1-4])$/i);
  if (!m) return null;
  const fy = parseInt(m[1], 10);
  const quarter = parseInt(m[2], 10) as 1 | 2 | 3 | 4;
  const fyBaseYear = 2000 + fy - 1;
  const startMonth = [3, 6, 9, 0][quarter - 1];
  const startYear = quarter === 4 ? fyBaseYear + 1 : fyBaseYear;
  const start = new Date(startYear, startMonth, 1, 0, 0, 0, 0);
  const end = new Date(startYear, startMonth + 3, 0, 23, 59, 59, 999);
  return { fy, quarter, label: `FY${fy} Q${quarter}`, start, end };
}

// B4: "Deal in this quarter: Won by Closed Won Month; other stages by Target Go-Live"
export function isDealInQuarter(row: TrackerRow, quarter: QuarterBounds = CURRENT_QUARTER): boolean {
  if (row.stage === 'Won') return isInQuarter(row.closedWonMonthDate, quarter);
  return isInQuarter(row.targetGoLiveDate, quarter);
}

// ── B2: report — label-keyed, no header row, read by label in col A never by row number ──

export type ReportData = Map<string, string[]>; // label -> [colB, colC, colD] raw strings

export function parseReport(rows: string[][]): ReportData {
  const map: ReportData = new Map();
  for (const r of rows) {
    const label = (r[0] ?? '').trim();
    if (!label) continue;
    map.set(label, [r[1] ?? '', r[2] ?? '', r[3] ?? '']);
  }
  return map;
}

export function reportNumber(report: ReportData, label: string, col: 0 | 1 | 2 = 0): number {
  const row = report.get(label);
  if (!row) { console.warn(`[newbiz] report label not found: "${label}"`); return 0; }
  return parseMoneyPercent(row[col]);
}

export function reportString(report: ReportData, label: string, col: 0 | 1 | 2 = 0): string {
  const row = report.get(label);
  if (!row) { console.warn(`[newbiz] report label not found: "${label}"`); return ''; }
  return row[col] ?? '';
}

export function reportDate(report: ReportData, label: string, col: 0 | 1 | 2 = 0): Date | null {
  return parseSheetDateTime(reportString(report, label, col));
}

// ── B2: tracker — fixed columns A-O, row 1 header (positional — Apps Script's own schema) ──

export interface TrackerRow {
  owner: string;
  publisher: string;
  channel: string;
  stage: string; // Outreach | Negotiating | Contract Review | Planning/Pitching | Won | Dead | Paused (legacy)
  estValue: number;
  targetGoLive: string;             // raw month label, e.g. "Oct 2026"
  targetGoLiveDate: Date | null;
  notes: string;
  lastUpdated: Date | null;
  updatedBy: string;
  wonFirstLiveMonth: string;        // month label, or "Not in planning"
  wonFirstMonthValue: number;
  closedWonMonth: string;           // raw month label, blank until Won
  closedWonMonthDate: Date | null;
  daysInContractReview: number | null; // null = "Not logged"
  deadReason: string;
  planningStatus: string;           // Waiting on Client | Confirmed | Not Pitched | Not in planning
}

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

export interface StageLogRow {
  date: Date | null;
  publisher: string;
  owner: string;
  from: string; // blank for new deals
  to: string;
  channel: string;
  estValue: number;
  change: string;
  details: string;
  changedBy: string;
}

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

export interface FirstRunRow {
  publisher: string;
  firstRunDate: Date | null;       // "First run" column
  newFrom: Date | null;            // "New from" column — start of the New-publisher revenue window (B4)
  newThrough: Date | null;         // "New through" column — end of that window (B4)
  firstRunQuarterLabel: string;    // "First-run quarter" column, e.g. "FY23 Q1" — sheet-computed, exception-aware
  lateMonthActivation: boolean;    // "Late-month activation" column is non-empty
  statusThisQuarter: string;       // "Status (this quarter)" column, e.g. "Active"
  raw: Record<string, string>;     // full row keyed by its actual header label, for anything not modeled above
}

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

export interface RevenueMonthRow {
  month: string;
  categories: Record<string, number>; // header label (e.g. "Net new", "Total") -> value
}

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

// ── B4 derived aggregates ──────────────────────────────────────────────────────
// "Cost to Issuer" (Booked / committed inventory / net new revenue) is read here as Tracker's
// own Est. Value column — the spec names the business concept but not which column backs it;
// this is the most literal reading and, like B9's funded-$ basis note, should be confirmed with
// whoever owns the sheet before this ships as the real number.

export function computeBookedByGroup(
  tracker: TrackerRow[],
  keyFn: (r: TrackerRow) => string,
  quarter: QuarterBounds = CURRENT_QUARTER,
): Record<string, number> {
  const result: Record<string, number> = {};
  for (const r of tracker) {
    if (r.planningStatus !== 'Confirmed' || !isDealInQuarter(r, quarter)) continue;
    const key = keyFn(r) || 'Unassigned';
    result[key] = (result[key] ?? 0) + r.estValue;
  }
  return result;
}

export function computeBooked(tracker: TrackerRow[], quarter: QuarterBounds = CURRENT_QUARTER): number {
  return Object.values(computeBookedByGroup(tracker, () => 'all', quarter)).reduce((s, v) => s + v, 0);
}

export function computeBookedByManager(tracker: TrackerRow[], quarter: QuarterBounds = CURRENT_QUARTER): Record<string, number> {
  return computeBookedByGroup(tracker, r => r.owner, quarter);
}

export function computeBookedByChannel(tracker: TrackerRow[], quarter: QuarterBounds = CURRENT_QUARTER): Record<string, number> {
  return computeBookedByGroup(tracker, r => r.channel, quarter);
}

// B4: "Affiliate pipeline = Send Category Affiliate or Affiliate checkbox" — Tracker has no
// checkbox column in the given schema, so this reads Channel === 'Affiliate' only.
export function computeAffiliatePipeline(tracker: TrackerRow[], quarter: QuarterBounds = CURRENT_QUARTER): number {
  return tracker
    .filter(r => r.channel === 'Affiliate' && r.planningStatus === 'Waiting on Client' && isDealInQuarter(r, quarter))
    .reduce((s, r) => s + r.estValue, 0);
}

const COMMITTED_INVENTORY_PUBLISHERS = new Set(['1440 Media', 'Morning Brew', 'The Flyover']);

export function computeCommittedInventory(tracker: TrackerRow[], quarter: QuarterBounds = CURRENT_QUARTER): number {
  return tracker
    .filter(r => r.planningStatus === 'Confirmed' && COMMITTED_INVENTORY_PUBLISHERS.has(r.publisher) && isDealInQuarter(r, quarter))
    .reduce((s, r) => s + r.estValue, 0);
}

// B4: "Net new revenue: Confirmed Cost to Issuer from a publisher between New from and New
// through" — reads the Publisher First Run sheet's own "New from"/"New through" columns
// directly (see parseFirstRun) rather than a fiscal-quarter window, per the literal spec text.
export function computeNetNewRevenue(tracker: TrackerRow[], firstRun: FirstRunRow[]): number {
  const windowByPublisher = new Map<string, { from: Date; through: Date }>();
  for (const f of firstRun) {
    if (f.newFrom && f.newThrough) windowByPublisher.set(f.publisher.toLowerCase(), { from: f.newFrom, through: f.newThrough });
  }
  let total = 0;
  for (const r of tracker) {
    if (r.planningStatus !== 'Confirmed') continue;
    const window = windowByPublisher.get(r.publisher.toLowerCase());
    if (!window) continue;
    const dealDate = r.stage === 'Won' ? r.closedWonMonthDate : r.targetGoLiveDate;
    if (dealDate && dealDate >= window.from && dealDate <= window.through) total += r.estValue;
  }
  return total;
}

export function computeActivePublishersScaling(booked: number, committedInventory: number, netNewRevenue: number): number {
  return booked - committedInventory - netNewRevenue;
}

// ── B5: goalGaps() ─────────────────────────────────────────────────────────────

export interface GoalGapsInput {
  goal: number;
  dealTargets: number;
  booked: number;
  affiliateBooked: number;
  affiliatePipeline: number;
  reportDate: Date;
  quarter?: QuarterBounds;
}

export interface GoalGapsResult {
  toGo: number;
  weeksLeft: number;
  perWeek: number;
  gap1Pct: number;
  gap2Booked: number;
  affiliateBooked: number;   // context only — never added into Gap 2
  affiliatePipeline: number; // context only
}

export function goalGaps(input: GoalGapsInput): GoalGapsResult {
  const { goal, dealTargets, booked, affiliateBooked, affiliatePipeline, reportDate, quarter = CURRENT_QUARTER } = input;
  const toGo = Math.max(0, goal - booked);
  const msLeft = quarter.end.getTime() - reportDate.getTime();
  const weeksLeft = Math.max(1, Math.ceil(msLeft / (7 * 86_400_000)));
  const perWeek = toGo / weeksLeft;
  const gap1Pct = dealTargets > 0 ? Math.min(1, booked / dealTargets) : 0;
  const gap2Booked = Math.max(0, booked - dealTargets);
  return { toGo, weeksLeft, perWeek, gap1Pct, gap2Booked, affiliateBooked, affiliatePipeline };
}

// ── B5: weekOverWeek() ─────────────────────────────────────────────────────────

export interface WeekWindow { start: Date; end: Date } // inclusive

function windowFor(reportDate: Date, weeksAgo: 0 | 1): WeekWindow {
  const end = new Date(reportDate);
  end.setDate(end.getDate() - weeksAgo * 7);
  end.setHours(23, 59, 59, 999);
  const start = new Date(end);
  start.setDate(start.getDate() - 6);
  start.setHours(0, 0, 0, 0);
  return { start, end };
}

export interface StageMove {
  publisher: string;
  stage: string;        // the 'To' stage
  estValue: number;      // Stage Log col G, Est. Value at the time of the move
  isNewDeal: boolean;    // blank From
  stillInStage: boolean; // tracker still shows this publisher in this stage today
}

function movesInWindow(stageLog: StageLogRow[], tracker: TrackerRow[], window: WeekWindow): StageMove[] {
  const trackerByPublisher = new Map(tracker.map(t => [t.publisher.toLowerCase(), t]));
  const seen = new Set<string>(); // unique publishers per (publisher, to-stage)
  const moves: StageMove[] = [];
  for (const row of stageLog) {
    if (!row.date || row.date < window.start || row.date > window.end) continue;
    if (!row.to) continue;
    const key = `${row.publisher.toLowerCase()}|${row.to.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const current = trackerByPublisher.get(row.publisher.toLowerCase());
    moves.push({
      publisher: row.publisher,
      stage: row.to,
      estValue: row.estValue,
      isNewDeal: !row.from,
      stillInStage: current?.stage === row.to,
    });
  }
  return moves;
}

export interface WeekOverWeekResult {
  thisWeek: WeekWindow;
  lastWeek: WeekWindow;
  movesThisWeek: StageMove[];
  movesLastWeek: StageMove[];
  newDealsThisWeek: StageMove[];
  pipelineCountNow: number;
  pipelineCount7dAgo: number;
  pipelineValueNow: number;
  pipelineValue7dAgo: number;
}

// `pipelineFilter` scopes "the pipeline" being tracked — default matches B4's Pipeline
// definition (Waiting on Client for the quarter). Callers measuring a different cut (e.g. a
// single stage) pass their own predicate.
export function weekOverWeek(
  stageLog: StageLogRow[],
  tracker: TrackerRow[],
  reportDate: Date,
  pipelineFilter: (t: TrackerRow) => boolean = t => t.planningStatus === 'Waiting on Client' && isDealInQuarter(t),
): WeekOverWeekResult {
  const thisWeek = windowFor(reportDate, 0);
  const lastWeek = windowFor(reportDate, 1);

  const allMovesThisWeek = movesInWindow(stageLog, tracker, thisWeek);
  const movesThisWeek = allMovesThisWeek.filter(m => m.stillInStage);
  const movesOutThisWeek = allMovesThisWeek.filter(m => !m.stillInStage);
  const movesLastWeek = movesInWindow(stageLog, tracker, lastWeek).filter(m => m.stillInStage);
  const newDealsThisWeek = movesThisWeek.filter(m => m.isNewDeal);

  const pipelineRows = tracker.filter(pipelineFilter);
  const pipelineCountNow = pipelineRows.length;
  const pipelineValueNow = pipelineRows.reduce((s, t) => s + t.estValue, 0);

  // "Pipeline 7 days ago = today's count or value − moves in + moves out over 7 days"
  const movesInValue = movesThisWeek.reduce((s, m) => s + m.estValue, 0);
  const movesOutValue = movesOutThisWeek.reduce((s, m) => s + m.estValue, 0);

  return {
    thisWeek,
    lastWeek,
    movesThisWeek,
    movesLastWeek,
    newDealsThisWeek,
    pipelineCountNow,
    pipelineCount7dAgo: pipelineCountNow - movesThisWeek.length + movesOutThisWeek.length,
    pipelineValueNow,
    pipelineValue7dAgo: pipelineValueNow - movesInValue + movesOutValue,
  };
}

// ── B5: pipelineByManager() / pipelineByChannel() ──────────────────────────────

export const LATE_STAGES = ['Negotiating', 'Contract Review', 'Planning/Pitching'];
export const OPEN_STAGES = ['Outreach', 'Negotiating', 'Contract Review', 'Planning/Pitching'];

export interface PipelineGroup {
  key: string; // manager or channel name
  countsByStage: Record<string, number>;
  estValueSum: number;     // Est. Value summed for Negotiating/Contract Review/Planning-Pitching
  wonValue: number;        // Won: First Month $ summed for Won rows
  noEstimateCount: number; // late-stage rows with no Est. Value
  stuckCount: number;      // Days in Contract Review >= 14
}

function groupPipeline(rows: TrackerRow[], keyFn: (r: TrackerRow) => string, quarter: QuarterBounds): PipelineGroup[] {
  const inQuarter = rows.filter(r => isDealInQuarter(r, quarter));
  const byKey = new Map<string, TrackerRow[]>();
  for (const r of inQuarter) {
    const k = keyFn(r) || 'Unassigned';
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k)!.push(r);
  }
  const result: PipelineGroup[] = [];
  for (const [key, group] of byKey) {
    const countsByStage: Record<string, number> = {};
    for (const r of group) countsByStage[r.stage] = (countsByStage[r.stage] ?? 0) + 1;
    const estValueSum = group.filter(r => LATE_STAGES.includes(r.stage)).reduce((s, r) => s + r.estValue, 0);
    const wonValue = group.filter(r => r.stage === 'Won').reduce((s, r) => s + r.wonFirstMonthValue, 0);
    const noEstimateCount = group.filter(r => LATE_STAGES.includes(r.stage) && r.estValue === 0).length;
    const stuckCount = group.filter(r => r.daysInContractReview !== null && r.daysInContractReview >= 14).length;
    result.push({ key, countsByStage, estValueSum, wonValue, noEstimateCount, stuckCount });
  }
  return result.sort((a, b) => b.estValueSum - a.estValueSum);
}

export function pipelineByManager(rows: TrackerRow[], quarter: QuarterBounds = CURRENT_QUARTER): PipelineGroup[] {
  return groupPipeline(rows, r => r.owner, quarter);
}

export function pipelineByChannel(rows: TrackerRow[], quarter: QuarterBounds = CURRENT_QUARTER): PipelineGroup[] {
  return groupPipeline(rows, r => r.channel, quarter);
}

// ── B5: dealsList() ─────────────────────────────────────────────────────────────

export type DealBucket = 'Open' | 'Won' | 'Dead';

export interface DealListItem {
  row: TrackerRow;
  bucket: DealBucket;
  daysSince: number | null;
  flags: string[]; // "to update" reasons; empty = no flags
}

const STAGE_SORT_ORDER = ['Won', 'Planning/Pitching', 'Contract Review', 'Negotiating', 'Outreach', 'Dead'];

function lastStageLogDate(publisher: string, stageLog: StageLogRow[]): Date | null {
  const matches = stageLog.filter(s => s.date && s.publisher.toLowerCase() === publisher.toLowerCase());
  if (matches.length === 0) return null;
  return matches.reduce((latest, s) => (s.date! > latest ? s.date! : latest), matches[0].date!);
}

function daysSinceLastTouch(row: TrackerRow, stageLog: StageLogRow[], today: Date): number | null {
  const last = lastStageLogDate(row.publisher, stageLog);
  const candidates = [row.lastUpdated, last].filter((d): d is Date => d !== null);
  if (candidates.length === 0) return null;
  const latest = candidates.reduce((a, b) => (a > b ? a : b));
  return daysBetween(today, latest);
}

function bucketFor(row: TrackerRow, newPublisherNames: Set<string>, quarter: QuarterBounds): DealBucket | null {
  if (row.stage === 'Dead') {
    // Tracker has no dedicated "Dead date" column — "moved to Dead this quarter" is
    // approximated via Last Updated falling in-quarter.
    if (isInQuarter(row.lastUpdated, quarter) || isInQuarter(row.targetGoLiveDate, quarter)) return 'Dead';
    return null;
  }
  if (row.stage === 'Won') {
    // "Won: publishers new this quarter" — new-ness is a first_run concept, resolved by the
    // caller via newPublishers() and passed in as newPublisherNames.
    return newPublisherNames.has(row.publisher.toLowerCase()) ? 'Won' : null;
  }
  if (OPEN_STAGES.includes(row.stage)) {
    if (isInQuarter(row.targetGoLiveDate, quarter)) return 'Open';
    if (LATE_STAGES.includes(row.stage) && !row.targetGoLiveDate) return 'Open'; // late stage, no go-live
    return null;
  }
  return null; // legacy "Paused" (InMarket) excluded from counts — known gap, B9
}

function openFlags(row: TrackerRow, daysSince: number | null, today: Date): string[] {
  const flags: string[] = [];
  if (daysSince !== null && daysSince >= 7) flags.push('No update in 7+ days');
  if (row.targetGoLiveDate && row.targetGoLiveDate < today) flags.push('Go-live month passed');
  if (LATE_STAGES.includes(row.stage) && (row.estValue === 0 || !row.targetGoLiveDate)) {
    flags.push('Missing Est. Value or go-live');
  }
  if (row.stage === 'Contract Review' && row.daysInContractReview !== null && row.daysInContractReview >= 14) {
    flags.push('14+ days in Contract Review');
  }
  if (row.planningStatus === 'Waiting on Client' && row.stage !== 'Planning/Pitching') {
    flags.push('Waiting on Client in planning but not Planning/Pitching');
  }
  if (row.stage === 'Planning/Pitching' && row.planningStatus !== 'Waiting on Client') {
    flags.push('Planning/Pitching with no Waiting on Client row');
  }
  if (row.planningStatus === 'Not in planning') flags.push('Name not in planning');
  return flags;
}

function wonFlags(row: TrackerRow): string[] {
  const flags: string[] = [];
  if (row.wonFirstLiveMonth && row.targetGoLive && row.wonFirstLiveMonth !== row.targetGoLive) {
    flags.push('Go-live differs from planning');
  }
  if (row.planningStatus === 'Not in planning') flags.push('Not in planning');
  return flags;
}

function deadFlags(row: TrackerRow): string[] {
  return row.deadReason ? [] : ['No Dead Reason'];
}

export function dealsList(
  tracker: TrackerRow[],
  stageLog: StageLogRow[],
  newPublisherNames: Set<string>, // lowercased publisher names — from newPublishers() below
  today: Date = new Date(),
  quarter: QuarterBounds = CURRENT_QUARTER,
): DealListItem[] {
  const items: DealListItem[] = [];
  for (const row of tracker) {
    const bucket = bucketFor(row, newPublisherNames, quarter);
    if (!bucket) continue;
    const daysSince = daysSinceLastTouch(row, stageLog, today);
    const flags = bucket === 'Open' ? openFlags(row, daysSince, today)
      : bucket === 'Won' ? wonFlags(row)
      : deadFlags(row);
    items.push({ row, bucket, daysSince, flags });
  }
  return items.sort((a, b) => {
    const rankOf = (item: DealListItem) => {
      const idx = STAGE_SORT_ORDER.indexOf(item.bucket === 'Dead' ? 'Dead' : item.row.stage);
      return idx < 0 ? STAGE_SORT_ORDER.length : idx;
    };
    const rankDiff = rankOf(a) - rankOf(b);
    return rankDiff !== 0 ? rankDiff : b.row.estValue - a.row.estValue;
  });
}

// ── A4 / B5: ROAS scale tier (text pill — roasColor stays for plain ROAS coloring) ────

export type ScaleTier = 'Scale now' | 'Scale' | 'Hold' | 'Fix or cut' | 'Too early';

export function scaleDecision(roasPct: number, spend: number): ScaleTier {
  if (spend < 5000) return 'Too early';
  if (roasPct >= 300) return 'Scale now';
  if (roasPct >= 200) return 'Scale';
  if (roasPct >= 150) return 'Hold';
  return 'Fix or cut';
}

// ── B5: newPublishers() ─────────────────────────────────────────────────────────

export interface NewPublisherPerformance {
  publisher: string;
  firstRunDate: Date | null;
  lateMonthActivation: boolean; // first run on/after the 15th, in the quarter's last calendar month
  spend: number;
  fundedDollars: number;
  roasPct: number;   // fundedDollars / spend * 100 — recomputed from summed raws (aggregation law), never summed from per-row ROAS
  tier: ScaleTier;
}

export function newPublishers(
  firstRun: FirstRunRow[],
  performanceRows: { publisher: string; cost: number; fundedDollars: number }[],
  quarter: QuarterBounds = CURRENT_QUARTER,
): NewPublisherPerformance[] {
  // "New only in the fiscal quarter of first run" (B4) — matched against the sheet's own
  // "First-run quarter" label rather than re-deriving a quarter from firstRunDate, so the
  // sheet's late-month-activation carry-over exception (see parseFirstRun) is respected
  // instead of silently overridden.
  const newOnes = firstRun.filter(f => f.firstRunQuarterLabel === quarter.label);

  const byPublisher = new Map<string, { spend: number; fundedDollars: number }>();
  for (const r of performanceRows) {
    const key = r.publisher.toLowerCase();
    const cur = byPublisher.get(key) ?? { spend: 0, fundedDollars: 0 };
    cur.spend += r.cost;
    cur.fundedDollars += r.fundedDollars;
    byPublisher.set(key, cur);
  }

  return newOnes.map((f): NewPublisherPerformance => {
    const perf = byPublisher.get(f.publisher.toLowerCase()) ?? { spend: 0, fundedDollars: 0 };
    const roasPct = perf.spend > 0 ? (perf.fundedDollars / perf.spend) * 100 : 0;
    return {
      publisher: f.publisher,
      firstRunDate: f.firstRunDate,
      lateMonthActivation: f.lateMonthActivation,
      spend: perf.spend,
      fundedDollars: perf.fundedDollars,
      roasPct,
      tier: scaleDecision(roasPct, perf.spend),
    };
  });
}

// ── B5: cohorts() ────────────────────────────────────────────────────────────────

export interface Cohort {
  quarterLabel: string; // fiscal quarter of first run, e.g. "FY27 Q2"
  publishers: string[];
  lifetimeSpend: number;
  lifetimeFundedDollars: number;
  launchQuarterSpend: number;
  launchQuarterFundedDollars: number;
  showLaunchSubtotal: boolean;         // lifetime spend >= 10% above launch spend
  dominantPublisherNote: string | null; // "Excluding X: $.../Yx, led by X"
}

export function cohorts(
  firstRun: FirstRunRow[],
  lifetimePerformanceRows: { publisher: string; isoDate: string; cost: number; fundedDollars: number }[],
  maxCohorts = 8,
): Cohort[] {
  const byQuarterLabel = new Map<string, FirstRunRow[]>();
  for (const f of firstRun) {
    if (!f.firstRunQuarterLabel) continue;
    if (!byQuarterLabel.has(f.firstRunQuarterLabel)) byQuarterLabel.set(f.firstRunQuarterLabel, []);
    byQuarterLabel.get(f.firstRunQuarterLabel)!.push(f);
  }

  const perfByPublisher = new Map<string, { isoDate: string; cost: number; fundedDollars: number }[]>();
  for (const r of lifetimePerformanceRows) {
    const key = r.publisher.toLowerCase();
    if (!perfByPublisher.has(key)) perfByPublisher.set(key, []);
    perfByPublisher.get(key)!.push(r);
  }

  const startByLabel = new Map<string, Date>();
  const cohortList: Cohort[] = [];

  for (const [label, members] of byQuarterLabel) {
    const labelBounds = quarterBoundsFromLabel(label);
    if (labelBounds) startByLabel.set(label, labelBounds.start);

    let lifetimeSpend = 0, lifetimeFundedDollars = 0, launchQuarterSpend = 0, launchQuarterFundedDollars = 0;
    const spendByPublisher = new Map<string, number>();
    const fundedByPublisher = new Map<string, number>();

    for (const m of members) {
      const rows = perfByPublisher.get(m.publisher.toLowerCase()) ?? [];
      // "Launch" window — the publisher's own New from/New through (B4) when the sheet has
      // them, else the cohort's fiscal quarter as a fallback.
      const launchStart = m.newFrom ?? labelBounds?.start ?? null;
      const launchEnd = m.newThrough ?? labelBounds?.end ?? null;
      let pubSpend = 0, pubFunded = 0, pubLaunchSpend = 0, pubLaunchFunded = 0;
      for (const row of rows) {
        pubSpend += row.cost;
        pubFunded += row.fundedDollars;
        if (launchStart && launchEnd) {
          const d = new Date(row.isoDate);
          if (d >= launchStart && d <= launchEnd) {
            pubLaunchSpend += row.cost;
            pubLaunchFunded += row.fundedDollars;
          }
        }
      }
      lifetimeSpend += pubSpend;
      lifetimeFundedDollars += pubFunded;
      launchQuarterSpend += pubLaunchSpend;
      launchQuarterFundedDollars += pubLaunchFunded;
      spendByPublisher.set(m.publisher, pubSpend);
      fundedByPublisher.set(m.publisher, pubFunded);
    }

    const showLaunchSubtotal = launchQuarterSpend > 0 && lifetimeSpend >= launchQuarterSpend * 1.1;

    let dominantPublisherNote: string | null = null;
    if (lifetimeSpend > 0) {
      for (const [pub, spend] of spendByPublisher) {
        const funded = fundedByPublisher.get(pub) ?? 0;
        const roas = spend > 0 ? funded / spend : 0;
        const share = spend / lifetimeSpend;
        if (share >= 0.4 && roas < 0.2) {
          const exSpend = lifetimeSpend - spend;
          const exFunded = lifetimeFundedDollars - funded;
          const exRoas = exSpend > 0 ? exFunded / exSpend : 0;
          dominantPublisherNote = `Excluding ${pub}: $${Math.round(exSpend).toLocaleString('en-US')} / ${exRoas.toFixed(1)}x, led by ${pub}`;
          break;
        }
      }
    }

    cohortList.push({
      quarterLabel: label,
      publishers: members.map(m => m.publisher),
      lifetimeSpend,
      lifetimeFundedDollars,
      launchQuarterSpend,
      launchQuarterFundedDollars,
      showLaunchSubtotal,
      dominantPublisherNote,
    });
  }

  cohortList.sort((a, b) => (startByLabel.get(b.quarterLabel)?.getTime() ?? 0) - (startByLabel.get(a.quarterLabel)?.getTime() ?? 0));
  return cohortList.slice(0, maxCohorts);
}

// ── Self-checks (Phase 1 item 5) — console.warn only, never throws ───────────────

export function assertSumsMatch(label: string, total: number, parts: number[], tolerance = 0.5): void {
  const sum = parts.reduce((a, b) => a + b, 0);
  if (Math.abs(sum - total) > tolerance) {
    console.warn(`[newbiz] self-check failed: ${label} — parts sum to ${sum}, expected ${total}`);
  }
}
