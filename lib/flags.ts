// Paid Media (the "Paid Media" nav mode — Overview/Pacing/Agents tabs, their Meta/Sheets
// auto-load fetches, and the Publisher Hub/Paid Media mode switcher) is deprecated in the UI
// in favor of Publisher Hub. Flip this to true to restore it — app/page.tsx checks this single
// flag everywhere Paid Media would otherwise render, mount, or fetch. No Paid Media code,
// components, routes, crons, or Slack commands are removed; they keep running server-side
// regardless of this flag.
export const PAID_MEDIA_ENABLED = false;
