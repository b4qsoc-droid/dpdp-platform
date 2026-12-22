import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { config } from '@/proxy';
import { SDK_HEADERS, SDK_PATH, sdkIntegrity, sdkResponse, sdkUrl } from '@/lib/sdk-delivery';

describe('the SDK is served as a public, immutable, cross-origin script', () => {
  it('sends the headers other sites need to load and cache it', async () => {
    const res = sdkResponse('console.log(1)');
    expect(res.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await res.text()).toBe('console.log(1)');
    expect(Object.keys(SDK_HEADERS)).not.toContain('access-control-allow-credentials');
  });

  it('computes an SRI value that matches the bytes', () => {
    const body = 'window.dpdp={};';
    const digest = createHash('sha384').update(body).digest('base64');
    expect(sdkIntegrity(body)).toBe(`sha384-${digest}`);
    expect(sdkIntegrity(`${body} `)).not.toBe(sdkIntegrity(body));
  });

  it('builds the snippet address from PUBLIC_BASE_URL, falling back to APP_BASE_URL', () => {
    expect(
      sdkUrl({ PUBLIC_BASE_URL: 'https://app.example.test/x', APP_BASE_URL: 'http://a.test' }),
    ).toBe(`https://app.example.test${SDK_PATH}`);
    expect(sdkUrl({ APP_BASE_URL: 'http://localhost:3000' })).toBe(
      `http://localhost:3000${SDK_PATH}`,
    );
  });

  it('keeps the app CSP and same-origin resource policy off the script path', () => {
    const source = (config.matcher[0] as { source: string }).source;
    const re = new RegExp(`^${source}$`);
    expect(re.test(SDK_PATH)).toBe(false);
    expect(re.test('/sign-in')).toBe(true);
    expect(re.test('/sdk/v2/sdk.js')).toBe(true);
  });
});
