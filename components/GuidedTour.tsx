'use client';

import { useState, useEffect, useCallback } from 'react';
import { X, ChevronRight, ChevronLeft, Map, TrendingUp, Briefcase, LayoutDashboard, Zap } from 'lucide-react';

// ── Types ──────────────────────────────────────────────────────────────────

type JourneyId = 'raise' | 'pitch' | 'portfolio' | 'full';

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
  target?: string;           // CSS selector for spotlight element
  nav?: {                    // If set, the tour engine will trigger this nav action
    tab?: string;            // 'overview' | 'pacing' | 'ivanbot'
    disTab?: string;         // publisher hub tab
    pacingSubView?: string;  // 'cross-channel'
  };
  position?: 'top' | 'bottom' | 'left' | 'right' | 'center';
  scrollTo?: boolean;
}

// ── Journey definitions ────────────────────────────────────────────────────

const JOURNEYS: Journey[] = [
  {
    id: 'raise',
    icon: <TrendingUp size={28} />,
    title: 'The Raise',
    subtitle: 'Follow a live issuer mid-campaign — from spend to funded dollars.',
    time: '4 min',
    color: '#00B4D8',
    steps: [
      {
        title: 'Welcome to Morpheus',
        body: 'Morpheus is DealMaker\'s marketing intelligence platform. It gives issuers and their teams a real-time view of every dollar spent and every dollar raised — in one place.',
        position: 'center',
      },
      {
        title: 'The Overview',
        body: 'The Overview is your campaign command center. For every issuer, you see spend, funded dollars, ROAS, and investor count at a glance — all updated daily.',
        target: '[data-tour="overview-tab"]',
        nav: { tab: 'overview' },
        position: 'bottom',
        scrollTo: true,
      },
      {
        title: 'Portfolio-level ROAS',
        body: 'Green means outperforming target. Red flags issuers that need attention. Morpheus surfaces these signals automatically — no manual reporting required.',
        target: '[data-tour="overview-table"]',
        position: 'top',
        scrollTo: true,
      },
      {
        title: 'Cross-channel pacing',
        body: 'The Pacing tab breaks spend down by channel — Meta, Google, Taboola, AppLovin, and more. You see budget utilization and performance side-by-side.',
        target: '[data-tour="pacing-tab"]',
        nav: { tab: 'pacing', pacingSubView: 'cross-channel' },
        position: 'bottom',
        scrollTo: true,
      },
      {
        title: 'Channel-level detail',
        body: 'Every channel row shows impressions, clicks, CPL, and ROAS. Morpheus flags channels that are over- or under-pacing against target so you can rebalance fast.',
        target: '[data-tour="pacing-table"]',
        position: 'top',
        scrollTo: true,
      },
      {
        title: 'That\'s the Raise journey',
        body: 'You\'ve seen how Morpheus tracks a live raise from spend through ROAS to funded dollars. Ready to explore more? Pick another journey or close to explore on your own.',
        position: 'center',
      },
    ],
  },
  {
    id: 'pitch',
    icon: <Briefcase size={28} />,
    title: 'The Pitch',
    subtitle: 'See Morpheus through the eyes of a prospect evaluating the platform.',
    time: '5 min',
    color: '#7C3AED',
    steps: [
      {
        title: 'What makes Morpheus different',
        body: 'Most platforms report on what already happened. Morpheus shows you what\'s happening now — and surfaces the why behind every performance signal.',
        position: 'center',
      },
      {
        title: 'Portfolio Overview',
        body: 'Your first screen is a portfolio of all active issuers. ROAS, spend, and funded dollars for every account. One screen, full picture.',
        target: '[data-tour="overview-tab"]',
        nav: { tab: 'overview' },
        position: 'bottom',
        scrollTo: true,
      },
      {
        title: 'Real performance variance',
        body: 'Not all raises perform the same. Morpheus shows real variance — from 0.47x to 1.42x ROAS — so you can spot outliers, learn from winners, and fix problems before they compound.',
        target: '[data-tour="overview-table"]',
        position: 'top',
        scrollTo: true,
      },
      {
        title: 'AI-powered agents',
        body: 'The Agents tab surfaces two AI analysts — a Paid Media Expert and a Client Strategist. Ask them anything about performance, pacing, or account health.',
        target: '[data-tour="ivanbot-tab"]',
        nav: { tab: 'ivanbot' },
        position: 'bottom',
        scrollTo: true,
      },
      {
        title: 'Ask the right question',
        body: 'The agents are trained on Morpheus data — they know the channels, the issuers, and the benchmarks. Ask "why is my ROAS low?" and get a real answer, not a summary.',
        target: '[data-tour="ivanbot-agents"]',
        position: 'top',
        scrollTo: true,
      },
      {
        title: 'Publisher Intelligence',
        body: 'The Publisher Hub tracks newsletter performance across Morning Brew, BizDaily, and more. Send-level ROAS, funded amounts, and content category — all in one view.',
        target: '[data-tour="dis-nav"]',
        nav: { disTab: 'library' },
        position: 'bottom',
        scrollTo: true,
      },
      {
        title: 'That\'s the Pitch',
        body: 'Portfolio visibility, AI-powered analysis, and publisher intelligence — built for teams running complex raises. Close to explore on your own, or pick another journey.',
        position: 'center',
      },
    ],
  },
  {
    id: 'portfolio',
    icon: <LayoutDashboard size={28} />,
    title: 'The Portfolio',
    subtitle: 'Navigate a multi-issuer account like a DealMaker strategist.',
    time: '4 min',
    color: '#10B981',
    steps: [
      {
        title: 'Managing multiple raises',
        body: 'The best teams don\'t manage one raise at a time. Morpheus is built for portfolio-level oversight — multiple issuers, multiple channels, one platform.',
        position: 'center',
      },
      {
        title: 'Switch between issuers',
        body: 'The issuer selector at the top lets you jump between any active account instantly. All tabs update in real time for the selected issuer.',
        target: '[data-tour="issuer-selector"]',
        nav: { tab: 'overview' },
        position: 'bottom',
        scrollTo: true,
      },
      {
        title: 'Portfolio-level ROAS signals',
        body: 'Color-coded ROAS cells tell you at a glance which issuers are winning and which need intervention. No spreadsheet pivot required.',
        target: '[data-tour="overview-table"]',
        position: 'top',
        scrollTo: true,
      },
      {
        title: 'Issuer snapshot',
        body: 'The Snapshot view gives a point-in-time summary of any issuer — total raised, pacing against goal, days remaining, and channel breakdown.',
        target: '[data-tour="pacing-tab"]',
        nav: { tab: 'pacing', pacingSubView: 'cross-channel' },
        position: 'bottom',
        scrollTo: true,
      },
      {
        title: 'Cross-channel pacing',
        body: 'Compare performance across all channels for any issuer — spend, ROAS, and CPL. Spot where budget is working and where it isn\'t.',
        target: '[data-tour="pacing-table"]',
        position: 'top',
        scrollTo: true,
      },
      {
        title: 'That\'s the Portfolio view',
        body: 'Multi-issuer navigation, ROAS signals, and channel-level pacing — Morpheus gives portfolio managers the visibility to stay ahead of every raise.',
        position: 'center',
      },
    ],
  },
  {
    id: 'full',
    icon: <Zap size={28} />,
    title: 'Full Demo',
    subtitle: 'Walk through every section of the platform end-to-end.',
    time: '8 min',
    color: '#F59E0B',
    steps: [
      {
        title: 'Welcome to the full Morpheus demo',
        body: 'You\'re about to walk through every part of the platform — from portfolio overview to publisher intelligence. This is the complete picture.',
        position: 'center',
      },
      {
        title: 'Portfolio Overview',
        body: 'Start here every morning. All active issuers, ROAS signals, spend totals, and funded dollars in one view. Color-coded for instant prioritization.',
        target: '[data-tour="overview-tab"]',
        nav: { tab: 'overview' },
        position: 'bottom',
        scrollTo: true,
      },
      {
        title: 'ROAS variance across the portfolio',
        body: 'Every issuer has a different ROAS profile based on their audience, channel mix, and campaign stage. Morpheus surfaces the full range — from underperformers to breakout accounts.',
        target: '[data-tour="overview-table"]',
        position: 'top',
        scrollTo: true,
      },
      {
        title: 'Cross-channel pacing',
        body: 'Drill into any issuer\'s channel breakdown. Meta, Google, Taboola, AppLovin, OLV/CTV — budget, spend, and ROAS for each.',
        target: '[data-tour="pacing-tab"]',
        nav: { tab: 'pacing', pacingSubView: 'cross-channel' },
        position: 'bottom',
        scrollTo: true,
      },
      {
        title: 'Channel performance table',
        body: 'Every channel row shows the full picture — impressions, clicks, CPL, funded ROAS, and pacing against target. Flags surface automatically when a channel drifts.',
        target: '[data-tour="pacing-table"]',
        position: 'top',
        scrollTo: true,
      },
      {
        title: 'AI Agents',
        body: 'Two specialized agents — a Paid Media Expert and a Client Strategist — are trained on Morpheus data. Ask them anything.',
        target: '[data-tour="ivanbot-tab"]',
        nav: { tab: 'ivanbot' },
        position: 'bottom',
        scrollTo: true,
      },
      {
        title: 'Agent personas',
        body: 'The Paid Media Expert answers channel-level questions. The Client Strategist handles raise pacing, investor outcomes, and account health. Each agent has its own context.',
        target: '[data-tour="ivanbot-agents"]',
        position: 'top',
        scrollTo: true,
      },
      {
        title: 'Publisher Hub — Newsletter Library',
        body: 'The DIS tab opens the Publisher Hub. Start with the Newsletter Library — send-level performance for every newsletter partner.',
        target: '[data-tour="dis-nav"]',
        nav: { disTab: 'library' },
        position: 'bottom',
        scrollTo: true,
      },
      {
        title: 'Content Repository',
        body: 'The Content Repository tracks creative performance across all publishers — ROAS by content category, send type, and audience segment.',
        nav: { disTab: 'content-repo' },
        position: 'center',
      },
      {
        title: 'Pipeline',
        body: 'The Pipeline tab is where new business lives. Track warm prospects, deal stage, and expected close — all in the same platform used to run the raise.',
        nav: { disTab: 'new-biz' },
        position: 'center',
      },
      {
        title: 'That\'s Morpheus',
        body: 'Portfolio oversight, channel pacing, AI agents, and publisher intelligence — built for teams that run raises at scale. Close to explore on your own.',
        position: 'center',
      },
    ],
  },
];

