'use client';

import { useState, useRef, useEffect, useMemo } from 'react';
import type { AccountCardState } from './OverviewTab';
import type { SheetRow, PartnershipRow } from '@/lib/sheets';
import type { AssetItem } from '@/app/api/asset-tracker/route';
import type { ContentAnalysisRow } from '@/app/api/content-analysis/route';

// ── Helpers ───────────────────────────────────────────────────────────────────

const fmtC = (n: number) => '$' + Math.round(n).toLocaleString('en-US');
const fmtP = (n: number) => n.toFixed(0) + '%';

function isUrl(s: string) { return /^https?:\/\//.test(s.trim()); }

function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Convert AI-generated plain text into HTML:
//  - Section headers (ALL CAPS) → bold label
//  - Lines starting with "- " → <ul><li>
//  - Other non-empty lines    → <p>
//  - Blank lines are skipped  (removes double-spacing between bullets)
const HEADER_RE = /^[A-Z][A-Z\s&()\-/]+$/;

function aiToHtml(text: string): string {
  if (!text) return '';
  const lines = text.split('\n');
  const parts: string[] = [];
  let inList = false;

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      // Close any open list on blank line, but do NOT emit a blank paragraph
      if (inList) { parts.push('</ul>'); inList = false; }
      continue;
    }
    if (line.trimStart().startsWith('- ')) {
      const content = line.trimStart().slice(2).trim();
      if (!inList) {
        parts.push('<ul style="margin:6px 0;padding-left:18px;list-style-type:disc;">');
        inList = true;
      }
      parts.push(`<li style="margin:3px 0;color:#2d3748;line-height:1.6;display:list-item;">${escHtml(content)}</li>`);
    } else {
      if (inList) { parts.push('</ul>'); inList = false; }
      const trimmed = line.trim();
      if (HEADER_RE.test(trimmed) && trimmed.length < 60) {
        parts.push(`<p style="font-weight:700;font-size:12px;color:#0b1d3a;margin:14px 0 4px;text-transform:uppercase;letter-spacing:0.06em;">${escHtml(trimmed)}</p>`);
      } else {
        parts.push(`<p style="margin:4px 0;font-size:13px;color:#2d3748;line-height:1.7;">${escHtml(trimmed)}</p>`);
      }
    }
  }
  if (inList) parts.push('</ul>');
  return parts.join('');
}

// Process AI output: if the AI returned HTML tags, pass through directly (strip only script tags).
// If it returned plain text / markdown, fall back to aiToHtml conversion.
function processAIOutput(text: string): string {
  if (!text) return '';
  if (/<[a-z][\s\S]*?>/i.test(text)) {
    // AI returned HTML — strip script tags as minimal safety measure, then pass through
    return text.replace(/<script[\s\S]*?<\/script>/gi, '');
  }
  return aiToHtml(text);
}

// ROAS thresholds — exactly matches OverviewTab roasColor
function roasColor(roas: number): string {
  if (roas >= 150) return '#22C55E';
  if (roas >= 100) return '#F59E0B';
  return '#EF4444';
}

// Pacing thresholds — >= 100% green, >= 80% yellow, < 80% red
function pacingColor(pct: number): string {
  if (pct >= 100) return '#22C55E';
  if (pct >= 80)  return '#F59E0B';
  return '#EF4444';
}

// ── Date filtering ────────────────────────────────────────────────────────────

function filterRows(rows: SheetRow[], range: string, start: string, end: string): SheetRow[] {
  const today = new Date(); today.setHours(23, 59, 59, 999);
  const parseD = (s: string) => {
    const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/);
    return m ? new Date(2000 + parseInt(m[3]), parseInt(m[1]) - 1, parseInt(m[2])) : null;
  };
  if (range === 'custom' && start && end) {
    const s = new Date(start + 'T00:00:00'); const e = new Date(end + 'T23:59:59');
    return rows.filter(r => { const d = parseD(r.date); return d && d >= s && d <= e; });
  }
  if (range === 'ytd') {
    const jan1 = new Date(today.getFullYear(), 0, 1);
    return rows.filter(r => { const d = parseD(r.date); return d && d >= jan1 && d <= today; });
  }
  if (range === 'mtd') {
    const first = new Date(today.getFullYear(), today.getMonth(), 1);
    return rows.filter(r => { const d = parseD(r.date); return d && d >= first && d <= today; });
  }
  const days = range === 'last_7d' ? 7 : range === 'last_14d' ? 14 : 30;
  const cutoff = new Date(today); cutoff.setDate(today.getDate() - days);
  return rows.filter(r => { const d = parseD(r.date); return d && d >= cutoff && d <= today; });
}

function parseRowDate(s: string): Date | null {
  if (!s) return null;
  const parts = s.split('/');
  if (parts.length < 2) return null;
  let yr = new Date().getFullYear();
  if (parts.length === 3) { const y = parseInt(parts[2]); yr = y > 100 ? y : 2000 + y; }
  return new Date(yr, parseInt(parts[0]) - 1, parseInt(parts[1]));
}

function resolveRange(range: string, cs: string, ce: string): { start: string; end: string } {
  const today = new Date();
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  if (range === 'custom' && cs && ce) return { start: cs, end: ce };
  if (range === 'mtd') return { start: iso(new Date(today.getFullYear(), today.getMonth(), 1)), end: iso(today) };
  if (range === 'ytd') return { start: iso(new Date(today.getFullYear(), 0, 1)), end: iso(today) };
  const days = range === 'last_7d' ? 7 : range === 'last_14d' ? 14 : 30;
  const cutoff = new Date(today); cutoff.setDate(today.getDate() - days);
  return { start: iso(cutoff), end: iso(today) };
}

function filterPartnershipsByRange(rows: PartnershipRow[], range: string, cs: string, ce: string): PartnershipRow[] {
  const { start: rs, end: re } = resolveRange(range, cs, ce);
  const todayCap = new Date(); todayCap.setHours(23, 59, 59, 999);
  const rangeStart = new Date(rs + 'T00:00:00');
  const configured = new Date(re + 'T23:59:59');
  const rangeEnd = configured < todayCap ? configured : todayCap;
  return rows.filter(r => { const d = parseRowDate(r.date); return d !== null && d >= rangeStart && d <= rangeEnd; });
}

// ── Channel aggregation ───────────────────────────────────────────────────────

const SKIP_CHANNELS = new Set(['Totals', 'Prospecting', 'Retargeting', 'Partnerships']);

interface ChannelAgg {
  name: string;
  spend: number;
  starts: number;
  tofu: number;
  funded: number;
  fundedDollars: number;
  pixelFundedDollars: number;
}

