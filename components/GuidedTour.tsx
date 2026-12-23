'use client';

import React, { useState, useEffect } from 'react';
import { X, Map, BarChart2, Globe } from 'lucide-react';

// ── Types ──────────────────────────────────────────────────────────────────

interface TourStep {
  title: string;
  body: string;
  target?: string;
  nav?: { tab?: string; disTab?: string; pacingSubView?: string; };
}

interface Journey {
  id: string;
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  time: string;
  color: string;
  steps: TourStep[];
}

// ── Step definitions ────────────────────────────────────────────────────────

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
        body: 'Every active account in one table — spend, revenue, ROAS, and conversions at a glance. Color-coded signals surface problems without opening a single account.',
        target: '[data-tour="overview-table"]',
        nav: { tab: 'overview' },
      },
      {
        title: 'Cross-channel pacing',
        body: 'The Pacing tab breaks spend by channel — Meta, Google, Taboola, AppLovin, OLV/CTV. Budget utilization, ROAS, and cost per conversion side by side.',
        target: '[data-tour="pacing-table"]',
        nav: { tab: 'pacing', pacingSubView: 'cross-channel' },
      },
      {
        title: 'Snapshot — period-over-period',
        body: 'Compare any two time periods side by side. Quantify the lift from a budget shift, validate a test, or spot a trend break.',
        target: '[data-tour="snapshot-content"]',
        nav: { tab: 'pacing', pacingSubView: 'snapshot' },
      },
      {
        title: 'AI agents',
        body: 'Two analysts trained on your data — a Paid Media Expert focused on channel optimization, and a Client Strategist focused on account health and campaign pacing.',
        target: '[data-tour="ivanbot-agents"]',
        nav: { tab: 'ivanbot' },
      },
      {
        title: 'That\'s the full picture.',
        body: 'Portfolio oversight, channel pacing, period comparisons, and AI analysis — all in one platform. Close this tour and explore on your own, or start the Publisher Hub walkthrough.',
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
        body: 'Everything outside paid channels — newsletter partners, content performance, ad placements, and new business pipeline in one view.',
        target: '[data-tour="dis-nav"]',
        nav: { disTab: 'library' },
      },
      {
        title: 'Newsletter Library',
        body: 'Every newsletter send logged individually. Publisher, headline, spend, ROAS, and conversions — scroll the full history or filter by partner.',
        target: '[data-tour="dis-content"]',
        nav: { disTab: 'library' },
      },
      {
        title: 'Content Repository',
        body: 'What messaging converts — ROAS by content category, send type, and campaign stage across every publisher.',
        target: '[data-tour="dis-content"]',
        nav: { disTab: 'content-repo' },
      },
      {
        title: 'Placement Performance',
        body: 'Ad network analytics by placement — conversion rate, CPM, and revenue contribution. Compare placements side by side.',
        target: '[data-tour="dis-placement"]',
        nav: { disTab: 'ad-network' },
      },
      {
        title: 'Dynamic Inventory',
        body: 'The DIS tab shows the full available media inventory — newsletter slots, ad network placements, and scheduling. The foundation for media planning.',
        target: '[data-tour="dis-content"]',
        nav: { disTab: 'matchmaker' },
      },
      {
        title: 'Pipeline',
        body: 'New publisher and partner prospects tracked by deal stage and expected value. Business development in the same platform as performance.',
        target: '[data-tour="dis-newbiz"]',
        nav: { disTab: 'new-biz' },
      },
      {
        title: 'You\'ve seen everything.',
        body: 'Newsletter intelligence, content analytics, placement performance, dynamic inventory, and pipeline — the full Publisher Hub. Close and explore on your own.',
      },
    ],
  },
];

// ── Tour engine — plain JS, lives outside React ────────────────────────────
// This avoids all React lifecycle timing issues. The engine is initialized
// once and communicates with the React app via the onNavigate callback.

let _onNavigate: ((nav: TourStep['nav']) => void) | null = null;
let _tourActive = false;
let _tourSteps: TourStep[] = [];
let _tourColor = '#00B4D8';
let _tourIdx = 0;
let _tourRendering = false;
let _tourKeyLast = 0;

