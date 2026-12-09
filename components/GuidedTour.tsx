'use client';

/**
 * GuidedTour — spotlight-based tour matching the Pan Construction mechanic.
 *
 * A single `.tour-spotlight` div uses `box-shadow: 0 0 0 9999px rgba(...)` to
 * darken everything *except* the highlighted element. The spotlight and card
 * animate to their new positions with CSS transitions on each step, exactly
 * like the Pan Construction tour. No 4-div overlay hack.
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { X, ChevronRight, ChevronLeft, Map, BarChart2, Globe } from 'lucide-react';

// ── Types ──────────────────────────────────────────────────────────────────

type JourneyId = 'paid' | 'publisher';

interface Journey {
  id: JourneyId;
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  time: string;
  color: string;
  steps: TourStep[];
}

interface TourStep {
  title: string;
  body: string;
  /** CSS selector. Omit for center-screen steps. */
  target?: string;
  /** Navigation to fire before spotlighting */
  nav?: {
    tab?: string;
    disTab?: string;
    pacingSubView?: string;
  };
}

// ── Journeys ───────────────────────────────────────────────────────────────

const JOURNEYS: Journey[] = [
  {
    id: 'paid',
    icon: <BarChart2 size={26} />,
    title: 'Paid Media',
    subtitle: 'Portfolio overview, channel pacing, period comparisons, and AI agents.',
    time: '4 min',
    color: '#00B4D8',
    steps: [
      {
        title: 'Welcome to Morpheus',
        body: 'Morpheus is a performance marketing intelligence platform. Every dollar spent and every dollar generated — across all channels, in one place.',
      },
      {
        title: 'Portfolio Overview',
        body: 'Every active account in one table — spend, revenue, ROAS, and conversions at a glance. Click any row to drill into that account.',
        target: '[data-tour="overview-table"]',
        nav: { tab: 'overview' },
      },
      {
        title: 'Color-coded ROAS signals',
        body: 'Green cells are outperforming target. Red cells need attention. The range runs from under 0.5x to over 1.4x so you see the full distribution without opening a single account.',
        target: '[data-tour="overview-table"]',
        nav: { tab: 'overview' },
      },
      {
        title: 'Cross-channel pacing',
        body: 'The Pacing tab breaks spend by channel — Meta, Google, Taboola, AppLovin, OLV/CTV. Each row shows budget utilization, ROAS, and cost per conversion side by side.',
        target: '[data-tour="pacing-table"]',
        nav: { tab: 'pacing', pacingSubView: 'cross-channel' },
      },
      {
        title: 'Snapshot — period-over-period',
        body: 'The Snapshot view puts two time periods side by side. Quantify the lift from a budget shift, validate a test, or spot a trend break before it costs you.',
        target: '[data-tour="snapshot-content"]',
        nav: { tab: 'pacing', pacingSubView: 'snapshot' },
      },
      {
        title: 'AI agents',
        body: 'Two analysts trained on your data — a Paid Media Expert focused on channel optimization, and a Client Strategist focused on account health and campaign pacing.',
        target: '[data-tour="ivanbot-tab"]',
        nav: { tab: 'ivanbot' },
      },
      {
        title: 'Ask anything',
        body: 'Ask "which channels should I scale?" or "are we behind on conversions?" — the agents pull from the same data you just saw and give specific, number-backed answers.',
        target: '[data-tour="ivanbot-agents"]',
        nav: { tab: 'ivanbot' },
      },
    ],
  },
  {
    id: 'publisher',
    icon: <Globe size={26} />,
    title: 'Publisher Hub',
    subtitle: 'Newsletter performance, content intelligence, placement analytics, and pipeline.',
    time: '4 min',
    color: '#7C3AED',
    steps: [
      {
        title: 'Publisher Hub',
        body: 'Switch to the Publisher Hub for everything outside paid channels — newsletter partners, content performance, ad placements, and new business pipeline.',
        target: '[data-tour="dis-nav"]',
        nav: { disTab: 'library' },
      },
      {
        title: 'Newsletter Library',
        body: 'Every newsletter send logged at the individual level. Publisher, headline, spend, ROAS, and conversions — scroll through the full history or filter by partner.',
        target: '[data-tour="dis-content"]',
        nav: { disTab: 'library' },
      },
      {
        title: 'Content Repository',
        body: 'The Content Repository tracks what messaging converts — ROAS by content category, send type, and campaign stage across every publisher.',
        target: '[data-tour="dis-content"]',
        nav: { disTab: 'content-repo' },
      },
      {
        title: 'Placement Performance',
        body: 'Ad network analytics by placement — conversion rate, CPM, and revenue contribution. Compare placements side by side to see where the inventory is actually working.',
        target: '[data-tour="dis-placement"]',
        nav: { disTab: 'ad-network' },
      },
      {
        title: 'Planning Agent',
        body: 'The Planning Agent builds media plans from historical data. Give it a goal and budget — it recommends publishers and channels based on what has actually performed.',
        target: '[data-tour="dis-content"]',
        nav: { disTab: 'agents' },
      },
      {
        title: 'Dynamic Inventory',
        body: 'DIS shows every available placement — newsletter slots, ad network inventory, and scheduling. Used to plan the media calendar and avoid gaps in coverage.',
        target: '[data-tour="dis-content"]',
        nav: { disTab: 'matchmaker' },
      },
      {
        title: 'Pipeline',
        body: 'New publisher and partner prospects tracked by deal stage and expected value. Business development lives in the same platform as performance — no context switching.',
        target: '[data-tour="dis-newbiz"]',
        nav: { disTab: 'new-biz' },
      },
    ],
  },
];

