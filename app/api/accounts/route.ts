import { AD_ACCOUNTS } from '@/lib/accounts';
import { fetchNewsletterData } from '@/lib/looker';

export const runtime = 'nodejs';

// Also resolves which account had the most recent placement (across ALL portals, one
// capped Looker call) so Placement Performance can default to it instead of landing on
// a blank "select an issuer" wall. isoDate is "YYYY-MM-DD", so plain string comparison
// sorts correctly without parsing.
export async function GET() {
  let mostRecentAccountId: string | null = null;
  try {
    const rows = await fetchNewsletterData();
    let latest: { isoDate: string; portalId: string } | null = null;
    for (const r of rows) {
      if (!r.portalId || !r.isoDate) continue;
      if (!latest || r.isoDate > latest.isoDate) latest = { isoDate: r.isoDate, portalId: r.portalId };
    }
    if (latest) {
      mostRecentAccountId = AD_ACCOUNTS.find(a => a.portalId === latest!.portalId)?.id ?? null;
    }
  } catch (err) {
    console.warn('[accounts] most-recent-issuer lookup skipped (Looker error):', err instanceof Error ? err.message : err);
  }

  return Response.json({ accounts: AD_ACCOUNTS, mostRecentAccountId }, {
    headers: { 'Cache-Control': 'no-store' },
  });
}
