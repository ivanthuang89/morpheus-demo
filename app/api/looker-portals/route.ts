import { NextResponse } from 'next/server';
import { fetchAllPortalIds } from '@/lib/looker';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function GET() {
  try {
    const portals = await fetchAllPortalIds();
    return NextResponse.json({ count: portals.length, portals });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[looker-portals] failed: ${msg}`);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
