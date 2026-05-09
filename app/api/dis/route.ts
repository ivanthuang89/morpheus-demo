import { NextResponse } from 'next/server';
import { fetchDISRows } from '@/lib/dis';
import { fetchKeyDates } from '@/lib/sheets';

// Strip deal-type suffix from portal names so multiple portals for the
// same issuer (e.g. "Miso Robotics - Reg A", "Miso Robotics - Reg CF")
// collapse to a single entry ("Miso Robotics").
// Matches " - " followed by any content containing a deal type keyword.
// Trailing \b removed to also catch "Reg A+ Offering", "$13.00 Reg A+", "Reg CF Round 2", etc.
const DEAL_SUFFIX_RE = /\s+-\s+(?=.*\b(?:Reg(?:ulation)?\s+(?:A\+?|CF|D|S)|506[bc])).*/i;
export function stripDealType(name: string): string {
  return name.replace(DEAL_SUFFIX_RE, '').trim();
}

export async function GET() {
  try {
    const [rows, keyDates] = await Promise.all([fetchDISRows(), fetchKeyDates()]);
    const publishers = [...new Set(rows.map(r => r.publisher).filter(Boolean))].sort();
    const clients = [...new Set(rows.map(r => r.client).filter(Boolean).map(stripDealType))].sort();
    return NextResponse.json({ rows, publishers, clients, keyDates });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to fetch DIS data' },
      { status: 500 }
    );
  }
}