// ── Spotlight overlay ──────────────────────────────────────────────────────

function SpotlightOverlay({
  targetRect,
  onClick,
}: {
  targetRect: DOMRect | null;
  onClick: () => void;
}) {
  if (!targetRect) {
    return (
      <div
        className="fixed inset-0 bg-black/60 z-[9998]"
        onClick={onClick}
        style={{ backdropFilter: 'blur(1px)' }}
      />
    );
  }

  const pad = 8;
  const top = targetRect.top - pad;
  const left = targetRect.left - pad;
  const width = targetRect.width + pad * 2;
  const height = targetRect.height + pad * 2;

  return (
    <div className="fixed inset-0 z-[9998] pointer-events-none">
      {/* Top */}
      <div
        className="absolute inset-x-0 top-0 bg-black/60"
        style={{ height: Math.max(0, top), backdropFilter: 'blur(1px)' }}
      />
      {/* Bottom */}
      <div
        className="absolute inset-x-0 bottom-0 bg-black/60"
        style={{ top: Math.max(0, top + height), backdropFilter: 'blur(1px)' }}
      />
      {/* Left */}
      <div
        className="absolute bg-black/60"
        style={{
          top: Math.max(0, top),
          left: 0,
          width: Math.max(0, left),
          height,
          backdropFilter: 'blur(1px)',
        }}
      />
      {/* Right */}
      <div
        className="absolute bg-black/60"
        style={{
          top: Math.max(0, top),
          left: Math.max(0, left + width),
          right: 0,
          height,
          backdropFilter: 'blur(1px)',
        }}
      />
      {/* Highlight ring */}
      <div
        className="absolute rounded-lg pointer-events-auto"
        style={{
          top: Math.max(0, top),
          left: Math.max(0, left),
          width,
          height,
          boxShadow: '0 0 0 2px rgba(255,255,255,0.3), 0 0 30px 4px rgba(255,255,255,0.08)',
          border: '1.5px solid rgba(255,255,255,0.2)',
        }}
        onClick={onClick}
      />
    </div>
  );
}

