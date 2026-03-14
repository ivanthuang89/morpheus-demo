import { NextRequest } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';
import { KeyDates } from '@/lib/accounts';
import { parseAdSetName, parseAdName } from '@/lib/parseData';
import { fetchSheetsData } from '@/lib/sheets';

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

export async function POST(req: NextRequest) {
  if (!process.env.ANTHROPIC_API_KEY) {
    return new Response(JSON.stringify({ error: 'ANTHROPIC_API_KEY not configured' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const { adSets, ads, thresholds, keyDates, clientContext, accountName, dateLabel, userPreferences, dateRange: clientDateRange } = await req.json();

    if (!adSets || !Array.isArray(adSets)) {
      return new Response(JSON.stringify({ error: 'Invalid data' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Build key dates context
    let keyDatesStr = '';
    if (keyDates) {
      const kd = keyDates as KeyDates;
      const today = new Date(); today.setHours(0, 0, 0, 0);
      const entries = [
        { label: 'Period 1', value: kd.period1 },
        { label: 'Period 2', value: kd.period2 },
        { label: 'Period 3', value: kd.period3 },
        { label: 'End Date', value: kd.endDate },
      ];
      const parts = entries.map(({ label, value }) => {
        if (!value) return `${label}: not set`;
        const d = new Date(value + 'T00:00:00');
        const days = Math.ceil((d.getTime() - today.getTime()) / 86400000);
        return days >= 0 ? `${label}: ${value} (${days} days remaining)` : `${label}: ${value} (passed)`;
      });
      keyDatesStr = `\nKey campaign dates: ${parts.join(', ')}`;
    }

    // Filter out low-spend ad sets for action generation (keep in ground truth)
    const actionableAdSets = adSets.filter((r: Record<string, unknown>) => ((r.spend as number) || 0) >= 500);

    // All actionable ad sets sorted by spend — no row cap
    const sorted = [...actionableAdSets].sort(
      (a: Record<string, unknown>, b: Record<string, unknown>) => (b.spend as number) - (a.spend as number)
    );

    const adSetDataStr = sorted.map((r: Record<string, unknown>) => {
      const roas = ((r.roas as number) * 100).toFixed(0);
      const cpa = (r.cpa as number) > 0 ? `$${(r.cpa as number).toFixed(0)}` : 'N/A';
      return `- ${parseAdSetName(r.adSetName as string)} | ${r.funnel} | spend $${(r.spend as number).toFixed(0)} | ROAS ${roas}% | CPA ${cpa} | purchases ${r.purchases} | outcome: ${r.outcome}`;
    }).join('\n');

    // Ad-level data section (optional)
    let adLevelSection = '';
    if (ads && Array.isArray(ads) && ads.length > 0) {
      const sortedAds = [...ads].sort(
        (a: Record<string, unknown>, b: Record<string, unknown>) => (b.spend as number) - (a.spend as number)
      );
      const adDataStr = sortedAds.map((r: Record<string, unknown>) => {
        const roas = ((r.roas as number) * 100).toFixed(0);
        const cpa = (r.cpa as number) > 0 ? `$${(r.cpa as number).toFixed(0)}` : 'N/A';
        const ctr = r.ctr ? `${((r.ctr as number) * 100).toFixed(2)}% CTR` : '';
        return `- "${r.adName ? parseAdName(r.adName as string) : parseAdSetName(r.adSetName as string)}" (in ad set: ${parseAdSetName(r.adSetName as string)}) | spend $${(r.spend as number).toFixed(0)} | ROAS ${roas}% | CPA ${cpa} | purchases ${r.purchases}${ctr ? ` | ${ctr}` : ''}`;
      }).join('\n');
      adLevelSection = `\n\nAD LEVEL DATA (${sortedAds.length} individual ads by spend):\n${adDataStr}`;
    }

    // Compute authoritative totals
    const totalSpend     = adSets.reduce((s: number, r: Record<string, unknown>) => s + ((r.spend as number) || 0), 0);
    const totalRevenue   = adSets.reduce((s: number, r: Record<string, unknown>) => s + ((r.revenue as number) || 0), 0);
    const totalPurchases = adSets.reduce((s: number, r: Record<string, unknown>) => s + ((r.purchases as number) || 0), 0);
    const overallRoas    = totalSpend > 0 ? (totalRevenue / totalSpend) * 100 : 0;

    const groundTruthLines = [
      dateLabel   ? `Date range: ${dateLabel}` : null,
      accountName ? `Account: ${accountName}` : null,
      `Total ad sets: ${adSets.length}`,
      `Total spend: $${Math.round(totalSpend).toLocaleString('en-US')}`,
      `Total revenue: $${Math.round(totalRevenue).toLocaleString('en-US')}`,
      `Total purchases: ${totalPurchases}`,
      `Overall ROAS: ${overallRoas.toFixed(0)}%`,
    ].filter(Boolean).map(l => `- ${l}`).join('\n');

    const thresholdStr = thresholds
      ? `PRO ROAS target: ${((thresholds.proWinnerRoas ?? 1.5) * 100).toFixed(0)}%, PRO CPA target: $${thresholds.proWinnerCpa ?? 2500}, RTG ROAS target: ${((thresholds.rtgWinnerRoas ?? 2.0) * 100).toFixed(0)}%, RTG CPA target: $${thresholds.rtgWinnerCpa ?? 1000}, min purchases for winner: ${thresholds.minPurchases ?? 2}`
      : 'PRO ROAS target: 150%, RTG ROAS target: 200%';

    const periodLabel = clientDateRange === 'last_7d' ? 'last 7 days'
      : clientDateRange === 'last_14d' ? 'last 14 days'
      : 'last 30 days';
    const dateRangeStr = `\nAnalysis period: ${periodLabel}. All recommendations should be scoped to this period.`;

    const userPrefsBlock = userPreferences?.trim()
      ? `User communication preferences — follow these instructions for every response: ${userPreferences.trim()}\n\n`
      : '';

    const hasAdData = ads && Array.isArray(ads) && ads.length > 0;

    // Fetch cross-channel pacing context from Google Sheets
    let pacingContext = '';
    try {
      const sheetsData = await fetchSheetsData();
      const recentRows = sheetsData.daily.filter(r => r.actuals.spend > 0 || r.actuals.fundedDollars > 0).slice(0, 30);
      if (recentRows.length > 0) {
        const mostRecent = recentRows[0];
        const totalSpend = recentRows.reduce((s, r) => s + r.actuals.spend, 0);
        const totalFunded = recentRows.reduce((s, r) => s + r.actuals.fundedDollars, 0);
        const totalSnapshotSpend = recentRows.reduce((s, r) => s + r.snapshot.spend, 0);
        const totalSnapshotFunded = recentRows.reduce((s, r) => s + r.snapshot.fundedDollars, 0);
        const spendDelta = totalSnapshotSpend > 0 ? ((totalSpend - totalSnapshotSpend) / totalSnapshotSpend * 100).toFixed(1) : '0';
        const fundedDelta = totalSnapshotFunded > 0 ? ((totalFunded - totalSnapshotFunded) / totalSnapshotFunded * 100).toFixed(1) : '0';

        // Channel breakdown for cross-channel context
        const channelSpend: Record<string, number> = {};
        const channelFunded: Record<string, number> = {};
        for (const r of recentRows) {
          for (const [ch, m] of Object.entries(r.channels ?? {})) {
            channelSpend[ch] = (channelSpend[ch] ?? 0) + m.spend;
            channelFunded[ch] = (channelFunded[ch] ?? 0) + m.fundedDollars;
          }
        }
        const fbProSpend = channelSpend['Facebook Prospecting'] ?? 0;
        const fbPct = totalSpend > 0 ? ((fbProSpend / totalSpend) * 100).toFixed(1) : '0';

        pacingContext = `\n\nCROSS-CHANNEL PACING CONTEXT (last ${recentRows.length} days with actuals):
Most recent date with data: ${mostRecent.date}
Total cross-channel spend: $${Math.round(totalSpend).toLocaleString('en-US')} (vs snapshot: ${Number(spendDelta) >= 0 ? '+' : ''}${spendDelta}%)
Total funded $: $${Math.round(totalFunded).toLocaleString('en-US')} (vs snapshot: ${Number(fundedDelta) >= 0 ? '+' : ''}${fundedDelta}%)
Facebook Prospecting % of total cross-channel spend: ${fbPct}%`;
      }
    } catch {
      // Sheets unavailable — continue without pacing context
    }

    const systemPrompt = `${userPrefsBlock}You are DealMaker Reach's senior paid media analyst. Analyze the following data and generate a prioritized list of specific recommended actions. You have both ad set level and individual ad level data${hasAdData ? '' : ' (ad level data not available this run)'}. Generate actions at both levels where relevant — ad-set actions address budget and audience strategy; ad-level actions address specific creative performance.

Categorize each action into one of these six signal categories:
- BudgetWaste: spending significantly with zero or near-zero return — immediate candidates to pause
- Underperforming: converting but below ROAS benchmarks — needs creative or audience adjustment
- CreativeFatigue: high impressions but low or declining CTR — audience has seen this too many times
- ScaleOpportunity: above benchmark ROAS with clear headroom to increase spend profitably
- AudienceExhaustion: signs of diminishing returns — high frequency, rising CPM, or shrinking reach suggesting it's time to expand or refresh targeting
- Deal Level: cross-channel pacing flags — funded $ tracking vs snapshot, channel mix imbalances, or non-Meta channel TOFU/conversion gaps

For Deal Level actions specifically, flag:
- If funded $ is tracking significantly below snapshot (>10% behind)
- If a non-Meta channel shows high TOFU but low funded conversion rate
- If Meta spend % of total cross-channel spend is unusually high (>75%) or low (<25%)

Order by urgency — BudgetWaste threats first, then Underperforming, then ScaleOpportunity, then CreativeFatigue, AudienceExhaustion, and Deal Level. Return ONLY a valid JSON array with no markdown, no preamble, and no trailing text. Each object must have exactly these fields: priority (string: "URGENT", "HIGH", or "MEDIUM"), category (string: one of "BudgetWaste", "Underperforming", "CreativeFatigue", "ScaleOpportunity", "AudienceExhaustion", "Deal Level"), level (string: "Ad Set" if the action targets an ad set, "Ad" if it targets a specific individual ad creative, "Deal" if it is a cross-channel deal-level flag), title (string: one clear sentence stating what to do, referencing the exact ad or ad set name), reasoning (string: 2-3 sentences explaining why, citing exact names and numbers — for ad-level actions include the parent ad set name for context).

Benchmarks: CP Start ≤$200, CP TOFU ≤$400, CP Funded ≤$1500, PRO ROAS ≥100%, RTG ROAS ≥200%
Account thresholds: ${thresholdStr}${keyDatesStr}${dateRangeStr}

DATA GROUND TRUTH — your actions must reconcile with these authoritative figures:
${groundTruthLines}${pacingContext}`;

    const userContent = `AD SET DATA (${sorted.length} ad sets with $500+ spend, out of ${adSets.length} total):\n${adSetDataStr}${adLevelSection}${clientContext ? `\n\n${clientContext}` : ''}`;

    const response = await client.messages.create({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 4096,
      system: systemPrompt,
      messages: [{ role: 'user', content: userContent }],
    });

    const text = response.content[0].type === 'text' ? response.content[0].text.trim() : '';

    let actions;
    try {
      actions = JSON.parse(text);
    } catch {
      const match = text.match(/\[[\s\S]*\]/);
      if (match) {
        actions = JSON.parse(match[0]);
      } else {
        throw new Error('Model did not return valid JSON');
      }
    }

    if (!Array.isArray(actions)) throw new Error('Expected JSON array');

    return new Response(JSON.stringify({ actions }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Actions error:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Failed to generate actions' }),
      { status: 500, headers: { 'Content-Type': 'application/json' } }
    );
  }
}