function aggregateChannels(rows: SheetRow[]): ChannelAgg[] {
  const map = new Map<string, ChannelAgg>();
  for (const row of rows) {
    for (const [ch, m] of Object.entries(row.channels)) {
      if (SKIP_CHANNELS.has(ch)) continue;
      if (!map.has(ch)) map.set(ch, { name: ch, spend: 0, starts: 0, tofu: 0, funded: 0, fundedDollars: 0, pixelFundedDollars: 0 });
      const agg = map.get(ch)!;
      agg.spend              += m.spend;
      agg.starts             += m.starts;
      agg.tofu               += m.tofu;
      agg.funded             += m.funded;
      agg.fundedDollars      += m.fundedDollars;
      agg.pixelFundedDollars += (m.pixelFundedDollars ?? 0);
    }
  }
  return Array.from(map.values())
    .filter(c => c.spend > 0 || c.funded > 0)
    .sort((a, b) => b.spend - a.spend);
}

const CHANNEL_COLORS: [string, string][] = [
  ['facebook', '#1877f2'], ['meta', '#1877f2'], ['fb', '#1877f2'],
  ['google', '#fbbc04'],
  ['bing', '#00897b'], ['microsoft', '#00897b'],
  ['tiktok', '#010101'],
  ['taboola', '#f59e0b'],
  ['email', '#4f8ef7'],
  ['organic', '#94a3b8'], ['direct', '#94a3b8'],
  ['sms', '#7c3aed'],
  ['referral', '#059669'],
  ['tv', '#e11d48'],
  ['partnership', '#0891b2'],
];

function channelColor(name: string): string {
  const key = name.toLowerCase();
  for (const [k, c] of CHANNEL_COLORS) { if (key.includes(k)) return c; }
  return '#8a94a6';
}

// ── Template CSS ──────────────────────────────────────────────────────────────

const TEMPLATE_CSS = `
  .wrapper{max-width:860px;margin:0 auto;padding:0 0 32px;font-family:'Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#1a1a2e;}
  .header{background-color:#0b1d3a;border-radius:12px 12px 0 0;padding:28px 36px 22px;}
  .header-logo{font-size:13px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#7aa7d2;margin-bottom:12px;}
  .header h1{margin:0 0 6px;font-size:24px;font-weight:700;color:#fff;line-height:1.2;}
  .header .meta{font-size:13px;color:#a3b8cc;margin:0;}
  .header .meta span{margin-right:16px;}
  .status-bar{background-color:#132d52;display:flex;width:100%;}
  .status-item{text-align:center;padding:12px 16px;flex:1;}
  .status-item .label{font-size:10px;text-transform:uppercase;letter-spacing:0.08em;color:#7aa7d2;margin-bottom:4px;}
  .status-item .value{font-size:18px;font-weight:700;color:#fff;}
  .status-item .goal{font-size:11px;margin-top:3px;}
  .body{background-color:#fff;padding:28px 36px;}
  .body ul,.callout ul{list-style-type:disc;padding-left:1.5rem;margin:6px 0;}
  .body li,.callout li{margin-bottom:0.4rem;display:list-item;}
  .section{margin-bottom:28px;}
  .section:last-child{margin-bottom:0;}
  .section-header{display:flex;align-items:center;margin-bottom:14px;padding-bottom:10px;border-bottom:2px solid #eef0f5;}
  .section-icon{width:28px;height:28px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;font-size:14px;margin-right:10px;flex-shrink:0;}
  .icon-blue{background-color:#e8f0fb;}.icon-green{background-color:#e6f7ef;}.icon-purple{background-color:#f0eafa;}.icon-amber{background-color:#fef6e6;}.icon-red{background-color:#fef2f2;}
  .section-title{font-size:15px;font-weight:700;color:#0b1d3a;margin:0;}
  .section-subtitle{font-size:11px;color:#8a94a6;margin:2px 0 0;}
  .channel-table{width:100%;border-collapse:collapse;font-size:13px;}
  .channel-table thead tr{background-color:#f4f5f7;}
  .channel-table th{padding:8px 10px;text-align:left;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.07em;color:#8a94a6;border-bottom:1px solid #eef0f5;}
  .channel-table th.num,.channel-table td.num{text-align:right;}
  .channel-table td{padding:9px 10px;border-bottom:1px solid #f0f1f5;color:#2d3748;vertical-align:middle;}
  .channel-table td.num{font-variant-numeric:tabular-nums;}
  .channel-table tr:last-child td{border-bottom:none;}
  .channel-badge{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:7px;}
  .callout{background-color:#f0f7ff;border-left:3px solid #2563eb;border-radius:0 6px 6px 0;padding:10px 14px;font-size:13px;color:#1e40af;margin-bottom:14px;}
  .callout strong{color:#0b1d3a;}
  .callout.muted{background-color:#f8f9fb;border-color:#c4c9d4;color:#6b7280;}
  .item-list{list-style:none;margin:0;padding:0;}
  .item-list li{display:flex;align-items:flex-start;padding:8px 0;border-bottom:1px solid #f0f1f5;font-size:13px;color:#2d3748;line-height:1.5;}
  .item-list li:last-child{border-bottom:none;padding-bottom:0;}
  .item-bullet{width:18px;height:18px;border-radius:50%;background-color:#e8f0fb;color:#2563eb;font-size:10px;font-weight:700;display:flex;align-items:center;justify-content:center;flex-shrink:0;margin-right:10px;margin-top:1px;}
  .item-text strong{display:block;font-weight:600;color:#0b1d3a;}
  .item-text span{color:#6b7280;font-size:12px;}
  .test-card{border:1px solid #eef0f5;border-radius:8px;padding:12px 14px;margin-bottom:8px;font-size:13px;}
  .test-card:last-child{margin-bottom:0;}
  .test-top{display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;}
  .test-name{font-weight:600;color:#0b1d3a;}
  .test-status{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;padding:2px 7px;border-radius:4px;}
  .test-running{background-color:#e8f0fb;color:#1e40af;}
  .test-desc{color:#6b7280;font-size:12px;}
  .due-badge{display:inline-block;padding:2px 7px;border-radius:4px;font-size:10px;font-weight:600;margin-left:6px;vertical-align:middle;}
  .due-soon{background-color:#fef3c7;color:#92400e;}.due-ok{background-color:#e6f7ef;color:#166534;}
  .pdf-btn{display:inline-block;font-size:10px;padding:2px 7px;border-radius:4px;background:#e8f0fb;color:#1e40af;text-decoration:none;font-weight:600;margin-left:6px;white-space:nowrap;}
  .review-link{color:#2563eb;text-decoration:none;font-weight:600;}
  .divider{height:1px;background-color:#eef0f5;margin:24px 0;}
  .active-tests-editable{min-height:64px;font-size:13px;color:#2d3748;line-height:1.7;outline:none;border-radius:4px;padding:2px 0;white-space:pre-wrap;cursor:text;}
  .active-tests-editable:empty::before{content:attr(data-placeholder);color:#8a94a6;font-style:italic;pointer-events:none;}
  .active-tests-editable:focus{outline:2px solid rgba(56,189,248,0.45);outline-offset:6px;}
  @media print{.active-tests-editable:focus{outline:none;}.active-tests-editable:empty::before{content:none;}}
  .ai-editable{font-size:13px;line-height:1.7;outline:none;border-radius:4px;cursor:text;min-height:20px;}
  .ai-editable:focus{outline:2px solid rgba(56,189,248,0.35);outline-offset:6px;}
  @media print{.ai-editable:focus{outline:none;}}
  .field-editable{outline:none;cursor:text;border-radius:3px;}
  .field-editable:hover{outline:1px dashed rgba(0,0,0,0.18);background:rgba(0,0,0,0.02);}
  .field-editable:focus{outline:2px solid rgba(56,189,248,0.45);outline-offset:2px;}
  .field-editable-dark{outline:none;cursor:text;border-radius:3px;}
  .field-editable-dark:hover{outline:1px dashed rgba(255,255,255,0.2);}
  .field-editable-dark:focus{outline:2px solid rgba(56,189,248,0.5);}
  @media print{.field-editable,.field-editable-dark{cursor:default;}.field-editable:hover,.field-editable:focus,.field-editable-dark:hover,.field-editable-dark:focus{outline:none!important;background:none!important;}}
  .row-delete-btn{opacity:0;width:20px;height:20px;border-radius:4px;border:none;background:#fee2e2;color:#ef4444;font-size:13px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0;transition:opacity 0.12s;}
  .deletable-row:hover .row-delete-btn{opacity:1;}
  .row-delete-cell{width:28px;padding:0 4px!important;vertical-align:middle;text-align:center;}
  @media print{.row-delete-cell{display:none!important;}}
  .footer{background-color:#f4f5f7;border-radius:0 0 12px 12px;padding:18px 36px;text-align:center;}
  .footer p{margin:0 0 4px;font-size:11px;color:#8a94a6;line-height:1.6;}
  .footer a{color:#2563eb;text-decoration:none;}
  .ai-placeholder{font-size:13px;color:#8a94a6;font-style:italic;}
  .ai-cursor{display:inline-block;width:6px;height:12px;background:#7aa7d2;margin-left:2px;border-radius:1px;vertical-align:text-bottom;animation:blink 1s ease-in-out infinite;}
  @keyframes blink{0%,100%{opacity:1}50%{opacity:0.3}}
  @keyframes pulse{0%,100%{opacity:1}50%{opacity:0.4}}
  .ph{color:#c4c9d4;}
  @page{size:A4 landscape;margin:16mm;}
  @media print{
    *{-webkit-print-color-adjust:exact!important;color-adjust:exact!important;print-color-adjust:exact!important;}
    body{margin:0;background:#f4f5f7!important;}
  }
`;

