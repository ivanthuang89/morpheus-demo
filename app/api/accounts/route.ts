import { NextResponse } from 'next/server';
import { buildAccountsList } from '@/lib/sheets';
import { AD_ACCOUNTS } from '@/lib/accounts';

export const runtime = 'nodejs';

export async function GET() {
  try {
    const accounts = await buildAccountsList();
    if (accounts.length > 0) {
      return NextResponse.json(accounts, {
        headers: { 'Cache-Control': 'private, max-age=30, must-revalidate' },
      });
    }
  } catch {
    // fall through to hardcoded fallback
  }

  // Always return something — hardcoded accounts as fallback
  return NextResponse.json(AD_ACCOUNTS, {
    headers: { 'Cache-Control': 'private, max-age=60' },
  });
}
