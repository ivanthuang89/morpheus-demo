'use client';

import { useState, useEffect, useCallback } from 'react';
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
  target?: string;
  nav?: {
    tab?: string;
    disTab?: string;
    pacingSubView?: string;
  };
  position?: 'top' | 'bottom' | 'left' | 'right' | 'center';
  scrollTo?: boolean;
}

// ── Journey definitions ────────────────────────────────────────────────────

const JOURNEYS: Journey[] = [
  {
    id: 'paid',
    icon: <BarChart2 size={28} />,
    title: 'Paid Media',
    subtitle: 'Portfolio overview, channel pacing, snapshot comparisons, and AI agents — end to end.',
    time: '5 min',
    color: '#00B4D8',
    steps: [
      {
        title: 'Welcome to Morpheus',
        body: 'Morpheus is a performance marketing intelligence platform. It gives your team a real-time view of every dollar spent and every dollar generated — across every channel, in one place.',
        position: 'center',
      },
      {
        title: 'Portfolio Overview',
        body: 'The Overview is your command center. Every active account sits in this table — spend, revenue, ROAS, and conversion count at a glance. Color-coded signals surface problems before they compound.',
        target: '[data-tour="overview-tab"]',
        nav: { tab: 'overview' },
        position: 'bottom',
        scrollTo: true,
      },
      {
        title: 'ROAS signals across the portfolio',
        body: 'Green means outperforming target. Red flags accounts that need attention. The range is real — from under 0.5x to over 1.4x — so you can see the full distribution at a glance without digging into individual accounts.',
        target: '[data-tour="overview-table"]',
        position: 'top',
        scrollTo: true,
      },
      {
        title: 'Cross-channel pacing',
        body: 'The Pacing tab breaks spend down by channel — Meta, Google, Taboola, AppLovin, OLV/CTV, and more. Budget utilization and performance side-by-side, with variance flagged automatically.',
        target: '[data-tour="pacing-tab"]',
        nav: { tab: 'pacing', pacingSubView: 'cross-channel' },
        position: 'bottom',
        scrollTo: true,
      },
      {
        title: 'Channel-level performance table',
        body: 'Every channel row shows impressions, clicks, CPL, ROAS, and cost per conversion. Channels that are over- or under-pacing against target are flagged so you can rebalance fast — no manual calculations.',
        target: '[data-tour="pacing-table"]',
        position: 'top',
        scrollTo: true,
      },
      {
        title: 'Snapshot — period-over-period',
        body: 'The Snapshot view compares any two time periods side by side. Spot trend breaks, validate tests, or quantify the impact of a budget shift — across all channels or drilled into one.',
        target: '[data-tour="pacing-tab"]',
        nav: { tab: 'pacing', pacingSubView: 'cross-channel' },
        position: 'bottom',
        scrollTo: true,
      },
      {
        title: 'AI agents',
        body: 'The Agents tab surfaces two AI analysts — a Paid Media Expert trained on channel optimization and a Client Strategist focused on account health and campaign pacing. Ask them anything about performance.',
        target: '[data-tour="ivanbot-tab"]',
        nav: { tab: 'ivanbot' },
        position: 'bottom',
        scrollTo: true,
      },
      {
        title: 'Two specialist personas',
        body: 'The Paid Media Expert answers channel-level questions: which channels are working, where budget is wasted, how to rebalance. The Client Strategist handles the bigger picture: pacing vs goal, account health, what the numbers mean for the campaign.',
        target: '[data-tour="ivanbot-agents"]',
        position: 'top',
        scrollTo: true,
      },
      {
        title: 'That\'s the Paid Media view',
        body: 'Portfolio oversight, channel pacing, period comparisons, and AI analysis — all in one platform. Ready to see the publisher intelligence side? Pick the Publisher Hub journey.',
        position: 'center',
      },
    ],
  },
  {
    id: 'publisher',
    icon: <Globe size={28} />,
    title: 'Publisher Hub',
    subtitle: 'Newsletter performance, content intelligence, placement analytics, and new business pipeline.',
    time: '5 min',
    color: '#7C3AED',
    steps: [
      {
        title: 'The Publisher Hub',
        body: 'The Publisher Hub is where media intelligence lives beyond paid channels. It tracks newsletter partners, content performance, ad placements, and new business — all in one unified view.',
        target: '[data-tour="dis-nav"]',
        nav: { disTab: 'library' },
        position: 'bottom',
        scrollTo: true,
      },
      {
        title: 'Newsletter Library',
        body: 'Every newsletter send tracked at the individual level — publisher, headline, spend, ROAS, and conversions. See which partners are driving results and which aren\'t earning their spend.',
        nav: { disTab: 'library' },
        position: 'center',
      },
      {
        title: 'Send-level ROAS variance',
        body: 'Not all sends perform the same. The library surfaces the full range — from breakout sends at 800%+ ROAS to underperformers below 100%. Spot the patterns in headline, format, and audience before you renew or expand.',
        nav: { disTab: 'library' },
        position: 'center',
      },
      {
        title: 'Content Repository',
        body: 'The Content Repository tracks creative performance across all publishers and placements. ROAS by content category, send type, and campaign stage — so you know what messaging actually converts.',
        nav: { disTab: 'content-repo' },
        position: 'center',
      },
      {
        title: 'Placement Performance',
        body: 'The Placement Performance tab shows ad network analytics — which placements are driving conversions, CPMs, and revenue contribution. Compare placements side by side across the network.',
        nav: { disTab: 'ad-network' },
        position: 'center',
      },
      {
        title: 'Planning Agent',
        body: 'The Planning Agent helps build media plans informed by historical performance. Input a goal and budget, and it surfaces publisher and channel recommendations based on what has actually worked.',
        nav: { disTab: 'agents' },
        position: 'center',
      },
      {
        title: 'DIS — Dynamic Inventory',
        body: 'The DIS tab shows the full available media inventory — newsletter placements, ad network slots, and scheduling. Used for media planning and ensuring you\'re maximizing the available media calendar.',
        nav: { disTab: 'matchmaker' },
        position: 'center',
      },
      {
        title: 'Pipeline',
        body: 'The Pipeline tab tracks new publisher and partner prospects — deal stage, expected value, and next steps. Business development and media planning in the same platform you use to measure performance.',
        nav: { disTab: 'new-biz' },
        position: 'center',
      },
      {
        title: 'That\'s Morpheus',
        body: 'Paid media intelligence, publisher performance, content analytics, and new business — built for performance marketing teams that operate at scale. Close to explore on your own.',
        position: 'center',
      },
    ],
  },
];