function _getEls() {
  return {
    overlay:  document.getElementById('mt-overlay'),
    spot:     document.getElementById('mt-spot'),
    card:     document.getElementById('mt-card'),
    label:    document.getElementById('mt-label'),
    title:    document.getElementById('mt-title'),
    body:     document.getElementById('mt-body'),
    progress: document.getElementById('mt-progress'),
    backBtn:  document.getElementById('mt-back') as HTMLButtonElement | null,
    nextBtn:  document.getElementById('mt-next') as HTMLButtonElement | null,
  };
}

function _positionUI(target: Element | null) {
  const { spot, card } = _getEls();
  if (!spot || !card) return;
  const pad = 8;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const rect = target ? target.getBoundingClientRect() : null;
    const has = !!(rect && rect.width > 0 && rect.height > 0);
    if (has && rect) {
      spot.style.top    = (rect.top  - pad) + 'px';
      spot.style.left   = (rect.left - pad) + 'px';
      spot.style.width  = (rect.width  + pad * 2) + 'px';
      spot.style.height = (rect.height + pad * 2) + 'px';
    } else {
      spot.style.top = (window.innerHeight / 2) + 'px';
      spot.style.left = (window.innerWidth / 2) + 'px';
      spot.style.width = '0'; spot.style.height = '0';
    }
    const cardW = card.offsetWidth || 320;
    const cardH = card.offsetHeight || 180;
    let top: number, left: number;
    if (has && rect) {
      const below = window.innerHeight - rect.bottom;
      const above = rect.top;
      top = (below >= cardH + 24 || below >= above)
        ? Math.min(rect.bottom + 16, window.innerHeight - cardH - 12)
        : Math.max(12, rect.top - cardH - 16);
      left = Math.min(Math.max(12, rect.left), window.innerWidth - cardW - 12);
    } else {
      top  = (window.innerHeight - cardH) / 2;
      left = (window.innerWidth  - cardW) / 2;
    }
    card.style.top  = Math.max(8, top)  + 'px';
    card.style.left = Math.max(8, left) + 'px';
  }));
}

function _renderStep(idx: number) {
  if (!_tourActive) return;
  _tourRendering = true;
  const step = _tourSteps[idx];
  const els = _getEls();
  const total = _tourSteps.length;

  if (els.label)    els.label.textContent = `Step ${idx + 1} of ${total}`;
  if (els.title)    els.title.textContent = step.title;
  if (els.body)     els.body.textContent  = step.body;
  if (els.backBtn)  els.backBtn.style.visibility = idx === 0 ? 'hidden' : 'visible';
  if (els.nextBtn)  els.nextBtn.textContent = idx === total - 1 ? 'Finish' : 'Next →';
  if (els.progress) els.progress.style.width = `${((idx + 1) / total) * 100}%`;

  // Fire nav action
  if (step.nav && _onNavigate) _onNavigate(step.nav);

  // Poll for target element to appear after React re-renders
  if (!step.target) {
    setTimeout(() => { _positionUI(null); _tourRendering = false; }, 100);
    return;
  }
  let attempts = 0;
  const poll = () => {
    if (!_tourActive) return;
    const el = document.querySelector(step.target!);
    const rect = el ? el.getBoundingClientRect() : null;
    if (rect && rect.width > 0 && rect.height > 0) {
      el!.scrollIntoView({ block: 'center', inline: 'nearest' });
      _positionUI(el);
      _tourRendering = false;
    } else if (attempts < 25) {
      attempts++;
      setTimeout(poll, 80);
    } else {
      _positionUI(null);
      _tourRendering = false;
    }
  };
  setTimeout(poll, 80);
}

function _tourNext() {
  if (!_tourActive || _tourRendering) return;
  if (_tourIdx >= _tourSteps.length - 1) { _tourStop(); return; }
  _tourIdx++;
  _renderStep(_tourIdx);
}

function _tourBack() {
  if (!_tourActive || _tourRendering || _tourIdx <= 0) return;
  _tourIdx--;
  _renderStep(_tourIdx);
}

function _tourStop() {
  _tourActive = false;
  _tourRendering = false;
  const overlay = document.getElementById('mt-overlay');
  if (overlay) overlay.style.display = 'none';
  document.removeEventListener('keydown', _keyHandler);
  // Notify React so it can show the trigger button again
  window.dispatchEvent(new CustomEvent('morpheus-tour-ended'));
}

function _keyHandler(e: KeyboardEvent) {
  if (e.key !== 'Enter') return;
  e.stopPropagation();
  const now = Date.now();
  if (now - _tourKeyLast < 350) return;
  _tourKeyLast = now;
  _tourNext();
}

