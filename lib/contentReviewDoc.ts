import { Document, Packer, Paragraph, TextRun, HeadingLevel, BorderStyle } from 'docx';
import type { ContentAnalysisRow } from '@/app/api/content-analysis/route';
import type { DisRow } from './dis';

// ── Date / placement helpers ──────────────────────────────────────────────────
// Mirrors components/DISTab.tsx's parseDisDate / normalizePlacement exactly —
// kept in sync manually since one lives client-side and one server-side.

export function parseRepoDate(dateStr: string): Date | null {
  if (!dateStr) return null;
  const mdy = dateStr.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (mdy) {
    const yr = parseInt(mdy[3]) < 100 ? 2000 + parseInt(mdy[3]) : parseInt(mdy[3]);
    return new Date(yr, parseInt(mdy[1]) - 1, parseInt(mdy[2]));
  }
  const ymd = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (ymd) return new Date(parseInt(ymd[1]), parseInt(ymd[2]) - 1, parseInt(ymd[3]));
  return null;
}

export function normalizePlacement(p: string): string {
  return p.replace(/^\((.+)\)$/, '$1').trim();
}

// ── Headline derivation ────────────────────────────────────────────────────────
// Mirrors components/DISTab.tsx's resolveCardHeadline exactly, so the export
// shows the same headline the repo card shows (real field, or the same
// derived fallback for rows written before the `headline` column existed).

const HEADLINE_ERROR_PATTERNS = [
  /^error:/i,
  /^unable to locate/i,
  /^i cannot locate/i,
  /^sponsored content not found/i,
  /^could not (?:find|locate)/i,
];

const HEADLINE_SKIP_OPENERS = [
  'presented by',
  'sponsored by',
  'in partnership with',
  "advertiser's note",
  'from our partners',
  'sponsored',
];

const MAX_DERIVED_HEADLINE_LENGTH = 90;