// ── Spotlight overlay ──────────────────────────────────────────────────────

function SpotlightOverlay({ targetRect, onClick }: { targetRect: DOMRect | null; onClick: () => void }) {
  if (!targetRect) {
    return <div className="fixed inset-0 bg-black/60 z-[9998]" onClick={onClick} style={{ backdropFilter: 'blur(1px)' }} />;
  }

  const pad = 8;
  const top = targetRect.top - pad;
  const left = targetRect.left - pad;
  const width = targetRect.width + pad * 2;
  const height = targetRect.height + pad * 2;

  return (
    <div className="fixed inset-0 z-[9998] pointer-events-none">
      <div className="absolute inset-x-0 top-0 bg-black/60" style={{ height: Math.max(0, top), backdropFilter: 'blur(1px)' }} />
      <div className="absolute inset-x-0 bottom-0 bg-black/60" style={{ top: Math.max(0, top + height), backdropFilter: 'blur(1px)' }} />
      <div className="absolute bg-black/60" style={{ top: Math.max(0, top), left: 0, width: Math.max(0, left), height, backdropFilter: 'blur(1px)' }} />
      <div className="absolute bg-black/60" style={{ top: Math.max(0, top), left: Math.max(0, left + width), right: 0, height, backdropFilter: 'blur(1px)' }} />
      <div
        className="absolute rounded-lg pointer-events-auto"
        style={{
          top: Math.max(0, top), left: Math.max(0, left), width, height,
          boxShadow: '0 0 0 2px rgba(255,255,255,0.3), 0 0 30px 4px rgba(255,255,255,0.08)',
          border: '1.5px solid rgba(255,255,255,0.2)',
        }}
        onClick={onClick}
      />
    </div>
  );
}

// ── Tooltip ────────────────────────────────────────────────────────────────

