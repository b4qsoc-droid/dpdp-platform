import { TONE_FILL, type Tone } from './tones';

/**
 * A horizontal bar of `value` out of `max` on a lavender track (a meter, for one ratio). Decorative:
 * the caller shows the same ratio as text next to it.
 */
export function MeterBar({ value, max, tone }: { value: number; max: number; tone: Tone }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return (
    <svg className="h-2 w-full overflow-hidden rounded-full" aria-hidden="true">
      <rect width="100%" height="100%" className="fill-secondary" />
      {pct > 0 ? <rect width={`${pct}%`} height="100%" rx="4" className={TONE_FILL[tone]} /> : null}
    </svg>
  );
}
