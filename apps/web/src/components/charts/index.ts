/*
 * Small dashboard charts drawn from the API's own figures (inline SVG and Tailwind, no chart library).
 * Every chart has a text equivalent: it is an image with an accessible name that lists its values,
 * and its labels and counts are on the page as text. Geometry is set with SVG attributes, because the
 * CSP forbids inline style attributes. Nothing animates.
 */
export { BarChart } from './bar-chart';
export { DonutChart } from './donut-chart';
export { Gauge } from './gauge';
export { MeterBar } from './meter-bar';
export { Swatch, type ChartPart, type Tone } from './tones';