function _startTour(steps: TourStep[], color: string) {
  _tourActive = true;
  _tourSteps = steps;
  _tourColor = color;
  _tourIdx = 0;
  _tourRendering = false;
  _tourKeyLast = 0;

  // Update accent color on card elements
  const label = document.getElementById('mt-label');
  const progress = document.getElementById('mt-progress');
  const nextBtn = document.getElementById('mt-next') as HTMLButtonElement | null;
  if (label)    label.style.color = color;
  if (progress) progress.style.background = color;
  if (nextBtn)  nextBtn.style.background = color;

  const overlay = document.getElementById('mt-overlay');
  if (overlay) overlay.style.display = 'block';

  document.addEventListener('keydown', _keyHandler);
  _renderStep(0);
}

// ── Journey Picker (React) ─────────────────────────────────────────────────

function JourneyPicker({ onSelect, onClose }: { onSelect: (j: Journey) => void; onClose: () => void }) {
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, backdropFilter: 'blur(8px)', background: 'rgba(0,0,0,0.75)' }}>
      <div style={{ background: '#111113', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 20, width: '100%', maxWidth: 480, maxHeight: "90dvh", overflowY: "auto", boxShadow: '0 24px 64px rgba(0,0,0,0.6)' }}>
        <div style={{ padding: '24px 24px 16px', display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
              <Map size={14} color="#52525b" />
              <span style={{ fontSize: 10, fontWeight: 800, letterSpacing: '.07em', textTransform: 'uppercase', color: '#52525b' }}>Guided tour</span>
            </div>
            <h2 style={{ fontSize: 20, fontWeight: 800, color: '#fff', margin: 0 }}>What do you want to explore?</h2>
            <p style={{ fontSize: 13, color: '#71717a', margin: '4px 0 0' }}>Pick a section — we'll walk you through every feature.</p>
          </div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#71717a', padding: 4 }}><X size={18} /></button>
        </div>
        <div style={{ padding: '0 24px 24px', display: 'flex', flexDirection: 'column', gap: 10 }}>
          {JOURNEYS.map(j => (
            <button
              key={j.id}
              onClick={() => onSelect(j)}
              style={{ textAlign: 'left', padding: 16, borderRadius: 12, background: '#18181b', border: '1px solid rgba(255,255,255,0.08)', cursor: 'pointer', display: 'flex', alignItems: 'flex-start', gap: 14, transition: 'border-color .15s, background .15s' }}
              onMouseEnter={(e: React.MouseEvent<HTMLButtonElement>) => { (e.currentTarget as HTMLElement).style.borderColor = j.color + '55'; (e.currentTarget as HTMLElement).style.background = j.color + '12'; }}
              onMouseLeave={(e: React.MouseEvent<HTMLButtonElement>) => { (e.currentTarget as HTMLElement).style.borderColor = 'rgba(255,255,255,0.08)'; (e.currentTarget as HTMLElement).style.background = '#18181b'; }}
            >
              <div style={{ width: 40, height: 40, borderRadius: 10, background: j.color + '22', color: j.color, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{j.icon}</div>
              <div style={{ flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 2 }}>
                  <span style={{ fontSize: 14, fontWeight: 700, color: '#fff' }}>{j.title}</span>
                  <span style={{ fontSize: 11, color: '#52525b' }}>{j.time}</span>
                </div>
                <p style={{ fontSize: 12, color: '#71717a', margin: 0, lineHeight: 1.5 }}>{j.subtitle}</p>
              </div>
            </button>
          ))}
        </div>
        <div style={{ textAlign: 'center', paddingBottom: 20, fontSize: 11, color: '#3f3f46' }}>Best viewed on desktop · ~4 min each</div>
      </div>
    </div>
  );
}

// ── Main component ─────────────────────────────────────────────────────────

interface GuidedTourProps {
  onNavigate: (nav: TourStep['nav']) => void;
}

export default function GuidedTour({ onNavigate }: GuidedTourProps) {
  const [showPicker, setShowPicker] = useState(false);
  const [showTrigger, setShowTrigger] = useState(true);

  // Keep the nav callback up to date
  useEffect(() => { _onNavigate = onNavigate; }, [onNavigate]);

  // Listen for tour end to restore trigger button
  useEffect(() => {
    const handler = () => { setShowTrigger(true); setShowPicker(false); };
    window.addEventListener('morpheus-tour-ended', handler);
    return () => window.removeEventListener('morpheus-tour-ended', handler);
  }, []);

  const startJourney = (j: Journey) => {
    setShowPicker(false);
    setShowTrigger(false);
    _startTour(j.steps, j.color);
  };

  return (
    <>
      {/* Journey picker */}
      {showPicker && <JourneyPicker onSelect={startJourney} onClose={() => setShowPicker(false)} />}

      {/* Trigger button */}
      {showTrigger && !showPicker && (
        <button
          className="tour-launch" onClick={() => setShowPicker(true)}
          style={{
            position: 'fixed', bottom: 80, right: 24, zIndex: 9000,
            display: 'flex', alignItems: 'center', gap: 8,
            padding: '10px 16px', borderRadius: 999,
            background: 'linear-gradient(135deg,#1a1a2e,#16213e)',
            border: '1px solid rgba(255,255,255,0.15)',
            color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer',
            boxShadow: '0 4px 24px rgba(0,0,0,0.5)',
          }}
        >
          <Map size={14} color="#71717a" />
          Take the tour
        </button>
      )}

      {/* Tour overlay — rendered once in the DOM, shown/hidden via display */}
      <div
        id="mt-overlay"
        style={{ display: 'none', position: 'fixed', inset: 0, zIndex: 9000, pointerEvents: 'none' }}
      >
        {/* Spotlight */}
        <div
          id="mt-spot"
          style={{
            position: 'fixed', borderRadius: 10, pointerEvents: 'none', zIndex: 9001,
            boxShadow: '0 0 0 9999px rgba(10,13,18,0.78)',
            transition: 'top .3s cubic-bezier(.4,0,.2,1), left .3s cubic-bezier(.4,0,.2,1), width .3s, height .3s',
            top: '50%', left: '50%', width: 0, height: 0,
          }}
        />
        {/* Card */}
        <div
          id="mt-card"
          style={{
            position: 'fixed', width: 320, maxWidth: 'calc(100vw - 24px)',
            background: '#18181b', border: '1px solid rgba(255,255,255,0.1)',
            borderRadius: 12, padding: 18, zIndex: 9002, pointerEvents: 'all',
            boxShadow: '0 12px 40px rgba(0,0,0,0.5)',
            transition: 'top .3s cubic-bezier(.4,0,.2,1), left .3s cubic-bezier(.4,0,.2,1)',
            top: '50%', left: '50%',
          }}
        >
          <div id="mt-label" style={{ fontSize: 10, fontWeight: 800, letterSpacing: '.07em', textTransform: 'uppercase', color: '#00B4D8', marginBottom: 7 }} />
          <div id="mt-title" style={{ fontSize: 15, fontWeight: 800, color: '#f4f4f5', marginBottom: 8, lineHeight: 1.3 }} />
          <div id="mt-body"  style={{ fontSize: 12.5, color: '#a1a1aa', lineHeight: 1.6, marginBottom: 14 }} />
          {/* Progress */}
          <div style={{ height: 2, background: 'rgba(255,255,255,0.08)', borderRadius: 999, overflow: 'hidden', marginBottom: 14 }}>
            <div id="mt-progress" style={{ height: '100%', background: '#00B4D8', borderRadius: 999, width: '0%', transition: 'width .3s' }} />
          </div>
          {/* Controls */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button onClick={_tourStop} style={{ fontSize: 12, color: '#71717a', background: 'none', border: 'none', cursor: 'pointer', padding: '4px 0' }}>Skip</button>
            <div style={{ flex: 1 }} />
            <button id="mt-back" onClick={_tourBack} style={{ fontSize: 12, fontWeight: 600, color: '#a1a1aa', background: '#27272a', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, padding: '6px 12px', cursor: 'pointer', visibility: 'hidden' }}>← Back</button>
            <button id="mt-next" onClick={_tourNext} style={{ fontSize: 12, fontWeight: 700, color: '#fff', background: '#00B4D8', border: 'none', borderRadius: 8, padding: '6px 14px', cursor: 'pointer' }}>Next →</button>
          </div>
          <div style={{ textAlign: 'right', fontSize: 10, color: '#3f3f46', marginTop: 8 }}>
            or press <kbd style={{ fontFamily: 'inherit', fontSize: 9, background: '#27272a', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 3, padding: '1px 4px', color: '#a1a1aa' }}>Enter</kbd>
          </div>
        </div>
      </div>
    </>
  );
}
