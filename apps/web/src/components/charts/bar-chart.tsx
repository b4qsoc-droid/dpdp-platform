import { barFractions } from './chart-math';
import { Swatch, TONE_FILL, type ChartPart } from './tones';

/** The longest bar takes this share of the row, so its count still fits after it. */
const MAX_BAR_PERCENT = 85;

/**
 * Horizontal bars, one per part, each with its label above and its count at the end of the bar; bars
 * are scaled to the largest part. The whole chart is one image named by `label`, which lists every
 * part and count (the visible text inside it is not read twice). No animation.
 */
export function BarChart({ parts, label }: { parts: ChartPart[]; label: string }) {
  const fractions = barFractions(parts.map((p) => p.value));
  return (
    <div role="img" aria-label={label} className="grid gap-3">
      {parts.map((part, i) => {
        const width = fractions[i]! * MAX_BAR_PERCENT;
        return (
          <div key={part.key} className="grid gap-1">
            <span className="flex items-center gap-2 text-sm text-muted-foreground">
              <Swatch tone={part.tone} />
              {part.label}
            </span>
            <svg className="h-5 w-full overflow-visible">
              {width > 0 ? (
                <rect
                  y="3"
                  width={`${width}%`}
                  height="14"
                  rx="4"
                  className={TONE_FILL[part.tone]}
                />
              ) : null}
              <text
                x={`${width}%`}
                dx={width > 0 ? 8 : 0}
                y="50%"
                dominantBaseline="central"
                className="fill-foreground text-sm font-medium tabular-nums"
                data-testid={part.testId}
              >
                {part.value}
              </text>
            </svg>
          </div>
        );
      })}
    </div>
  );
}
