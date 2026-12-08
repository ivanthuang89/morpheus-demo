import { NextRequest, NextResponse } from 'next/server';
import { isDemoMode } from '@/lib/demo';

export async function POST(request: NextRequest) {
  if (isDemoMode) {
    return NextResponse.json({ error: 'Login is disabled in demo mode.' }, { status: 403 });
  }

  const { username, password } = await request.json();

  if (
    username === process.env.AUTH_USERNAME &&
    password === process.env.AUTH_PASSWORD
  ) {
    const response = NextResponse.json({ success: true });
    response.cookies.set('morpheus-auth', process.env.AUTH_SECRET!, {
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      maxAge: 60 * 60 * 24 * 7,
    });
    return response;
  }

  return NextResponse.json({ error: 'Invalid credentials' }, { status: 401 });
}
