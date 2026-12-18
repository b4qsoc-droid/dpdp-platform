/**
 * The real Chromium renderer: a PDF comes out, JavaScript does not run and no network request leaves the
 * page. Skipped (and reported as skipped) when no Chromium build is installed.
 */
import { existsSync } from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright-core';
import { afterAll, describe, expect, it } from 'vitest';
import { createChromiumPdfRenderer } from '../src/pdf.js';

const installed = (() => {
  try {
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
})();

const renderer = createChromiumPdfRenderer();
afterAll(() => renderer.close());

describe.skipIf(!installed)('Chromium PDF renderer', () => {
  it('renders a PDF and blocks scripts and every network request', async () => {
    const hits: string[] = [];
    const server = http.createServer((req, res) => {
      hits.push(req.url ?? '');
      res.end('x');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    try {
      const html = `<!doctype html><html><head><title>t</title>
        <link rel="stylesheet" href="http://127.0.0.1:${port}/style.css">
        <script>fetch('http://127.0.0.1:${port}/script-ran')</script></head>
        <body><h1>Synthetic report</h1><img src="http://127.0.0.1:${port}/img.png">
        <iframe src="http://127.0.0.1:${port}/frame"></iframe></body></html>`;
      const pdf = await renderer.render(html);
      expect(Buffer.from(pdf.subarray(0, 5)).toString()).toBe('%PDF-');
      expect(pdf.byteLength).toBeGreaterThan(1000);
      // Give a stray request time to arrive before asserting there was none.
      await new Promise((r) => setTimeout(r, 300));
      expect(hits).toEqual([]);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
