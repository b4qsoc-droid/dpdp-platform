/**
 * T06 (core): the web SDK on the synthetic test site, against the real API and database.
 * Prerequisites: examples/test-site/README.md ("Run it"). Skips itself when the stack is down.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

const SITE_PORT = Number(process.env.TEST_SITE_PORT ?? 4010);
const SITE = `http://localhost:${SITE_PORT}/`;
const SDK_URL = 'http://localhost:4012/sdk/v1/sdk.js';
const API = `http://localhost:${SITE_PORT + 1}/api/v1`;
const SEED_FILE = path.resolve(__dirname, '../../examples/test-site/.seed.json');

interface Seed {
  application_id: string;
  api_key: string;
  purposes: Record<string, string>;
}

let seed: Seed | null = null;
let skipReason = '';

test.beforeAll(async () => {
  if (!existsSync(SEED_FILE)) {
    skipReason = 'run `pnpm --filter @dpdp/consent seed:test-site` first';
  } else {
    seed = JSON.parse(readFileSync(SEED_FILE, 'utf8')) as Seed;
    try {
      const res = await fetch(SITE);
      const sdk = await fetch(SDK_URL);
      if (!res.ok || !sdk.ok)
        skipReason = 'test site is up but the app does not serve /sdk/v1/sdk.js';
    } catch {
      skipReason = 'local stack is not running (pnpm --filter @dpdp/consent dev:test-site)';
    }
  }
  if (skipReason && process.env.DPDP_E2E) throw new Error(`DPDP_E2E is set but ${skipReason}`);
});

test.beforeEach(() => {
  test.skip(skipReason !== '', skipReason);
});

const flag = (page: Page, name: '__analyticsLoaded' | '__pixelLoaded') =>
  page.evaluate((n) => (globalThis as unknown as Record<string, unknown>)[n], name);
const cookieNames = async (page: Page) =>
  (await page.context().cookies()).map((c) => c.name).sort();

/** Records anything the browser says about CSP so a violation fails the test. */
function watchCsp(page: Page) {
  const problems: string[] = [];
  page.on('console', (m) => {
    if (/content security policy/i.test(m.text())) problems.push(m.text());
  });
  page.on('pageerror', (e) => problems.push(e.message));
  return problems;
}

async function validate(request: APIRequestContext, purpose: string, subject: string) {
  const res = await request.post(`${API}/processing/validate`, {
    headers: { authorization: `Bearer ${seed!.api_key}` },
    data: { application_id: seed!.application_id, subject_ref: subject, purpose_id: purpose },
  });
  expect(res.status()).toBe(200);
  return (await res.json()) as { decision: string; reason: string };
}

test('the app serves the SDK as an immutable, cross-origin script, and the page loads it with its hash', async ({
  page,
  request,
}) => {
  const res = await request.get(SDK_URL, { headers: { origin: SITE.slice(0, -1) } });
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toBe('text/javascript; charset=utf-8');
  expect(res.headers()['cache-control']).toBe('public, max-age=31536000, immutable');
  expect(res.headers()['access-control-allow-origin']).toBe('*');
  expect(res.headers()['cross-origin-resource-policy']).toBe('cross-origin');
  expect(res.headers()['content-security-policy']).toBeUndefined();

  // The page tag carries the hash of exactly these bytes and loads cross-origin under a strict CSP.
  const csp = watchCsp(page);
  await page.goto(SITE);
  const tag = page.locator('script[data-site-key]');
  expect(await tag.getAttribute('src')).toBe(SDK_URL);
  expect(await tag.getAttribute('crossorigin')).toBe('anonymous');
  const hash = `sha384-${createHash('sha384')
    .update(await res.body())
    .digest('base64')}`;
  expect(await tag.getAttribute('integrity')).toBe(hash);
  await expect(banner(page)).toBeVisible();
  expect(csp).toEqual([]);
});

test('a wrong integrity hash stops the script: no banner, no SDK', async ({ page }) => {
  await page.goto(`${SITE}?bad_sri=1`);
  await page.waitForTimeout(500);
  await expect(banner(page)).toHaveCount(0);
  expect(await page.evaluate(() => (globalThis as { dpdp?: unknown }).dpdp)).toBeUndefined();
});

const banner = (page: Page) =>
  page.getByRole('dialog', { name: 'Synthetic test site: privacy choices' });