function TourTooltip({ step, stepIndex, totalSteps, journey, onNext, onPrev, onClose, targetRect }: {
  step: TourStep; stepIndex: number; totalSteps: number; journey: Journey;
  onNext: () => void; onPrev: () => void; onClose: () => void; targetRect: DOMRect | null;
}) {
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === totalSteps - 1;

  const getPosition = (): React.CSSProperties => {
    if (!targetRect || step.position === 'center') {
      return { position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', maxWidth: 400 };
    }
    const pad = 16;
    const tooltipWidth = 360;
    const tooltipHeight = 190;
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    let top = 0, left = 0;
    if (step.position === 'bottom') { top = targetRect.bottom + pad; left = targetRect.left + targetRect.width / 2 - tooltipWidth / 2; }
    else if (step.position === 'top') { top = targetRect.top - tooltipHeight - pad; left = targetRect.left + targetRect.width / 2 - tooltipWidth / 2; }
    else if (step.position === 'right') { top = targetRect.top + targetRect.height / 2 - tooltipHeight / 2; left = targetRect.right + pad; }
    else if (step.position === 'left') { top = targetRect.top + targetRect.height / 2 - tooltipHeight / 2; left = targetRect.left - tooltipWidth - pad; }
    left = Math.max(16, Math.min(left, viewportW - tooltipWidth - 16));
    top = Math.max(16, Math.min(top, viewportH - tooltipHeight - 16));
    return { position: 'fixed', top, left, width: tooltipWidth };
  };

  return (
    <div className="z-[9999] rounded-xl shadow-2xl" style={{ ...getPosition(), background: '#18181b', border: '1px solid rgba(255,255,255,0.1)' }}>
      <div className="px-4 pt-4 pb-2 flex items-center justify-between" style={{ borderBottom: '1px solid rgba(255,255,255,0.07)' }}>
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider" style={{ color: journey.color }}>{journey.title}</span>
          <span className="text-xs text-zinc-600">{stepIndex + 1} / {totalSteps}</span>
        </div>
        <button onClick={onClose} className="text-zinc-500 hover:text-zinc-300 transition-colors p-0.5 rounded"><X size={14} /></button>
      </div>
      <div className="px-4 py-3">
        <p className="text-sm font-semibold text-white mb-1.5">{step.title}</p>
        <p className="text-sm text-zinc-400 leading-relaxed">{step.body}</p>
      </div>
      <div className="px-4 pb-1">
        <div className="h-0.5 bg-zinc-800 rounded-full overflow-hidden">
          <div className="h-full rounded-full transition-all duration-300" style={{ width: `${((stepIndex + 1) / totalSteps) * 100}%`, background: journey.color }} />
        </div>
      </div>
      <div className="px-4 py-3 flex items-center justify-between">
        <button onClick={onClose} className="text-xs text-zinc-500 hover:text-zinc-300 transition-colors">Skip tour</button>
        <div className="flex items-center gap-2">
          {!isFirst && (
            <button onClick={onPrev} className="flex items-center gap-1 text-xs text-zinc-400 hover:text-white transition-colors px-3 py-1.5 rounded-lg border border-zinc-700 hover:border-zinc-500">
              <ChevronLeft size={12} />Back
            </button>
          )}
          <button
            onClick={isLast ? onClose : onNext}
            className="flex items-center gap-1 text-xs font-semibold px-4 py-1.5 rounded-lg transition-all"
            style={{ background: journey.color, color: '#fff' }}
          >
            {isLast ? 'Finish' : 'Next'}{!isLast && <ChevronRight size={12} />}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Journey picker ─────────────────────────────────────────────────────────

function JourneyPicker({ onSelect, onClose }: { onSelect: (journey: Journey) => void; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4" style={{ backdropFilter: 'blur(8px)', background: 'rgba(0,0,0,0.75)' }}>
      <div className="rounded-2xl w-full max-w-lg shadow-2xl" style={{ background: '#111113', border: '1px solid rgba(255,255,255,0.1)' }}>
        <div className="px-6 pt-6 pb-4 flex items-start justify-between">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <Map size={16} className="text-zinc-500" />
              <span className="text-xs text-zinc-500 uppercase tracking-wider font-semibold">Guided tour</span>
            </div>
            <h2 className="text-xl font-bold text-white">What do you want to explore?</h2>
            <p className="text-sm text-zinc-500 mt-1">Pick a section and we'll walk you through every feature.</p>
          </div>
          <button onClick={onClose} className="text-zinc-500 hover:text-zinc-300 transition-colors p-1 rounded-lg hover:bg-zinc-800 mt-0.5"><X size={18} /></button>
        </div>
        <div className="px-6 pb-6 flex flex-col gap-3">
          {JOURNEYS.map((journey) => (
            <button
              key={journey.id}
              onClick={() => onSelect(journey)}
              className="text-left p-4 rounded-xl transition-all group flex items-start gap-4"
              style={{ background: '#18181b', border: '1px solid rgba(255,255,255,0.08)' }}
              onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.borderColor = journey.color + '50'; (e.currentTarget as HTMLElement).style.background = journey.color + '10'; }}
              onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.borderColor = 'rgba(255,255,255,0.08)'; (e.currentTarget as HTMLElement).style.background = '#18181b'; }}
            >
              <div className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0" style={{ background: journey.color + '20', color: journey.color }}>
                {journey.icon}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between mb-0.5">
                  <span className="text-sm font-semibold text-white">{journey.title}</span>
                  <span className="text-xs text-zinc-600">{journey.time}</span>
                </div>
                <p className="text-xs text-zinc-500 leading-relaxed">{journey.subtitle}</p>
              </div>
              <ChevronRight size={14} className="shrink-0 mt-1 opacity-0 group-hover:opacity-100 transition-opacity" style={{ color: journey.color }} />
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
  const [activeJourney, setActiveJourney] = useState<Journey | null>(null);
  const [stepIndex, setStepIndex] = useState(0);
  const [targetRect, setTargetRect] = useState<DOMRect | null>(null);

  const measureTarget = useCallback((selector?: string) => {
    if (!selector) { setTargetRect(null); return; }
    const el = document.querySelector(selector);
    setTargetRect(el ? el.getBoundingClientRect() : null);
  }, []);

  const activateStep = useCallback((step: TourStep, delay = 80) => {
    if (step.nav) onNavigate(step.nav);
    if (step.scrollTo && step.target) {
      setTimeout(() => { document.querySelector(step.target!)?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, delay);
    }
    setTimeout(() => measureTarget(step.target), delay + 50);
  }, [onNavigate, measureTarget]);

  useEffect(() => {
    if (phase !== 'touring' || !activeJourney) return;
    const step = activeJourney.steps[stepIndex];
    const update = () => measureTarget(step.target);
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => { window.removeEventListener('scroll', update); window.removeEventListener('resize', update); };
  }, [phase, activeJourney, stepIndex, measureTarget]);

  const startJourney = (journey: Journey) => {
    setActiveJourney(journey); setStepIndex(0); setPhase('touring'); activateStep(journey.steps[0]);
  };
  const goNext = () => {
    if (!activeJourney) return;
    const next = stepIndex + 1;
    if (next >= activeJourney.steps.length) { closeTour(); return; }
    setStepIndex(next); activateStep(activeJourney.steps[next]);
  };
  const goPrev = () => {
    if (!activeJourney || stepIndex === 0) return;
    const prev = stepIndex - 1; setStepIndex(prev); activateStep(activeJourney.steps[prev]);
  };
  const closeTour = () => { setPhase('idle'); setActiveJourney(null); setStepIndex(0); setTargetRect(null); };

  return (
    <>
      {phase === 'idle' && (
        <button
          onClick={() => setPhase('picker')}
          className="fixed bottom-20 right-6 z-[9000] flex items-center gap-2 px-4 py-2.5 rounded-full text-sm font-semibold shadow-lg transition-all hover:scale-105 active:scale-95"
          style={{ background: 'linear-gradient(135deg, #1a1a2e 0%, #16213e 100%)', border: '1px solid rgba(255,255,255,0.15)', color: '#fff', boxShadow: '0 4px 24px rgba(0,0,0,0.5), 0 0 0 1px rgba(255,255,255,0.05)' }}
        >
          <Map size={15} className="text-zinc-400" />
          Take the tour
        </button>
      )}
      {phase === 'picker' && <JourneyPicker onSelect={startJourney} onClose={closeTour} />}
      {phase === 'touring' && activeJourney && (
        <>
          <SpotlightOverlay targetRect={targetRect} onClick={goNext} />
          <TourTooltip step={activeJourney.steps[stepIndex]} stepIndex={stepIndex} totalSteps={activeJourney.steps.length} journey={activeJourney} onNext={goNext} onPrev={goPrev} onClose={closeTour} targetRect={targetRect} />
        </>
      )}
    </>
  );
}
