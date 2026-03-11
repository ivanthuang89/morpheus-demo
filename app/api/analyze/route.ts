import { NextRequest, NextResponse } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';

export async function POST(req: NextRequest) {
  try {
    const { adSets, thresholds } = await req.json();

    if (!adSets || !Array.isArray(adSets)) {
      return NextResponse.json({ error: 'Invalid data' }, { status: 400 });
    }

    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      return NextResponse.json({ error: 'ANTHROPIC_API_KEY not configured' }, { status: 500 });
    }

    const client = new Anthropic({ apiKey });

    // Build a compact summary of the top 40 ad sets
    const top40 = [...adSets]
      .sort((a, b) => b.spend - a.spend)
      .slice(0, 40);

    const dataStr = top40.map(r =>
      `AD SET: ${r.adSetName}
  Campaign: ${r.campaignName}
  Funnel: ${r.funnel} | Format: ${r.format}
  Spend: $${r.spend.toFixed(2)} | Revenue: $${r.revenue.toFixed(2)} | ROAS: ${r.roas.toFixed(2)}x
  Purchases: ${r.purchases} | CPA: ${r.cpa > 0 ? '$' + r.cpa.toFixed(2) : 'N/A'} | CTR: ${(r.ctr * 100).toFixed(2)}%
  Outcome: ${r.outcome}
  Next Step: ${r.nextStep}`
    ).join('\n\n');

    const prompt = `You are a senior performance marketing strategist specializing in Meta paid media. Analyze the following ad set performance data and provide a concise, actionable executive summary.

PERFORMANCE DATA (Top 40 Ad Sets by Spend):
${dataStr}

Threshold Settings Used:
- PRO Winner: ROAS > ${thresholds?.proWinnerRoas ?? 1.5} OR CPA < $${thresholds?.proWinnerCpa ?? 2500} (min ${thresholds?.minPurchases ?? 2} purchases)
- RTG Winner: ROAS > ${thresholds?.rtgWinnerRoas ?? 2.0} OR CPA < $${thresholds?.rtgWinnerCpa ?? 1000} (min ${thresholds?.minPurchases ?? 2} purchases)

Provide a one-page executive summary with EXACTLY these sections:

## A. Performance Overview
Summarize total spend, overall ROAS, total purchases, and key performance metrics across PRO vs RTG. Highlight standout wins and concerns.

## B. Analysis Supporting Recent Decisions
Based on the data, validate or challenge recent optimization decisions. Which pauses, budget shifts, or creative changes appear to be working?

## C. Creative Patterns
Identify patterns in winning vs losing creative. What formats, hooks, or themes are performing? What should be avoided?

## D. Optimization Plan Next 7 Days
Provide 5-7 specific, prioritized actions (budget changes, pauses, tests to launch). Be specific with ad set names and dollar amounts.

## E. Creative Recommendations for Production
Based on winning patterns, recommend 3-5 new creative concepts to produce. Be specific about format, hook idea, and target audience.

Be direct, use bullet points, reference specific ad set names. Focus on actionable insights, not just observations.`;

    const message = await client.messages.create({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 2000,
      messages: [{ role: 'user', content: prompt }],
    });

    const text = message.content
      .filter(block => block.type === 'text')
      .map(block => (block as { type: 'text'; text: string }).text)
      .join('\n');

    return NextResponse.json({ analysis: text });
  } catch (error) {
    console.error('Analysis error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Analysis failed' },
      { status: 500 }
    );
  }
}
