'use client';

import { useState } from 'react';
import { ThresholdSettings, DEFAULT_THRESHOLDS } from '@/lib/types';

interface ThresholdSettingsProps {
  thresholds: ThresholdSettings;
  onChange: (t: ThresholdSettings) => void;
}

export default function ThresholdSettingsPanel({ thresholds, onChange }: ThresholdSettingsProps) {
  const [open, setOpen] = useState(false);

  const update = (key: keyof ThresholdSettings, value: number) => {
    onChange({ ...thresholds, [key]: value });
  };

  const reset = () => onChange(DEFAULT_THRESHOLDS);

  return (
    <div className="bg-zinc-900 border border-zinc-700 rounded-xl overflow-hidden">
      <button
        onClick={() => setOpen(!open)}
        className="w-full flex items-center justify-between px-4 py-3 hover:bg-zinc-800 transition-colors"
      >
        <span className="text-sm font-medium text-zinc-300 flex items-center gap-2">
          <svg className="w-4 h-4 text-zinc-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
          </svg>
          Custom Thresholds
        </span>
        <svg className={`w-4 h-4 text-zinc-500 transition-transform ${open ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {open && (
        <div className="px-4 pb-4 border-t border-zinc-700">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mt-4">
            <Field label="PRO Winner ROAS (×)" value={thresholds.proWinnerRoas} onChange={v => update('proWinnerRoas', v)} step={0.1} />
            <Field label="PRO Winner CPA ($)" value={thresholds.proWinnerCpa} onChange={v => update('proWinnerCpa', v)} step={100} />
            <Field label="RTG Winner ROAS (×)" value={thresholds.rtgWinnerRoas} onChange={v => update('rtgWinnerRoas', v)} step={0.1} />
            <Field label="RTG Winner CPA ($)" value={thresholds.rtgWinnerCpa} onChange={v => update('rtgWinnerCpa', v)} step={100} />
            <Field label="PRO Loser Spend ($)" value={thresholds.proLoserSpend} onChange={v => update('proLoserSpend', v)} step={100} />
            <Field label="RTG Loser Spend ($)" value={thresholds.rtgLoserSpend} onChange={v => update('rtgLoserSpend', v)} step={100} />
            <Field label="Min Purchases" value={thresholds.minPurchases} onChange={v => update('minPurchases', v)} step={1} />
            <Field label="Low Spend ($)" value={thresholds.lowSpendThreshold} onChange={v => update('lowSpendThreshold', v)} step={50} />
          </div>
          <button
            onClick={reset}
            className="mt-4 text-xs text-zinc-500 hover:text-zinc-300 underline transition-colors"
          >
            Reset to defaults
          </button>
        </div>
      )}
    </div>
  );
}

function Field({ label, value, onChange, step }: { label: string; value: number; onChange: (v: number) => void; step: number }) {
  const id = `threshold-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  return (
    <div>
      <label htmlFor={id} className="block text-xs text-zinc-500 mb-1">{label}</label>
      <input
        id={id}
        name={id}
        type="number"
        value={value}
        onChange={e => onChange(parseFloat(e.target.value) || 0)}
        step={step}
        className="w-full bg-zinc-800 border border-zinc-600 rounded-lg px-2 py-1.5 text-white text-sm focus:outline-none focus:border-cyan-400"
      />
    </div>
  );
}
