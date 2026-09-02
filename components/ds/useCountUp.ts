'use client';

import { useEffect, useRef, useState } from 'react';

// Publisher Hub design system — motion primitive. Animates a number from its
// previously-displayed value to a new target over --motion-medium, ease-out.
// Feed the returned (fractional, mid-flight) number straight into the same
// formatter the final value already uses (Math.round-based, e.g. fmtC/fmtN/
// fmtP) — rounding happens at format time either way, so there's no separate
// "round the animated value" step and no float artifacts, mid-count or at
// rest. Starts from `initial` (default 0) on first mount so a KPI tile counts
// up on load, not just on later value changes.
export function useCountUp(target: number, opts?: { durationMs?: number; initial?: number }): number {
  const durationMs = opts?.durationMs ?? 240;
  const [display, setDisplay] = useState(opts?.initial ?? 0);
  const displayRef = useRef(display);
  useEffect(() => { displayRef.current = display; }, [display]);

  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const from = displayRef.current;
    if (prefersReduced || !isFinite(target) || from === target) {
      setDisplay(target);
      return;
    }
    let raf = 0;
    const start = performance.now();
    // Ease-out cubic — reads the same "quick start, gentle settle" as the
    // shared --motion-ease curve without needing a full bezier solver in JS.
    const ease = (t: number) => 1 - Math.pow(1 - t, 3);
    function tick(now: number) {
      const t = Math.min(1, (now - start) / durationMs);
      setDisplay(from + (target - from) * ease(t));
      if (t < 1) raf = requestAnimationFrame(tick);
    }
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, durationMs]);

  return display;
}
