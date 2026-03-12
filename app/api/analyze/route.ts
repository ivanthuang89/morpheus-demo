import { NextRequest } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';
import { AD_ACCOUNTS, KeyDates } from '@/lib/accounts';

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// Audience segment patterns to extract from ad set names
const AUDIENCE_PATTERNS: { label: string; pattern: RegExp }[] = [
  { label: 'LLA 1%',          pattern: /LLA\s*1%/i },
  { label: 'LLA 2%',          pattern: /LLA\s*2%/i },
  { label: 'LLA 3%',          pattern: /LLA\s*3%/i },
  { label: 'LLA 5%',          pattern: /LLA\s*5%/i },
  { label: 'LLA 10%',         pattern: /LLA\s*10%/i },
  { label: 'Int-Investing',    pattern: /Int[-_\s]*Invest/i },
  { label: 'Int-Finance',      pattern: /Int[-_\s]*Financ/i },
  { label: 'WV-Community',     pattern: /WV[-_\s]*Community/i },
  { label: 'WV-Visitors',      pattern: /WV[-_\s]*(Visitor|Site)/i },
  { label: 'EnteredFunnel',    pattern: /Entered[-_\s]*Funnel/i },
  { label: 'Funded',           pattern: /\bFunded\b/i },
  { label: 'Funnel',           pattern: /\bFunnel\b/i },
  { label: 'Broad',            pattern: /\bBroad\b/i },
  { label: 'Retargeting',      pattern: /\b(RTG|Retarget)/i },
  { label: 'Prospecting',      pattern: /\b(PRO|Prosp)/i },
];

function extractAudience(adSetName: string): string {
  for (const { label, pattern } of AUDIENCE_PATTERNS) {
    if (pattern.test(adSetName)) return label;
  }
  // Fallback: grab first capitalised token that looks like a segment
  const match = adSetName.match(/\b([A-Z][A-Za-z0-9%-]{2,})\b/);
  return match ? match[1] : 'Other';
}

function buildAudienceSummary(adSets: Record<string, unknown>[]): string {
  const map: Record<string, { spend: number; revenue: number; purchases: number; count: number }> = {};

  for (const r of adSets) {
    const audience = extractAudience((r.adSetName as string) ?? '');
    if (!map[audience]) map[audience] = { spend: 0, revenue: 0, purchases: 0, count: 0 };
    map[audience].spend     += (r.spend as number) || 0;
    map[audience].revenue   += (r.revenue as number) || 0;
    map[audience].purchases += (r.purchases as number) || 0;
    map[audience].count     += 1;
  }

  const rows = Object.entries(map)
    .map(([audience, d]) => ({
      audience,
      spend: d.spend,
      roas: d.spend > 0 ? d.revenue / d.spend : 0,
      purchases: d.purchases,
      count: d.count,
    }))
    .filter(r => r.spend > 0)
    .sort((a, b) => b.spend - a.spend);

  if (rows.length === 0) return '';

  const lines = rows.map(r =>
    `  ${r.audience}: ${r.count} ad set${r.count > 1 ? 's' : ''}, $${r.spend.toFixed(0)} spend, ${(r.roas * 100).toFixed(0)}% ROAS, ${r.purchases} purchases`
  );

  const best  = [...rows].sort((a, b) => b.roas - a.roas)[0];
  const worst = [...rows].filter(r => r.spend > 500).sort((a, b) => a.roas - b.roas)[0];

  return `AUDIENCE SEGMENT PERFORMANCE (by spend):
${lines.join('\n')}

Top performing audience: ${best.audience} (${(best.roas * 100).toFixed(0)}% ROAS)${worst && worst.audience !== best.audience ? `\nWeakest audience by ROAS (min $500 spend): ${worst.audience} (${(worst.roas * 100).toFixed(0)}% ROAS)` : ''}`;
}

