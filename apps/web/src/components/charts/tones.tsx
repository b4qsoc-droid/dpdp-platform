import { cn } from '@dpdp/ui';

/*
 * Chart colours from the Aurora tokens (packages/ui styles.css), which have their own light and dark
 * values. Full class names only, so Tailwind sees them. A colour never carries meaning alone: every
 * mark has its label and count as text beside it.
 */
export const TONE_FILL = {
  primary: 'fill-primary',
  success: 'fill-success',
  info: 'fill-info',
  warning: 'fill-warning',
  attention: 'fill-attention',
  destructive: 'fill-destructive',
  lavender: 'fill-brand-lavender',
  planned: 'fill-input',
} as const;
export const TONE_STROKE = {
  primary: 'stroke-primary',
  success: 'stroke-success',
  info: 'stroke-info',
  warning: 'stroke-warning',
  attention: 'stroke-attention',
  destructive: 'stroke-destructive',
  lavender: 'stroke-brand-lavender',
  planned: 'stroke-input',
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

/** One labelled value of a chart: the label and count are always shown as text too. */
export interface ChartPart {
  key: string;
  label: string;
  value: number;
  tone: Tone;
  /** data-testid of the element that shows the count. */
  testId?: string;
}

/** The colour key for a segment or bar, always next to a text label. */
export function Swatch({ tone }: { tone: Tone }) {
  return <span aria-hidden="true" className={cn('size-2.5 shrink-0 rounded-sm', TONE_BG[tone])} />;
}
