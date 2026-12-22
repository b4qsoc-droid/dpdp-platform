/**
 * The public privacy centre takes a tenant's colours as given (any #RRGGBB the API allows) and must
 * stay readable whatever they are: as link text on every page surface and as a button with text on it,
 * in light and in dark mode (WCAG AA, 4.5:1).
 */
import { describe, expect, it } from 'vitest';
import { contrastRatio, portalThemeCss, readableOn, textOn } from '../src/lib/portal-theme';

const SURFACES = {
  light: ['#fafaff', '#ffffff', '#f3f2fa'],
  dark: ['#0e0e24', '#16152d', '#1a1930'],
} as const;

function sample(n: number): string[] {
  // Deterministic spread over the colour cube, plus the extremes.
  const out = ['#000000', '#ffffff', '#ffff00', '#00ffff', '#0e1537', '#808080'];
  let x = 12345;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) % 2 ** 31;
    out.push(`#${(x % 0xffffff).toString(16).padStart(6, '0')}`);
  }
  return out;
}

describe('portal theme colours', () => {
  for (const mode of ['light', 'dark'] as const) {
    it(`any tenant colour becomes readable text and a readable button in ${mode} mode`, () => {
      for (const tenant of sample(300)) {
        const color = readableOn(tenant, mode);
        for (const surface of SURFACES[mode]) {
          expect(
            contrastRatio(color, surface),
            `${tenant} -> ${color} on ${surface}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
        expect(contrastRatio(textOn(color), color), `text on ${color}`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }

  it('keeps a colour that is already readable', () => {
    expect(readableOn('#6D28D9', 'light')).toBe('#6d28d9');
    expect(readableOn('#A78BFA', 'dark')).toBe('#a78bfa');
  });

  it('changes a colour only as much as needed (a light yellow is darkened, not replaced)', () => {
    const color = readableOn('#ffd400', 'light');
    expect(color).not.toBe('#0e0e24');
    expect(contrastRatio(color, '#fafaff')).toBeLessThan(5.2);
  });

  it('always switches the product gradient off and ignores values that are not #RRGGBB', () => {
    expect(portalThemeCss(null, null)).toBe(
      ':root{--gradient-brand:none;--gradient-brand-foreground:var(--primary-foreground)}',
    );
    const css = portalThemeCss('red; } body { display:none', 'url(x)');
    expect(css).not.toContain('red');
    expect(css).not.toContain('url');
    const tenant = portalThemeCss('#123456', '#ffcc00');
    expect(tenant).toContain(":root[data-theme='dark']{--primary:");
    expect(tenant).toContain('--ring:');
  });
});
