/**
 * Password reset, as a person does it: "Forgot your password?" on sign-in, the emailed link from Mailpit,
 * a new password, then sign-in. The old password stops working, the new one works, the second factor
 * is still asked, every older session is signed out, and a used or expired link only shows the
 * invalid-link message. An unknown address gets exactly the same answer as a real one. The token never
 * appears in a later URL or a link on the page. Synthetic @example.test identities only.
 */
import { expect, test, type Page } from '@playwright/test';
import { BASE_URL } from './env';
import {
  PASSWORD,
  alertBox,
  createVerifiedUser,
  enrolMfaViaApi,
  firstUrl,
  newContext,
  ownerDb,
  signInViaApi,
  totp,
  uniqueEmail,
  waitForEmail,
} from './helpers';

const NEUTRAL =
  'If an account exists for that address, we have sent a link to choose a new password.';
const INVALID_LINK = 'This reset link is not valid or has expired.';
const NEW_PASSWORD = 'reset-in-the-browser-passphrase-5';

/** Success notices are polite status messages; errors are alerts (`alertBox`). */
const notice = (page: Page) => page.getByRole('status');

async function requestReset(page: Page, email: string) {
  await page.goto('/sign-in');
  await page.getByRole('link', { name: 'Forgot your password?' }).click();
  await expect(page).toHaveURL(`${BASE_URL}/forgot-password`);
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send the reset link' }).click();
  await expect(notice(page)).toContainText(NEUTRAL);
  return (await notice(page).innerText()).trim();
}

async function choosePassword(page: Page, link: string, password: string) {
  await page.goto(link);
  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
  await page.getByLabel('New password', { exact: true }).fill(password);
  await page.getByLabel('Confirm the new password').fill(password);
  await page.getByRole('button', { name: 'Change the password' }).click();
}

