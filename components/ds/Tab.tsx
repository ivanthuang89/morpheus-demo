'use client';

import type { ReactNode } from 'react';

// Publisher Hub design system — Stage 2. One active/inactive treatment,
// replacing the amber-fill / cyan-900-fill / cyan-500-fill / plain-zinc-fill /
// teal-left-border mechanisms found across app/page.tsx and DISTab.tsx for
// what's functionally the same "this is the selected tab" idea.

export interface TabProps {
  active?: boolean;
  onClick?: () => void;
  children: ReactNode;
  className?: string;
}

export default function Tab({ active = false, onClick, children, className = '' }: TabProps) {
  return (
    <button
      onClick={onClick}
      className={`text-body font-medium px-3 py-1.5 rounded-[var(--radius-sm)] transition-colors whitespace-nowrap ${
        active ? 'bg-accent-subtle text-accent' : 'text-text-secondary hover:text-text'
      } ${className}`}
    >
      {children}
    </button>
  );
}