function stripHeadlineMarkdown(line: string): string {
  return line.replace(/^#+\s*/, '').trim();
}

function deriveHeadlineFromPlacementText(placementText: string, angle: string): string {
  const text = (placementText || '').trim();
  if (!text) return angle || '—';
  if (HEADLINE_ERROR_PATTERNS.some(re => re.test(text))) return angle || '—';

  const lines = text.split('\n').map(stripHeadlineMarkdown).filter(l => l.length > 0);
  for (const line of lines) {
    const lower = line.toLowerCase();
    if (HEADLINE_SKIP_OPENERS.some(opener => lower.startsWith(opener))) continue;
    if (line.length > MAX_DERIVED_HEADLINE_LENGTH) return angle || '—';
    return line;
  }
  return angle || '—';
}

export function resolveCardHeadline(row: { headline?: string; placementText: string; angle: string }): string {
  if (row.headline && row.headline.trim()) return row.headline.trim();
  return deriveHeadlineFromPlacementText(row.placementText, row.angle);
}

// ── Filter / sort ──────────────────────────────────────────────────────────────
// Mirrors ContentRepoView's `dateFilteredRows` + `filtered` useMemo chains
// exactly, field for field, so the export matches whatever the UI is showing.

export interface ContentReviewFilters {
  pubFilter: string;
  issuerFilter: string;
  placementFilter: string;
  placementSearch: string;
  keyword: string;
  sendTypeFilter: 'all' | 'split' | 'standard';
  selectedSendCategories: string[];
  sendCategoryFilterMode: 'include' | 'exclude';
  repoDateFilter: 'all' | '2025' | '2026' | 'custom';
  repoCustomStart: string;
  repoCustomEnd: string;
  repoSortOrder: 'newest' | 'oldest' | 'roas_desc' | 'roas_asc';
}

export function filterAndSortContentRows(allRows: ContentAnalysisRow[], f: ContentReviewFilters): ContentAnalysisRow[] {
  let dateFiltered = allRows;
  if (f.repoDateFilter === 'custom') {
    const start = f.repoCustomStart ? parseRepoDate(f.repoCustomStart) : null;
    const end = f.repoCustomEnd ? parseRepoDate(f.repoCustomEnd) : null;
    dateFiltered = allRows.filter(r => {
      const d = parseRepoDate(r.date);
      if (!d) return false;
      if (start && d < start) return false;
      if (end && d > end) return false;
      return true;
    });
  } else if (f.repoDateFilter !== 'all') {
    const year = parseInt(f.repoDateFilter, 10);
    dateFiltered = allRows.filter(r => {
      const d = parseRepoDate(r.date);
      return d ? d.getFullYear() === year : false;
    });
  }

  const q = f.keyword.trim().toLowerCase();
  let out = dateFiltered;
  if (f.pubFilter) out = out.filter(r => r.publisher === f.pubFilter);
  if (f.placementFilter) out = out.filter(r => normalizePlacement(r.placement) === f.placementFilter);
  if (f.placementSearch.trim()) {
    const psq = f.placementSearch.trim().toLowerCase();
    out = out.filter(r => (r.placement ?? '').toLowerCase().includes(psq));
  }
  if (f.issuerFilter) out = out.filter(r => r.issuer === f.issuerFilter);
  // Reuses the isSplit flag content-analysis/route.ts already computed from the
  // variant-grain Looker data for each card — no separate split-detection logic here.
  if (f.sendTypeFilter === 'split') out = out.filter(r => r.isSplit);
  else if (f.sendTypeFilter === 'standard') out = out.filter(r => !r.isSplit);
  if (f.selectedSendCategories.length > 0) {
    out = out.filter(r => {
      const key = (r.sendCategory ?? '').trim() || 'uncategorized';
      const isSelected = f.selectedSendCategories.includes(key);
      return f.sendCategoryFilterMode === 'include' ? isSelected : !isSelected;
    });
  }
  if (q) {
    out = out.filter(r =>
      r.placementText.toLowerCase().includes(q) ||
      r.angle.toLowerCase().includes(q) ||
      r.issuer.toLowerCase().includes(q)
    );
  }

  return [...out].sort((a, b) => {
    if (f.repoSortOrder === 'roas_desc' || f.repoSortOrder === 'roas_asc') {
      // Zero/null ROAS always sinks to the bottom regardless of direction
      const aR = a.roas ?? 0;
      const bR = b.roas ?? 0;
      if (aR === 0 && bR === 0) return 0;
      if (aR === 0) return 1;
      if (bR === 0) return -1;
      return f.repoSortOrder === 'roas_desc' ? bR - aR : aR - bR;
    }
    const aTime = parseRepoDate(a.date)?.getTime() ?? 0;
    const bTime = parseRepoDate(b.date)?.getTime() ?? 0;
    return f.repoSortOrder === 'newest' ? bTime - aTime : aTime - bTime;
  });
}

export function summarizeFilters(f: ContentReviewFilters): string {
  const parts: string[] = [];
  if (f.issuerFilter) parts.push(`Issuer: ${f.issuerFilter}`);
  if (f.pubFilter) parts.push(`Publisher: ${f.pubFilter}`);
  if (f.placementFilter) parts.push(`Placement: ${f.placementFilter}`);
  if (f.placementSearch.trim()) parts.push(`Placement includes "${f.placementSearch.trim()}"`);
  if (f.keyword.trim()) parts.push(`Keyword "${f.keyword.trim()}"`);
  if (f.sendTypeFilter === 'split') parts.push('Split / A/B tests only');
  else if (f.sendTypeFilter === 'standard') parts.push('Standard sends only');
  if (f.selectedSendCategories.length > 0) {
    const prefix = f.sendCategoryFilterMode === 'exclude' ? 'Excluding' : 'Category';
    parts.push(`${prefix}: ${f.selectedSendCategories.join(', ')}`);
  }
  if (f.repoDateFilter === 'custom') parts.push(`${f.repoCustomStart || '…'} to ${f.repoCustomEnd || '…'}`);
  else if (f.repoDateFilter !== 'all') parts.push(f.repoDateFilter);
  if (parts.length === 0) return 'All Time · All Content';
  return parts.join(' · ');
}

// ── CaRow → DisRow matching ─────────────────────────────────────────────────────
// Mirrors CreativeIntelligenceView's matchedRows exactly: same-day-±1,
// same-publisher, issuer-substring match — the only source in the repo for
// per-send spend / funded $ / traffic / starts.

export function matchDisRows(rows: ContentAnalysisRow[], disRows: DisRow[]): Map<ContentAnalysisRow, DisRow | null> {
  const disMap = new Map<string, DisRow[]>();
  for (const dr of disRows) {
    const d = parseRepoDate(dr.date);
    if (!d) continue;
    const key = `${d.toISOString().slice(0, 10)}|${dr.publisher.toLowerCase()}`;
    if (!disMap.has(key)) disMap.set(key, []);
    disMap.get(key)!.push(dr);
  }

  const result = new Map<ContentAnalysisRow, DisRow | null>();
  for (const r of rows) {
    let caIso = '';
    if (/^\d{4}-\d{2}-\d{2}/.test(r.date)) {
      caIso = r.date.slice(0, 10);
    } else {
      const m = r.date.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
      if (m) {
        const yr = parseInt(m[3]) < 100 ? 2000 + parseInt(m[3]) : parseInt(m[3]);
        caIso = `${yr}-${String(parseInt(m[1])).padStart(2, '0')}-${String(parseInt(m[2])).padStart(2, '0')}`;
      }
    }

    let disRow: DisRow | null = null;
    if (caIso) {
      const caDate = new Date(caIso);
      const pubLower = r.publisher.toLowerCase();
      const issuerLower = r.issuer.toLowerCase();
      outer: for (let delta = 0; delta <= 1; delta++) {
        for (const sign of [0, 1, -1]) {
          if (delta === 0 && sign !== 0) continue;
          const d2 = new Date(caDate);
          d2.setDate(d2.getDate() + sign * delta);
          const candidates = disMap.get(`${d2.toISOString().slice(0, 10)}|${pubLower}`) ?? [];
          const best = candidates.find(dr => {
            const cl = (dr.client || '').toLowerCase();
            return cl.includes(issuerLower.slice(0, 15)) || issuerLower.includes(cl.slice(0, 15));
          });
          if (best) { disRow = best; break outer; }
        }
      }
    }
    result.set(r, disRow);
  }
  return result;
}

// ── .docx generation ─────────────────────────────────────────────────────────
// Local file, no Google Docs/Drive API involved. Per-send hierarchy, in order:
//   1. Send heading (date · publisher · issuer · placement) — top-level header
//   2. Real headline — prominent subheading, bold + large, distinct from body
//   3. Performance line — muted secondary detail
//   4. Full copy — indented so it visually reads as a set-apart block
//   5. Angle/proof/CTA/tone — smallest, most muted metadata
// A top divider on each send heading separates sends when scrolling.

export interface ContentReviewSend {
  row: ContentAnalysisRow;
  disRow: DisRow | null;
}

const MUTED_COLOR = '555555';
const LABEL_COLOR = '444444';
const DIVIDER_COLOR = 'D0D0D0';

// Splits on embedded newlines (real copy is often multi-paragraph) and turns
// each line into its own run separated by an explicit line break, so the
// full text reflows inside a single Word paragraph instead of losing breaks.
function textRunsWithBreaks(text: string, opts: { color?: string } = {}): TextRun[] {
  const lines = (text || '—').split('\n');
  const runs: TextRun[] = [];
  lines.forEach((line, i) => {
    if (i > 0) runs.push(new TextRun({ text: '', break: 1 }));
    runs.push(new TextRun({ text: line, color: opts.color }));
  });
  return runs;
}

export async function buildReviewDocx(sends: ContentReviewSend[], meta: { filtersSummary: string; generatedAt: string }): Promise<Buffer> {
  const children: Paragraph[] = [
    new Paragraph({
      heading: HeadingLevel.TITLE,
      children: [new TextRun({ text: `Send Review — ${meta.filtersSummary}` })],
    }),
    new Paragraph({
      spacing: { after: 300 },
      children: [
        new TextRun({
          text: `Generated ${meta.generatedAt} · ${sends.length.toLocaleString()} send${sends.length === 1 ? '' : 's'}`,
          italics: true,
          color: '666666',
        }),
      ],
    }),
  ];

  for (const { row, disRow } of sends) {
    const headline = resolveCardHeadline(row);
    const headingParts = [row.date, row.publisher, row.issuer, row.placement].filter(Boolean);

    const perfParts: string[] = [];
    perfParts.push(disRow && disRow.spend > 0 ? `Spend $${Math.round(disRow.spend).toLocaleString()}` : 'Spend —');
    perfParts.push(disRow && disRow.fundedDollars > 0 ? `Funded $${Math.round(disRow.fundedDollars).toLocaleString()}` : 'Funded $ —');
    perfParts.push(
      row.roas > 0 ? `Funded ROAS ${Math.round(row.roas)}%`
      : row.roasConfirmed ? 'Funded ROAS 0%'
      : 'Funded ROAS —'
    );
    if (disRow && disRow.traffic > 0) {
      perfParts.push(`Traffic ${disRow.traffic.toLocaleString()}`);
      perfParts.push(`Starts ${disRow.starts.toLocaleString()}`);
      perfParts.push(`Start rate ${Math.round((disRow.starts / disRow.traffic) * 100)}%`);
    } else {
      perfParts.push('Traffic —', 'Starts —', 'Start rate —');
    }

    const metaLine = [row.angle, row.proofPoints, row.ctaFraming, row.tone].map(v => v || '—').join(' · ');

    children.push(
      // 1. Send heading — top-level header, divider above separates it from the previous send
      new Paragraph({
        heading: HeadingLevel.HEADING_3,
        spacing: { before: 60, after: 120 },
        border: { top: { style: BorderStyle.SINGLE, size: 4, color: DIVIDER_COLOR, space: 16 } },
        children: [new TextRun({ text: headingParts.join(' · ') })],
      }),
      // 2. Real headline — prominent subheading, bold + large, its own visual weight
      new Paragraph({
        spacing: { after: 160 },
        children: [new TextRun({ text: headline || '—', bold: true, size: 28 })],
      }),
      // 3. Performance line — muted secondary detail
      new Paragraph({
        spacing: { after: 200 },
        children: [
          new TextRun({ text: 'Performance: ', bold: true, size: 20, color: LABEL_COLOR }),
          new TextRun({ text: perfParts.join(' · '), size: 20, color: MUTED_COLOR }),
        ],
      }),
      // 4. Full copy — indented so it reads as a distinct, set-apart block
      new Paragraph({
        spacing: { after: 60 },
        children: [new TextRun({ text: 'Copy', bold: true, color: LABEL_COLOR })],
      }),
      new Paragraph({
        indent: { left: 360 },
        spacing: { after: 240 },
        children: textRunsWithBreaks(row.placementText),
      }),
      // 5. Metadata — smallest, most muted
      new Paragraph({
        spacing: { after: 320 },
        children: [
          new TextRun({ text: 'Angle / Proof Points / CTA / Tone: ', bold: true, size: 18, color: '777777' }),
          new TextRun({ text: metaLine, size: 18, color: '888888' }),
        ],
      }),
    );
  }

  const doc = new Document({ sections: [{ children }] });
  return Packer.toBuffer(doc);
}
