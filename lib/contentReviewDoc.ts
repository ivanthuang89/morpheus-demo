import type { ContentAnalysisRow } from '@/app/api/content-analysis/route';
import type { DisRow } from './dis';
import { stripDuplicateHeadline } from './articleText';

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

// ── HTML → browser-print-to-PDF generation ──────────────────────────────────
// Returns a full, self-contained HTML document styled as a premium creative-
// performance review. The client opens this in a new tab and calls
// window.print() — the same "browser print path" the app's other PDF exports
// (IssuerReportModal's Generate Report, /api/digest) already use, since a
// server-side PDF library (pdfkit) is not usable on this ECS/Vercel runtime
// (a prior attempt hit a "C is not a constructor" bundling error — see the
// git history commit that replaced it with this same HTML+print approach for
// /api/digest). No design-control tradeoffs here that a .docx would force.
//
// Per-send hierarchy, each as one bordered card (page-break-inside: avoid so
// a card never splits across pages):
//   1. Meta line — date · publisher · issuer · placement (small, uppercase, muted)
//   2. Headline — prominent, bold
//   3. Stat grid — Spend / Funded $ / Funded ROAS (hero, color-tiered) / Traffic / Starts / Start Rate
//   4. Copy — serif body text, comfortable measure, clearly distinct from the headline
//   5. Angle / Proof Points / CTA / Tone — four separately labeled fields, not a run-on line

export interface ContentReviewSend {
  row: ContentAnalysisRow;
  disRow: DisRow | null;
}

