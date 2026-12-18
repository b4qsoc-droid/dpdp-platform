/**
 * HTML to PDF with headless Chromium (playwright-core), in the worker only. The page is rendered with
 * JavaScript off, service workers blocked and EVERY network request aborted, so report HTML can neither
 * run code nor fetch anything (no SSRF, no file reads). Content comes from our own templates with all
 * dynamic text escaped (see @dpdp/compliance reports/html.ts); this is the second line of defence.
 *
 * Needs a Chromium build: `pnpm exec playwright-core install chromium` (the same one the web e2e uses), or
 * set PDF_CHROMIUM_PATH. The browser is started on first use and reused.
 */
import { chromium, type Browser } from 'playwright-core';
import { JobError } from './errors.js';

export interface PdfRenderer {
  render(html: string): Promise<Uint8Array>;
  close(): Promise<void>;
}

export function createChromiumPdfRenderer(
  options: { executablePath?: string | undefined; timeoutMs?: number } = {},
): PdfRenderer {
  const timeout = options.timeoutMs ?? 60_000;
  let browser: Promise<Browser> | null = null;
  const launch = () =>
    (browser ??= chromium
      .launch({
        headless: true,
        ...(options.executablePath ? { executablePath: options.executablePath } : {}),
      })
      .catch(() => {
        browser = null;
        throw new JobError('pdf_renderer_unavailable');
      }));
  return {
    async render(html) {
      const b = await launch();
      const context = await b.newContext({
        javaScriptEnabled: false,
        serviceWorkers: 'block',
        acceptDownloads: false,
      });
      try {
        await context.route('**/*', (route) => route.abort());
        const page = await context.newPage();
        page.setDefaultTimeout(timeout);
        await page.setContent(html, { waitUntil: 'load' });
        return await page.pdf({
          format: 'A4',
          printBackground: true,
          displayHeaderFooter: true,
          headerTemplate: '<span></span>',
          footerTemplate:
            '<div style="font-size:8px;width:100%;text-align:center;color:#555">Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>',
          margin: { top: '18mm', bottom: '18mm', left: '14mm', right: '14mm' },
        });
      } catch {
        throw new JobError('pdf_render_failed');
      } finally {
        await context.close().catch(() => undefined);
      }
    },
    async close() {
      const b = browser;
      browser = null;
      if (b) await (await b).close().catch(() => undefined);
    },
  };
}

/** Test double: returns a tiny, valid-looking PDF header plus the page text length. Not a renderer. */
export function createFakePdfRenderer(): PdfRenderer & { rendered: string[] } {
  const rendered: string[] = [];
  return {
    rendered,
    render(html) {
      rendered.push(html);
      return Promise.resolve(
        Buffer.from(`%PDF-1.4\n% fake renderer, ${html.length} chars\n%%EOF\n`),
      );
    },
    close: () => Promise.resolve(),
  };
}
