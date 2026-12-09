// DEMO_MODE gate for public portfolio deployments — when true, every API route and lib fetch
// function short-circuits to fixture data in lib/demoData.ts instead of calling Looker, Google
// Sheets, HubSpot, Meta, or Anthropic. Set via Vercel env var (see vercel.json) or .env.local.
export const isDemoMode = process.env.DEMO_MODE === 'true';
// Wed Dec  9 05:52:02 UTC 2026
