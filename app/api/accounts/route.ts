import { AD_ACCOUNTS } from '@/lib/accounts';
import { fetchRecentSpendByPortal } from '@/lib/looker';

export const runtime = 'nodejs';

// Resolves the top-spending accounts (last 7 days — the same window as the "Last 7d" range
// elsewhere in the app), ranked highest first. Placement Performance uses this to prioritize
// its "pick an issuer" quick-select buttons toward the accounts with active current spend,
// rather than an arbitrary alphabetical slice.
export async function GET() {
  let topSpendAccountIds: string[] = [];
  try {
    const spendByPortal = await fetchRecentSpendByPortal(7);
    topSpendAccountIds = spendByPortal
      .sort((a, b) => b.spend - a.spend)
      .map(row => AD_ACCOUNTS.find(a => a.portalId === row.portalId)?.id)
      .filter((id): id is string => Boolean(id))
      .slice(0, 8);
  } catch (err) {
    console.warn('[accounts] top-spend-issuer lookup skipped (Looker error):', err instanceof Error ? err.message : err);
  }

  return Response.json({ accounts: AD_ACCOUNTS, topSpendAccountIds }, {
    headers: { 'Cache-Control': 'no-store' },
  });
}
