import { NextRequest, NextResponse } from 'next/server';

export async function GET(req: NextRequest) {
  const cookie = req.cookies.get('morpheus-auth');
  const secret = process.env.AUTH_SECRET;

  if (!cookie || !secret || cookie.value !== secret) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  return NextResponse.json({
    username:   process.env.AUTH_USERNAME   ?? 'morpheus-user',
    email:      process.env.AUTH_EMAIL      ?? null,
    created_at: process.env.AUTH_CREATED_AT ?? null,
  });
}
