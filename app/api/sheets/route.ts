import { NextRequest, NextResponse } from 'next/server';
import { AD_ACCOUNTS } from '@/lib/accounts';
import { fetchDailyPacingData, fetchForecastData, fetchGeoData, fetchAgeData, groupLookerDailyRows } from '@/lib/looker';
import type { SheetRow, SheetMetrics } from '@/lib/sheets';
import { isDemoMode } from '@/lib/demo';
import { getDemoSheetsData } from '@/lib/demoData';

export const runtime = 'nodejs';
export const maxDuration = 60;

// Module-level last-known-good cache — survives across requests on a warm instance
const lastKnownGood = new Map<string, unknown>();

function emptyMetrics(): SheetMetrics {
  return { spend: 0, traffic: 0, starts: 0, tofu: 0, tofuDollars: 0, funded: 0, fundedDollars: 0, pixelFundedDollars: 0, pixelFunded: 0 };
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export async function GET(req: NextRequest) {
  if (isDemoMode) {
    const accountId = req.nextUrl.searchParams.get('accountId') ?? '';
    return NextResponse.json(getDemoSheetsData(accountId), { headers: { 'Cache-Control': 'no-store' } });
  }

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

    const dailyRows = groupLookerDailyRows(rawDailyRows);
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
