import { NextResponse } from 'next/server';
import { google } from 'googleapis';
import { getDisAuth } from '@/lib/dis';
import { fetchNewsletterData, fetchNewsletterVariantData, type LookerVariantRow } from '@/lib/looker';
import { isDemoMode } from '@/lib/demo';
import { DEMO_CONTENT_ANALYSIS_ROWS } from '@/lib/demoData';

export const runtime = 'nodejs';

// 10-minute in-memory cache
let cache: { rows: ContentAnalysisRow[]; ts: number } | null = null;
const CACHE_TTL = 10 * 60 * 1000;

export interface ContentAnalysisRow {
  date: string;
  publisher: string;
  issuer: string;
  placement: string;
  roas: number;
  roasConfirmed: boolean; // true when ROAS was matched from Looker (even if 0%)
  converted: string;
  angle: string;
  proofPoints: string;
  ctaFraming: string;
  tone: string;
  pdfUrl: string;
  placementText: string;
  headline: string; // col M — real verbatim headline; empty for rows written before this field existed
  // Looker int_partnership_metrics.send_category (Committed | Sponsored Content | Ongoing |
  // Remnant | ... | '' for uncategorized) — a placement-level dimension, so it's identical
  // across every variant of a split test. Sourced from whichever Looker match (variant-level
  // or placement-level) resolved below; empty when nothing matched.
  sendCategory: string;
  // Split-test (A/B) metadata — derived from the same variant-grain Looker data already
  // fetched for ROAS matching below, no extra query. isSplit is true whenever this card's
  // placement has >1 distinct variant_record_id in Looker, even if this specific row's
  // headline didn't confidently resolve to one of them. variantLabel is only set when it did.
  isSplit: boolean;
  variantLabel: string;
  // True count of distinct variant_record_ids Looker has for this placement/date/publisher —
  // NOT the number of sheet rows we managed to capture creative for. A placement can be a
  // real 2-variant split test where only one side's PDF ever got analyzed; this lets the UI
  // say "1 of 2 variants captured" instead of silently rendering it as a plain non-split card.
  // 0 when there's no Looker variant match at all (same population as isSplit).
  variantCount: number;
  // Grouping identity for split sends — shared by every variant of the same underlying
  // Looker placement (date + publisher + Looker's placement name), so the UI can cluster
  // them even though the sheet's own `placement` text differs per variant (e.g. "Daily
  // Brew Primary - Half Send A" vs "- Half Send B"). Empty when isSplit is false.
  groupKey: string;
  groupPlacement: string; // Looker's canonical placement name, for the group header
  // Stat-rail metrics — populated from whichever Looker match set roas/roasConfirmed
  // above (variant-level when confident, else the placement-level fallback), so they're
  // exactly as trustworthy as roasConfirmed says. 0 when unmatched, same convention as
  // roas itself — there is no separate "confirmed" flag for these specifically.
  spend: number;
  fundedDollars: number;
  tofuDollars: number;
  funded: number; // count of funded investors
}

// Strips the parts of an issuer/portal name that vary between the content sheet and
// Looker for the SAME real issuer, so the substring match below can compare their common
// core name instead of failing on a suffix mismatch — e.g. the sheet's "United States
// Tungsten Corp" vs Looker's "United States Tungsten - Reg CF", or "Automated Retail
// Technologies (ART)" vs "Automated Retail Technologies - Reg CF". Verified against every
// live issuer/portal name in this dataset: zero matches lost, 7 gained (confirmed no
// false-positive collisions within a date+publisher window, which is already narrowed
// before this runs).
function normalizeIssuerName(raw: string): string {
  let s = (raw ?? '').toLowerCase().trim();
  // Trailing parenthetical — "(ART)", "(Round 2)", etc.
  s = s.replace(/\s*\([^)]*\)\s*$/, '');
  // Trailing offering-type suffix — "- Reg CF", "Reg A+ Offering", "REG CF (Round 2)"
  // (parenthetical already stripped above may reveal another one after this removes a
  // trailing year), optional trailing 4-digit year.
  s = s.replace(/[\s,\-–—]*reg\.?\s*[a-z0-9+]*\s*(offering)?\s*(\d{4})?\s*$/i, '');
  s = s.replace(/\s*\([^)]*\)\s*$/, '');
  // Trailing corporate suffix — "Corp", "Inc", "LLC", "Ltd", "Co"/"Company"
  s = s.replace(/[\s,\-–—]*\b(corp(oration)?|inc\.?|llc|ltd|co(mpany)?)\.?\s*$/i, '');
  s = s.replace(/[\s,\-–—]+$/, '').replace(/\s+/g, ' ').trim();
  return s;
}

