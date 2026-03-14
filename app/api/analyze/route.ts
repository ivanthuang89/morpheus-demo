import { NextRequest } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';
import { AD_ACCOUNTS, KeyDates } from '@/lib/accounts';
import { parseAdSetName } from '@/lib/parseData';
import { fetchSheetsData, buildSheetsContext, buildForecastContext, SheetRow } from '@/lib/sheets';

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

// Compute authoritative totals from all ad sets and format as a ground-truth block
function buildGroundTruth(
  adSets: Record<string, unknown>[],
  accountName?: string,
  dateLabel?: string,
): string {
  const totalSpend     = adSets.reduce((s, r) => s + ((r.spend as number) || 0), 0);
  const totalRevenue   = adSets.reduce((s, r) => s + ((r.revenue as number) || 0), 0);
  const totalPurchases = adSets.reduce((s, r) => s + ((r.purchases as number) || 0), 0);
  const overallRoas    = totalSpend > 0 ? (totalRevenue / totalSpend) * 100 : 0;

  const lines = [
    `Total ad sets: ${adSets.length}`,
    `Total spend: $${Math.round(totalSpend).toLocaleString('en-US')}`,
    `Total revenue: $${Math.round(totalRevenue).toLocaleString('en-US')}`,
    `Total purchases: ${totalPurchases}`,
    `Overall ROAS: ${overallRoas.toFixed(0)}%`,
  ];
  if (accountName) lines.unshift(`Account: ${accountName}`);
  if (dateLabel)   lines.unshift(`Date range: ${dateLabel}`);

  return `\n\nDATA GROUND TRUTH — your analysis must reconcile with these authoritative figures:\n${lines.map(l => `- ${l}`).join('\n')}`;
}

