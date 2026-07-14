import { NextRequest } from 'next/server';

export async function POST(req: NextRequest) {
  const body = await req.json();
  const { accountId, channelId } = body;

  console.log('[slack/digest] request received:', { accountId, channelId });

  return new Response(
    JSON.stringify({ status: 'ok', message: 'Digest endpoint ready' }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}