function issuerNamesMatch(a: string, b: string): boolean {
  const na = normalizeIssuerName(a);
  const nb = normalizeIssuerName(b);
  if (!na || !nb) return false;
  return na.includes(nb) || nb.includes(na);
}

// Word-overlap similarity for matching a Content Analysis headline (col M) to a Looker
// variant's headline. Not an exact match: the same variant's headline is sometimes
// re-punctuated/lightly re-copyedited between the two sources (e.g. "cashes it in" vs
// "cashes it in."), so exact string equality misses real matches. Two genuinely
// different variants' headlines (different angle entirely) score near zero, so a
// mid-to-high threshold cleanly separates "same variant" from "different variant."
function normalizeHeadline(s: string): string[] {
  return (s ?? '')
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function headlineSimilarity(a: string, b: string): number {
  const wordsA = normalizeHeadline(a);
  const wordsB = normalizeHeadline(b);
  if (wordsA.length < 3 || wordsB.length < 3) return 0; // too short to compare reliably
  const setA = new Set(wordsA);
  const setB = new Set(wordsB);
  let intersection = 0;
  for (const w of setA) if (setB.has(w)) intersection++;
  const union = setA.size + setB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

const VARIANT_MATCH_THRESHOLD = 0.5;
const VARIANT_MATCH_MARGIN = 0.2; // top candidate must clear the runner-up by this much

// Picks the single Looker variant a Content Analysis row's headline belongs to, among
// variant rows already narrowed to the same date/publisher/issuer. Returns null (falls
// back to placement-level match) when there's no headline to compare, no candidate
// clears the similarity threshold, or two candidates are too close to call — ambiguous
// is exactly the case that must NOT guess, per the "don't show a wrong per-variant
// number" requirement.
// `claimed` excludes variant_record_ids already awarded to an earlier sheet row in this
// same pass. Needed because the Content Analysis sheet sometimes has the same headline
// copy-pasted across two sibling variant rows (a data-entry issue, not something this
// function can correct) — without this, both rows would confidently "match" the same
// single real Looker variant and display identical (and for one of them, wrong) ROAS.
// The first row in sheet order claims it; the second gets no confident match and falls
// back to the placement-level ROAS rather than showing a duplicated, unearned number.
function matchVariant(rowHeadline: string, candidates: LookerVariantRow[], claimed: Set<string>): LookerVariantRow | null {
  const available = candidates.filter(v => !claimed.has(v.variantRecordId));
  if (!rowHeadline.trim() || available.length === 0) return null;
  const scored = available
    .map(v => ({ v, score: headlineSimilarity(rowHeadline, v.headline) }))
    .sort((a, b) => b.score - a.score);
  const top = scored[0];
  if (!top || top.score < VARIANT_MATCH_THRESHOLD) return null;
  const second = scored[1];
  if (second && top.score - second.score < VARIANT_MATCH_MARGIN) return null; // ambiguous
  return top.v;
}

// Shared fetch path: sheet read + Looker ROAS cross-ref + 10-min cache.
// Used by this route's GET handler AND by /api/content-review-doc — keep this
// the single source of content-analysis data so both surfaces stay in sync.
export async function getContentAnalysisRows(): Promise<ContentAnalysisRow[]> {
  const sheetId = process.env.CONTENT_ANALYSIS_SHEET_ID;
  if (!sheetId) {
    console.warn('[content-analysis] CONTENT_ANALYSIS_SHEET_ID not set — returning empty');
    return [];
  }

  if (cache && Date.now() - cache.ts < CACHE_TTL) {
    return cache.rows;
  }

  let data: ContentAnalysisRow[] = [];
  try {
    const auth = getDisAuth(['https://www.googleapis.com/auth/spreadsheets.readonly']);
    const sheets = google.sheets({ version: 'v4', auth });
    const res = await sheets.spreadsheets.values.get({
      spreadsheetId: sheetId,
      range: 'Content Analysis!A:M',
    });

    const rows = (res.data.values ?? []).slice(1);
    const SKIP = new Set(['unavailable', 'analysis_failed', '']);
    data = rows
      .filter(r => {
        const angle = r[6]?.toString().trim() ?? '';
        const pdfUrl = r[10]?.toString().trim() ?? '';
        return !SKIP.has(angle) && pdfUrl;
      })
      .map(r => ({
        date: r[0]?.toString().trim() ?? '',
        publisher: r[1]?.toString().trim() ?? '',
        issuer: r[2]?.toString().trim() ?? '',
        placement: r[3]?.toString().trim() ?? '',
        roas: parseFloat(r[4]?.toString() ?? '0') || 0,
        converted: r[5]?.toString().trim() ?? '',
        angle: r[6]?.toString().trim() ?? '',
        proofPoints: r[7]?.toString().trim() ?? '',
        ctaFraming: r[8]?.toString().trim() ?? '',
        tone: r[9]?.toString().trim() ?? '',
        roasConfirmed: false,
        pdfUrl: r[10]?.toString().trim() ?? '',
        placementText: r[11]?.toString().trim() ?? '',
        headline: r[12]?.toString().trim() ?? '',
        sendCategory: '',
        isSplit: false,
        variantLabel: '',
        variantCount: 0,
        groupKey: '',
        groupPlacement: '',
        spend: 0,
        fundedDollars: 0,
        tofuDollars: 0,
        funded: 0,
      }));
  } catch (sheetsError) {
    console.error('[content-analysis] sheets fetch error:', sheetsError);
    return [];
  }

  // Cross-reference ROAS with Looker partnership_metrics
  try {
    const lookerRows = await fetchNewsletterData();

    // Build a lookup keyed by isoDate+publisher (lowercased) for fast access
    const byDatePub = new Map<string, typeof lookerRows>();
    for (const lr of lookerRows) {
      const key = `${lr.isoDate}|${lr.publisher.toLowerCase()}`;
      if (!byDatePub.has(key)) byDatePub.set(key, []);
      byDatePub.get(key)!.push(lr);
    }

    // Variant-grain lookup for split (A/B) sends — same key shape as byDatePub above so
    // both use the identical ±1-day date-tolerance search. Fetched separately: if this
    // fails or returns nothing, every row simply falls through to the placement-level
    // match below exactly as before this field existed.
    let variantByDatePub = new Map<string, LookerVariantRow[]>();
    try {
      const variantRows = await fetchNewsletterVariantData();
      for (const vr of variantRows) {
        const key = `${vr.isoDate}|${vr.publisher.toLowerCase()}`;
        if (!variantByDatePub.has(key)) variantByDatePub.set(key, []);
        variantByDatePub.get(key)!.push(vr);
      }
    } catch (variantErr) {
      console.warn('[content-analysis] variant ROAS cross-ref skipped (Looker error):', variantErr);
      variantByDatePub = new Map();
    }

    const parseSheetDate = (s: string): Date | null => {
      if (!s) return null;
      // ISO: YYYY-MM-DD
      if (/^\d{4}-\d{2}-\d{2}/.test(s)) return new Date(s.slice(0, 10));
      // M/D/YYYY or M/D/YY
      const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
      if (m) {
        const yr = m[3].length === 2 ? 2000 + parseInt(m[3]) : parseInt(m[3]);
        return new Date(yr, parseInt(m[1]) - 1, parseInt(m[2]));
      }
      const d = new Date(s);
      return isNaN(d.getTime()) ? null : d;
    };

    const toIso = (d: Date) => d.toISOString().slice(0, 10);

    let matched = 0;
    let variantMatched = 0;
    // Global across the whole pass (not per date/publisher window) — Looker's
    // variant_record_id values are unique identifiers, so once a row claims one,
    // no other row anywhere should be allowed to claim it too.
    const claimedVariantIds = new Set<string>();
    for (const row of data) {
      const sheetDate = parseSheetDate(row.date);
      if (!sheetDate) continue;
      const pubLower = row.publisher.toLowerCase();

      // Try exact date, then ±1 day — gathers BOTH placement-level and variant-level
      // candidates in the same pass so a variant match and its placement-level fallback
      // use the identical date window.
      let best: typeof lookerRows[0] | null = null;
      let variantCandidates: LookerVariantRow[] = [];
      for (let delta = 0; delta <= 1 && !best; delta++) {
        for (const sign of [0, 1, -1]) {
          if (delta === 0 && sign !== 0) continue;
          const d = new Date(sheetDate);
          d.setDate(d.getDate() + sign * delta);
          const isoKey = toIso(d);
          const candidates = byDatePub.get(`${isoKey}|${pubLower}`) ?? [];
          best = candidates.find(lr => issuerNamesMatch(row.issuer, lr.client)) ?? null;

          const vCandidates = variantByDatePub.get(`${isoKey}|${pubLower}`) ?? [];
          variantCandidates = vCandidates.filter(v => issuerNamesMatch(row.issuer, v.client));
          if (best) break;
        }
      }

      // Disambiguate by placement when the same publisher ran MULTIPLE different split
      // placements for this issuer on the same day (e.g. Morning Signal running both
      // "Daily Brew Primary" and "Daily Brew Secondary 2" splits on 8/22) — without this,
      // variantCandidates mixes both placements' variants together (the lookup key above
      // is date+publisher only, no placement), and two unrelated sheet rows can resolve
      // to the same Looker variant record. Narrow to candidates whose Looker placement
      // name is a substring of this row's own sheet placement text; only apply the
      // narrowing when it actually yields a match, so rows where the sheet's placement
      // text doesn't share a prefix with Looker's naming keep today's broader behavior.
      const placementLower = row.placement.toLowerCase();
      const placementScoped = variantCandidates.filter(v => placementLower.includes(v.placement.toLowerCase()));
      if (placementScoped.length > 0) variantCandidates = placementScoped;

      // Split-test flag — true whenever this placement has more than one distinct
      // variant in Looker, independent of whether THIS row's headline confidently
      // resolved to one of them. Reuses variantCandidates already gathered above —
      // no extra Looker query.
      const distinctVariantIds = new Set(variantCandidates.map(v => v.variantRecordId));
      row.isSplit = distinctVariantIds.size > 1;
      row.variantCount = distinctVariantIds.size;

      // Grouping key — built from the candidate's own Looker isoDate/placement (not the
      // sheet's row.date/row.placement, which can differ slightly per variant — e.g. a
      // ±1 day sheet/Looker date mismatch, or "- Half Send A" vs "- Half Send B" suffixes
      // in the sheet's placement text) so every variant of the same send lands on the
      // exact same key even when their own recorded fields diverge cosmetically.
      if (row.isSplit) {
        const anchor = variantCandidates[0];
        row.groupKey = `${anchor.isoDate}|${pubLower}|${anchor.placement.toLowerCase()}`;
        row.groupPlacement = anchor.placement;
      }

      // Variant-level match first — each card gets its OWN apportioned ROAS, not the
      // blended placement total. Only applies when the row's headline uniquely
      // resolves to one variant; anything ambiguous (or non-split, where there's no
      // variant candidate at all) falls through to the placement-level match below,
      // which is unaffected and behaves exactly as it did before this change.
      const variant = matchVariant(row.headline, variantCandidates, claimedVariantIds);
      if (variant) {
        row.roas = variant.fundedRoas;
        row.roasConfirmed = true;
        row.variantLabel = variant.variantLabel;
        row.spend = variant.spend;
        row.fundedDollars = variant.fundedDollars;
        row.tofuDollars = variant.tofuDollars;
        row.funded = variant.funded;
        // send_category is a placement-level dimension (identical across every variant of
        // the same split test) — prefer the variant match's own value, but fall back to the
        // placement-level `best` match in case this specific variant row's category came back
        // blank while the placement-level query still resolved one.
        row.sendCategory = variant.sendCategory || best?.sendCategory || '';
        claimedVariantIds.add(variant.variantRecordId);
        matched++;
        variantMatched++;
        continue;
      }

      if (best) {
        row.roas = best.fundedRoas;
        row.roasConfirmed = true;
        row.sendCategory = best.sendCategory || '';
        row.spend = best.spend;
        row.fundedDollars = best.fundedDollars;
        row.tofuDollars = best.tofuDollars;
        row.funded = best.funded;
        matched++;
      }
    }
    console.log(`[content-analysis] ROAS cross-ref: ${matched}/${data.length} rows matched from Looker (${variantMatched} at variant grain)`);
  } catch (lookerErr) {
    console.warn('[content-analysis] ROAS cross-ref skipped (Looker error):', lookerErr);
  }

  cache = { rows: data, ts: Date.now() };
  return data;
}

export async function GET() {
  if (isDemoMode) {
    return NextResponse.json({ rows: DEMO_CONTENT_ANALYSIS_ROWS });
  }

  try {
    const rows = await getContentAnalysisRows();
    return NextResponse.json({ rows });
  } catch (error) {
    console.error('[content-analysis] fatal error:', error);
    return NextResponse.json({ rows: [], error: String(error) }, { status: 500 });
  }
}
