import { NextRequest, NextResponse } from 'next/server';
import { isDemoMode } from '@/lib/demo';

export async function POST(request: NextRequest) {
  if (isDemoMode) {
    return NextResponse.json({ error: 'Login is disabled in demo mode.' }, { status: 403 });
  }

  const { username, password } = await request.json();

  const validUsername = process.env.AUTH_USERNAME;
  const validPassword = process.env.AUTH_PASSWORD;
  const secret = process.env.AUTH_SECRET;

  if (!validUsername || !validPassword || !secret) {
    return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 });
  }

  if (username !== validUsername || password !== validPassword) {
    return NextResponse.json({ error: 'Invalid credentials' }, { status: 401 });
  }

  const response = NextResponse.json({ ok: true });
  response.cookies.set('morpheus-auth', secret, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    maxAge: 60 * 60 * 24 * 7, // 7 days
    path: '/',
  });
  return response;
}
