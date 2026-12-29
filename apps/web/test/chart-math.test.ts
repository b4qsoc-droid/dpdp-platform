/** The pure arithmetic behind the Home charts (D1): shares, donut arcs, the gauge and bar lengths. */
import { describe, expect, it } from 'vitest';
import {
  barFractions,
  donutArcs,
  gaugeFraction,
  ringDash,
  wholePercentShares,
} from '../src/components/charts/chart-math';

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describe('wholePercentShares', () => {
  it('always adds up to exactly 100 when there is anything to share', () => {
    const cases = [
      [1, 1, 1],
      [2, 1, 1, 1, 0, 0, 0],
      [1, 2, 3, 4, 5, 6, 7],
      [999, 1],
      [1, 1, 1, 1, 1, 1, 1],
      [3, 3, 3, 0, 1],
      [0.5, 0.25, 0.25],
    ];
    for (const values of cases) {
      const shares = wholePercentShares(values);
      expect(sum(shares), JSON.stringify(values)).toBe(100);
      expect(shares.every(Number.isInteger)).toBe(true);
      expect(shares).toHaveLength(values.length);
    }
  });

  it('gives the leftover points to the largest remainders, ties to the earlier part', () => {
    expect(wholePercentShares([1, 1, 1])).toEqual([34, 33, 33]);
    expect(wholePercentShares([2, 1, 1, 1])).toEqual([40, 20, 20, 20]);
    // 1/7 = 14.29 %, 6/7 = 85.71 %: the larger remainder (0.71) takes the leftover point.
    expect(wholePercentShares([1, 6])).toEqual([14, 86]);
  });

  it('never gives a zero part a share, so a status with no controls reads 0 %', () => {
    expect(wholePercentShares([1, 0, 2])).toEqual([33, 0, 67]);
  });

  it('zero case: every value 0 (or nothing at all) shares nothing', () => {
    expect(wholePercentShares([0, 0, 0])).toEqual([0, 0, 0]);
    expect(wholePercentShares([])).toEqual([]);
  });

  it('single category: one part is the whole', () => {
    expect(wholePercentShares([7])).toEqual([100]);
    expect(wholePercentShares([0, 4, 0])).toEqual([0, 100, 0]);
  });

  it('treats negative and non-finite figures as zero instead of drawing them', () => {
    expect(wholePercentShares([-3, 1, Number.NaN, Number.POSITIVE_INFINITY])).toEqual([
      0, 100, 0, 0,
    ]);
  });
});

describe('donutArcs', () => {
  it('covers the whole circle once, in input order, with no gap', () => {
    const arcs = donutArcs([2, 1, 1]);
    expect(arcs.map((a) => a.index)).toEqual([0, 1, 2]);
    expect(arcs.map((a) => a.start)).toEqual([0, 0.5, 0.75]);
    expect(sum(arcs.map((a) => a.length))).toBeCloseTo(1, 10);
  });

  it('skips zero values but keeps the input index for the label', () => {
    const arcs = donutArcs([0, 3, 0, 1]);
    expect(arcs.map((a) => a.index)).toEqual([1, 3]);
    expect(arcs[0]).toEqual({ index: 1, start: 0, length: 0.75 });
  });

  it('leaves the gap between segments, centred on each share', () => {
    const arcs = donutArcs([1, 1], 0.02);
    expect(arcs[0]!.start).toBeCloseTo(0.01, 10);
    expect(arcs[0]!.length).toBeCloseTo(0.48, 10);
    expect(arcs[1]!.start).toBeCloseTo(0.51, 10);
    // Drawn length plus gaps is the full circle.
    expect(sum(arcs.map((a) => a.length)) + 2 * 0.02).toBeCloseTo(1, 10);
  });

  it('never lets the gap swallow a small segment', () => {
    const [small] = donutArcs([1, 999], 0.02);
    expect(small!.length).toBeCloseTo(0.0005, 10);
    expect(small!.length).toBeGreaterThan(0);
  });

  it('zero case: nothing to draw', () => {
    expect(donutArcs([0, 0, 0], 0.02)).toEqual([]);
    expect(donutArcs([])).toEqual([]);
  });

  it('single category: a full ring with no gap', () => {
    expect(donutArcs([0, 5, 0], 0.02)).toEqual([{ index: 1, start: 0, length: 1 }]);
  });
});

describe('gaugeFraction', () => {
  it('maps a percentage to the filled fraction and clamps the rest', () => {
    expect(gaugeFraction(33.33)).toBeCloseTo(0.3333, 10);
    expect(gaugeFraction(0)).toBe(0);
    expect(gaugeFraction(100)).toBe(1);
    expect(gaugeFraction(140)).toBe(1);
    expect(gaugeFraction(-5)).toBe(0);
    expect(gaugeFraction(Number.NaN)).toBe(0);
  });
});

describe('ringDash', () => {
  it('draws the arc length and moves its start along the circle', () => {
    expect(ringDash({ start: 0.25, length: 0.5 }, 200)).toEqual({
      strokeDasharray: '100 200',
      strokeDashoffset: '-50',
    });
    expect(ringDash({ start: 0, length: 1 }, 2 * Math.PI * 42).strokeDasharray).toBe(
      '263.894 263.894',
    );
  });
});

describe('barFractions', () => {
  it('scales every bar to the largest value', () => {
    expect(barFractions([2, 1, 4])).toEqual([0.5, 0.25, 1]);
  });
  it('zero case: no bar has any length', () => {
    expect(barFractions([0, 0])).toEqual([0, 0]);
    expect(barFractions([])).toEqual([]);
  });
  it('single category: the one bar is full', () => {
    expect(barFractions([0, 3, 0])).toEqual([0, 1, 0]);
  });
});
