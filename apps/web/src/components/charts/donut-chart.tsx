import { donutArcs, ringDash, wholePercentShares } from './chart-math';
import { Swatch, TONE_STROKE, type ChartPart } from './tones';

const RADIUS = 40;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
/** About 2 px of card surface between segments at the rendered size (144 px for a 100-unit box). */
const GAP = 1.4 / CIRCUMFERENCE;

/**
 * One whole split into parts (e.g. controls by status), as a ring with the total in the middle and a
 * legend that lists every part with its count and share. The ring is an image named by `label`, which
 * lists every part and count; each segment also has a native tooltip. Parts are drawn clockwise from
 * the top in the order given, the same order as the legend. Returns null when every part is zero: the
 * caller shows its empty state instead of an empty ring. No animation.
 */
export function DonutChart({
  parts,
  label,
  center,
  shareLabel,
}: {
  parts: ChartPart[];
  label: string;
  /** The total as text, shown in the middle of the ring (hidden from screen readers: `label` says it). */
  center: React.ReactNode;
  /** The share of a part as text, e.g. "40%". */
  shareLabel: (percent: number) => string;
}) {
  const arcs = donutArcs(
    parts.map((p) => p.value),
    GAP,
  );
  if (arcs.length === 0) return null;
  const shares = wholePercentShares(parts.map((p) => p.value));
  return (
    <div className="flex flex-wrap items-center gap-6">
      <div className="relative size-36 shrink-0">
        <svg viewBox="0 0 100 100" className="size-full -rotate-90" role="img" aria-label={label}>
          {arcs.map((arc) => {
            const part = parts[arc.index]!;
            return (
              <circle
                key={part.key}
                cx="50"
                cy="50"
                r={RADIUS}
                fill="none"
                strokeWidth="14"
                {...ringDash(arc, CIRCUMFERENCE)}
                className={TONE_STROKE[part.tone]}
              >
                <title>{`${part.label}: ${part.value}`}</title>
              </circle>
            );
          })}
        </svg>
        <div
          aria-hidden="true"
          className="absolute inset-0 flex flex-col items-center justify-center text-center"
        >
          {center}
        </div>
      </div>
      <ul className="grid min-w-48 flex-1 gap-1 text-sm">
        {parts.map((part, i) => (
          <li key={part.key} className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <Swatch tone={part.tone} />
              {part.label}
            </span>
            <span className="flex items-baseline gap-2 tabular-nums">
              <span className="font-medium text-foreground" data-testid={part.testId}>
                {part.value}
              </span>
              <span className="w-10 text-right text-xs text-muted-foreground">
                {shareLabel(shares[i]!)}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
