/**
 * The "no access" and "not found" screens carry the real HTTP status. Next maps the digest of the error
 * forbidden() / notFound() throw to the response status (403 / 404); a component that only rendered a
 * notice would leave the page at 200. A failure that is neither (a 5xx) is an ordinary error: HTTP 500.
 * The browser-level proof is e2e/status-codes.spec.ts; every page's 5xx case is in page-status.test.tsx.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import en from '../messages/en.json';
import { SOURCE_LOCALE, messagesFor, webTranslator } from '../src/i18n/config';

vi.mock('@/i18n/server', () => ({
  getT: async () => webTranslator(SOURCE_LOCALE, messagesFor(SOURCE_LOCALE)),
}));
const { AccessDenied, AccessDeniedNotice } = await import('../src/components/access-denied');
const { LoadError } = await import('../src/components/consent/page-bits');
const { PageDataUnavailable } = await import('../src/lib/page-status');

/** The digest Next reads the status from, or the error itself when it is not one of Next's. */
function thrownDigest(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    const digest = (error as { digest?: unknown }).digest;
    if (typeof digest === 'string') return digest;
    throw error;
  }
  throw new Error('nothing was thrown');
}

const result = (status: number) => ({
  status,
  ok: false,
  data: null,
  error: { code: 'x', message: 'raw' },
});

beforeAll(() => {
  // What `experimental.authInterrupts: true` in next.config.ts defines in the build.
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
});

describe('AccessDenied', () => {
  it('answers HTTP 403 (forbidden), it does not render a 200 page', () => {
    expect(thrownDigest(() => AccessDenied({ what: 'the team list' }))).toBe(
      'NEXT_HTTP_ERROR_FALLBACK;403',
    );
  });

  it('forbidden.tsx shows the notice the end-to-end tests look for', async () => {
    const html = renderToStaticMarkup(await AccessDeniedNotice());
    expect(html).toContain('data-testid="access-denied"');
    expect(html).toContain(en.accessDenied.title);
    expect(html).toContain(en.accessDenied.body.replace("'", '&#x27;'));
  });
});

describe('LoadError follows the API status', () => {
  const run = (status: number, code = 'x') =>
    LoadError({ result: { ...result(status), error: { code, message: 'raw' } }, what: 'Webhooks' });
  const digestOf = async (status: number) =>
    String(((await run(status).catch((e: unknown) => e)) as { digest?: unknown }).digest);

  it('404 is the not-found page (HTTP 404)', async () => {
    expect(await digestOf(404)).toBe('NEXT_HTTP_ERROR_FALLBACK;404');
  });

  it('403 is the access-denied notice (HTTP 403)', async () => {
    expect(await digestOf(403)).toBe('NEXT_HTTP_ERROR_FALLBACK;403');
  });

  it.each([500, 502, 503])(
    'a %s is an error (HTTP 500 and the error page), not "no access" or a 200 sentence',
    async (status) => {
      await expect(run(status)).rejects.toThrow(PageDataUnavailable);
      await expect(run(status)).rejects.toThrow(`api_${status}_x`);
    },
  );

  it('any other refusal (a rate limit) stays the catalogue sentence on the page', async () => {
    const el = await run(429, 'rate_limited');
    expect((el.props as { 'data-testid'?: string })['data-testid']).toBe('load-error');
  });
});
