import { NextRequest } from 'next/server';
import { isDemoMode } from '@/lib/demo';

export async function POST(req: NextRequest) {
  if (isDemoMode) {
    return new Response(JSON.stringify({ ok: false, error: 'disabled_in_demo_mode' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const token = process.env.SLACK_BOT_TOKEN;
  if (!token) {
    return new Response(JSON.stringify({ error: 'SLACK_BOT_TOKEN not configured' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const { channel, text } = await req.json();

    if (!channel || !text) {
      return new Response(JSON.stringify({ error: 'channel and text are required' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const res = await fetch('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ channel, text }),
    });

    const data = await res.json();

    if (!data.ok) {
      return new Response(JSON.stringify({ error: data.error ?? 'Slack API error' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ ok: true }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Failed to post to Slack' }),
      { status: 500, headers: { 'Content-Type': 'application/json' } },
    );
  }
}
