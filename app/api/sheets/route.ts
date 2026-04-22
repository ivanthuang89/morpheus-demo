import { NextRequest, NextResponse } from 'next/server';
import { AD_ACCOUNTS } from '@/lib/accounts';
import { fetchDailyPacingData, fetchForecastData, fetchGeoData, fetchAgeData } from '@/lib/looker';
import type { LookerDailyRow } from '@/lib/looker';
import type { SheetRow, SheetMetrics } from '@/lib/sheets';

export const runtime = 'nodejs';
export const maxDuration = 60;

// Module-level last-known-good cache — survives across requests on a warm instance
const lastKnownGood = new Map<string, unknown>();

function emptyMetrics(): SheetMetrics {
  return { spend: 0, traffic: 0, starts: 0, tofu: 0, tofuDollars: 0, funded: 0, fundedDollars: 0, pixelFundedDollars: 0 };
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function metricsFromRow(r: LookerDailyRow): SheetMetrics {
  return {
    spend:              r.spend,
    traffic:            r.traffic,
    starts:             r.starts,
    tofu:               r.tofu,
    tofuDollars:        r.tofuDollars,
    funded:             r.funded,
    fundedDollars:      r.fundedDollars,
    pixelFundedDollars: r.pixelFundedDollars,
  };
}

function addMetrics(a: SheetMetrics, b: SheetMetrics): SheetMetrics {
  return {
    spend:              a.spend + b.spend,
    traffic:            a.traffic + b.traffic,
    starts:             a.starts + b.starts,
    tofu:               a.tofu + b.tofu,
    tofuDollars:        a.tofuDollars + b.tofuDollars,
    funded:             a.funded + b.funded,
    fundedDollars:      a.fundedDollars + b.fundedDollars,
    pixelFundedDollars: a.pixelFundedDollars + b.pixelFundedDollars,
  };
}

// Derives the channel card name from the two Looker dimension fields.
// Returns null for the Totals row (both fields empty/null).
// Returns '__skip__' for rows that should be dropped entirely.
function resolveChannelName(r: LookerDailyRow): string | null | '__skip__' {
  const mf = r.marketingFunnel.trim();
  const ch = r.channel.trim();

  if (!mf && !ch) return null;  // Totals row → actuals

  // Non-paid channels: resolve by channel name regardless of marketing funnel.
  // These channels don't have funnel sub-rows so must be handled BEFORE the
  // __skip__ guard (which would otherwise drop them when mf is empty).
  if (ch === 'Email')    return 'Email';
  if (ch === 'Direct')   return 'Direct';
  if (ch === 'Other')    return 'Other';
  if (ch === 'Referral') return 'Referral';
  if (ch === 'Organic')  return 'Organic';

  // Merge all Partnership/* combos into a single "Partnerships" card (paid)
  if (ch.startsWith('Partnership')) return 'Partnerships';

  // Skip standalone channel-only rows where the channel already appears
  // broken out by funnel (e.g. bare "Facebook" duplicates "Facebook Prospecting")
  if (ch && !mf) return '__skip__';

  // Handle mf-only rows (ch is empty) — Looker sometimes returns these
  if (!ch) {
    if (mf === 'Email')                return 'Email';
    if (mf === 'Direct')               return 'Direct';
    if (mf === 'Other')                return 'Other';
    if (['Referral', 'Referral Retargeting'].includes(mf))                         return 'Referral';
    if (['Organic', 'Organic Prospecting', 'Organic Retargeting'].includes(mf))    return 'Organic';
    if (mf.startsWith('Partnership'))  return 'Partnerships';
  }

  const combined = `${ch} ${mf}`.trim();
  return combined;
}

function groupDailyRows(rawRows: LookerDailyRow[]): SheetRow[] {
  const uniqueCombos = [...new Set(rawRows.map(r => {
    const name = resolveChannelName(r);
    if (name === null) return '(Totals)';
    if (name === '__skip__') return '(skipped)';
    return name;
  }))].sort();
  console.log('[sheets/route] Looker channel+marketing_funnel combinations:', uniqueCombos);

  // Group by date
  const byDate = new Map<string, { actuals: SheetMetrics; channels: Record<string, SheetMetrics> }>();

  for (const r of rawRows) {
    if (!byDate.has(r.date)) {
      byDate.set(r.date, { actuals: emptyMetrics(), channels: {} });
    }
    const entry = byDate.get(r.date)!;
    const cardName = resolveChannelName(r);

    if (cardName === '__skip__') continue;   // drop bare channel-only rows

    if (cardName === null) {
      // Totals row — use as actuals for Overview card
      entry.actuals = addMetrics(entry.actuals, metricsFromRow(r));
    } else {
      entry.channels[cardName] = addMetrics(
        entry.channels[cardName] ?? emptyMetrics(),
        metricsFromRow(r),
      );
    }
  }

  // If no totals rows came back, compute actuals as sum of all channels
  const result: SheetRow[] = [];
  for (const [date, entry] of byDate) {
    let actuals = entry.actuals;
    if (actuals.spend === 0 && Object.keys(entry.channels).length > 0) {
      actuals = Object.values(entry.channels).reduce(addMetrics, emptyMetrics());
    }
    result.push({ date, actuals, forecast: emptyMetrics(), snapshot: emptyMetrics(), channels: entry.channels });
  }

  return result.sort((a, b) => a.date.localeCompare(b.date));
}

export async function GET(req: NextRequest) {
  const accountId = req.nextUrl.searchParams.get('accountId') ?? '';
  const account = AD_ACCOUNTS.find(a => a.id === accountId);

  if (!account) {
    console.error(`[sheets/route] no account found for accountId="${accountId}"`);
    return NextResponse.json(
      { error: `No account configured for id "${accountId}"` },
      { status: 404 },
    );
  }

  const portalId = account.portalId;
  if (!portalId) {
    console.error(`[sheets/route] no portalId for account "${account.name}" (${accountId})`);
    return NextResponse.json(
      { error: `No portalId configured for account "${account.name}"` },
      { status: 404 },
    );
  }

  const cacheKey = `looker:${portalId}`;
  console.log(`[sheets/route] Looker fetch — account="${account.name}" portalId="${portalId}"`);

  try {
    const today = new Date();
    const dailyStart = '2025-01-01';
    const dailyEnd = isoDate(today);
    const forecastEnd = isoDate(new Date(today.getTime() + 180 * 86400000)); // 6 months forward

    const [rawDailyRows, forecastRows, geoRows, ageRows] = await Promise.all([
      fetchDailyPacingData(portalId, dailyStart, dailyEnd),
      fetchForecastData(portalId, dailyStart, forecastEnd),
      fetchGeoData(portalId),
      fetchAgeData(portalId),
    ]);

    const dailyRows = groupDailyRows(rawDailyRows);
    console.log(`[sheets/route] Looker result — daily=${dailyRows.length} forecast=${forecastRows.length} geo=${geoRows.length} age=${ageRows.length}`);

    // Build forecast tab rows: merge daily actuals + forecast targets by date
    // PacingTab reads r.actuals.spend (actual) and r.snapshot.spend (target) from these rows
    const actualsMap = new Map<string, SheetMetrics>(dailyRows.map(r => [r.date, r.actuals]));
    const snapshotMap = new Map<string, { spend: number; funded: number; fundedDollars: number }>(
      forecastRows.map(r => [r.date, r.snapshot]),
    );
    const allDates = new Set([...actualsMap.keys(), ...snapshotMap.keys()]);

    const forecastData: SheetRow[] = Array.from(allDates)
      .sort()
      .map(date => {
        const actuals = actualsMap.get(date) ?? emptyMetrics();
        const snap = snapshotMap.get(date);
        const snapshot: SheetMetrics = snap
          ? { ...emptyMetrics(), spend: snap.spend, funded: snap.funded, fundedDollars: snap.fundedDollars }
          : emptyMetrics();
        return { date, actuals, forecast: emptyMetrics(), snapshot, channels: {} };
      })
      .filter(r => r.actuals.spend > 0 || r.snapshot.spend > 0 || r.snapshot.fundedDollars > 0);

    const data = { daily: dailyRows, forecast: forecastData, geo: geoRows, age: ageRows };
    lastKnownGood.set(cacheKey, data);

    return NextResponse.json(data, {
      headers: {
        'Cache-Control': 'public, s-maxage=1800, stale-while-revalidate=3600',
        'X-Cache': 'fresh',
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[sheets/route] Looker fetch FAILED for account="${account.name}" portalId="${portalId}": ${msg}`);

    const stale = lastKnownGood.get(cacheKey);
    if (stale) {
      console.warn(`[sheets/route] returning stale data for portalId="${portalId}"`);
      return NextResponse.json(stale, {
        headers: {
          'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=3600',
          'X-Cache': 'stale',
        },
      });
    }

    return NextResponse.json({
      error: 'Looker fetch failed',
      details: msg,
      stack: (err instanceof Error ? err.stack ?? '' : '').split('\n').slice(0, 5).join(' | '),
    }, { status: 500 });
  }
}