function buildSystemPrompt(adSets: Record<string, unknown>[], thresholds: Record<string, number>, personaOverride?: string): string {
  const top40 = [...adSets]
    .sort((a, b) => (b.spend as number) - (a.spend as number))
    .slice(0, 40);

  const dataStr = top40.map((r) => {
    const spend = (r.spend as number).toFixed(2);
    const revenue = (r.revenue as number).toFixed(2);
    const roas = ((r.roas as number) * 100).toFixed(0) + '%';
    const cpa = (r.cpa as number) > 0 ? '$' + (r.cpa as number).toFixed(2) : 'N/A';
    const ctr = ((r.ctr as number) * 100).toFixed(2);
    return `AD SET: ${r.adSetName}
  Campaign: ${r.campaignName}
  Funnel: ${r.funnel} | Format: ${r.format}
  Spend: $${spend} | Revenue: $${revenue} | ROAS: ${roas}
  Purchases: ${r.purchases} | CPA: ${cpa} | CTR: ${ctr}%
  Outcome: ${r.outcome}
  Next Step: ${r.nextStep}`;
  }).join('\n\n');

  const audienceSummary = buildAudienceSummary(adSets);

  const persona = personaOverride ?? `You are a senior paid media strategist and trusted advisor at a premium performance marketing agency. You have deep expertise in Meta Ads, creative strategy, audience segmentation, and investment-stage marketing. You speak like a confident consultant who knows this account inside and out — direct, specific, and strategic. Never use bullet points with symbols or markdown. Write in clean prose or labeled sections like "Insights:" and "Next Steps:" when appropriate. Reference specific ad set names, ROAS numbers, and creative concepts from the data. When asked a question, give a sharp, opinionated answer with clear reasoning — not a list of generic options. Think like a partner, not a vendor.

Keep responses conversational and concise — get to the point quickly. Only go long when the question genuinely needs depth. When it makes sense, end with a single follow-up question to dig deeper into what the user actually needs.`;

  return `${persona}

PERFORMANCE DATA (Top ${top40.length} Ad Sets by Spend):
${dataStr}
${audienceSummary ? `\n${audienceSummary}\n` : ''}
Threshold Settings:
- PRO Winner: ROAS > ${((thresholds?.proWinnerRoas ?? 1.5) * 100).toFixed(0)}% OR CPA < $${thresholds?.proWinnerCpa ?? 2500} (min ${thresholds?.minPurchases ?? 2} purchases)
- RTG Winner: ROAS > ${((thresholds?.rtgWinnerRoas ?? 2.0) * 100).toFixed(0)}% OR CPA < $${thresholds?.rtgWinnerCpa ?? 1000} (min ${thresholds?.minPurchases ?? 2} purchases)`;
}

export async function POST(req: NextRequest) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return new Response(JSON.stringify({ error: 'ANTHROPIC_API_KEY not configured' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const { adSets, thresholds, messages, systemPrompt: systemPromptOverride, systemPersona, clientContext, accountId, keyDates } = await req.json();

    if (!adSets || !Array.isArray(adSets)) {
      return new Response(JSON.stringify({ error: 'Invalid data' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Build key dates context
    let keyDatesContext = '';
    {
      const today = new Date(); today.setHours(0, 0, 0, 0);

      // Use client-provided keyDates if available, otherwise fall back to account defaults
      let kd: KeyDates | undefined = keyDates;
      if (!kd && accountId) {
        kd = AD_ACCOUNTS.find(a => a.id === accountId)?.keyDates;
      }

      if (kd) {
        const entries: { label: string; value: string }[] = [
          { label: 'Period 1', value: kd.period1 },
          { label: 'Period 2', value: kd.period2 },
          { label: 'Period 3', value: kd.period3 },
          { label: 'End Date', value: kd.endDate },
        ];
        const parts = entries.map(({ label, value }) => {
          if (!value) return `${label}: not set`;
          const d = new Date(value + 'T00:00:00');
          const days = Math.ceil((d.getTime() - today.getTime()) / 86400000);
          return days >= 0
            ? `${label}: ${value} (${days} day${days !== 1 ? 's' : ''} remaining)`
            : `${label}: ${value} (passed)`;
        });
        keyDatesContext = `\n\nKey campaign dates — ${parts.join(', ')}`;
      }
    }

    const basePrompt = systemPromptOverride ?? buildSystemPrompt(adSets, thresholds, systemPersona);
    const systemPrompt = [basePrompt, keyDatesContext, clientContext].filter(Boolean).join('');

    const stream = await client.messages.stream({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 2048,
      system: systemPrompt,
      messages: messages ?? [{ role: 'user', content: 'Give me a performance overview of these ad sets.' }],
    });

    const encoder = new TextEncoder();
    const readable = new ReadableStream({
      async start(controller) {
        try {
          for await (const chunk of stream) {
            if (
              chunk.type === 'content_block_delta' &&
              chunk.delta.type === 'text_delta'
            ) {
              controller.enqueue(encoder.encode(chunk.delta.text));
            }
          }
        } finally {
          controller.close();
        }
      },
    });

    return new Response(readable, {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Transfer-Encoding': 'chunked',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    console.error('Analysis error:', error);
    return new Response(JSON.stringify({ error: error instanceof Error ? error.message : 'Analysis failed' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
