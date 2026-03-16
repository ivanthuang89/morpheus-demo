import { NextRequest } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';
import { KeyDates } from '@/lib/accounts';
import { parseAdSetName, parseAdName } from '@/lib/parseData';

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

export async function POST(req: NextRequest) {
  if (!process.env.ANTHROPIC_API_KEY) {
    return new Response(JSON.stringify({ error: 'ANTHROPIC_API_KEY not configured' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const { adSets, ads, thresholds, keyDates, clientContext, accountName, dateLabel, userPreferences } = await req.json();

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

    // All ad sets sorted by spend — no row cap
    const sorted = [...adSets].sort(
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

    const userPrefsBlock = userPreferences?.trim()
      ? `User communication preferences — follow these instructions for every response: ${userPreferences.trim()}\n\n`
      : '';

    const hasAdData = ads && Array.isArray(ads) && ads.length > 0;

    const systemPrompt = `${userPrefsBlock}You are DealMaker Reach's senior paid media analyst. Analyze the following data and generate exactly 10 specific, high-impact recommended actions. You have both ad set level and individual ad level data${hasAdData ? '' : ' (ad level data not available this run)'}. Generate actions at both levels where relevant — ad-set actions address budget and audience strategy; ad-level actions address specific creative performance.

DIVERSITY RULES — strictly enforce all of these:
1. Maximum 2 actions per category (no more than 2 BudgetWaste, 2 ScaleOpportunity, etc.)
2. No two actions may reference the same ad set or ad — every action must name a different asset
3. The 10 actions must span at least 4 different categories
4. If a category has nothing meaningful to surface, skip it entirely — do not pad with low-signal actions
5. If there are fewer than 10 genuinely impactful actions, return fewer rather than padding

CATEGORIES — assign each action exactly one:
- BudgetWaste: spending significantly with zero or near-zero return — immediate candidates to pause
- Underperforming: converting but below ROAS benchmarks — needs creative or audience adjustment
- CreativeFatigue: high impressions but low or declining CTR — audience has seen this too many times
- ScaleOpportunity: above benchmark ROAS with clear headroom to increase spend profitably
- AudienceExhaustion: signs of diminishing returns — high frequency, rising CPM, or shrinking reach

ORDERING — rank strictly by estimated dollar impact, not by category:
- "Dollar impact" means: spend at risk (for waste/underperforming) or potential upside (for scale opportunities)
- Highest dollar impact goes first regardless of category
- A $5,000 scale opportunity ranks above a $300 budget waste

Return ONLY a valid JSON array with no markdown, no preamble, and no trailing text. Each object must have exactly these fields: priority (string: "URGENT", "HIGH", or "MEDIUM"), category (string: one of "BudgetWaste", "Underperforming", "CreativeFatigue", "ScaleOpportunity", "AudienceExhaustion"), level (string: "Ad Set" if the action targets an ad set, "Ad" if it targets a specific individual ad creative), title (string: one clear sentence stating what to do, referencing the exact ad or ad set name), reasoning (string: 2-3 sentences explaining why, citing exact names and numbers — for ad-level actions include the parent ad set name for context).

Benchmarks: CP Start ≤$200, CP TOFU ≤$400, CP Funded ≤$1500, PRO ROAS ≥100%, RTG ROAS ≥200%
Account thresholds: ${thresholdStr}${keyDatesStr}

DATA GROUND TRUTH — your actions must reconcile with these authoritative figures:
${groundTruthLines}`;

    const userContent = `AD SET DATA (all ${sorted.length} ad sets by spend):\n${adSetDataStr}${adLevelSection}${clientContext ? `\n\n${clientContext}` : ''}`;

    const response = await client.messages.create({
      model: 'claude-sonnet-4-5',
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
