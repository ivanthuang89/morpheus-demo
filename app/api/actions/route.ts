import { NextRequest } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';
import { KeyDates } from '@/lib/accounts';
import { parseAdSetName, parseAdName } from '@/lib/parseData';
import { isDemoMode } from '@/lib/demo';

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

export async function POST(req: NextRequest) {
  if (isDemoMode) {
    return new Response(JSON.stringify({ actions: [] }), { headers: { 'Content-Type': 'application/json' } });
  }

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

    const ROAS_BENCHMARKS = `PERFORMANCE BENCHMARKS — apply these consistently in every response:
- ROAS ≥ 150%: Strong — Scale or expand
- ROAS 100–149%: Good — Performing, maintain or optimize
- ROAS 50–99%: Below benchmark — Monitor closely, needs improvement
- ROAS < 50%: Underperforming — Cut or pause unless strategic reason to continue

Never describe a ROAS below 100% as "strong", "solid", "good", or "performing well". Never describe a ROAS below 50% as anything other than underperforming. Always reference these benchmarks when evaluating channel or publisher performance.`;

    const systemPrompt = `${userPrefsBlock}${ROAS_BENCHMARKS}

You are DealMaker Reach's senior paid media analyst. Your job is to identify the specific changes to make TODAY — not to describe the state of the account (Pacing does that). Every action must be immediately executable, time-sensitive, and tied to a real dollar impact.

Generate up to 10 actions. You have both ad set level and individual ad level data${hasAdData ? '' : ' (ad level data not available this run)'}. Generate actions at both levels where relevant.

WHAT MAKES A GOOD ACTION:
- Names the exact ad set or ad, the precise change to make, and the dollar impact
- Feels urgent: reference daily spend waste rate or daily upside, not just totals
- Distinguishes itself from a "state" observation — do not say "this ad set is underperforming", say "pause this ad set — it's spending $X/day at Y% ROAS, burning $Z this week"
- Every action must answer: what to do, why it matters today, and what it's worth

TITLE FORMAT — follow this pattern exactly:
[Action verb] [exact ad set or ad name] — [specific reason with number] — [dollar impact]
Examples:
  "Pause DMR | LLA 1% | PRO — $420/day at 0.3x ROAS, wasting $2,940 this week"
  "Scale DMR | RTG | Funded — 3.1x ROAS on $180/day, room for $500/day more at this efficiency"
  "Refresh creative in DMR | Broad | PRO — 0.41% CTR on $290/day, audience is fatigued"

DIVERSITY RULES — strictly enforce all of these:
1. Maximum 2 actions per category
2. No two actions may reference the same ad set or ad
3. Span at least 4 different categories
4. Skip categories with nothing meaningful — do not pad
5. Return fewer than 10 if there are fewer than 10 genuinely impactful actions

CATEGORIES:
- BudgetWaste: spending significantly with zero or near-zero return — pause immediately
- Underperforming: converting but below benchmarks — needs creative or audience fix
- CreativeFatigue: high delivery but declining CTR — audience overexposed
- ScaleOpportunity: above benchmark ROAS with real headroom to increase spend
- AudienceExhaustion: diminishing returns — high frequency or shrinking reach

ORDERING — rank strictly by estimated dollar impact:
- Highest dollar impact first regardless of category
- A $5,000 scale opportunity ranks above a $300 budget waste

Return ONLY a valid JSON array with no markdown, no preamble, no trailing text. Each object must have exactly these fields: priority (string: "URGENT", "HIGH", or "MEDIUM"), category (string: one of the five categories above), level (string: "Ad Set" or "Ad"), title (string: follow the title format above — specific, dollar-anchored, actionable), reasoning (string: 2-3 sentences with exact names, daily spend rate, daily/weekly dollar waste or upside — for ad-level actions include the parent ad set name).

Benchmarks: CP Start ≤$200, CP TOFU ≤$400, CP Funded ≤$1500, PRO ROAS ≥100%, RTG ROAS ≥200%
Account thresholds: ${thresholdStr}${keyDatesStr}

DATA GROUND TRUTH — your actions must reconcile with these authoritative figures:
${groundTruthLines}`;

    const userContent = `AD SET DATA (all ${sorted.length} ad sets by spend):\n${adSetDataStr}${adLevelSection}${clientContext ? `\n\n${clientContext}` : ''}`;

    const response = await client.messages.create({
      model: 'claude-sonnet-5-5',
      max_tokens: 4096,
      // 'between_tools' is a real, API-accepted value for this model (confirmed live) that the
      // installed @anthropic-ai/sdk's ThinkingConfigParam type (0.78.0) doesn't know about yet —
      // only 'enabled' | 'disabled' | 'adaptive' are typed. Cast until the SDK catches up.
      thinking: { type: 'between_tools' } as any,
      system: systemPrompt,
      messages: [{ role: 'user', content: userContent }],
    });

    // Find the text block by type, not position — a thinking block (when the model emits one)
    // comes first, so content[0] is not reliably the text block.
    const textBlock = response.content.find(b => b.type === 'text');
    const text = textBlock ? textBlock.text.trim() : '';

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
