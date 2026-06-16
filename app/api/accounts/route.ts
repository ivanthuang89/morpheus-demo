import { AD_ACCOUNTS } from '@/lib/accounts';

export const runtime = 'nodejs';

export async function GET() {
  return Response.json(AD_ACCOUNTS, {
    headers: { 'Cache-Control': 'no-store' },
  });
}
