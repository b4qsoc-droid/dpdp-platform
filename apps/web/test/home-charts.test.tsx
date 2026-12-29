/**
 * The Home charts (D1) render as named images with their values as text, draw nothing for an all-zero
 * whole, use no inline styles (the CSP forbids them) and do not animate.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BarChart, DonutChart, Gauge, type ChartPart } from '../src/components/charts';

const parts: ChartPart[] = [
  { key: 'a', label: 'Alpha', value: 2, tone: 'success', testId: 'count-a' },
  { key: 'b', label: 'Beta', value: 0, tone: 'warning', testId: 'count-b' },
  { key: 'c', label: 'Gamma', value: 1, tone: 'info', testId: 'count-c' },
];
const share = (p: number) => `${p}%`;

function expectPlainStaticSvg(html: string) {
  expect(html).not.toContain('style=');
  expect(html).not.toMatch(/animate|transition/);
}

describe('DonutChart', () => {
  it('is an image named by its label, with every part, count and share in the legend', () => {
    const html = renderToStaticMarkup(
      <DonutChart
        parts={parts}
        label="Things: Alpha 2"
        center={<span>3</span>}
        shareLabel={share}
      />,
    );
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Things: Alpha 2"');
    expect(html).toMatch(/data-testid="count-a">2</);
    expect(html).toMatch(/data-testid="count-b">0</);
    expect(html).toContain('>67%<');
    expect(html).toContain('>0%<');
    expect(html).toContain('>33%<');
    // Two segments drawn (the zero part has none), each with a tooltip.
    expect(html.match(/<circle/g)).toHaveLength(2);
    expect(html).toContain('<title>Alpha: 2</title>');
    expectPlainStaticSvg(html);
  });

  it('renders nothing when every part is zero (the page shows its empty state)', () => {
    const zero = parts.map((p) => ({ ...p, value: 0 }));
    const html = renderToStaticMarkup(
      <DonutChart parts={zero} label="x" center={null} shareLabel={share} />,
    );
    expect(html).toBe('');
  });
});

describe('BarChart', () => {
  it('is one image named by its label, with each count at its bar', () => {
    const html = renderToStaticMarkup(<BarChart parts={parts} label="Tasks: Alpha 2" />);
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Tasks: Alpha 2"');
    expect(html).toMatch(/data-testid="count-c"[^>]*>1</);
    // The largest bar takes 85 % of the row; the zero part has no bar but keeps its count.
    expect(html).toContain('width="85%"');
    expect(html.match(/<rect/g)).toHaveLength(2);
    expect(html).toMatch(/data-testid="count-b"[^>]*>0</);
    expectPlainStaticSvg(html);
  });
});

describe('Gauge', () => {
  it('is an image named by its label; the centre text is not read twice', () => {
    const html = renderToStaticMarkup(
      <Gauge percent={33.33} label="Readiness score 33.33% out of 100%">
        <p>33.33%</p>
      </Gauge>,
    );
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Readiness score 33.33% out of 100%"');
    expect(html).toContain('aria-hidden="true"');
    expectPlainStaticSvg(html);
  });

  it('draws only the track at 0 %', () => {
    const html = renderToStaticMarkup(
      <Gauge percent={0} label="0">
        <p>0%</p>
      </Gauge>,
    );
    expect(html.match(/<circle/g)).toHaveLength(1);
  });
});
