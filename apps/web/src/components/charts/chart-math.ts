/*
 * The arithmetic behind the dashboard charts, kept pure so it can be tested on its own. Every value is
 * a count or a percentage the API sent; nothing here makes one up. Negative or
 * non-finite inputs are treated as zero, so a bad figure draws nothing rather than a wrong arc.
 */

const clean = (v: number) => (Number.isFinite(v) && v > 0 ? v : 0);

/**
 * Whole-number percentages of `values` that add up to exactly 100 (largest-remainder rounding: the
 * parts that lost most to rounding down get the leftover points, ties to the earlier part). When every
 * value is zero there is no whole to share, so every share is 0.
 */
export function wholePercentShares(values: readonly number[]): number[] {
  const parts = values.map(clean);
  const total = parts.reduce((sum, v) => sum + v, 0);
  if (total === 0) return parts.map(() => 0);
  const exact = parts.map((v) => (v / total) * 100);
  const shares = exact.map(Math.floor);
  let left = 100 - shares.reduce((sum, v) => sum + v, 0);
  const byRemainder = exact
    .map((v, i) => ({ i, r: v - Math.floor(v) }))
    .filter(({ r }) => r > 0)
    .sort((a, b) => b.r - a.r || a.i - b.i);
  for (const { i } of byRemainder) {
    if (left === 0) break;
    shares[i] = (shares[i] ?? 0) + 1;
    left -= 1;
  }
  return shares;
}

/** One drawn segment of a ring: `start` and `length` are fractions of the full circle (0..1). */
export interface RingArc {
  /** Index of the value in the input, so the caller can look up its label and tone. */
  index: number;
  start: number;
  length: number;
}

/**
 * Segments of a donut for `values`, clockwise from the top in input order. Zero values get no segment.
 * `gap` (a fraction of the circle) is left empty between neighbouring segments so each reads on its
 * own; a segment never shrinks below half its true size for it, and a single segment is a full ring
 * with no gap. All zero: no segments (the caller shows its empty state instead of an empty ring).
 */
export function donutArcs(values: readonly number[], gap = 0): RingArc[] {
  const parts = values.map(clean);
  const total = parts.reduce((sum, v) => sum + v, 0);
  if (total === 0) return [];
  const drawn = parts.filter((v) => v > 0).length;
  const space = drawn > 1 ? Math.max(0, gap) : 0;
  const arcs: RingArc[] = [];
  let at = 0;
  parts.forEach((v, index) => {
    if (v === 0) return;
    const share = v / total;
    const length = Math.max(share - space, share / 2);
    arcs.push({ index, start: at + (share - length) / 2, length });
    at += share;
  });
  return arcs;
}

/** The filled fraction (0..1) of a gauge for a percentage; out-of-range or non-finite input is clamped. */
export function gaugeFraction(percent: number): number {
  if (!Number.isFinite(percent)) return 0;
  return Math.min(100, Math.max(0, percent)) / 100;
}

/**
 * SVG stroke attributes that draw `arc` on a circle of `circumference`, for a circle whose stroke
 * starts at the top (the SVG is rotated -90°). Attributes, not inline styles: the CSP forbids those.
 */
export function ringDash(
  arc: Pick<RingArc, 'start' | 'length'>,
  circumference: number,
): { strokeDasharray: string; strokeDashoffset: string } {
  const round = (n: number) => +n.toFixed(3);
  return {
    strokeDasharray: `${round(arc.length * circumference)} ${round(circumference)}`,
    strokeDashoffset: `${round(-arc.start * circumference)}`,
  };
}

/** Bar lengths as fractions (0..1) of the largest value. All zero: every bar is 0. */
export function barFractions(values: readonly number[]): number[] {
  const parts = values.map(clean);
  const max = Math.max(0, ...parts);
  return parts.map((v) => (max > 0 ? v / max : 0));
}
