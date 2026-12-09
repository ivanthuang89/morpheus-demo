import { NextRequest } from 'next/server';
import { AD_ACCOUNTS, stripIssuerSuffix } from '@/lib/accounts';
import { fetchRecentSpendByPortal, fetchActiveIssuerPortals, fetchIssuerPortalByName } from '@/lib/looker';
import { isDemoMode } from '@/lib/demo';
import { DEMO_ISSUERS } from '@/lib/demoData';
import type { AccountConfig } from '@/lib/sheets';

export const runtime = 'nodejs';

type Account = (typeof AD_ACCOUNTS)[number];

const ACTIVITY_WINDOW_DAYS = 182; // ~6 months — see fetchActiveIssuerPortals

function syntheticAccount(portalId: string, portalName: string): Account {
  return {
    id: `portal_${portalId}`,
    name: stripIssuerSuffix(portalName),
    portalId,
    sheetId: '',
    partnershipsSheetId: '',
    assetTrackerSheetId: '',
    slackChannelId: '',
    keyDates: { period1: '', period2: '', period3: '', endDate: '' },
  };
}

// The issuer LIST is Looker-driven (scoped to the activity window above); the registry in
// lib/accounts.ts supplies METADATA only (Slack channel, sheet IDs, key dates) when a portalId
// match exists — it no longer gates which issuers are selectable. An issuer with no registry
// entry still appears, just without those extra fields (features that need them degrade
// gracefully rather than erroring — see slack/digest, which already skips accounts with no
// slackChannelId).
export async function GET(req: NextRequest) {
  console.log('[accounts] DEMO_MODE:', process.env.DEMO_MODE);

  if (isDemoMode) {
    const demoAccounts: AccountConfig[] = DEMO_ISSUERS.map(i => ({
      id: i.id,
      name: i.name,
      portalId: i.portalId,
      sheetId: '',
      partnershipsSheetId: '',
      assetTrackerSheetId: '',
      keyDates: { period1: '', period2: '', period3: '', endDate: '' },
    }));
    // Top spend = highest scaleMult issuers
    const topIds = [...DEMO_ISSUERS].sort((a, b) => b.scaleMult - a.scaleMult).slice(0, 5).map(i => i.id);
    return Response.json({ accounts: demoAccounts, topSpendAccountIds: topIds }, {
      headers: { 'Cache-Control': 'no-store' },
    });
  }

  const registryByPortalId = new Map(AD_ACCOUNTS.filter(a => a.portalId).map(a => [a.portalId as string, a]));

  let accounts: Account[];
  try {
    const active = await fetchActiveIssuerPortals(ACTIVITY_WINDOW_DAYS);
    accounts = active.length > 0
      ? active.map(({ portalId, portalName }) => registryByPortalId.get(portalId) ?? syntheticAccount(portalId, portalName))
      : AD_ACCOUNTS; // Looker returned nothing (unexpected) — fail safe to the static registry
  } catch (err) {
    console.warn('[accounts] Looker active-issuer lookup failed, falling back to static registry:', err instanceof Error ? err.message : err);
    accounts = AD_ACCOUNTS;
  }

  // Deep-link fallback: an explicit ?issuer= lookup for an issuer dormant beyond the activity
  // window (e.g. an old shared Placement Performance link). The window still applies to the
  // default list above, but a direct name match here keeps that link from silently breaking.
  const issuerParam = req.nextUrl.searchParams.get('issuer');
  if (issuerParam) {
    const needle = issuerParam.trim().toLowerCase();
    const alreadyIncluded = accounts.some(a => a.name.trim().toLowerCase() === needle);
    if (!alreadyIncluded) {
      try {
        const match = await fetchIssuerPortalByName(issuerParam);
        if (match) {
          accounts = [...accounts, registryByPortalId.get(match.portalId) ?? syntheticAccount(match.portalId, match.portalName)];
        }
      } catch (err) {
        console.warn('[accounts] deep-link issuer lookup failed:', err instanceof Error ? err.message : err);
      }
    }
  }

  // Resolves the top-spending accounts (last 7 days — the same window as the "Last 7d" range
  // elsewhere in the app), ranked highest first, against the full merged list above (not just
  // the static registry) — so a Looker-discovered issuer with no registry entry can still show
  // up as a top spender. Placement Performance uses this to prioritize its "pick an issuer"
  // quick-select buttons toward accounts with active current spend, rather than an arbitrary
  // alphabetical slice.
  let topSpendAccountIds: string[] = [];
  try {
    const spendByPortal = await fetchRecentSpendByPortal(7);
    const idByPortalId = new Map(accounts.filter(a => a.portalId).map(a => [a.portalId as string, a.id]));
    topSpendAccountIds = spendByPortal
      .sort((a, b) => b.spend - a.spend)
      .map(row => idByPortalId.get(row.portalId))
      .filter((id): id is string => Boolean(id))
      .slice(0, 8);
  } catch (err) {
    console.warn('[accounts] top-spend-issuer lookup skipped (Looker error):', err instanceof Error ? err.message : err);
  }

  return Response.json({ accounts, topSpendAccountIds }, {
    headers: { 'Cache-Control': 'no-store' },
  });
}