test('nothing optional runs before consent; accept analytics loads it; withdraw makes validate DENY', async ({
  page,
  request,
}) => {
  const csp = watchCsp(page);
  await page.goto(SITE);
  await expect(banner(page)).toBeVisible();

  // Before any choice: no analytics, no marketing, no tracking cookies.
  expect(await flag(page, '__analyticsLoaded')).toBeUndefined();
  expect(await flag(page, '__pixelLoaded')).toBeUndefined();
  expect(await cookieNames(page)).not.toContain('_test_analytics');
  expect(await cookieNames(page)).not.toContain('_test_marketing');
  // Page code that injects the analytics script (as a tag manager would) is held back too.
  await page.getByRole('button', { name: 'Add the analytics script from page code' }).click();
  await page.waitForTimeout(300);
  expect(await flag(page, '__analyticsLoaded')).toBeUndefined();
  expect(await cookieNames(page)).not.toContain('_test_analytics');

  // Accept the analytics purpose only. Nothing is pre-ticked.
  await page.getByRole('button', { name: 'Customise' }).click();
  const stats = page.getByRole('checkbox', { name: /^Statistics/ });
  const marketing = page.getByRole('checkbox', { name: /^Marketing measurement/ });
  await expect(stats).not.toBeChecked();
  await expect(marketing).not.toBeChecked();
  await stats.check();
  await page.getByRole('button', { name: 'Save my choices' }).click();

  await expect.poll(() => flag(page, '__analyticsLoaded')).toBe(true);
  expect(await cookieNames(page)).toContain('_test_analytics');
  expect(await flag(page, '__pixelLoaded')).toBeUndefined();
  expect(await cookieNames(page)).not.toContain('_test_marketing');

  // The ledger agrees: analytics ALLOW, marketing (declined in the same submission) DENY.
  const cookies = await page.context().cookies();
  const sid = cookies.find((c) => c.name === 'dpdp_sid');
  expect(sid?.value).toMatch(/^anon_[0-9a-f]{32}$/);
  expect(sid?.sameSite).toBe('Lax');
  expect(sid?.httpOnly).toBe(false);
  const subject = sid!.value;
  expect(await validate(request, seed!.purposes.site_statistics!, subject)).toMatchObject({
    decision: 'ALLOW',
    reason: 'CONSENT_GRANTED',
  });
  expect(await validate(request, seed!.purposes.site_marketing!, subject)).toMatchObject({
    decision: 'DENY',
    reason: 'CONSENT_DECLINED',
  });

  // The choice is kept for the next page view: no banner, analytics still allowed.
  await page.reload();
  await expect(banner(page)).toBeHidden();
  await expect.poll(() => flag(page, '__analyticsLoaded')).toBe(true);
  expect(await flag(page, '__pixelLoaded')).toBeUndefined();

  // Withdraw: the cookie goes and validation flips to DENY.
  // The site's own backend (/subject-token on the test site) signs the subject token; the page cannot.
  await page.evaluate(
    (ref) =>
      (
        globalThis as unknown as {
          dpdp: {
            withdraw(k: string, o: { subjectToken: () => Promise<string> }): Promise<void>;
          };
        }
      ).dpdp.withdraw('site_statistics', {
        subjectToken: () =>
          fetch(`/subject-token?subject=${encodeURIComponent(ref)}`).then((r) => r.text()),
      }),
    subject,
  );
  expect(await cookieNames(page)).not.toContain('_test_analytics');
  expect(await validate(request, seed!.purposes.site_statistics!, subject)).toMatchObject({
    decision: 'DENY',
    reason: 'CONSENT_WITHDRAWN',
  });

  // And after a reload the analytics script stays blocked.
  await page.reload();
  await page.waitForTimeout(500);
  expect(await flag(page, '__analyticsLoaded')).toBeUndefined();
  expect(await cookieNames(page)).not.toContain('_test_analytics');
  expect(csp).toEqual([]);
});

test('anonymous visitor: un-ticking a granted purpose and saving withdraws with one click, no token', async ({
  page,
  request,
}) => {
  await page.goto(SITE);
  await page.getByRole('button', { name: 'Customise' }).click();
  await page.getByRole('checkbox', { name: /^Statistics/ }).check();
  await page.getByRole('button', { name: 'Save my choices' }).click();
  await expect.poll(() => flag(page, '__analyticsLoaded')).toBe(true);
  const subject = (await page.context().cookies()).find((c) => c.name === 'dpdp_sid')!.value;
  expect(await validate(request, seed!.purposes.site_statistics!, subject)).toMatchObject({
    decision: 'ALLOW',
  });

  // Never sends a subject token: the page has no way to sign one.
  const withdrawHeaders: Record<string, string>[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith('/consent/withdraw')) withdrawHeaders.push(r.headers());
  });
  await page.evaluate(() =>
    (globalThis as unknown as { dpdp: { open(): Promise<void> } }).dpdp.open(),
  );
  await page.getByRole('checkbox', { name: /^Statistics/ }).uncheck();
  await page.getByRole('button', { name: 'Save my choices' }).click();
  await expect
    .poll(() => validate(request, seed!.purposes.site_statistics!, subject))
    .toMatchObject({ decision: 'DENY', reason: 'CONSENT_WITHDRAWN' });
  expect(withdrawHeaders).toHaveLength(1);
  expect(withdrawHeaders[0]!['x-subject-token']).toBeUndefined();
});