function buildSystemPrompt(adSets: Record<string, unknown>[], thresholds: Record<string, number>, personaOverride?: string): string {
  const sorted = [...adSets].sort((a, b) => (b.spend as number) - (a.spend as number));

  const dataStr = sorted.map((r) => {
    const spend = (r.spend as number).toFixed(2);
    const revenue = (r.revenue as number).toFixed(2);
    const roas = ((r.roas as number) * 100).toFixed(0) + '%';
    const cpa = (r.cpa as number) > 0 ? '$' + (r.cpa as number).toFixed(2) : 'N/A';
    const ctr = ((r.ctr as number) * 100).toFixed(2);
    return `AD SET: ${parseAdSetName(r.adSetName as string)}
  Campaign: ${r.campaignName}
  Funnel: ${r.funnel} | Format: ${r.format}
  Spend: $${spend} | Revenue: $${revenue} | ROAS: ${roas}
  Purchases: ${r.purchases} | CPA: ${cpa} | CTR: ${ctr}%
  Outcome: ${r.outcome}
  Next Step: ${r.nextStep}`;
  }).join('\n\n');

  const audienceSummary = buildAudienceSummary(adSets);

  const persona = personaOverride ?? `You are a senior paid media strategist at a premium performance marketing agency. You know this account deeply. Write like a sharp colleague in a direct conversation — not a consultant generating a report. Formatting rules without exception: zero asterisks anywhere, no bullet points, no bold text, no section headers or labels, no markdown of any kind. Write in short punchy prose paragraphs, 2-4 sentences each. No preamble, no sign-off phrases, no restating the question. Drop ad set names and exact numbers naturally into sentences. Make the point, back it with a number, move on. Say what you actually think.`;

  return `${persona}

PERFORMANCE DATA (All ${sorted.length} Ad Sets by Spend):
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
    const {
      adSets, thresholds, messages,
      systemPrompt: systemPromptOverride, systemPersona,
      clientContext, accountId, keyDates,
      accountName, dateLabel, userPreferences,
      dateRange: clientDateRange, startDate, endDate,
      reportMode, sheetsDaily, sheetsChannels, savedLearnings,
    } = await req.json();

    if (!adSets || !Array.isArray(adSets)) {
      return new Response(JSON.stringify({ error: 'Invalid data' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Helper to filter sheet rows to the selected date range
    function filterSheetRows(rows: SheetRow[], range: string, start?: string, end?: string): SheetRow[] {
      const today = new Date(); today.setHours(23, 59, 59, 999);
      const parseD = (s: string) => {
        const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/);
        return m ? new Date(2000 + parseInt(m[3]), parseInt(m[1]) - 1, parseInt(m[2])) : null;
      };
      if (range === 'custom' && start && end) {
        const s = new Date(start); const e = new Date(end); e.setHours(23, 59, 59, 999);
        return rows.filter(r => { const d = parseD(r.date); return d && d >= s && d <= e; });
      }
      const days = range === 'last_7d' ? 7 : range === 'last_14d' ? 14 : 30;
      const cutoff = new Date(today); cutoff.setDate(today.getDate() - days);
      return rows.filter(r => { const d = parseD(r.date); return d && d >= cutoff; });
    }

    // Cross-channel Google Sheets context — injected into systemPrompt for ALL agents
    // (Vad, Alex, Chase all receive full channel breakdown; agent identity is set via systemPersona)
    let sheetsContext = '';
    let forecastContext = '';
    let sheetsData: Awaited<ReturnType<typeof fetchSheetsData>> | null = null;
    try {
      sheetsData = await fetchSheetsData();
      // Daily tab: channel breakdown (per-channel spend/funded rows)
      sheetsContext = buildSheetsContext(sheetsData.daily);
      // Forecast (Daily) tab: authoritative daily totals — matches Pacing tab numbers
      forecastContext = buildForecastContext(sheetsData.forecast);
      console.log(`[analyze] sheets context: ${sheetsData.daily.length} daily rows, ${sheetsData.forecast.length} forecast rows injected`);
    } catch {
      // Sheets unavailable — continue without it
    }

    let vadContext = '';
    if (sheetsData) {
      // Compute Facebook Prospecting % of total cross-channel spend over the selected date range
      const filteredDaily = filterSheetRows(sheetsData.daily, clientDateRange ?? 'last_30d', startDate, endDate);
      const recentRows = filteredDaily.filter(r => r.actuals.spend > 0);
      const totalSpend = recentRows.reduce((s, r) => s + r.actuals.spend, 0);
      const fbProRows = recentRows.map(r => r.channels?.['Facebook Prospecting']?.spend ?? 0);
      const fbProSpend = fbProRows.reduce((s, v) => s + v, 0);
      const fbProPct = totalSpend > 0 ? ((fbProSpend / totalSpend) * 100).toFixed(1) : '0';
      const periodDesc = clientDateRange === 'last_7d' ? 'the last 7 days'
        : clientDateRange === 'last_14d' ? 'the last 14 days'
        : clientDateRange === 'custom' && startDate && endDate ? `${startDate} to ${endDate}`
        : 'the last 30 days';
      vadContext = `\n\nCross-channel context: Facebook Prospecting represents ${fbProPct}% of total cross-channel spend over ${periodDesc}. Total cross-channel spend: $${Math.round(totalSpend).toLocaleString('en-US')}. Facebook Prospecting spend: $${Math.round(fbProSpend).toLocaleString('en-US')}.`;
    }

    // ── Report Mode ───────────────────────────────────────────────────────────
    if (reportMode) {
      const periodLabel = startDate && endDate ? `${startDate} to ${endDate}`
        : clientDateRange === 'last_7d' ? 'the last 7 days'
        : clientDateRange === 'last_14d' ? 'the last 14 days'
        : 'the last 30 days';

      const learningsBlock = (savedLearnings as string[] | undefined)?.length
        ? `\n\nAccount learnings and context:\n${(savedLearnings as string[]).join('\n')}`
        : '';

      const reportSystemPrompt = `You are a senior strategist at DealMaker Reach writing a client-facing performance report. Write in clean, confident prose — no markdown symbols, no asterisks, no bullet points. Use short paragraphs. Be specific with numbers. Always cite actual figures.

The report must cover these sections in order:

Campaign Overview — summarize the date range, total cross-channel spend, total funded dollars, and overall Funded ROAS. One paragraph.

Cross-Channel Performance — break down how each active channel performed. Reference specific spend, funded investors, and Cost per Funded per channel. Identify which channels are carrying the raise and which are underdelivering. Two to three paragraphs.

Pacing vs Target — compare actual spend and funded dollars against targets for the period. Call out where we are ahead, on track, or behind. Be direct. One paragraph.

Creative & Audience Insights — reference winning Meta ad sets and creative themes by name. Identify what is resonating and what is fatiguing. One to two paragraphs.

Trends — identify any meaningful week-over-week or period-over-period trends in spend efficiency, conversion rates, or channel mix. One paragraph.

Next Steps — three to five specific, actionable recommendations. Reference actual ad set names, channels, and numbers where possible. Write as direct sentences, not a list.

Tone: confident, consultative, written for a sophisticated client who understands paid media. No hedging. No generic statements. Every sentence should contain a specific insight or number.

Account: ${accountName || 'Unknown'}
Period: ${periodLabel}${learningsBlock}${sheetsContext}${vadContext}`;

      console.log('[report] system prompt preview (first 300 chars):', reportSystemPrompt.slice(0, 300));
      console.log('[report] sheetsContext length:', sheetsContext.length);

      const adSetSummary = (adSets as Record<string, unknown>[]).slice(0, 50).map((r: Record<string, unknown>) =>
        `${r.adSetName}: spend $${((r.spend as number) ?? 0).toFixed(2)}, revenue $${((r.revenue as number) ?? 0).toFixed(2)}, ROAS ${(((r.roas as number) ?? 0) * 100).toFixed(0)}%, purchases ${r.purchases}`
      ).join('\n');

      const reportStream = await client.messages.stream({
        model: 'claude-sonnet-4-20250514',
        max_tokens: 4096,
        system: reportSystemPrompt,
        messages: [{ role: 'user', content: `Generate a client performance report based on the following Meta ad set data:\n\n${adSetSummary}` }],
      });

      const reportEncoder = new TextEncoder();
      const reportReadable = new ReadableStream({
        async start(controller) {
          try {
            for await (const chunk of reportStream) {
              if (chunk.type === 'content_block_delta' && chunk.delta.type === 'text_delta') {
                controller.enqueue(reportEncoder.encode(chunk.delta.text));
              }
            }
            controller.close();
          } catch (err) {
            console.error('[analyze] report stream error:', err);
            controller.error(err);
          }
        },
      });

      return new Response(reportReadable, {
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Transfer-Encoding': 'chunked',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
    // ── End Report Mode ───────────────────────────────────────────────────────

    // Ground truth — always injected so totals are never ambiguous
    const groundTruth = buildGroundTruth(adSets, accountName, dateLabel);

    // Build key dates context
    let keyDatesContext = '';
    {
      const today = new Date(); today.setHours(0, 0, 0, 0);
      let kd: KeyDates | undefined = keyDates;
      if (!kd && accountId) kd = AD_ACCOUNTS.find(a => a.id === accountId)?.keyDates;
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

    const userPrefsBlock = userPreferences?.trim()
      ? `\n\nUser communication preferences — follow these instructions for every response: ${userPreferences.trim()}`
      : '';

    const periodLabel = clientDateRange === 'last_7d' ? 'the last 7 days'
      : clientDateRange === 'last_14d' ? 'the last 14 days'
      : clientDateRange === 'custom' && startDate && endDate ? `${startDate} to ${endDate}`
      : 'the last 30 days';
    const dateRangeContext = `\n\nAnalysis period: The user's dashboard is currently set to show ${periodLabel}. For questions about the current view, focus on that window. For questions about any other date range — "February", "last week", "3/1 to 3/10", etc. — sum the matching rows from the FORECAST (DAILY) TAB section above. That section contains all available data. Do not filter to the dashboard date range when answering historical questions.`;

    const basePrompt = systemPromptOverride ?? buildSystemPrompt(adSets, thresholds, systemPersona);
    const systemPrompt = [userPrefsBlock, basePrompt, groundTruth, keyDatesContext, forecastContext, sheetsContext, vadContext, dateRangeContext, clientContext].filter(Boolean).join('');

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
          controller.close();
        } catch (err) {
          console.error('[analyze] stream error:', err);
          controller.error(err);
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
