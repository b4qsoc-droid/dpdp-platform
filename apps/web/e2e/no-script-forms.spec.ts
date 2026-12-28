/**
 * A password or one-time code never ends up in a URL. If the page's script has not started (slow load,
 * blocked script, wrong origin in dev), the browser submits the form itself: every form holding a
 * password or a code posts (method="post"), so the fields travel in the request body, never in the
 * query string, the server log or the browser history. The server answers such a script-less POST to a
 * page with 303 back to the same page and ignores the body. Synthetic @example.test identities only.
 */
import { randomInt } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { BASE_URL } from './env';
import { uniqueEmail } from './helpers';

/** Not anyone's password: the sign-in is never meant to succeed here. */
const TYPED = 'synthetic-typed-value-1';
const SENSITIVE = /[?&](password|code|otp|email|token|secret)=/i;

test('with JavaScript off, submitting the sign-in form puts no password in any URL', async ({
  browser,
}) => {
  const context = await browser.newContext({
    baseURL: BASE_URL,
    javaScriptEnabled: false,
    extraHTTPHeaders: { 'x-forwarded-for': `10.9.${randomInt(256)}.${randomInt(1, 255)}` },
  });
  const page = await context.newPage();
  const requests: string[] = [];
  page.on('request', (r) => requests.push(`${r.method()} ${r.url()}`));

  await page.goto('/sign-in?next=%2Fworkspace');
  await page.getByLabel('Email').fill(uniqueEmail('noscript'));
  await page.getByLabel('Password').fill(TYPED);
  await Promise.all([
    page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/sign-in'),
    page.getByRole('button', { name: 'Sign in' }).click(),
  ]);
  await page.waitForLoadState('load');

  // The form was posted, and the browser is back on the sign-in page with the same query.
  expect(requests.some((r) => r.startsWith('POST ') && r.includes('/sign-in'))).toBe(true);
  expect(page.url()).toBe(`${BASE_URL}/sign-in?next=%2Fworkspace`);
  await expect(page.getByLabel('Password')).toBeVisible();
  expect(page.url()).not.toContain('password=');
  for (const r of requests) {
    expect(r, 'no request URL carries a form field').not.toMatch(SENSITIVE);
    expect(r).not.toContain(TYPED);
  }
  await context.close();
});

test('a script-less POST to a form page is a 303 back to that page, never a 500', async ({
  playwright,
}) => {
  const request = await playwright.request.newContext({ baseURL: BASE_URL });
  for (const path of [
    '/sign-in',
    '/sign-in?next=%2Fworkspace',
    '/sign-up',
    '/forgot-password',
    '/reset-password?token=synthetic-token',
    '/mfa/setup',
    '/mfa/verify',
    '/p/no-such-centre/verify',
  ]) {
    const response = await request.post(path, {
      form: { email: uniqueEmail('noscript-post'), password: TYPED, code: '123456' },
      maxRedirects: 0,
    });
    expect(response.status(), path).toBe(303);
    const location = new URL(response.headers()['location'] ?? '', BASE_URL);
    expect(`${location.pathname}${location.search}`, path).toBe(path);
    expect(response.headers()['content-security-policy'], path).toContain("form-action 'self'");
    expect(await response.text(), path).not.toContain(TYPED);
  }
  await request.dispose();
});
