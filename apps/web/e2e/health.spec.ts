/**
 * /api/health (liveness) and /api/ready (readiness) on the production build, against the real
 * database, Redis and object store the e2e run uses. Neither needs a session, neither is cached, and
 * neither says anything about the infrastructure beyond ok / fail per dependency.
 */
import { expect, test } from '@playwright/test';
import { BASE_URL } from './env';

test('liveness answers 200 with nothing but a status', async ({ request }) => {
  const res = await request.get(`${BASE_URL}/api/health`);
  expect(res.status()).toBe(200);
  expect(res.headers()['cache-control']).toBe('no-store');
  expect(await res.json()).toEqual({ status: 'ok' });
});

test('readiness is 200 with every dependency ok, and discloses no infrastructure detail', async ({
  request,
}) => {
  const res = await request.get(`${BASE_URL}/api/ready`);
  const text = await res.text();
  expect(res.status(), text).toBe(200);
  expect(res.headers()['cache-control']).toBe('no-store');
  expect(JSON.parse(text)).toEqual({
    status: 'ready',
    checks: { database: 'ok', redis: 'ok', object_store: 'ok' },
    failed: [],
  });
  expect(text).not.toMatch(/localhost|127\.0\.0\.1|postgres|redis:\/\/|version|secret|password/i);
});