// Full print HTML head — includes Inter font so PDF matches the app
const PRINT_HEAD = `
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin="" />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&display=swap" rel="stylesheet" />
  <style>
    body{margin:0;padding:20px;background:#f4f5f7;font-family:'Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;}
    @page{size:A4 landscape;margin:16mm;}
    *{-webkit-print-color-adjust:exact!important;color-adjust:exact!important;print-color-adjust:exact!important;}
    ${TEMPLATE_CSS}
  </style>
`;

function Dash() {
  return <td className="num ph" style={{ textAlign: 'right', color: '#c4c9d4' }}>—</td>;
}

function numCell(n: number, fmt: (n: number) => string) {
  return n > 0 ? <td className="num field-editable" contentEditable suppressContentEditableWarning>{fmt(n)}</td> : <Dash />;
}

function roasCell(roas: number) {
  if (roas <= 0) return <Dash />;
  return <td className="num field-editable" style={{ color: roasColor(roas), fontWeight: 600 }} contentEditable suppressContentEditableWarning>{fmtP(roas)}</td>;
}

// ── Component ─────────────────────────────────────────────────────────────────

export default function IssuerReportModal({
  card,
  dateLabel,
  dailyRows,
  dateRange,
  customStart = '',
  customEnd = '',
  onClose,
}: {
  card: AccountCardState;
  dateLabel: string;
  dailyRows: SheetRow[];
  dateRange: string;
  customStart?: string;
  customEnd?: string;
  onClose: () => void;
}) {
  const [insights, setInsights]         = useState('');
  const [nextSteps, setNextSteps]       = useState('');

  const [aiLoading, setAiLoading]       = useState(false);
  const [copied, setCopied]             = useState(false);

  const [partnerships, setPartnerships]               = useState<PartnershipRow[]>([]);
  const [partnershipsLoading, setPartnershipsLoading] = useState(true);

  const [contentRows, setContentRows] = useState<ContentAnalysisRow[]>([]);

  const [assets, setAssets]               = useState<AssetItem[]>([]);
  const [assetsLoading, setAssetsLoading] = useState(true);

  const [deletedChannels, setDeletedChannels]       = useState<Set<string>>(new Set());
  const [deletedAdNetworkIdxs, setDeletedAdNetworkIdxs] = useState<Set<number>>(new Set());

  const reportRef       = useRef<HTMLDivElement>(null);
  const aiAbortRef      = useRef<AbortController | null>(null);
  const autoGenRef      = useRef(false);
  const insightsEditRef  = useRef<HTMLDivElement>(null);
  const nextStepsEditRef = useRef<HTMLDivElement>(null);
  const insightsSeeded   = useRef(false);
  const nextStepsSeeded  = useRef(false);

  const today   = new Date();
  const dateStr = today.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

  // ── Derived data ────────────────────────────────────────────────────────────

  const filteredRows = useMemo(
    () => filterRows(dailyRows, dateRange, customStart, customEnd),
    [dailyRows, dateRange, customStart, customEnd],
  );

  const channels = useMemo(() => aggregateChannels(filteredRows), [filteredRows]);

  const pixelFundedDollars = useMemo(
    () => filteredRows.reduce((s, r) => s + (r.actuals.pixelFundedDollars ?? 0), 0),
    [filteredRows],
  );
  const pixelRoas = card.actualSpend > 0 ? (pixelFundedDollars / card.actualSpend) * 100 : 0;

  const chTotals = useMemo(() => channels.reduce(
    (acc, c) => ({
      spend:              acc.spend + c.spend,
      starts:             acc.starts + c.starts,
      tofu:               acc.tofu + c.tofu,
      funded:             acc.funded + c.funded,
      fundedDollars:      acc.fundedDollars + c.fundedDollars,
      pixelFundedDollars: acc.pixelFundedDollars + c.pixelFundedDollars,
    }),
    { spend: 0, starts: 0, tofu: 0, funded: 0, fundedDollars: 0, pixelFundedDollars: 0 },
  ), [channels]);

  const filteredPartnerships = useMemo(
    () => filterPartnershipsByRange(partnerships, dateRange, customStart, customEnd)
      .slice()
      .sort((a, b) => b.date.localeCompare(a.date)),
    [partnerships, dateRange, customStart, customEnd],
  );

  const partnershipAgg = useMemo(() => {
    const rows = filteredPartnerships.filter(r => r.spend > 0);
    if (rows.length === 0) return null;
    const spend        = rows.reduce((s, r) => s + r.spend, 0);
    const fundedDollars = rows.reduce((s, r) => s + r.fundedDollars, 0);
    const starts       = rows.reduce((s, r) => s + (r.starts ?? 0), 0);
    const roas         = spend > 0 ? (fundedDollars / spend) * 100 : 0;
    return { spend, fundedDollars, starts, roas };
  }, [filteredPartnerships]);

  // Normalise any date string to ISO YYYY-MM-DD for cross-format matching
  const toIsoDate = (s: string): string => {
    if (!s) return '';
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
    if (m) {
      const yr = m[3].length === 2 ? 2000 + parseInt(m[3]) : parseInt(m[3]);
      return `${yr}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
    }
    const d = new Date(s);
    return isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
  };

  // Content Analysis lookup map: "isoDate|publisher_lower|placement_lower|issuer_lower"
  const contentMap = useMemo(() => {
    const map = new Map<string, ContentAnalysisRow>();
    for (const r of contentRows) {
      const key = `${toIsoDate(r.date)}|${r.publisher.toLowerCase()}|${r.placement.toLowerCase()}|${r.issuer.toLowerCase()}`;
      if (!map.has(key)) map.set(key, r);
    }
    return map;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contentRows]);

  // Match a partnership row to a ContentAnalysisRow using date+publisher+placement,
  // scoped to this account's issuer name to prevent cross-issuer bleed.
  const issuerLower = card.account.name.trim().toLowerCase();
  function lookupCaRow(row: PartnershipRow): ContentAnalysisRow | null {
    const base = `${toIsoDate(row.date)}|${row.publisher.toLowerCase()}|${row.placement.toLowerCase()}`;
    for (const [key, val] of contentMap) {
      if (!key.startsWith(base + '|')) continue;
      const caIssuer = val.issuer.toLowerCase();
      if (caIssuer === issuerLower || caIssuer.includes(issuerLower) || issuerLower.includes(caIssuer)) {
        return val;
      }
    }
    return null;
  }

  // Pacing %
  const spendPct  = card.targetSpend  > 0 ? (card.actualSpend  / card.targetSpend)  * 100 : 0;
  const fundedPct = card.targetFunded > 0 ? (card.actualFunded / card.targetFunded) * 100 : 0;

  // ── Fetch data on open ───────────────────────────────────────────────────────

  useEffect(() => {
    setPartnershipsLoading(true);
    fetch(`/api/partnerships?accountId=${encodeURIComponent(card.account.id)}`)
      .then(r => r.json())
      .then(d => {
        const rows: PartnershipRow[] = d.data ?? [];
        console.log('[report] partnerships loaded:', rows.length, '| with previewUrl:', rows.filter(r => r.previewUrl).length);
        setPartnerships(rows);
      })
      .catch(err => {
        console.error('[report] partnerships fetch failed:', err);
        setPartnerships([]);
      })
      .finally(() => setPartnershipsLoading(false));
  }, [card.account.id]);

  useEffect(() => {
    fetch('/api/content-analysis')
      .then(r => r.json())
      .then(d => setContentRows(d.rows ?? []))
      .catch(() => {/* non-critical */});
  }, []);

  useEffect(() => {
    setAssetsLoading(true);
    const assetSheetId = card.account.assetTrackerSheetId ?? '';
    fetch(`/api/asset-tracker${assetSheetId ? `?sheetId=${encodeURIComponent(assetSheetId)}` : ''}`)
      .then(r => r.json())
      .then(d => setAssets(d.items ?? []))
      .catch(() => setAssets([]))
      .finally(() => setAssetsLoading(false));
  }, []);

  // ── AI streaming ────────────────────────────────────────────────────────────

  const stream = async (userContent: string, setter: (s: string) => void, signal: AbortSignal) => {
    const res = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        adSets: [],
        thresholds: {},
        systemPrompt:
          `You are a senior performance marketing strategist at DealMaker, a capital raising platform. You are writing a weekly campaign performance summary for an issuer.

SECTION RULES — STRICT

OVERALL SUMMARY, KEY INSIGHTS, AD NETWORK, AUDIENCE & CREATIVE INSIGHTS:
These sections report analytically meaningful facts. The goal is not just to restate numbers — it is to make factual relationships visible: contrasts, ratios, and gaps between channels, placements, and periods, stated as data without interpretation or recommendation.

The right approach:
- State a number AND its relationship to another relevant number in the same sentence
- Highlight contrasts, ratios, and gaps between channels as facts: "Channel A delivered X ROAS on $Y spend — a 3.7X efficiency gap versus Channel B at Z ROAS on $W spend"
- Cite placement names, dates, spend, ROAS, and investor counts together where available
- For Ad Network: include the placement name or article angle alongside the performance data
- Do not interpret why something happened. Do not recommend what to do. Just make the factual relationships clear.
- Each bullet must be a single self-contained data statement. Do not append additional commentary, rankings, or conclusions after the data fact. End the bullet when the data point is complete. Examples of what to remove: "— the highest-efficiency paid channel by ROAS in the period", "— a near-identical efficiency profile to Google Branded", "— the only paid channel in the period with spend but no conversions". These are editorial add-ons and should not appear. State the number and stop.
- Do not use em dashes anywhere in bullet points.

BANNED — never use in these four sections:
- Forward-looking language or recommendations of any kind
- Hedging words: suggests, indicating, signals, appears, likely, may, could, seems, implies, points to, reflects, demonstrates
- General statements without a cited metric: "the campaign performed well", "momentum is strong"
- Do not include Next Steps, actions, or recommendations here — that section is separate

NEXT STEPS:
This is the only section where directional recommendations and forward-looking language are permitted.
- Frame all next steps as advisory options: use "consider", "worth testing", "an opportunity exists to", "data supports exploring"
- Never use commands: no "kill", "cut", "move", "pause", "stop", "shift"
- Each bullet cites a specific metric and proposes a concrete change (budget shift %, placement to add, audience to test)
- Next steps read as recommendations from a trusted advisor, not orders

OUTPUT FORMAT — STRICT:
- Return only clean HTML using <p>, <ul>, <li>, <strong> tags. Do not use any markdown syntax — no #, ##, **, --, * characters, no markdown of any kind.
- Do not generate a Next Steps section. Your output ends after Audience & Creative Insights. Next Steps is handled separately by the report.
- Output exactly four sections in this order: OVERALL SUMMARY, KEY INSIGHTS, AD NETWORK, AUDIENCE & CREATIVE INSIGHTS. Nothing else — no extra sections, no horizontal rules, no dividers.

ADDITIONAL RULES:
- Never use the word "Partnerships" or "Partnership" as a section label or channel name. The channel is called "Ad Network." Individual placements are called "placements."
- Do not attribute creative performance to historical context or deadlines not present in the data. Only reference angles, formats, and outcomes visible in the placement data provided.
- No asterisks. No filler phrases like "it's worth noting" or "it's important to highlight."

Example rewrites for insights sections:
- Too flat: "Facebook Retargeting recorded 311% ROAS on $10,657 spend"
- Too advisory: "Retargeting suggests upstream audience warming"
- Right: "Facebook Retargeting delivered 311% ROAS on $10,657 spend — a 3.7X efficiency premium over Facebook Prospecting at 83% ROAS on $39,264 spend, with retargeting converting 12 investors versus prospecting's 16 on roughly 4X the spend"
- Right: "The Flyover State Package delivered 591% ROAS on $5,500 spend on 5/30 — the highest ROAS placement in the period"
- Right: "Twitter recorded $2,400 spend with zero funded investors — the only channel with no conversions in the period"

Example rewrites for Next Steps:
- "Pause Twitter retargeting" → "Twitter retargeting recorded zero conversions on $2,400 spend — worth evaluating whether to pause or refresh creative before the next cycle"
- "Move 20% of prospecting budget to retargeting" → "The 4.2X ROAS gap between retargeting and prospecting presents an opportunity to test a modest budget shift toward retargeting"`,
        accountId:   card.account.id,
        accountName: card.account.name,
        dateLabel,
        messages: [{ role: 'user', content: userContent }],
      }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const reader = res.body?.getReader();
    if (!reader) return;
    const dec = new TextDecoder();
    let acc = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      acc += dec.decode(value, { stream: true });
      // Post-process: replace "PARTNERSHIPS"/"Partnerships" used as a section header or
      // channel name with "AD NETWORK"/"Ad Network". Word-boundary match avoids touching
      // mid-sentence uses of "partnership" (lowercase, inside a clause).
      const processed = acc
        .replace(/\bPARTNERSHIPS\b/g, 'AD NETWORK')
        .replace(/\bPartnerships\b/g, 'Ad Network');
      setter(processed);
    }
  };

  const generateAI = async (pRows: PartnershipRow[]) => {
    if (aiAbortRef.current) aiAbortRef.current.abort();
    aiAbortRef.current = new AbortController();
    const { signal } = aiAbortRef.current;
    setAiLoading(true);
    setInsights('');
    setNextSteps('');
    insightsSeeded.current = false;
    nextStepsSeeded.current = false;
    if (insightsEditRef.current)  insightsEditRef.current.innerHTML  = '';
    if (nextStepsEditRef.current) nextStepsEditRef.current.innerHTML = '';

    const chLines = channels.length > 0
      ? 'Channel Breakdown:\n' + channels.map(c => {
          const roas = c.spend > 0 ? (c.fundedDollars / c.spend) * 100 : 0;
          return `  ${c.name}: spend ${fmtC(c.spend)}, ${c.funded} investors, ${fmtC(c.fundedDollars)} raised, ROAS ${fmtP(roas)}`;
        }).join('\n')
      : '';

    const filtered = filterPartnershipsByRange(pRows, dateRange, customStart, customEnd)
      .filter(r => r.spend > 0)
      .sort((a, b) => b.date.localeCompare(a.date));

    const partnerLines = filtered.length > 0
      ? 'Ad Network Placements:\n' + filtered.slice(0, 15).map(p =>
          `  ${p.date} | ${p.publisher}${p.placement ? ' — ' + p.placement : ''}: spend ${fmtC(p.spend)}, funded$ ${fmtC(p.fundedDollars)}, ROAS ${fmtP(p.roas)}`
        ).join('\n')
      : '';

    const ctx = [
      `Account: ${card.account.name}`,
      `Period: ${dateLabel}`,
      `Total Spend: ${fmtC(card.actualSpend)}`,
      `Total Funded $: ${fmtC(card.actualFunded)}`,
      `Funded ROAS: ${fmtP(card.actualRoas)}`,
      `Funded ROAS (Pixel): ${pixelRoas > 0 ? fmtP(pixelRoas) : 'N/A'}`,
      `Investors: ${card.actualFundedCount}`,
      chLines,
      partnerLines,
    ].filter(Boolean).join('\n');

    try {
      await stream(
        `Write a campaign performance summary for ${card.account.name} using this data:\n\n${ctx}\n\nReturn clean HTML only — no markdown, no #, no **, no --. Facts and specific numbers only. No hedging words. Do not include Next Steps. Output ends after Audience & Creative Insights.\n\nUse exactly this HTML structure:\n\n<p><strong>OVERALL SUMMARY</strong></p>\n<p>[2-3 sentences with specific spend, investor count, funded revenue, and ROAS figures. No interpretation.]</p>\n\n<p><strong>KEY INSIGHTS</strong></p>\n<ul>\n<li>[Specific data fact: channel, metric, number]</li>\n<li>[Specific data fact: channel, metric, number]</li>\n<li>[Specific data fact: channel, metric, number]</li>\n</ul>\n\n<p><strong>AD NETWORK</strong></p>\n<ul>\n<li>[Publisher — placement name, date, spend, ROAS — no interpretation]</li>\n<li>[Publisher — placement name, date, spend, ROAS — no interpretation]</li>\n</ul>\n\n<p><strong>AUDIENCE &amp; CREATIVE INSIGHTS</strong></p>\n<ul>\n<li>[Specific channel metric or data point as a fact]</li>\n<li>[Specific channel metric or data point as a fact]</li>\n</ul>`,
        setInsights,
        signal,
      );
      if (signal.aborted) return;
      await stream(
        `Based on this campaign data for ${card.account.name}:\n\n${ctx}\n\nReturn clean HTML only — no markdown, no #, no **, no --. Use exactly this HTML structure:\n\n<p><strong>NEXT STEPS</strong></p>\n<ul>\n<li>[Advisory recommendation citing a specific metric and proposing a concrete change]</li>\n<li>[Advisory recommendation]</li>\n<li>[Advisory recommendation]</li>\n</ul>\n\nEach step must cite a specific metric and propose a concrete change. Frame as advisory: use "consider", "worth testing", "an opportunity exists to". No commands.`,
        setNextSteps,
        signal,
      );
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setInsights(prev => prev || 'Failed to generate. Please try again.');
      }
    } finally {
      setAiLoading(false);
    }
  };

  // Auto-generate once partnerships have loaded
  useEffect(() => {
    if (partnershipsLoading || autoGenRef.current) return;
    autoGenRef.current = true;
    generateAI(partnerships);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [partnershipsLoading]);

  // Seed contenteditable divs with AI output once streaming finishes
  useEffect(() => {
    if (!aiLoading && insights && insightsEditRef.current && !insightsSeeded.current) {
      insightsEditRef.current.innerHTML = processAIOutput(insights);
      insightsSeeded.current = true;
    }
  }, [aiLoading, insights]);

  useEffect(() => {
    if (!aiLoading && nextSteps && nextStepsEditRef.current && !nextStepsSeeded.current) {
      nextStepsEditRef.current.innerHTML = processAIOutput(nextSteps);
      nextStepsSeeded.current = true;
    }
  }, [aiLoading, nextSteps]);

  // ── Export helpers ───────────────────────────────────────────────────────────

  const buildHTML = () => {
    if (!reportRef.current) return '';
    return [
      '<!DOCTYPE html>',
      '<html lang="en">',
      '<head>',
      '  <meta charset="UTF-8" />',
      '  <meta name="viewport" content="width=device-width,initial-scale=1.0" />',
      `  <title>Weekly Campaign Report — ${card.account.name}</title>`,
      PRINT_HEAD,
      '</head>',
      `<body><div class="wrapper">${reportRef.current.innerHTML.replace(/\s*contenteditable="[^"]*"/g, '')}</div></body>`,
      '</html>',
    ].join('\n');
  };

  const copyHTML = async () => {
    const html = buildHTML();
    if (!html) return;
    await navigator.clipboard.writeText(html);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const downloadPDF = () => {
    const html = buildHTML();
    if (!html) return;
    const win = window.open('', '_blank');
    if (!win) return;
    win.document.open();
    win.document.write(html);
    win.document.close();
    win.addEventListener('load', () => { win.focus(); win.print(); });
  };

  // ── Render ───────────────────────────────────────────────────────────────────

  return (
    <div className="fixed inset-0 z-50 flex flex-col" style={{ background: 'rgba(0,0,0,0.92)' }}>

      {/* Top bar — title + close */}
      <div className="flex-shrink-0 flex items-center justify-between px-5 py-3 bg-zinc-900 border-b border-zinc-700">
        <div className="flex items-center gap-3 min-w-0">
          <button
            onClick={onClose}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-white transition-colors flex-shrink-0"
            style={{ background: '#0891b2' }}
            onMouseOver={e => (e.currentTarget.style.background = '#0e7490')}
            onMouseOut={e => (e.currentTarget.style.background = '#0891b2')}
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M15 19l-7-7 7-7" />
            </svg>
            Back
          </button>
          <span className="text-white font-semibold text-sm truncate">{card.account.name} — Weekly Report</span>
          <span className="text-zinc-500 text-xs whitespace-nowrap hidden sm:inline">{dateStr} · {dateLabel}</span>
          {aiLoading && (
            <span className="text-xs text-violet-400 animate-pulse flex items-center gap-1.5">
              <svg className="w-3 h-3 animate-spin" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z"/>
              </svg>
              Generating AI…
            </span>
          )}
        </div>
        <button
          onClick={onClose}
          className="flex items-center justify-center w-8 h-8 rounded-lg bg-zinc-800 hover:bg-red-900/60 text-zinc-400 hover:text-red-300 transition-colors ml-3 flex-shrink-0"
          title="Close"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>

      {/* Report preview */}
      <div className="flex-1 overflow-y-auto py-8" style={{ background: '#f4f5f7' }}>
        <style>{TEMPLATE_CSS}</style>

        <div ref={reportRef} className="wrapper">

          {/* HEADER */}
          <div className="header">
            <div className="header-logo">DealMaker — Campaign Update</div>
            <h1>{card.account.name}</h1>
            <p className="meta">
              <span>Week of {dateStr}</span>
              <span>{dateLabel}</span>
            </p>
          </div>

          {/* STATUS BAR */}
          <div className="status-bar">
            <div className="status-item">
              <div className="label field-editable-dark" contentEditable suppressContentEditableWarning>Total Spend</div>
              <div className="value field-editable-dark" contentEditable suppressContentEditableWarning>{fmtC(card.actualSpend)}</div>
              {card.targetSpend > 0 && (
                <div className="goal field-editable-dark" style={{ color: pacingColor(spendPct) }} contentEditable suppressContentEditableWarning>
                  {spendPct.toFixed(0)}% of {fmtC(card.targetSpend)} goal
                </div>
              )}
            </div>
            <div className="status-item">
              <div className="label field-editable-dark" contentEditable suppressContentEditableWarning>Funded $</div>
              <div className="value field-editable-dark" contentEditable suppressContentEditableWarning>{fmtC(card.actualFunded)}</div>
              {card.targetFunded > 0 && (
                <div className="goal field-editable-dark" style={{ color: pacingColor(fundedPct) }} contentEditable suppressContentEditableWarning>
                  {fundedPct.toFixed(0)}% of {fmtC(card.targetFunded)} goal
                </div>
              )}
            </div>
            <div className="status-item">
              <div className="label field-editable-dark" contentEditable suppressContentEditableWarning>Funded ROAS</div>
              <div className="value field-editable-dark" style={{ color: card.actualSpend > 0 ? roasColor(card.actualRoas) : '#fff' }} contentEditable suppressContentEditableWarning>
                {card.actualSpend > 0 ? fmtP(card.actualRoas) : '—'}
              </div>
            </div>
            <div className="status-item">
              <div className="label field-editable-dark" contentEditable suppressContentEditableWarning>Funded ROAS (Pixel)</div>
              <div className="value field-editable-dark" style={{ color: pixelRoas > 0 ? roasColor(pixelRoas) : '#fff' }} contentEditable suppressContentEditableWarning>
                {pixelRoas > 0 ? fmtP(pixelRoas) : '—'}
              </div>
            </div>
          </div>

          {/* BODY */}
          <div className="body">

            {/* Campaign Insights — AI (editable after generation) */}
            <div className="callout">
              {insights && !aiLoading ? (
                <div
                  ref={insightsEditRef}
                  contentEditable
                  suppressContentEditableWarning
                  className="ai-editable"
                />
              ) : insights ? (
                <>
                  <div dangerouslySetInnerHTML={{ __html: processAIOutput(insights) }} />
                  <span className="ai-cursor" />
                </>
              ) : aiLoading ? (
                <div style={{ padding: '4px 0' }}>
                  <div style={{ height: 12, background: '#d1d5db', borderRadius: 4, width: '85%', marginBottom: 8, animation: 'pulse 1.5s ease-in-out infinite' }} />
                  <div style={{ height: 12, background: '#d1d5db', borderRadius: 4, width: '70%', marginBottom: 8, animation: 'pulse 1.5s ease-in-out infinite 0.15s' }} />
                  <div style={{ height: 12, background: '#d1d5db', borderRadius: 4, width: '90%', marginBottom: 8, animation: 'pulse 1.5s ease-in-out infinite 0.3s' }} />
                  <div style={{ height: 12, background: '#d1d5db', borderRadius: 4, width: '60%', animation: 'pulse 1.5s ease-in-out infinite 0.45s' }} />
                </div>
              ) : (
                <span className="ai-placeholder">AI insights will appear here momentarily.</span>
              )}
            </div>

            {/* 1. Channel Performance */}
            <div className="section">
              <div className="section-header">
                <div className="section-icon icon-blue">📊</div>
                <div>
                  <div className="section-title">Channel Performance</div>
                  <div className="section-subtitle">{dateLabel}</div>
                </div>
              </div>

              <div style={{ overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>
                <table className="channel-table" style={{ minWidth: 600 }}>
                  <thead>
                    <tr>
                      <th style={{ minWidth: 140 }}>Channel</th>
                      <th className="num">Spend</th>
                      <th className="num">Starts %</th>
                      <th className="num">Funded $</th>
                      <th className="num">Funded $ (Pixel)</th>
                      <th className="num">ROAS</th>
                      <th className="num">ROAS (Pixel)</th>
                      <th className="row-delete-cell" />
                    </tr>
                  </thead>
                  <tbody>
                    {channels.length > 0 ? channels.filter(c => !deletedChannels.has(c.name)).map(c => {
                      const roas    = c.spend > 0 ? (c.fundedDollars / c.spend) * 100 : 0;
                      const pixRoas = c.spend > 0 ? (c.pixelFundedDollars / c.spend) * 100 : 0;
                      const startsP = chTotals.starts > 0 ? (c.starts / chTotals.starts) * 100 : 0;
                      return (
                        <tr key={c.name} className="deletable-row">
                          <td className="field-editable" contentEditable suppressContentEditableWarning><span className="channel-badge" style={{ background: channelColor(c.name) }} />{c.name}</td>
                          {numCell(c.spend, fmtC)}
                          {numCell(startsP, fmtP)}
                          {numCell(c.fundedDollars, fmtC)}
                          {numCell(c.pixelFundedDollars, fmtC)}
                          {roasCell(roas)}
                          {roasCell(pixRoas)}
                          <td className="row-delete-cell">
                            <button className="row-delete-btn" title="Remove row" onClick={() => setDeletedChannels(prev => new Set([...prev, c.name]))}>×</button>
                          </td>
                        </tr>
                      );
                    }) : (
                      <tr>
                        <td colSpan={7} style={{ textAlign: 'center', color: '#8a94a6', fontStyle: 'italic', fontSize: 12 }}>
                          No channel data for this period.
                        </td>
                      </tr>
                    )}
                    {partnershipAgg && !deletedChannels.has('__adnetwork__') && (
                      <tr className="deletable-row">
                        <td className="field-editable" contentEditable suppressContentEditableWarning><span className="channel-badge" style={{ background: '#0891b2' }} />Ad Network</td>
                        {numCell(partnershipAgg.spend, fmtC)}
                        <Dash />
                        {numCell(partnershipAgg.fundedDollars, fmtC)}
                        <Dash />
                        {roasCell(partnershipAgg.roas)}
                        <Dash />
                        <td className="row-delete-cell">
                          <button className="row-delete-btn" title="Remove row" onClick={() => setDeletedChannels(prev => new Set([...prev, '__adnetwork__']))}>×</button>
                        </td>
                      </tr>
                    )}
                    <tr style={{ backgroundColor: '#f4f5f7', fontWeight: 700 }}>
                      <td className="field-editable" style={{ fontWeight: 700 }} contentEditable suppressContentEditableWarning>Total</td>
                      <td className="num field-editable" contentEditable suppressContentEditableWarning>{fmtC(card.actualSpend)}</td>
                      <td className="num field-editable" contentEditable suppressContentEditableWarning>100%</td>
                      <td className="num field-editable" contentEditable suppressContentEditableWarning>{fmtC(card.actualFunded)}</td>
                      {numCell(pixelFundedDollars, fmtC)}
                      <td className="num field-editable" style={{ color: roasColor(card.actualRoas), fontWeight: 700 }} contentEditable suppressContentEditableWarning>{fmtP(card.actualRoas)}</td>
                      {numCell(pixelRoas, fmtP)}
                      <td className="row-delete-cell" />
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

            <div className="divider" />

            {/* 2. Ad Network Performance */}
            <div className="section">
              <div className="section-header">
                <div className="section-icon icon-blue">📧</div>
                <div>
                  <div className="section-title">Ad Network Performance</div>
                  <div className="section-subtitle">Ad Network Placements — {dateLabel}</div>
                </div>
              </div>

              {partnershipsLoading ? (
                <div className="callout muted">Loading placement data…</div>
              ) : filteredPartnerships.length === 0 ? (
                <div className="callout muted">No placements in this date range.</div>
              ) : (
                <>
                  <div style={{ overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>
                    <table className="channel-table" style={{ minWidth: 480 }}>
                      <thead>
                        <tr>
                          <th>Date</th>
                          <th>Placement</th>
                          <th className="num">Spend</th>
                          <th className="num">Funded $</th>
                          <th className="num">ROAS</th>
                          <th></th>
                          <th className="row-delete-cell" />
                        </tr>
                      </thead>
                      <tbody>
                        {filteredPartnerships.slice(0, 20).filter((_, i) => !deletedAdNetworkIdxs.has(i)).map((p, i) => {
                          const caRow = lookupCaRow(p);
                          const pdfUrl = caRow?.pdfUrl || p.previewUrl || '';
                          const origIdx = filteredPartnerships.indexOf(p);
                          return (
                            <tr key={i} className="deletable-row">
                              <td className="field-editable" style={{ whiteSpace: 'nowrap', color: '#6b7280', fontSize: 11 }} contentEditable suppressContentEditableWarning>{p.date}</td>
                              <td className="field-editable" style={{ fontSize: 12 }} contentEditable suppressContentEditableWarning>
                                <span style={{ fontWeight: 600 }}>{p.publisher || '—'}</span>
                                {p.placement ? <span style={{ color: '#6b7280' }}> · {p.placement}</span> : null}
                              </td>
                              {numCell(p.spend, fmtC)}
                              {numCell(p.fundedDollars, fmtC)}
                              {p.roas > 0 && !p.roasDataIncomplete
                                ? <td className="num field-editable" style={{ color: roasColor(p.roas), fontWeight: 600 }} contentEditable suppressContentEditableWarning>{fmtP(p.roas)}</td>
                                : <Dash />
                              }
                              <td style={{ textAlign: 'right', paddingLeft: 4 }}>
                                {pdfUrl
                                  ? <a href={pdfUrl} target="_blank" rel="noreferrer" className="pdf-btn">View PDF</a>
                                  : null}
                              </td>
                              <td className="row-delete-cell">
                                <button className="row-delete-btn" title="Remove row" onClick={() => setDeletedAdNetworkIdxs(prev => new Set([...prev, origIdx]))}>×</button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  {filteredPartnerships.length > 20 && (
                    <p style={{ fontSize: 11, color: '#8a94a6', marginTop: 6 }}>
                      Showing 20 of {filteredPartnerships.length} placements.
                    </p>
                  )}
                </>
              )}
            </div>

            <div className="divider" />

            {/* 3. Pending Issuer Review */}
            <div className="section">
              <div className="section-header">
                <div className="section-icon icon-red">🔴</div>
                <div>
                  <div className="section-title">Pending Issuer Review</div>
                  <div className="section-subtitle">Items waiting on your approval or feedback</div>
                </div>
              </div>
              {assetsLoading ? (
                <div className="callout muted">Loading…</div>
              ) : assets.length === 0 ? (
                <div className="callout muted" style={{ borderColor: '#86efac', background: '#f0fdf4', color: '#166534' }}>
                  Nothing pending — all items are up to date.
                </div>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table className="channel-table">
                    <thead>
                      <tr>
                        <th>Item</th>
                        <th>Category</th>
                        <th>Due Date</th>
                      </tr>
                    </thead>
                    <tbody>
                      {assets.map((a, i) => (
                        <tr key={i}>
                          <td className="field-editable" contentEditable suppressContentEditableWarning>
                            {isUrl(a.item)
                              ? <>
                                  <a href={a.item} target="_blank" rel="noreferrer" className="review-link">Review Link</a>
                                  <button
                                    contentEditable={false}
                                    onMouseDown={e => { e.preventDefault(); window.open(a.item, '_blank', 'noreferrer'); }}
                                    title="Open link"
                                    style={{ marginLeft: 6, fontSize: 10, padding: '1px 5px', borderRadius: 3, border: '1px solid #2563eb', background: 'transparent', color: '#2563eb', cursor: 'pointer', verticalAlign: 'middle' }}
                                  >↗</button>
                                </>
                              : a.item || '—'}
                          </td>
                          <td className="field-editable" style={{ color: '#6b7280', fontSize: 12 }} contentEditable suppressContentEditableWarning>{a.category || '—'}</td>
                          <td className="field-editable" style={{ whiteSpace: 'nowrap', fontSize: 12 }} contentEditable suppressContentEditableWarning>{a.dueDate || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="divider" />

            {/* 4. Active Tests */}
            <div className="section">
              <div className="section-header">
                <div className="section-icon icon-purple">🧪</div>
                <div>
                  <div className="section-title">Active Tests</div>
                  <div className="section-subtitle">What we&apos;re learning and early signals</div>
                </div>
              </div>
              <div
                contentEditable
                suppressContentEditableWarning
                className="active-tests-editable"
                data-placeholder="Click to add active tests — e.g. Testing Flyover State Package vs Main Sponsor format on 5/30 send..."
              />
            </div>

            <div className="divider" />

            {/* 5. Next Steps — AI */}
            <div className="section">
              <div className="section-header">
                <div className="section-icon icon-green">✅</div>
                <div>
                  <div className="section-title">Next Steps</div>
                  <div className="section-subtitle">What&apos;s happening over the next 7–14 days</div>
                </div>
              </div>
              <div className="callout">
                {nextSteps && !aiLoading ? (
                  <div
                    ref={nextStepsEditRef}
                    contentEditable
                    suppressContentEditableWarning
                    className="ai-editable"
                  />
                ) : nextSteps ? (
                  <>
                    <div dangerouslySetInnerHTML={{ __html: processAIOutput(nextSteps) }} />
                    <span className="ai-cursor" />
                  </>
                ) : (
                  <span className="ai-placeholder">
                    {aiLoading ? <><span className="ai-cursor" /> Generating next steps…</> : 'AI next steps will appear here momentarily.'}
                  </span>
                )}
              </div>
            </div>


          </div>{/* /.body */}

          {/* FOOTER */}
          <div className="footer">
            <p>Questions about this report? Reply to this email or reach your strategy lead directly.</p>
            <p><strong>[Strategy Lead Name]</strong> &bull; <a href="mailto:lead@dealmaker.tech">[lead@dealmaker.tech]</a></p>
            <p style={{ marginTop: 10, color: '#c4c9d4', fontSize: 10 }}>DealMaker Securities</p>
          </div>

        </div>{/* /.wrapper */}
      </div>

      {/* Fixed footer — action buttons */}
      <div className="flex-shrink-0 flex items-center justify-between px-5 py-3 bg-zinc-900 border-t border-zinc-700">
        <span className="text-xs text-zinc-500">{dateStr} · {dateLabel}</span>
        <div className="flex items-center gap-2">
          <button
            onClick={copyHTML}
            className={`text-xs px-4 py-2 rounded-lg font-medium transition-colors ${
              copied ? 'bg-green-700 text-white' : 'bg-zinc-700 hover:bg-zinc-600 text-zinc-200'
            }`}
          >
            {copied ? '✓ Copied!' : 'Copy HTML'}
          </button>
          <button
            onClick={downloadPDF}
            className="text-xs px-4 py-2 rounded-lg font-semibold bg-sky-600 hover:bg-sky-500 text-white transition-colors"
          >
            Download PDF
          </button>
        </div>
      </div>

    </div>
  );
}