// ── Journey Picker ─────────────────────────────────────────────────────────

function JourneyPicker({ onSelect, onClose }: { onSelect: (j: Journey) => void; onClose: () => void }) {
  return (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center p-4"
      style={{ backdropFilter: 'blur(8px)', background: 'rgba(0,0,0,0.75)' }}
    >
      <div
        className="rounded-2xl w-full max-w-lg shadow-2xl"
        style={{ background: '#111113', border: '1px solid rgba(255,255,255,0.1)' }}
      >
        <div className="px-6 pt-6 pb-4 flex items-start justify-between">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <Map size={15} className="text-zinc-500" />
              <span className="text-xs text-zinc-500 uppercase tracking-wider font-semibold">Guided tour</span>
            </div>
            <h2 className="text-xl font-bold text-white">What do you want to explore?</h2>
            <p className="text-sm text-zinc-500 mt-1">Pick a section and we'll walk you through every feature.</p>
          </div>
          <button onClick={onClose} className="text-zinc-500 hover:text-zinc-300 transition-colors p-1 rounded-lg hover:bg-zinc-800 mt-0.5">
            <X size={18} />
          </button>
        </div>

        <div className="px-6 pb-6 flex flex-col gap-3">
          {JOURNEYS.map((j) => (
            <button
              key={j.id}
              onClick={() => onSelect(j)}
              className="text-left p-4 rounded-xl transition-all group flex items-start gap-4"
              style={{ background: '#18181b', border: '1px solid rgba(255,255,255,0.08)' }}
              onMouseEnter={(e: React.MouseEvent<HTMLButtonElement>) => {
                (e.currentTarget as HTMLElement).style.borderColor = j.color + '50';
                (e.currentTarget as HTMLElement).style.background = j.color + '10';
              }}
              onMouseLeave={(e: React.MouseEvent<HTMLButtonElement>) => {
                (e.currentTarget as HTMLElement).style.borderColor = 'rgba(255,255,255,0.08)';
                (e.currentTarget as HTMLElement).style.background = '#18181b';
              }}
            >
              <div className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0" style={{ background: j.color + '20', color: j.color }}>
                {j.icon}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between mb-0.5">
                  <span className="text-sm font-semibold text-white">{j.title}</span>
                  <span className="text-xs text-zinc-600">{j.time}</span>
                </div>
                <p className="text-xs text-zinc-500 leading-relaxed">{j.subtitle}</p>
              </div>
              <ChevronRight size={14} className="shrink-0 mt-1 opacity-0 group-hover:opacity-100 transition-opacity" style={{ color: j.color }} />
            </button>
          ))}
        </div>

        <div className="px-6 pb-5 text-center">
          <span className="text-xs text-zinc-600">Best viewed on desktop · ~5 min each</span>
        </div>
      </div>
    </div>
  );
}

// ── Main component ─────────────────────────────────────────────────────────

interface GuidedTourProps {
  onNavigate: (nav: TourStep['nav']) => void;
}