// ── Tooltip ────────────────────────────────────────────────────────────────

function TourTooltip({
  step,
  stepIndex,
  totalSteps,
  journey,
  onNext,
  onPrev,
  onClose,
  targetRect,
}: {
  step: TourStep;
  stepIndex: number;
  totalSteps: number;
  journey: Journey;
  onNext: () => void;
  onPrev: () => void;
  onClose: () => void;
  targetRect: DOMRect | null;
}) {
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === totalSteps - 1;

  const getPosition = (): React.CSSProperties => {
    if (!targetRect || step.position === 'center') {
      return {
        position: 'fixed',
        top: '50%',
        left: '50%',
        transform: 'translate(-50%, -50%)',
        maxWidth: 400,
      };
    }

    const pad = 16;
    const tooltipWidth = 360;
    const tooltipHeight = 180;

    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;

    let top = 0;
    let left = 0;

    if (step.position === 'bottom') {
      top = targetRect.bottom + pad;
      left = targetRect.left + targetRect.width / 2 - tooltipWidth / 2;
    } else if (step.position === 'top') {
      top = targetRect.top - tooltipHeight - pad;
      left = targetRect.left + targetRect.width / 2 - tooltipWidth / 2;
    } else if (step.position === 'right') {
      top = targetRect.top + targetRect.height / 2 - tooltipHeight / 2;
      left = targetRect.right + pad;
    } else if (step.position === 'left') {
      top = targetRect.top + targetRect.height / 2 - tooltipHeight / 2;
      left = targetRect.left - tooltipWidth - pad;
    }

    // Keep in viewport
    left = Math.max(16, Math.min(left, viewportW - tooltipWidth - 16));
    top = Math.max(16, Math.min(top, viewportH - tooltipHeight - 16));

    return { position: 'fixed', top, left, width: tooltipWidth };
  };

  return (
    <div
      className="z-[9999] rounded-xl shadow-2xl"
      style={{
        ...getPosition(),
        background: '#18181b',
        border: '1px solid rgba(255,255,255,0.1)',
      }}
    >
      {/* Header */}
      <div
        className="px-4 pt-4 pb-2 flex items-center justify-between"
        style={{ borderBottom: '1px solid rgba(255,255,255,0.07)' }}
      >
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider" style={{ color: journey.color }}>
            {journey.title}
          </span>
          <span className="text-xs text-zinc-600">
            {stepIndex + 1} / {totalSteps}
          </span>
        </div>
        <button
          onClick={onClose}
          className="text-zinc-500 hover:text-zinc-300 transition-colors p-0.5 rounded"
        >
          <X size={14} />
        </button>
      </div>

      {/* Body */}
      <div className="px-4 py-3">
        <p className="text-sm font-semibold text-white mb-1.5">{step.title}</p>
        <p className="text-sm text-zinc-400 leading-relaxed">{step.body}</p>
      </div>

      {/* Progress bar */}
      <div className="px-4 pb-1">
        <div className="h-0.5 bg-zinc-800 rounded-full overflow-hidden">
          <div
            className="h-full rounded-full transition-all duration-300"
            style={{
              width: `${((stepIndex + 1) / totalSteps) * 100}%`,
              background: journey.color,
            }}
          />
        </div>
      </div>

      {/* Controls */}
      <div className="px-4 py-3 flex items-center justify-between">
        <button
          onClick={onClose}
          className="text-xs text-zinc-500 hover:text-zinc-300 transition-colors"
        >
          Skip tour
        </button>
        <div className="flex items-center gap-2">
          {!isFirst && (
            <button
              onClick={onPrev}
              className="flex items-center gap-1 text-xs text-zinc-400 hover:text-white transition-colors px-3 py-1.5 rounded-lg border border-zinc-700 hover:border-zinc-500"
            >
              <ChevronLeft size={12} />
              Back
            </button>
          )}
          <button
            onClick={isLast ? onClose : onNext}
            className="flex items-center gap-1 text-xs font-semibold px-4 py-1.5 rounded-lg transition-all"
            style={{
              background: journey.color,
              color: '#fff',
            }}
          >
            {isLast ? 'Finish' : 'Next'}
            {!isLast && <ChevronRight size={12} />}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Journey picker ─────────────────────────────────────────────────────────

function JourneyPicker({
  onSelect,
  onClose,
}: {
  onSelect: (journey: Journey) => void;
  onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4" style={{ backdropFilter: 'blur(8px)', background: 'rgba(0,0,0,0.75)' }}>
      <div
        className="rounded-2xl w-full max-w-2xl shadow-2xl"
        style={{ background: '#111113', border: '1px solid rgba(255,255,255,0.1)' }}
      >
        {/* Header */}
        <div className="px-6 pt-6 pb-4 flex items-start justify-between">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <Map size={16} className="text-zinc-500" />
              <span className="text-xs text-zinc-500 uppercase tracking-wider font-semibold">Guided tour</span>
            </div>
            <h2 className="text-xl font-bold text-white">Where do you want to start?</h2>
            <p className="text-sm text-zinc-500 mt-1">Pick a journey and we'll walk you through the platform.</p>
          </div>
          <button
            onClick={onClose}
            className="text-zinc-500 hover:text-zinc-300 transition-colors p-1 rounded-lg hover:bg-zinc-800 mt-0.5"
          >
            <X size={18} />
          </button>
        </div>

        {/* Journey cards */}
        <div className="px-6 pb-6 grid grid-cols-2 gap-3">
          {JOURNEYS.map((journey) => (
            <button
              key={journey.id}
              onClick={() => onSelect(journey)}
              className="text-left p-4 rounded-xl transition-all group relative overflow-hidden"
              style={{
                background: '#18181b',
                border: '1px solid rgba(255,255,255,0.08)',
              }}
              onMouseEnter={(e) => {
                (e.currentTarget as HTMLElement).style.borderColor = journey.color + '50';
                (e.currentTarget as HTMLElement).style.background = journey.color + '10';
              }}
              onMouseLeave={(e) => {
                (e.currentTarget as HTMLElement).style.borderColor = 'rgba(255,255,255,0.08)';
                (e.currentTarget as HTMLElement).style.background = '#18181b';
              }}
            >
              {/* Icon */}
              <div
                className="mb-3 w-10 h-10 rounded-lg flex items-center justify-center"
                style={{ background: journey.color + '20', color: journey.color }}
              >
                {journey.icon}
              </div>

              {/* Title + time */}
              <div className="flex items-center justify-between mb-1">
                <span className="text-sm font-semibold text-white">{journey.title}</span>
                <span className="text-xs text-zinc-600">{journey.time}</span>
              </div>

              {/* Subtitle */}
              <p className="text-xs text-zinc-500 leading-relaxed">{journey.subtitle}</p>

              {/* Arrow on hover */}
              <div
                className="absolute right-4 bottom-4 opacity-0 group-hover:opacity-100 transition-opacity"
                style={{ color: journey.color }}
              >
                <ChevronRight size={14} />
              </div>
            </button>
          ))}
        </div>

        <div className="px-6 pb-5 text-center">
          <span className="text-xs text-zinc-600">
            Best viewed on desktop · 4–8 min each
          </span>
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

  // Measure and track the spotlight target
  const measureTarget = useCallback((selector?: string) => {
    if (!selector) {
      setTargetRect(null);
      return;
    }
    const el = document.querySelector(selector);
    if (el) {
      setTargetRect(el.getBoundingClientRect());
    } else {
      setTargetRect(null);
    }
  }, []);

  // After nav actions, give a short delay for the DOM to settle then measure
  const activateStep = useCallback(
    (step: TourStep, delay = 80) => {
      if (step.nav) {
        onNavigate(step.nav);
      }
      if (step.scrollTo && step.target) {
        setTimeout(() => {
          const el = document.querySelector(step.target!);
          el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, delay);
      }
      setTimeout(() => measureTarget(step.target), delay + 50);
    },
    [onNavigate, measureTarget]
  );

  // Re-measure on scroll/resize
  useEffect(() => {
    if (phase !== 'touring' || !activeJourney) return;
    const step = activeJourney.steps[stepIndex];
    const update = () => measureTarget(step.target);
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [phase, activeJourney, stepIndex, measureTarget]);

  const startJourney = (journey: Journey) => {
    setActiveJourney(journey);
    setStepIndex(0);
    setPhase('touring');
    activateStep(journey.steps[0]);
  };

  const goNext = () => {
    if (!activeJourney) return;
    const next = stepIndex + 1;
    if (next >= activeJourney.steps.length) {
      closeTour();
      return;
    }
    setStepIndex(next);
    activateStep(activeJourney.steps[next]);
  };

  const goPrev = () => {
    if (!activeJourney || stepIndex === 0) return;
    const prev = stepIndex - 1;
    setStepIndex(prev);
    activateStep(activeJourney.steps[prev]);
  };

  const closeTour = () => {
    setPhase('idle');
    setActiveJourney(null);
    setStepIndex(0);
    setTargetRect(null);
  };

  return (
    <>
      {/* Floating trigger button */}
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
      {phase === 'picker' && (
        <JourneyPicker onSelect={startJourney} onClose={closeTour} />
      )}

      {/* Active tour */}
      {phase === 'touring' && activeJourney && (
        <>
          <SpotlightOverlay
            targetRect={targetRect}
            onClick={goNext}
          />
          <TourTooltip
            step={activeJourney.steps[stepIndex]}
            stepIndex={stepIndex}
            totalSteps={activeJourney.steps.length}
            journey={activeJourney}
            onNext={goNext}
            onPrev={goPrev}
            onClose={closeTour}
            targetRect={targetRect}
          />
        </>
      )}
    </>
  );
}
