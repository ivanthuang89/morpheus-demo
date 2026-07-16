import crypto from 'crypto';
import { NextRequest } from 'next/server';

// Verifies Slack's request signature (https://api.slack.com/authentication/verifying-requests-from-slack).
// Every route reachable without Cloudflare Access (see ACCESS-BYPASS-PLAN.md)
// must call this on the raw body before parsing it.
export function verifySlackSignature(req: NextRequest, rawBody: string): boolean {
  const signingSecret = process.env.SLACK_SIGNING_SECRET;
  if (!signingSecret) {
    console.log('[slack-verify] rejected: SLACK_SIGNING_SECRET is not set');
    return false;
  }

  const timestamp = req.headers.get('x-slack-request-timestamp');
  const signature = req.headers.get('x-slack-signature');
  if (!timestamp || !signature) {
    console.log(
      `[slack-verify] rejected: missing headers (timestamp=${Boolean(timestamp)}, signature=${Boolean(signature)})`,
    );
    return false;
  }

  // Reject requests older than 5 minutes
  const fiveMinutesAgo = Math.floor(Date.now() / 1000) - 60 * 5;
  if (parseInt(timestamp) < fiveMinutesAgo) {
    console.log(
      `[slack-verify] rejected: stale timestamp ${timestamp} (server time ${Math.floor(Date.now() / 1000)})`,
    );
    return false;
  }

  const baseString = `v0:${timestamp}:${rawBody}`;
  const hmac = crypto.createHmac('sha256', signingSecret);
  hmac.update(baseString);
  const computed = Buffer.from(`v0=${hmac.digest('hex')}`);
  const provided = Buffer.from(signature);

  // timingSafeEqual throws on length mismatch, so length-check first
  const valid = computed.length === provided.length && crypto.timingSafeEqual(computed, provided);
  if (!valid) {
    console.log(
      `[slack-verify] rejected: signature mismatch (body length ${rawBody.length}, secret length ${signingSecret.length})`,
    );
  }
  return valid;
}
