import { NextRequest } from 'next/server';
import { verifySlackSignature } from '@/lib/slack-verify';

export async function POST(req: NextRequest) {
  const rawBody = await req.text();

  if (!verifySlackSignature(req, rawBody)) {
    return new Response('Unauthorized', { status: 401 });
  }

  const body = JSON.parse(rawBody);
  const { accountId, channelId } = body;

  console.log('[slack/digest] request received:', { accountId, channelId });

  return new Response(
    JSON.stringify({ status: 'ok', message: 'Digest endpoint ready' }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}
