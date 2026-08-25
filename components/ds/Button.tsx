'use client';

import type { ButtonHTMLAttributes } from 'react';

// Publisher Hub design system — Stage 2. One hierarchy, replacing the amber
// solid-fill / cyan-900/60 / cyan-500-fill / raw-hex-#0891b2 / raw-hex-#00897B
// button treatments found scattered across DISTab.tsx and PartnershipsTab.tsx.

type ButtonVariant = 'primary' | 'secondary' | 'ghost';

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary: 'bg-accent hover:bg-accent-hover text-white',
  secondary: 'bg-surface-raised hover:border-border-strong border border-border text-text',
  ghost: 'bg-transparent hover:bg-surface-raised text-text-secondary hover:text-text',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
}

export default function Button({ variant = 'secondary', className = '', ...rest }: ButtonProps) {
  return (
    <button
      className={`text-body font-medium px-3 py-1.5 rounded-[var(--radius-sm)] transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${VARIANT_CLASS[variant]} ${className}`}
      {...rest}
    />
  );
}
