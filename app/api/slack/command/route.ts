import { NextRequest, after } from 'next/server';
import { verifySlackSignature } from '@/lib/slack-verify';

export async function POST(req: NextRequest) {
  console.log('[slack/command] POST hit — headers:', JSON.stringify(Object.fromEntries(req.headers.entries())));

  try {
    console.log('[slack/command] request received');

    const rawBody = await req.text();

    if (!verifySlackSignature(req, rawBody)) {
      return new Response('Unauthorized', { status: 401 });
    }

    const params = new URLSearchParams(rawBody);
    const commandText = params.get('text') ?? '';
    const responseUrl = params.get('response_url') ?? '';

    // Process after the response is sent — keeps us well within Slack's 3-second window
    after(async () => {
      console.log(`[slack/command] processing command: "${commandText}" responseUrl="${responseUrl}"`);
      // Future: call response_url with the real result
    });

    return new Response(
      JSON.stringify({
        response_type: 'in_channel',
        text: 'Morpheus is processing your request...',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  } catch (err) {
    console.error('[slack/command] unhandled error:', err);
    return new Response('Internal error', { status: 500 });
  }
}
