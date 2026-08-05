const SAFE_PROTOCOLS = new Set(['http:', 'https:']);

/**
 * Returns the URL, normalized, when it parses as an absolute http(s) URL.
 * Returns undefined for anything else.
 *
 * Use this on every `href` / `window.open` sink fed by spreadsheet data. The
 * PDF and review links in this app come from Google Sheets cells, so a cell
 * containing `javascript:alert(1)` or `data:text/html,...` would otherwise
 * execute in our origin as soon as a user clicks the link.
 *
 * Returning `parsed.href` rather than the caller's string is deliberate: it
 * strips leading/trailing whitespace that browsers ignore when resolving a URL
 * but that a naive prefix check would not, so there is no gap between what was
 * validated and what is rendered.
 *
 * Note: Snyk Code does not recognize this as a sanitizer, so the call sites
 * still report javascript/DOMXSS and javascript/OR. Those are false positives.
 * They cannot be suppressed from `.snyk` — Snyk Code ignores are platform-side
 * (Consistent Ignores) — so they have to be ignored in the Snyk UI.
 */
export function safeExternalUrl(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url.trim());
    return SAFE_PROTOCOLS.has(parsed.protocol) ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}