test('identified subject: un-ticking needs the backend-signed token; without one nothing is recorded', async ({
  page,
  request,
}) => {
  const user = `user-${Date.now()}-e2e`;
  await page.addInitScript((u) => {
    const w = globalThis as unknown as { dpdpQueue?: unknown[][] };
    w.dpdpQueue = w.dpdpQueue || [];
    w.dpdpQueue.push(['identify', u]);
  }, user);
  await page.goto(SITE);
  await page.getByRole('button', { name: 'Customise' }).click();
  await page.getByRole('checkbox', { name: /^Statistics/ }).check();
  await page.getByRole('button', { name: 'Save my choices' }).click();
  await expect.poll(() => flag(page, '__analyticsLoaded')).toBe(true);
  expect(await validate(request, seed!.purposes.site_statistics!, user)).toMatchObject({
    decision: 'ALLOW',
  });

  // No token source configured: the banner says so, and the ledger still holds the grant.
  await page.evaluate(() =>
    (globalThis as unknown as { dpdp: { open(): Promise<void> } }).dpdp.open(),
  );
  await page.getByRole('checkbox', { name: /^Statistics/ }).uncheck();
  await page.getByRole('button', { name: 'Save my choices' }).click();
  await expect(page.getByText(/please sign in/i)).toBeVisible();
  expect(await validate(request, seed!.purposes.site_statistics!, user)).toMatchObject({
    decision: 'ALLOW',
  });

  // The page's own backend (the test site's /subject-token) signs the token: now it is recorded.
  await page.evaluate((u) => {
    (
      globalThis as unknown as { dpdp: { setSubjectToken(f: () => Promise<string>): void } }
    ).dpdp.setSubjectToken(() =>
      fetch(`/subject-token?subject=${encodeURIComponent(u)}`).then((r) => r.text()),
    );
  }, user);
  await page.getByRole('button', { name: 'Save my choices' }).click();
  await expect
    .poll(() => validate(request, seed!.purposes.site_statistics!, user))
    .toMatchObject({ decision: 'DENY', reason: 'CONSENT_WITHDRAWN' });
});

test('reject all: nothing optional ever runs and validation denies both purposes', async ({
  page,
  request,
}) => {
  const csp = watchCsp(page);
  await page.goto(SITE);
  await expect(banner(page)).toBeVisible();
  await page.getByRole('button', { name: 'Reject all' }).first().click();
  await expect(banner(page)).toBeHidden();
  await page.waitForTimeout(300);
  expect(await flag(page, '__analyticsLoaded')).toBeUndefined();
  expect(await flag(page, '__pixelLoaded')).toBeUndefined();
  const subject = (await page.context().cookies()).find((c) => c.name === 'dpdp_sid')!.value;
  for (const purpose of Object.values(seed!.purposes)) {
    expect(await validate(request, purpose, subject)).toMatchObject({
      decision: 'DENY',
      reason: 'CONSENT_DECLINED',
    });
  }
  expect(csp).toEqual([]);
});

test('accept all: both scripts run and both purposes are allowed', async ({ page, request }) => {
  const csp = watchCsp(page);
  await page.goto(SITE);
  await page.getByRole('button', { name: 'Accept all' }).first().click();
  await expect.poll(() => flag(page, '__analyticsLoaded')).toBe(true);
  await expect.poll(() => flag(page, '__pixelLoaded')).toBe(true);
  expect(await cookieNames(page)).toEqual(
    expect.arrayContaining(['_test_analytics', '_test_marketing', 'dpdp_sid']),
  );
  const subject = (await page.context().cookies()).find((c) => c.name === 'dpdp_sid')!.value;
  for (const purpose of Object.values(seed!.purposes)) {
    expect(await validate(request, purpose, subject)).toMatchObject({
      decision: 'ALLOW',
      reason: 'CONSENT_GRANTED',
    });
  }
  expect(csp).toEqual([]);
});

test('a site on an unverified origin gets no CORS headers and the SDK shows nothing', async ({
  page,
}) => {
  // Same site key and API, but opened as 127.0.0.1: only "localhost" is a verified domain.
  const origin = `http://127.0.0.1:${SITE_PORT}`;
  const responses: { url: string; acao: string | null }[] = [];
  const failed: string[] = [];
  page.on('response', (r) => {
    if (r.url().startsWith(API))
      responses.push({ url: r.url(), acao: r.headers()['access-control-allow-origin'] ?? null });
  });
  page.on('requestfailed', (r) => failed.push(r.url()));
  await page.goto(`${origin}/`);
  await page.waitForTimeout(1000);
  await expect(banner(page)).toHaveCount(0);
  expect(await flag(page, '__analyticsLoaded')).toBeUndefined();
  expect(await flag(page, '__pixelLoaded')).toBeUndefined();
  // Whatever the API answered carried no Access-Control-Allow-Origin, so the browser refused it.
  expect(responses.every((r) => r.acao === null)).toBe(true);
  expect(responses.length + failed.length).toBeGreaterThan(0);
  // And the API itself, asked directly, agrees: no CORS for this Origin.
  const direct = await fetch(`${API}/sdk/config`, {
    headers: { origin, 'x-site-key': 'sk_testsite_example_0001' },
  });
  expect(direct.status).toBe(403);
  expect(direct.headers.get('access-control-allow-origin')).toBeNull();
});
