// Publisher Hub design system — motion primitive. Shape-of-content loading
// placeholder (a shimmering block), replacing flat `animate-pulse` bars —
// compose several into the actual shape of what's loading (a KPI tile, a
// table row) rather than a generic pulsing rectangle.

export interface SkeletonProps {
  className?: string;
}

export default function Skeleton({ className = '' }: SkeletonProps) {
  return <div className={`mp-skeleton rounded-[var(--radius-sm)] ${className}`} />;
}
