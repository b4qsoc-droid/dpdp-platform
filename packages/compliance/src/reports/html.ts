/**
 * HTML for the PDF reports. The worker renders it in a headless browser with JavaScript off and every
 * network request blocked, so the page must be self-contained: inline CSS, no images, no fonts, no links
 * to anything. All dynamic text goes through esc(); a CSP meta tag is the second line of defence.
 */
export function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const PAGE_CSS = `
  @page { size: A4; margin: 18mm 14mm; }
  body { font: 11px/1.45 "Segoe UI", Arial, sans-serif; color: #111; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  h2 { font-size: 14px; margin: 18px 0 6px; border-bottom: 1px solid #bbb; padding-bottom: 2px; }
  .meta { border-collapse: collapse; margin: 8px 0 12px; }
  .meta th { text-align: left; padding: 1px 12px 1px 0; color: #444; font-weight: 600; }
  .label { display: inline-block; border: 1px solid #333; padding: 2px 8px; font-weight: 600; margin: 4px 0; }
  .score { font-size: 34px; font-weight: 700; }
  table.grid { border-collapse: collapse; width: 100%; }
  table.grid th, table.grid td { border: 1px solid #ccc; padding: 3px 6px; text-align: left; vertical-align: top; }
  table.grid th { background: #f0f0f0; }
  ul { margin: 4px 0 4px 18px; padding: 0; }
  .muted { color: #555; }
`;

export function htmlDocument(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${esc(title)}</title><style>${PAGE_CSS}</style></head><body>${body}</body></html>`;
}

export interface ReportMeta {
  workspaceName: string;
  generatedAt: Date;
  /** "framework version", "none (no assessment yet)" or "not applicable". */
  catalogue: string;
}

export function metaTable(meta: ReportMeta, extra: [string, string][] = []): string {
  const rows: [string, string][] = [
    ['Workspace', meta.workspaceName],
    ['Generated at (UTC)', meta.generatedAt.toISOString()],
    ['Catalogue version', meta.catalogue],
    ...extra,
  ];
  return `<table class="meta">${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>`;
}