test('reset by email: old password refused, new one works, MFA still asked, sessions ended', async ({
  browser,
}) => {
  // A user with a second factor and a live session elsewhere.
  const device = await newContext(browser);
  const email = uniqueEmail('reset-e2e');
  await createVerifiedUser(device, email);
  await signInViaApi(device, email);
  const secret = await enrolMfaViaApi(device);
  expect((await device.request.get('/api/v1/me')).status()).toBe(200);

  const context = await newContext(browser);
  const page = await context.newPage();
  const urls: string[] = [];
  page.on('request', (r) => urls.push(r.url()));

  await requestReset(page, email);
  const link = firstUrl(await waitForEmail(email, 'Reset your'));
  const token = new URL(link).searchParams.get('token')!;
  expect(new URL(link).pathname).toBe('/reset-password');
  expect(token.length).toBeGreaterThan(10);

  // The token is read once: the address bar drops it and no link on the page carries it.
  await page.goto(link);
  await expect(page).toHaveURL(`${BASE_URL}/reset-password`);
  expect(await page.locator(`a[href*="${token}"]`).count()).toBe(0);
  expect(await page.locator('form').getAttribute('method')).toBe('post');

  // Mismatched confirmation: refused in the page, nothing sent.
  await page.getByLabel('New password', { exact: true }).fill(NEW_PASSWORD);
  await page.getByLabel('Confirm the new password').fill(`${NEW_PASSWORD}x`);
  await page.getByRole('button', { name: 'Change the password' }).click();
  await expect(alertBox(page)).toContainText('The two passwords do not match.');

  await page.getByLabel('Confirm the new password').fill(NEW_PASSWORD);
  await page.getByRole('button', { name: 'Change the password' }).click();
  await expect(notice(page)).toContainText('Your password has been changed');

  // Only the navigation that opened the emailed link carried the token; no later request did.
  expect(urls.filter((u) => u.includes(token))).toEqual([link]);
  expect(urls.filter((u) => u.includes(encodeURIComponent(NEW_PASSWORD)))).toEqual([]);

  // The other device's session is gone.
  expect((await device.request.get('/api/v1/me')).status()).toBe(401);

  // The old password is refused; the new one leads to the second factor, not into the app.
  await page.getByRole('link', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(`${BASE_URL}/sign-in`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(alertBox(page)).toContainText('The email or password is not correct.');

  await page.getByLabel('Password').fill(NEW_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByLabel('Authenticator code')).toBeVisible();
  expect((await context.request.get('/api/v1/me')).status()).toBe(401);
  await page.getByLabel('Authenticator code').fill(totp(secret));
  await page.getByRole('button', { name: 'Verify and sign in' }).click();
  await expect(page).not.toHaveURL(/\/sign-in/);
  const me = await context.request.get('/api/v1/me');
  expect(me.status()).toBe(200);
  expect(((await me.json()) as { session: { mfa_verified: boolean } }).session.mfa_verified).toBe(
    true,
  );

  // The link works once: opened again it shows only the invalid-link message.
  const again = await newContext(browser);
  const againPage = await again.newPage();
  await choosePassword(againPage, link, 'a-third-passphrase-for-reuse-8');
  await expect(alertBox(againPage)).toContainText(INVALID_LINK);
  await expect(againPage.getByRole('link', { name: 'Request a new link' })).toBeVisible();
  await expect(againPage.locator('form')).toHaveCount(0);

  for (const c of [device, context, again]) await c.close();
});

test('an expired link shows the invalid-link message and changes nothing', async ({ browser }) => {
  const context = await newContext(browser);
  const email = uniqueEmail('reset-expired');
  await createVerifiedUser(context, email);
  const page = await context.newPage();
  await requestReset(page, email);
  const link = firstUrl(await waitForEmail(email, 'Reset your'));
  const token = new URL(link).searchParams.get('token')!;

  // Tokens live one hour; move this one's expiry into the past rather than wait.
  const moved = await ownerDb().verification.updateMany({
    where: { identifier: `reset-password:${token}` },
    data: { expiresAt: new Date(Date.now() - 60_000) },
  });
  expect(moved.count).toBe(1);

  await choosePassword(page, link, NEW_PASSWORD);
  await expect(alertBox(page)).toContainText(INVALID_LINK);

  // The password was not changed.
  const signIn = await context.request.post('/api/auth/sign-in/email', {
    headers: { origin: BASE_URL },
    data: { email, password: PASSWORD },
  });
  expect(signIn.status()).toBe(200);
  await context.close();
});

test('an unknown address gets the same answer as a real one, and no email', async ({ browser }) => {
  const context = await newContext(browser);
  const known = uniqueEmail('reset-known');
  await createVerifiedUser(context, known);
  const unknown = uniqueEmail('reset-nobody');

  const page = await context.newPage();
  const knownText = await requestReset(page, known);
  const unknownText = await requestReset(page, unknown);
  expect(unknownText).toBe(knownText);

  // The API answers are identical too (status and body), and only the real account gets mail.
  const ask = async (email: string) => {
    const response = await context.request.post('/api/auth/request-password-reset', {
      headers: { origin: BASE_URL },
      data: { email },
    });
    return { status: response.status(), body: await response.text() };
  };
  expect(await ask(unknown)).toEqual(await ask(known));
  await waitForEmail(known, 'Reset your');
  await expect(waitForEmail(unknown, 'Reset your', 2_000)).rejects.toThrow(/No email/);
  await context.close();
});

test('the reset pages are public, answer 200, and keep the rate limit on resets', async ({
  browser,
}) => {
  const context = await newContext(browser);
  const page = await context.newPage();
  for (const path of ['/forgot-password', '/reset-password', '/reset-password?token=synthetic']) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(200);
  }
  // Without a token there is nothing to submit: only the invalid-link message.
  await page.goto('/reset-password');
  await expect(alertBox(page)).toContainText(INVALID_LINK);
  await expect(page.locator('form')).toHaveCount(0);

  // Better Auth's per-IP limit on /reset-password (5 a minute, auth.ts) still applies.
  const statuses: number[] = [];
  for (let i = 0; i < 6; i++) {
    const response = await context.request.post('/api/auth/reset-password', {
      headers: { origin: BASE_URL },
      data: { token: `synthetic-${i}`, newPassword: NEW_PASSWORD },
    });
    statuses.push(response.status());
  }
  expect(statuses.slice(0, 5)).toEqual([400, 400, 400, 400, 400]);
  expect(statuses[5]).toBe(429);
  await context.close();
});
