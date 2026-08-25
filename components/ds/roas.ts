// Publisher Hub design system — Stage 2. Collapses the app's duplicated
// roasColor() (components/DISTab.tsx) and roasRepoColor() (also DISTab.tsx,
// a byte-for-byte copy of roasColor) into one function that reads the Stage 1
// semantic tokens instead of hardcoded Tailwind color classes/hex.
//
// Thresholds (>=200% / >=100% / below) match the pair being consolidated
// here. Other ROAS-color logic found in the audit (PartnershipsTab's inline
// >=150%/>=100% scheme, Pacing's channel-type-aware Scale/Monitor/Cut
// thresholds, the Angle Leaderboard's >=150% teal tier) uses DIFFERENT
// business thresholds and is out of scope for this consolidation — folding
// those in would be a threshold decision, not a styling one, and isn't part
// of this ask.
//
// Wired into Placement Performance (PartnershipsTab.tsx) and Content
// Repository (DISTab.tsx). DISTab.tsx's own local roasColor is a distinct
// function still used by that file's other tabs (Newsletter Library, DIS
// Matchmaker) — left in place, only Content Repository's call sites moved
// to this one.

export function roasColor(roas: number): string {
  if (roas >= 200) return 'text-positive';
  if (roas >= 100) return 'text-warning';
  return 'text-negative';
}
