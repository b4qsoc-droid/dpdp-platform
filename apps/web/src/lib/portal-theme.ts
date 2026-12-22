/**
 * Colours for the public privacy centre (/p/[slug]), where a tenant may set its own primary and accent
 * colour. Any colour must stay readable, in light and in dark mode: the tenant's hue is kept, but
 * darkened (light mode) or lightened (dark mode) just enough to reach WCAG AA (4.5:1) against every
 * surface the colour is drawn on, as link text and as a button with text on it. The product's own
 * gradient is never used here: the centre belongs to the tenant.
 */

const HEX = /^#[0-9a-fA-F]{6}$/;
const WHITE = '#ffffff';
const INK = '#0e0e24';

/** Page, card and panel colours from packages/ui/styles.css. Keep in step with it. */
const SURFACES = {
  light: ['#fafaff', '#ffffff', '#f3f2fa'],
  dark: ['#0e0e24', '#16152d', '#1a1930'],
} as const;

type Mode = keyof typeof SURFACES;
type Rgb = [number, number, number];

const toRgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const toHex = (rgb: Rgb) =>
  `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;

function luminance(hex: string): number {
  const [r, g, b] = toRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const worstContrast = (color: string, mode: Mode) =>
  Math.min(...SURFACES[mode].map((surface) => contrastRatio(color, surface)));

/**
 * The tenant colour itself when it already reads at 4.5:1 on every surface of `mode`; otherwise the
 * nearest mix of it with black (light mode) or white (dark mode) that does.
 */
export function readableOn(hex: string, mode: Mode): string {
  const color = hex.toLowerCase();
  if (worstContrast(color, mode) >= 4.5) return color;
  const target = toRgb(mode === 'light' ? '#000000' : WHITE);
  const source = toRgb(color);
  for (let step = 1; step <= 100; step++) {
    const t = step / 100;
    const mixed = toHex(source.map((c, i) => c + (target[i]! - c) * t) as Rgb);
    if (worstContrast(mixed, mode) >= 4.5) return mixed;
  }
  return mode === 'light' ? INK : WHITE;
}

/** Text on a filled `background`: whichever of white and the ink colour reads better. */
export const textOn = (background: string) =>
  contrastRatio(WHITE, background) >= contrastRatio(INK, background) ? WHITE : INK;

/**
 * The CSS the centre's layout puts in a nonce'd <style>. Colours not matching #RRGGBB are ignored
 * (the API allow-lists them too). Always switches the product gradient off.
 */
export function portalThemeCss(primary?: string | null, accent?: string | null): string {
  const p = primary && HEX.test(primary) ? primary : null;
  const a = accent && HEX.test(accent) ? accent : null;
  const vars = (mode: Mode) => {
    const out: string[] = [];
    if (p) {
      const color = readableOn(p, mode);
      out.push(`--primary:${color}`, `--primary-foreground:${textOn(color)}`);
    }
    const ring = a ?? p;
    if (ring) out.push(`--ring:${readableOn(ring, mode)}`);
    return out;
  };
  const gradientOff = [
    '--gradient-brand:none',
    '--gradient-brand-foreground:var(--primary-foreground)',
  ];
  const light = [...vars('light'), ...gradientOff].join(';');
  const dark = vars('dark').join(';');
  return `:root{${light}}${dark ? `:root[data-theme='dark']{${dark}}` : ''}`;
}
