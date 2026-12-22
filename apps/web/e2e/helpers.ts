/**
 * Browser-test helpers: unique synthetic identities, a Mailpit reader, an RFC 6238 code generator
 * and the sign-up / sign-in / second-factor steps as a person would do them in the UI.
 */
import { createHmac, randomBytes, randomInt } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createOwnerClient, type OwnerClient } from '@dpdp/database/test-support';
import {
  expect,
  type Browser,
  type BrowserContext,
  type Page,
  type TestInfo,
} from '@playwright/test';
import { testDatabaseUrls } from '@dpdp/database/test-support';
import { BASE_URL, DB_NAME } from './env';

export const PASSWORD = 'correct-horse-battery-9';
export const suffix = () => randomBytes(4).toString('hex');
export const uniqueEmail = (label: string) => `${label}-${suffix()}@example.test`;

let owner: OwnerClient | null = null;
/** Database access as the owner role, for seeding what no screen can create (platform staff). */
export function ownerDb(): OwnerClient {
  owner ??= createOwnerClient(testDatabaseUrls(DB_NAME).owner);
  return owner;
}

/** A new browser context with its own client address, so rate limits of one test never hit another. */
export async function newContext(browser: Browser): Promise<BrowserContext> {
  const ip = `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;
  return browser.newContext({
    baseURL: BASE_URL,
    extraHTTPHeaders: { 'x-forwarded-for': ip },
    viewport: { width: 1280, height: 800 },
  });
}

// ---- Mailpit ---------------------------------------------------------------------

const mailpit = () => `http://localhost:${process.env.MAILPIT_UI_HOST_PORT ?? '18025'}`;

export async function waitForEmail(
  to: string,
  subject: string,
  timeoutMs = 20_000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const search = await fetch(
      `${mailpit()}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`,
    );
    const { messages } = (await search.json()) as { messages: { ID: string; Subject: string }[] };
    const match = messages.find((m) => m.Subject.includes(subject));
    if (match) {
      const message = await fetch(`${mailpit()}/api/v1/message/${match.ID}`);
      return ((await message.json()) as { Text: string }).Text;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`No email "${subject}" for ${to} within ${timeoutMs} ms`);
}

export function firstUrl(text: string): string {
  const match = /(https?:\/\/[^\s]+)/.exec(text);
  if (!match) throw new Error('No URL in the email');
  return match[1]!;
}

// ---- TOTP (RFC 6238: SHA-1, 6 digits, 30 s) -----------------------------------------

function base32Decode(input: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of input.replace(/=+$/, '').toUpperCase()) {
    bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

export function totp(secret: string, at = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const hmac = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  return ((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, '0');
}

/** Our error messages. (Next also renders an empty role=alert route announcer.) */
export const alertBox = (page: Page) =>
  page.locator('[role="alert"]:not(#__next-route-announcer__)');

// ---- Steps as a person would do them ---------------------------------------------------

export async function signUpInUi(page: Page, name: string, email: string, next?: string) {
  await page.goto(next ? `/sign-up?next=${encodeURIComponent(next)}` : '/sign-up');
  await page.getByLabel('Your name').fill(name);
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
}

/** Opens the confirmation link from Mailpit. The callback lands on the sign-in page. */
export async function confirmEmailFromMailpit(page: Page, email: string) {
  const text = await waitForEmail(email, 'Verify your email');
  await page.goto(firstUrl(text));
  await expect(page.getByText('Your email address is confirmed')).toBeVisible();
}

export async function signInInUi(page: Page, email: string) {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

export async function signInWithCode(page: Page, secret: string) {
  await page.getByLabel('Authenticator code').fill(totp(secret));
  await page.getByRole('button', { name: 'Verify and sign in' }).click();
}

/** On /mfa/setup: confirm the password, read the key, enter the code, accept the backup codes. */
export async function enrolMfaInUi(
  page: Page,
  snap?: (name: string) => Promise<void>,
): Promise<string> {
  await expect(page).toHaveURL(/\/mfa\/setup$/);
  await page.getByLabel('Confirm your password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Continue' }).click();
  const secret = (await page.getByTestId('totp-secret').innerText()).trim();
  expect(secret).toMatch(/^[A-Z2-7]{16,}$/);
  await expect(page.getByAltText('QR code for your authenticator app')).toBeVisible();
  await snap?.('04-mfa-setup');
  await page.getByLabel('Code from the app').fill(totp(secret));
  await page.getByRole('button', { name: 'Turn on the second factor' }).click();
  await expect(page.getByText('Your authenticator app is set up')).toBeVisible();
  await expect(page.getByTestId('backup-codes').getByRole('listitem')).not.toHaveCount(0);
  await page.getByRole('button', { name: /I have stored them/ }).click();
  return secret;
}

/** Signs up through the API (no UI) and confirms the email: for tests whose subject is something else. */
export async function createVerifiedUser(
  context: BrowserContext,
  email: string,
  name = 'Synthetic User',
) {
  const origin = { origin: BASE_URL };
  const response = await context.request.post('/api/auth/sign-up/email', {
    headers: origin,
    data: { name, email, password: PASSWORD, callbackURL: '/sign-in?verified=1' },
  });
  expect(response.status()).toBe(200);
  const body = (await response.json()) as { user: { id: string } };
  const link = firstUrl(await waitForEmail(email, 'Verify your email'));
  const verify = await context.request.get(link, { maxRedirects: 0 });
  expect(verify.status()).toBeLessThan(400);
  return body.user.id;
}

/** Signs in through the API (cookies land in the context). Enrols TOTP first when `enrol` is set. */
export async function signInViaApi(context: BrowserContext, email: string, secret?: string) {
  const origin = { origin: BASE_URL };
  const signIn = await context.request.post('/api/auth/sign-in/email', {
    headers: origin,
    data: { email, password: PASSWORD },
  });
  expect(signIn.status()).toBe(200);
  if (secret) {
    const body = (await signIn.json()) as { twoFactorRedirect?: boolean };
    expect(body.twoFactorRedirect).toBe(true);
    const verify = await context.request.post('/api/auth/two-factor/verify-totp', {
      headers: origin,
      data: { code: totp(secret) },
    });
    expect(verify.status()).toBe(200);
  }
}

export async function enrolMfaViaApi(context: BrowserContext): Promise<string> {
  const origin = { origin: BASE_URL };
  const enable = await context.request.post('/api/auth/two-factor/enable', {
    headers: origin,
    data: { password: PASSWORD },
  });
  expect(enable.status()).toBe(200);
  const secret = new URL(((await enable.json()) as { totpURI: string }).totpURI).searchParams.get(
    'secret',
  )!;
  const verify = await context.request.post('/api/auth/two-factor/verify-totp', {
    headers: origin,
    data: { code: totp(secret) },
  });
  expect(verify.status()).toBe(200);
  return secret;
}

// ---- Screenshots (only in the `screenshots` project) --------------------------------------

const shotsDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../docs/screenshots',
);

export function screenshotter(page: Page, testInfo: TestInfo) {
  return async (name: string) => {
    if (testInfo.project.name !== 'screenshots') return;
    mkdirSync(shotsDir, { recursive: true });
    // The top bar is sticky: capture from the top so it is drawn once, where it belongs.
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(shotsDir, `${name}.png`), fullPage: true });
  };
}

/**
 * The newest "Your verification code" email for `to` that is not in `seen` (several codes go to one
 * address in a flow, so the first match would be an old one). Adds the message id to `seen`.
 */
export async function waitForPortalCode(
  to: string,
  seen: Set<string>,
  timeoutMs = 20_000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const search = await fetch(
      `${mailpit()}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`,
    );
    const { messages } = (await search.json()) as { messages: { ID: string; Subject: string }[] };
    const fresh = messages.find(
      (m) => m.Subject.includes('Your verification code') && !seen.has(m.ID),
    );
    if (fresh) {
      seen.add(fresh.ID);
      const message = await fetch(`${mailpit()}/api/v1/message/${fresh.ID}`);
      const text = ((await message.json()) as { Text: string }).Text;
      const code = /\b(\d{6})\b/.exec(text)?.[1];
      if (!code) throw new Error('No 6-digit code in the email');
      return code;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`No new verification code for ${to} within ${timeoutMs} ms`);
}
