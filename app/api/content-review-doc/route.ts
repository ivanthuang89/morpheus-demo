import { NextRequest, NextResponse } from 'next/server';
import { getContentAnalysisRows } from '@/app/api/content-analysis/route';
import { fetchDISRows } from '@/lib/dis';
import {
  buildReviewHtml,
  filterAndSortContentRows,
  matchDisRows,
  summarizeFilters,
  type ContentReviewFilters,
} from '@/lib/contentReviewDoc';
import { isDemoMode } from '@/lib/demo';

export const runtime = 'nodejs';
export const maxDuration = 120;

const DATE_FILTERS = new Set(['all', '2025', '2026', 'custom']);
const SORT_ORDERS = new Set(['newest', 'oldest', 'roas_desc', 'roas_asc']);
const SEND_TYPE_FILTERS = new Set(['all', 'split', 'standard']);

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function strArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

export async function POST(req: NextRequest) {
  if (isDemoMode) {
    return NextResponse.json({ error: 'Content review export is disabled in demo mode.' }, { status: 400 });
  }

  try {
    const body = await req.json();

    const filters: ContentReviewFilters = {
      pubFilter: str(body.pubFilter),
      issuerFilter: str(body.issuerFilter),
      placementFilter: str(body.placementFilter),
      placementSearch: str(body.placementSearch),
      keyword: str(body.keyword),
      sendTypeFilter: SEND_TYPE_FILTERS.has(body.sendTypeFilter) ? body.sendTypeFilter : 'all',
      selectedSendCategories: strArray(body.selectedSendCategories),
      sendCategoryFilterMode: body.sendCategoryFilterMode === 'exclude' ? 'exclude' : 'include',
      repoDateFilter: DATE_FILTERS.has(body.repoDateFilter) ? body.repoDateFilter : 'all',
      repoCustomStart: str(body.repoCustomStart),
      repoCustomEnd: str(body.repoCustomEnd),
      repoSortOrder: SORT_ORDERS.has(body.repoSortOrder) ? body.repoSortOrder : 'newest',
    };

    const [allRows, disRows] = await Promise.all([
      getContentAnalysisRows(),
      fetchDISRows(),
    ]);

    const filtered = filterAndSortContentRows(allRows, filters);
    if (filtered.length === 0) {
      return NextResponse.json({ error: 'No sends match the current filters — nothing to export.' }, { status: 400 });
    }

    const matched = matchDisRows(filtered, disRows);
    const sends = filtered.map(row => ({ row, disRow: matched.get(row) ?? null }));

    const filtersSummary = summarizeFilters(filters);
    const generatedAt = new Date().toLocaleString('en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
    });

    console.log(`[content-review-doc] building review HTML: ${sends.length} sends, filters="${filtersSummary}"`);
    const html = buildReviewHtml(sends, { filtersSummary, generatedAt });

    // Not a file download — the client opens this HTML in a new tab and prints it to
    // PDF via the browser (same path as IssuerReportModal's Generate Report / the
    // /api/digest route). No Content-Disposition/filename: nothing here downloads.
    return new NextResponse(html, {
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  } catch (err) {
    console.error('[content-review-doc] failed:', err);
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
