import { isDemoMode } from '@/lib/demo';

export async function GET() {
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

  const res = await fetch('https://slack.com/api/auth.test', {
    headers: { Authorization: `Bearer ${token}` },
  });

  const data = await res.json();
  console.log('[slack/test] auth.test result:', data);

  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}
