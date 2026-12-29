import { gaugeFraction, ringDash } from './chart-math';

const RADIUS = 42;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/**
 * One percentage against 100 %, drawn as a ring on a lavender track, with `children` (the figure as
 * text) in the middle. The ring is an image named by `label`, which says the same figure; the centre
 * text is hidden from screen readers so it is not read twice. No animation.
 */
export function Gauge({
  percent,
  label,
  children,
}: {
  percent: number;
  label: string;
  children: React.ReactNode;
}) {
  const fraction = gaugeFraction(percent);
  return (
    <div className="relative size-32 shrink-0">
      <svg viewBox="0 0 100 100" className="size-full -rotate-90" role="img" aria-label={label}>
        <circle
          cx="50"
          cy="50"
          r={RADIUS}
          fill="none"
          strokeWidth="9"
          className="stroke-secondary"
        />
        {fraction > 0 ? (
          <circle
            cx="50"
            cy="50"
            r={RADIUS}
            fill="none"
            strokeWidth="9"
            strokeLinecap="round"
            {...ringDash({ start: 0, length: fraction }, CIRCUMFERENCE)}
            className="stroke-primary"
          />
        ) : null}
      </svg>
      <div
        aria-hidden="true"
        className="absolute inset-0 flex flex-col items-center justify-center text-center"
      >
        {children}
      </div>
    </div>
  );
}
