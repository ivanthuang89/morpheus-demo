// Strips a leading duplicate of the headline from captured article text — display only.
// The Content Analysis sheet/pipeline are untouched; this only changes what gets rendered.
// Captured creative often repeats its own headline inline (sometimes after a sponsor label
// like "In partnership with X"), which then shows twice once the UI also renders the
// headline as the card's bold title. Only strips a match within roughly the first 150
// characters of the text — a later, coincidental repeat of the same words mid-article is
// left alone, since that's not the duplicate-title bug this is fixing.

const HEADLINE_DEDUPE_WINDOW = 150;

function normalizeForMatch(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

// Builds a normalized (lowercase, non-alnum collapsed to single spaces) version of `s`,
// alongside a same-length map back to each normalized character's original index — lets a
// match found in the normalized string be sliced out of the original, punctuation and all.
function buildNormalizedWindow(s: string): { norm: string; map: number[] } {
  let norm = '';
  const map: number[] = [];
  let pendingSpace = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (/[a-zA-Z0-9]/.test(ch)) {
      if (pendingSpace && norm.length > 0) {
        norm += ' ';
        map.push(i);
        pendingSpace = false;
      }
      norm += ch.toLowerCase();
      map.push(i);
    } else {
      pendingSpace = true;
    }
  }
  return { norm, map };
}

export function stripDuplicateHeadline(headline: string | undefined, articleText: string): string {
  const text = articleText ?? '';
  const trimmedHeadline = (headline ?? '').trim();
  if (!text || !trimmedHeadline || trimmedHeadline === '—') return articleText;

  const normHeadline = normalizeForMatch(trimmedHeadline);
  // Too short/generic to safely match without risking a false-positive strip elsewhere.
  if (normHeadline.length < 8) return articleText;

  // Window covers the first ~150 chars plus enough slack for the headline itself to fully
  // appear even if it starts right at the edge of that range.
  const windowLen = Math.min(text.length, HEADLINE_DEDUPE_WINDOW + trimmedHeadline.length);
  const { norm, map } = buildNormalizedWindow(text.slice(0, windowLen));

  const idx = norm.indexOf(normHeadline);
  if (idx === -1) return articleText; // doesn't appear near the start — leave untouched

  const rawStart = map[idx];
  if (rawStart > HEADLINE_DEDUPE_WINDOW) return articleText;

  const rawEnd = map[idx + normHeadline.length - 1] + 1;
  const before = text.slice(0, rawStart).trimEnd();
  const after  = text.slice(rawEnd).trimStart();

  if (!before) return after; // headline was the very start, no sponsor label to keep
  const endsWithPunctuation = /[.!?:]$/.test(before);
  if (!after) return endsWithPunctuation ? before : `${before}.`;
  return endsWithPunctuation ? `${before} ${after}` : `${before}. ${after}`;
}
