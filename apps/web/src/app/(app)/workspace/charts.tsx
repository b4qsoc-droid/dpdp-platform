import { cn } from '@dpdp/ui';

/*
 * Small dashboard charts drawn from the API's own figures; nothing here invents or rounds a number
 * that is not shown as text next to it. SVG geometry is set with attributes (percent units), because
 * the CSP forbids inline style attributes. The charts are decorative (aria-hidden): every value they
 * draw is also on the page as text, which is what screen readers and tests read.
 */

const RADIUS = 42;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/** One percentage against 100%, drawn as a ring. `children` sits in the middle (the figure as text). */
export function RingMeter({ percent, children }: { percent: number; children: React.ReactNode }) {
  const value = Math.min(100, Math.max(0, percent));
  return (
    <div className="relative size-32 shrink-0">
      <svg viewBox="0 0 100 100" className="size-full -rotate-90" aria-hidden="true">
        <circle
          cx="50"
          cy="50"
          r={RADIUS}
          fill="none"
          strokeWidth="9"
          className="stroke-secondary"
        />
        {value > 0 ? (
          <circle
            cx="50"
            cy="50"
            r={RADIUS}
            fill="none"
            strokeWidth="9"
            strokeLinecap="round"
            strokeDasharray={`${(value / 100) * CIRCUMFERENCE} ${CIRCUMFERENCE}`}
            className="stroke-primary"
          />
        ) : null}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
        {children}
      </div>
    </div>
  );
}

const TONE_FILL = {
  primary: 'fill-primary',
  success: 'fill-success',
  info: 'fill-info',
  warning: 'fill-warning',
  attention: 'fill-attention',
  destructive: 'fill-destructive',
  lavender: 'fill-brand-lavender',
  planned: 'fill-input',
} as const;
const TONE_BG = {
  primary: 'bg-primary',
  success: 'bg-success',
  info: 'bg-info',
  warning: 'bg-warning',
  attention: 'bg-attention',
  destructive: 'bg-destructive',
  lavender: 'bg-brand-lavender',
  planned: 'bg-input',
} as const;
export type Tone = keyof typeof TONE_FILL;

/** A horizontal bar of `value` out of `max` on a lavender track (a meter, for one ratio). */
export function MeterBar({ value, max, tone }: { value: number; max: number; tone: Tone }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return (
    <svg className="h-2 w-full overflow-hidden rounded-full" aria-hidden="true">
      <rect width="100%" height="100%" className="fill-secondary" />
      {pct > 0 ? <rect width={`${pct}%`} height="100%" rx="4" className={TONE_FILL[tone]} /> : null}
    </svg>
  );
}

/**
 * One whole split into parts (e.g. controls by status), in a fixed order, with a 2px surface gap
 * between segments. Zero parts are not drawn. Each segment has a native tooltip; the legend with
 * counts is rendered by the caller.
 */
export function SegmentedBar({
  parts,
}: {
  parts: Array<{ key: string; value: number; tone: Tone; label: string }>;
}) {
  const total = parts.reduce((sum, p) => sum + p.value, 0);
  if (total === 0) return null;
  let offset = 0;
  return (
    <svg className="h-3 w-full overflow-hidden rounded-full" aria-hidden="true">
      {parts
        .filter((p) => p.value > 0)
        .map((p) => {
          const x = (offset / total) * 100;
          const w = (p.value / total) * 100;
          offset += p.value;
          return (
            <rect
              key={p.key}
              x={`${x}%`}
              width={`${w}%`}
              height="100%"
              strokeWidth="2"
              className={cn(TONE_FILL[p.tone], 'stroke-card')}
            >
              <title>{`${p.label}: ${p.value}`}</title>
            </rect>
          );
        })}
    </svg>
  );
}

/** The colour key for a segment or bar, always next to a text label. */
export function Swatch({ tone }: { tone: Tone }) {
  return <span aria-hidden="true" className={cn('size-2.5 shrink-0 rounded-sm', TONE_BG[tone])} />;
}