export default function GuidedTour({ onNavigate }: GuidedTourProps) {
  const [phase, setPhase] = useState<'idle' | 'picker' | 'touring'>('idle');
  const [journey, setJourney] = useState<Journey | null>(null);
  const [idx, setIdx] = useState(0);

  // Refs for the DOM nodes — we drive them imperatively like Pan does
  const overlayRef = useRef<HTMLDivElement>(null);
  const spotRef   = useRef<HTMLDivElement>(null);
  const cardRef   = useRef<HTMLDivElement>(null);

  const positionUI = useCallback((target: Element | null) => {
    const spot = spotRef.current;
    const card = cardRef.current;
    if (!spot || !card) return;

    const pad = 8;

    // Double rAF so the DOM has settled after any nav action
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const rect = target ? target.getBoundingClientRect() : null;
      const has = !!(rect && (rect.width > 0 || rect.height > 0));

      if (has && rect) {
        spot.style.top    = (rect.top  - pad) + 'px';
        spot.style.left   = (rect.left - pad) + 'px';
        spot.style.width  = (rect.width  + pad * 2) + 'px';
        spot.style.height = (rect.height + pad * 2) + 'px';
      } else {
        // No target — collapse to center so card appears centered
        spot.style.top    = (window.innerHeight / 2) + 'px';
        spot.style.left   = (window.innerWidth  / 2) + 'px';
        spot.style.width  = '0px';
        spot.style.height = '0px';
      }

      const cardW = card.offsetWidth  || 320;
      const cardH = card.offsetHeight || 160;

      let top: number, left: number;

      if (has && rect) {
        const below = window.innerHeight - rect.bottom;
        const above = rect.top;
        if (below >= cardH + 24 || below >= above) {
          top = Math.min(rect.bottom + 16, window.innerHeight - cardH - 12);
        } else {
          top = Math.max(12, rect.top - cardH - 16);
        }
        left = Math.min(Math.max(12, rect.left), window.innerWidth - cardW - 12);
      } else {
        top  = (window.innerHeight - cardH) / 2;
        left = (window.innerWidth  - cardW) / 2;
      }

      card.style.top  = Math.max(8, top)  + 'px';
      card.style.left = Math.max(8, left) + 'px';
    }));
  }, []);

  const renderStep = useCallback((j: Journey, stepIdx: number) => {
    const step = j.steps[stepIdx];
    if (!step) return;

    // 1. Fire nav first
    if (step.nav) onNavigate(step.nav);

    // 2. Update card text immediately
    const labelEl = document.getElementById('mt-step-label');
    const titleEl = document.getElementById('mt-step-title');
    const bodyEl  = document.getElementById('mt-step-body');
    const backBtn = document.getElementById('mt-back-btn') as HTMLButtonElement | null;
    const nextBtn = document.getElementById('mt-next-btn') as HTMLButtonElement | null;

    if (labelEl) labelEl.textContent = `Step ${stepIdx + 1} of ${j.steps.length}`;
    if (titleEl) titleEl.textContent = step.title;
    if (bodyEl)  bodyEl.textContent  = step.body;
    if (backBtn) backBtn.style.visibility = stepIdx === 0 ? 'hidden' : 'visible';
    if (nextBtn) nextBtn.textContent = stepIdx === j.steps.length - 1 ? 'Finish' : 'Next →';

    // 3. Poll for target — React re-renders after nav can take 200-400ms
    if (!step.target) {
      positionUI(null);
      return;
    }
    let attempts = 0;
    const poll = () => {
      const el = document.querySelector(step.target!);
      const rect = el ? el.getBoundingClientRect() : null;
      const visible = !!(rect && rect.width > 0 && rect.height > 0);
      if (visible) {
        el!.scrollIntoView({ block: 'center', inline: 'nearest' });
        positionUI(el);
      } else if (attempts < 20) {
        attempts++;
        setTimeout(poll, 80);
      } else {
        // Gave up — center card
        positionUI(null);
      }
    };
    setTimeout(poll, 80);
  }, [onNavigate, positionUI]);

  const startJourney = (j: Journey) => {
    setJourney(j);
    setIdx(0);
    setPhase('touring');
  };

  const closeTour = useCallback(() => {
    setPhase('idle');
    setJourney(null);
    setIdx(0);
  }, []);

  const goNext = useCallback(() => {
    if (!journey) return;
    if (idx >= journey.steps.length - 1) { closeTour(); return; }
    const next = idx + 1;
    setIdx(next);
    renderStep(journey, next);
  }, [journey, idx, closeTour, renderStep]);

  const goBack = useCallback(() => {
    if (!journey || idx <= 0) return;
    const prev = idx - 1;
    setIdx(prev);
    renderStep(journey, prev);
  }, [journey, idx, renderStep]);

  // When phase becomes 'touring' and journey is set, render step 0
  useEffect(() => {
    if (phase === 'touring' && journey) {
      renderStep(journey, 0);
    }
  }, [phase, journey, renderStep]);

  // Re-measure on scroll/resize
  useEffect(() => {
    if (phase !== 'touring' || !journey) return;
    const step = journey.steps[idx];
    const measure = () => {
      const el = step.target ? document.querySelector(step.target) : null;
      positionUI(el);
    };
    window.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
    };
  }, [phase, journey, idx, positionUI]);

  // Enter key — attach once when touring starts, remove when done
  useEffect(() => {
    if (phase !== 'touring') return;
    let lastKey = 0;
    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'Enter') return;
      e.stopPropagation();
      const now = Date.now();
      if (now - lastKey < 350) return;
      lastKey = now;
      goNext();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [phase, goNext]);

  const accentColor = journey?.color ?? '#00B4D8';

  return (
    <>
      {/* Floating trigger */}
      {phase === 'idle' && (
        <button
          onClick={() => setPhase('picker')}
          className="fixed bottom-20 right-6 z-[9000] flex items-center gap-2 px-4 py-2.5 rounded-full text-sm font-semibold shadow-lg transition-all hover:scale-105 active:scale-95"
          style={{
            background: 'linear-gradient(135deg, #1a1a2e 0%, #16213e 100%)',
            border: '1px solid rgba(255,255,255,0.15)',
            color: '#fff',
            boxShadow: '0 4px 24px rgba(0,0,0,0.5), 0 0 0 1px rgba(255,255,255,0.05)',
          }}
        >
          <Map size={15} className="text-zinc-400" />
          Take the tour
        </button>
      )}

      {/* Journey picker */}
      {phase === 'picker' && <JourneyPicker onSelect={startJourney} onClose={closeTour} />}

      {/* Tour overlay — matches Pan Construction structure exactly */}
      {phase === 'touring' && (
        <div ref={overlayRef} style={{ display: 'block', position: 'fixed', inset: 0, zIndex: 9000, pointerEvents: 'none' }}>
          {/* Spotlight — single div with giant box-shadow darkening everything outside */}
          <div
            ref={spotRef}
            style={{
              position: 'fixed',
              borderRadius: 10,
              boxShadow: '0 0 0 9999px rgba(10,13,18,0.75)',
              transition: 'top .3s cubic-bezier(.4,0,.2,1), left .3s cubic-bezier(.4,0,.2,1), width .3s, height .3s',
              pointerEvents: 'none',
              zIndex: 9001,
              // Start collapsed at center
              top: '50%', left: '50%', width: 0, height: 0,
            }}
          />

          {/* Tour card */}
          <div
            ref={cardRef}
            style={{
              position: 'fixed',
              width: 320,
              maxWidth: 'calc(100vw - 24px)',
              background: '#18181b',
              borderRadius: 12,
              border: '1px solid rgba(255,255,255,0.1)',
              boxShadow: '0 12px 40px rgba(0,0,0,0.5)',
              padding: 18,
              zIndex: 9002,
              pointerEvents: 'all',
              transition: 'top .3s cubic-bezier(.4,0,.2,1), left .3s cubic-bezier(.4,0,.2,1)',
              // Start centered
              top: '50%', left: '50%',
            }}
          >
            {/* Step label */}
            <div id="mt-step-label" style={{ fontSize: 10, fontWeight: 800, letterSpacing: '.07em', textTransform: 'uppercase', color: accentColor, marginBottom: 7 }} />

            {/* Title */}
            <div id="mt-step-title" style={{ fontSize: 15, fontWeight: 800, color: '#f4f4f5', marginBottom: 8, letterSpacing: '-.01em', lineHeight: 1.3 }} />

            {/* Body */}
            <div id="mt-step-body" style={{ fontSize: 12.5, color: '#a1a1aa', lineHeight: 1.6, marginBottom: 16 }} />

            {/* Progress bar */}
            <div style={{ height: 2, background: 'rgba(255,255,255,0.08)', borderRadius: 999, overflow: 'hidden', marginBottom: 14 }}>
              <div
                style={{
                  height: '100%',
                  background: accentColor,
                  borderRadius: 999,
                  width: `${((idx + 1) / (journey?.steps.length ?? 1)) * 100}%`,
                  transition: 'width .3s',
                }}
              />
            </div>

            {/* Controls */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                onClick={closeTour}
                style={{ fontSize: 12, color: '#71717a', background: 'none', border: 'none', cursor: 'pointer', padding: '4px 0' }}
              >
                Skip
              </button>
              <div style={{ flex: 1 }} />
              <button
                id="mt-back-btn"
                onClick={goBack}
                style={{
                  fontSize: 12, fontWeight: 600, color: '#a1a1aa', background: '#27272a',
                  border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8,
                  padding: '6px 12px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4,
                  visibility: 'hidden',
                }}
              >
                <ChevronLeft size={12} />Back
              </button>
              <button
                id="mt-next-btn"
                onClick={goNext}
                style={{
                  fontSize: 12, fontWeight: 700, color: '#fff', background: accentColor,
                  border: 'none', borderRadius: 8, padding: '6px 14px', cursor: 'pointer',
                }}
              >
                Next →
              </button>
            </div>
            <div style={{ textAlign: 'right', fontSize: 10, color: '#52525b', marginTop: 8 }}>
              or press <kbd style={{ fontFamily: 'inherit', fontSize: 9, background: '#27272a', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 3, padding: '1px 4px', color: '#a1a1aa' }}>Enter</kbd>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
