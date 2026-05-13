import { google } from 'googleapis';

export function getGoogleAuth(scopes: string[]): InstanceType<typeof google.auth.JWT> {
  const json = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (json) {
    const sa = JSON.parse(json);
    return new google.auth.JWT({ email: sa.client_email, key: sa.private_key, scopes });
  }

  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const rawKey = process.env.GOOGLE_SERVICE_ACCOUNT_KEY;
  if (!email || !rawKey) {
    throw new Error(
      'Google service account credentials missing — set GOOGLE_SERVICE_ACCOUNT_JSON, ' +
        'or both GOOGLE_SERVICE_ACCOUNT_EMAIL and GOOGLE_SERVICE_ACCOUNT_KEY.'
    );
  }

  return new google.auth.JWT({ email, key: rawKey.replace(/\\n/g, '\n'), scopes });
}