function esc(s: string): string {
  return (s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Same four tiers used throughout this review: >=150 Scale, 100-149 Good,
// 50-99 Monitor, <50 Cut. Computed from the SAME spend/fundedDollars already
// shown in this stat block (the loose-matched disRow), not from row.roas/
// roasConfirmed — those come from a separate, stricter Looker match that can
// fail (leaving roasConfirmed false) even when this looser match succeeded
// and produced real Spend/Funded $ figures right next to it. Dashes only on
// genuine divide-by-zero (no spend), never on send_category/match-confirmed
// status — a send with real spend and funded $ always gets a real ROAS.
function formatRoas(spend: number, fundedDollars: number): { text: string; tier: 'green' | 'blue' | 'amber' | 'red' | 'none' } {
  if (!(spend > 0)) return { text: '—', tier: 'none' };
  const roas = (fundedDollars / spend) * 100;
  const tier = roas >= 150 ? 'green' : roas >= 100 ? 'blue' : roas >= 50 ? 'amber' : 'red';
  return { text: `${Math.round(roas)}%`, tier };
}

function statCell(label: string, value: string, extraClass = ''): string {
  return `<div class="stat ${extraClass}"><span class="stat-label">${esc(label)}</span><span class="stat-value">${esc(value)}</span></div>`;
}

function fieldCell(label: string, value: string): string {
  return `<div class="field"><span class="field-label">${esc(label)}</span><span class="field-value">${esc(value || '—')}</span></div>`;
}

function renderSendCard({ row, disRow }: ContentReviewSend): string {
  const headline = resolveCardHeadline(row);
  const metaLine = [row.date, row.publisher, row.issuer, row.placement].filter(Boolean).join(' · ');

  const rawSpend = disRow?.spend ?? 0;
  const rawFundedDollars = disRow?.fundedDollars ?? 0;
  const spend = rawSpend > 0 ? `$${Math.round(rawSpend).toLocaleString()}` : '—';
  const fundedDollars = rawFundedDollars > 0 ? `$${Math.round(rawFundedDollars).toLocaleString()}` : '—';
  const { text: roasText, tier } = formatRoas(rawSpend, rawFundedDollars);
  const hasTraffic = !!disRow && disRow.traffic > 0;
  const traffic = hasTraffic ? disRow!.traffic.toLocaleString() : '—';
  const starts = hasTraffic ? disRow!.starts.toLocaleString() : '—';
  const startRate = hasTraffic ? `${Math.round((disRow!.starts / disRow!.traffic) * 100)}%` : '—';

  return `
    <article class="send-card">
      <div class="send-meta">${esc(metaLine)}</div>
      <h2 class="send-headline">${esc(headline || '—')}</h2>
      <div class="stat-grid">
        ${statCell('Spend', spend)}
        ${statCell('Funded $', fundedDollars)}
        ${statCell('Funded ROAS', roasText, `stat-hero tier-${tier}`)}
        ${statCell('Traffic', traffic)}
        ${statCell('Starts', starts)}
        ${statCell('Start Rate', startRate)}
      </div>
      <div class="send-copy">${esc(stripDuplicateHeadline(headline, row.placementText) || '—')}</div>
      <div class="send-fields">
        ${fieldCell('Angle', row.angle)}
        ${fieldCell('Proof Points', row.proofPoints)}
        ${fieldCell('CTA', row.ctaFraming)}
        ${fieldCell('Tone', row.tone)}
      </div>
    </article>`;
}

const DOC_CSS = `
  :root{
    --ink:#14171A; --ink-secondary:#5B6570; --ink-tertiary:#8A939C;
    --card-bg:#FFFFFF; --card-border:#E5E8EB; --page-bg:#F7F8F9;
    --accent:#3B82F6;
    --positive:#3FB27F; --warning:#E0A93F; --negative:#E5675E;
  }
  *{box-sizing:border-box;}
  body{margin:0;background:var(--page-bg);color:var(--ink);font-family:'Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;}
  .page{max-width:760px;margin:0 auto;padding:8px 8px 60px;}
  .doc-header{margin-bottom:28px;}
  .doc-header h1{font-size:25px;font-weight:800;letter-spacing:-0.01em;margin:0 0 10px;color:var(--ink);}
  .accent-rule{width:56px;height:3px;background:var(--accent);border-radius:2px;margin-bottom:10px;}
  .doc-meta{font-size:12.5px;color:var(--ink-secondary);margin:0;line-height:1.5;}

  .send-card{
    background:var(--card-bg);
    border:1px solid var(--card-border);
    border-radius:10px;
    padding:22px 26px;
    margin-bottom:16px;
    page-break-inside:avoid;
    break-inside:avoid;
  }
  .send-meta{font-size:10.5px;text-transform:uppercase;letter-spacing:0.06em;color:var(--ink-tertiary);margin-bottom:10px;font-weight:600;}
  .send-headline{font-size:18px;font-weight:700;line-height:1.4;margin:0 0 16px;color:var(--ink);}

  .stat-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:12px 16px;background:#FAFBFC;border:1px solid var(--card-border);border-radius:8px;padding:14px 16px;margin-bottom:18px;}
  .stat{display:flex;flex-direction:column;gap:3px;}
  .stat-label{font-size:9.5px;text-transform:uppercase;letter-spacing:0.05em;color:var(--ink-tertiary);font-weight:600;}
  .stat-value{font-size:14px;font-weight:600;font-variant-numeric:tabular-nums;color:var(--ink);}
  .stat-hero .stat-value{font-size:21px;font-weight:800;}
  .stat-hero.tier-green .stat-value{color:var(--positive);}
  .stat-hero.tier-blue .stat-value{color:var(--accent);}
  .stat-hero.tier-amber .stat-value{color:var(--warning);}
  .stat-hero.tier-red .stat-value{color:var(--negative);}
  .stat-hero.tier-none .stat-value{color:var(--ink-tertiary);}

  .send-copy{font-family:'Lora',Georgia,'Times New Roman',serif;font-size:13.5px;line-height:1.8;color:#2A2F35;max-width:74ch;margin-bottom:18px;white-space:pre-wrap;}

  .send-fields{display:grid;grid-template-columns:repeat(2,1fr);gap:12px 24px;border-top:1px solid var(--card-border);padding-top:14px;}
  .field{display:flex;flex-direction:column;gap:3px;}
  .field-label{font-size:9.5px;text-transform:uppercase;letter-spacing:0.05em;color:var(--ink-tertiary);font-weight:600;}
  .field-value{font-size:12.5px;color:var(--ink-secondary);line-height:1.55;}

  .toolbar{position:sticky;top:0;display:flex;align-items:center;justify-content:space-between;background:#14171A;color:#fff;padding:10px 20px;font-size:13px;z-index:10;}
  .toolbar span{color:#9BA3AA;}
  .toolbar button{background:var(--accent);color:#fff;border:none;padding:8px 16px;border-radius:6px;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit;}
  .toolbar button:hover{opacity:0.9;}

  @page{size:A4;margin:20mm 16mm;}
  @media print{
    .no-print{display:none!important;}
    body{background:#fff;}
    .page{padding:0;max-width:none;}
  }
`;

export function buildReviewHtml(sends: ContentReviewSend[], meta: { filtersSummary: string; generatedAt: string }): string {
  const metaLine = `${meta.filtersSummary} · Generated ${meta.generatedAt} · ${sends.length.toLocaleString()} send${sends.length === 1 ? '' : 's'}`;
  const cards = sends.map(renderSendCard).join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1.0" />
<title>Send Review</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin="" />
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=Lora:ital,wght@0,400;0,500;0,600&display=swap" rel="stylesheet" />
<style>${DOC_CSS}</style>
</head>
<body>
  <div class="toolbar no-print">
    <span>Send Review — ${sends.length.toLocaleString()} send${sends.length === 1 ? '' : 's'} ready</span>
    <button onclick="window.print()">Print / Save as PDF</button>
  </div>
  <div class="page">
    <header class="doc-header">
      <h1>Send Review</h1>
      <div class="accent-rule"></div>
      <p class="doc-meta">${esc(metaLine)}</p>
    </header>
    <main class="sends">
      ${cards}
    </main>
  </div>
</body>
</html>`;
}
