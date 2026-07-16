import { NextRequest } from 'next/server';
import { verifySlackSignature } from '@/lib/slack-verify';

export async function POST(req: NextRequest) {
  const rawBody = await req.text();

  if (!verifySlackSignature(req, rawBody)) {
    return new Response('Unauthorized', { status: 401 });
  }

  const params = new URLSearchParams(rawBody);
  const commandText = params.get('text') ?? '';

  return new Response(
    JSON.stringify({
      response_type: 'in_channel',
      text: `Morpheus received your command: ${commandText}. Full functionality coming soon.`,
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}
