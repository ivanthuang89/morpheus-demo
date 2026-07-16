import crypto from 'crypto';
import { NextRequest } from 'next/server';

// Verifies Slack's request signature (https://api.slack.com/authentication/verifying-requests-from-slack).
// Every route reachable without Cloudflare Access (see ACCESS-BYPASS-PLAN.md)
// must call this on the raw body before parsing it.
export function verifySlackSignature(req: NextRequest, rawBody: string): boolean {
  const signingSecret = process.env.SLACK_SIGNING_SECRET;
  if (!signingSecret) return false;

  const timestamp = req.headers.get('x-slack-request-timestamp');
  const signature = req.headers.get('x-slack-signature');
  if (!timestamp || !signature) return false;

  // Reject requests older than 5 minutes
  const fiveMinutesAgo = Math.floor(Date.now() / 1000) - 60 * 5;
  if (parseInt(timestamp) < fiveMinutesAgo) return false;

  const baseString = `v0:${timestamp}:${rawBody}`;
  const hmac = crypto.createHmac('sha256', signingSecret);
  hmac.update(baseString);
  const computed = Buffer.from(`v0=${hmac.digest('hex')}`);
  const provided = Buffer.from(signature);

  // timingSafeEqual throws on length mismatch, so length-check first
  return computed.length === provided.length && crypto.timingSafeEqual(computed, provided);
}
