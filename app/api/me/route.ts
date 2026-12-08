import { NextRequest, NextResponse } from 'next/server';
import { isDemoMode } from '@/lib/demo';

function decodeCfJwt(token: string): { email?: string } | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    // Base64url → base64 → decode
    const payload = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = Buffer.from(payload, 'base64').toString('utf8');
    return JSON.parse(json);
  } catch {
    return null;
  }
}

export async function GET(req: NextRequest) {
  if (isDemoMode) {
    return NextResponse.json({ username: 'demo-visitor', email: null, created_at: null });
  }

  // ── Cloudflare Access JWT (production) ────────────────────────────────────
  // Prefer the header; fall back to the CF_Authorization cookie.
  const cfJwt =
    req.headers.get('cf-access-jwt-assertion') ??
    req.cookies.get('CF_Authorization')?.value ??
    null;

  if (cfJwt) {
    const payload = decodeCfJwt(cfJwt);
    const email = payload?.email ?? null;
    return NextResponse.json({
      username:   email,
      email:      email,
      created_at: null,
    });
  }

  // ── Local dev fallback: morpheus cookie + env vars ─────────────────────────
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
