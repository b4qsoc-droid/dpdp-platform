/** LoadError: a failed read shows the catalogue sentence for the API's error code, never a stack or the raw code. */
import { describe, expect, it, vi } from 'vitest';
import en from '../messages/en.json';
import { SOURCE_LOCALE, messagesFor, webTranslator } from '../src/i18n/config';

const locale: string = SOURCE_LOCALE;
vi.mock('@/i18n/server', () => ({
  getT: async () => webTranslator(locale, messagesFor(locale)),
}));
const { LoadError } = await import('../src/components/consent/page-bits');
const { PageDataUnavailable } = await import('../src/lib/page-status');

const text = async (status: number, code: string, message: string) => {
  const el = await LoadError({
    result: { status, ok: false, data: null, error: { code, message } },
    what: 'Webhooks',
  });
  return String((el.props as { children: unknown }).children);
};

describe('LoadError', () => {
  it('maps known API codes to catalogue sentences', async () => {
    expect(await text(429, 'rate_limited', 'raw')).toContain(en.errors.rateLimited);
    expect(await text(409, 'tenant_suspended', 'raw')).toContain(en.errors.tenantSuspended);
  });

  it('shows the API message for an unknown code in English, and a generic sentence otherwise', async () => {
    expect(await text(422, 'weird_code', 'Something specific.')).toContain('Something specific.');
    expect(await text(422, 'weird_code', 'Something specific.')).not.toContain('weird_code');
  });

  it('a 5xx is not a sentence on the page: it is the error page with HTTP 500', async () => {
    await expect(text(500, 'weird_code', 'Something specific.')).rejects.toThrow(
      PageDataUnavailable,
    );
    await expect(text(503, 'unavailable', 'Something specific.')).rejects.toThrow(
      PageDataUnavailable,
    );
  });
});
