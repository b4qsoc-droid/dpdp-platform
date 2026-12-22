/**
 * Helpers for the D3 gate runs against the STAGING stack (docs/D3-GATE-EVIDENCE.md).
 *
 * Everything a client would do goes through the browser UI or the public REST API. The few things no screen can do are
 * done here and are listed in the evidence document as "setup":
 *   - grant the platform-staff role (the runbook's `db:grant-staff`),
 *   - seed a consent purpose (D2's /purposes API is not served yet),
 *   - backdate a date so a time-driven job has something due (retention approval, evidence expiry).
 * The worker's jobs are enqueued by name on the queue the scheduler uses; the real worker runs them.
 *
 * Synthetic @example.test identities and TEST-* content only. Secrets are read from .env.staging and never printed.
 */
import { createHmac, randomBytes, randomInt } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

export const BASE_URL = process.env.STAGING_URL ?? 'http://localhost:3100';
const MAILPIT = process.env.STAGING_MAILPIT ?? 'http://localhost:18026';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const COMPOSE = [
  'compose',
  '-f',
  path.join(ROOT, 'infrastructure/staging/docker-compose.staging.yml'),
  ...(process.env.STAGING_OVERRIDE ? ['-f', process.env.STAGING_OVERRIDE] : []),
  '--env-file',
  path.join(ROOT, '.env.staging'),
];

export const PASSWORD = 'correct-horse-battery-9';
export const tag = randomBytes(3).toString('hex').toUpperCase();
export const uniqueEmail = (label: string) =>
  `${label}-${randomBytes(4).toString('hex')}@example.test`;
export const HOUR = 3_600_000;
/** `2026-12-19T09:30`, the value of a datetime-local input (the screens read it as UTC). */
export const utcLocal = (ms: number) => new Date(ms).toISOString().slice(0, 16);
export const json = () => ({ origin: BASE_URL, 'idempotency-key': crypto.randomUUID() });

// ---- Evidence recorder -------------------------------------------------------------------------

export type Verdict = 'PASS' | 'FAIL' | 'NOT PROVEN';
export interface Result {
  gate: string;
  id: string;
  check: string;
  verdict: Verdict;
  detail: string;
}
const OUT = process.env.STAGING_RESULTS ?? path.join(ROOT, 'apps/web/e2e-staging/results.jsonl');
export const SHOTS = path.join(ROOT, 'docs/screenshots/d3-gates');

export function record(r: Result) {
  appendFileSync(OUT, JSON.stringify({ ...r, at: new Date().toISOString() }) + '\n');
}
export function resetResults() {
  writeFileSync(OUT, '');
  mkdirSync(SHOTS, { recursive: true });
}

/** Runs one check; a failure is recorded as FAIL with the first line of the message and the run goes on. */
export async function check(
  gate: string,
  id: string,
  description: string,
  fn: () => Promise<string | void>,
) {
  try {
    const detail = (await fn()) ?? '';
    record({ gate, id, check: description, verdict: 'PASS', detail });
  } catch (e) {
    const message = (e instanceof Error ? e.message : String(e)).split('\n').slice(0, 3).join(' ');
    record({ gate, id, check: description, verdict: 'FAIL', detail: message.slice(0, 400) });
  }
}
export function notProven(gate: string, id: string, description: string, reason: string) {
  record({ gate, id, check: description, verdict: 'NOT PROVEN', detail: reason });
}
export async function shot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
}

// ---- Setup that no screen offers (documented) --------------------------------------------------

/** Runs SQL as the bootstrap admin inside the staging Postgres container. Returns trimmed rows (`|` separated). */
export function sql(statement: string): string {
  return execFileSync(
    'docker',
    [
      ...COMPOSE,
      'exec',
      '-T',
      'postgres',
      'sh',
      '-c',
      'PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At',
    ],
    { input: statement, encoding: 'utf8' },
  ).trim();
}

/** Adds a job by name to a queue the scheduler uses; the real worker picks it up. */
export function enqueue(
  queue: 'governance' | 'reminders' | 'outbox-events',
  name: string,
  data: object = {},
) {
  const script = `
    import { Queue } from 'bullmq';
    import { Redis } from 'ioredis';
    const url = new URL(process.env.REDIS_URL);
    const connection = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: null });
    const q = new Queue(${JSON.stringify(queue)}, { connection, prefix: process.env.WORKER_QUEUE_PREFIX ?? 'dpdp' });
    const job = await q.add(${JSON.stringify(name)}, ${JSON.stringify(data)}, { removeOnComplete: 50, attempts: 1 });
    console.log('enqueued', job.id);
    await q.close(); connection.disconnect();
  `;
  return execFileSync(
    'docker',
    [...COMPOSE, 'exec', '-T', 'worker', 'node', '--input-type=module', '-'],
    {
      input: script,
      encoding: 'utf8',
    },
  ).trim();
}

export function workerLogs(sinceSeconds: number): string {
  return execFileSync('docker', [...COMPOSE, 'logs', '--since', `${sinceSeconds}s`, 'worker'], {
    encoding: 'utf8',
  });
}

// ---- Mailpit -----------------------------------------------------------------------------------

interface MailSummary {
  ID: string;
  Subject: string;
  To: { Address: string }[];
}
export async function mailTo(to: string): Promise<MailSummary[]> {
  const r = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
  return ((await r.json()) as { messages: MailSummary[] }).messages ?? [];
}
export async function mailText(id: string): Promise<string> {
  const r = await fetch(`${MAILPIT}/api/v1/message/${id}`);
  const m = (await r.json()) as { Text: string; Subject: string };
  return `${m.Subject}\n${m.Text}`;
}
export async function waitForEmail(
  to: string,
  subject: string,
  timeoutMs = 30_000,
): Promise<string> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const hit = (await mailTo(to)).find((m) => m.Subject.includes(subject));
    if (hit) return (await mailText(hit.ID)).split('\n').slice(1).join('\n');
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`No email "${subject}" for ${to} within ${timeoutMs} ms`);
}
export const firstUrl = (text: string) => /(https?:\/\/[^\s]+)/.exec(text)![1]!;

// ---- TOTP --------------------------------------------------------------------------------------

function base32Decode(input: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of input.replace(/=+$/, '').toUpperCase())
    bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}
export function totp(secret: string, at = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const hmac = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const o = hmac[hmac.length - 1]! & 0x0f;
  return ((hmac.readUInt32BE(o) & 0x7fffffff) % 1_000_000).toString().padStart(6, '0');
}

// ---- People ------------------------------------------------------------------------------------

export interface Person {
  context: BrowserContext;
  page: Page;
  email: string;
  userId: string;
  secret: string;
}

export async function newContext(browser: Browser): Promise<BrowserContext> {
  const ip = `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;
  return browser.newContext({
    baseURL: BASE_URL,
    extraHTTPHeaders: { 'x-forwarded-for': ip },
    viewport: { width: 1280, height: 800 },
  });
}

async function signUpConfirmSignIn(page: Page, name: string, email: string, next?: string) {
  await page.goto(next ? `/sign-up?next=${encodeURIComponent(next)}` : '/sign-up');
  await page.getByLabel('Your name').fill(name);
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  await page.goto(firstUrl(await waitForEmail(email, 'Verify your email')));
  await expect(page.getByText('Your email address is confirmed')).toBeVisible();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

async function enrolMfa(page: Page): Promise<string> {
  await expect(page).toHaveURL(/\/mfa\/setup$/);
  await page.getByLabel('Confirm your password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Continue' }).click();
  const secret = (await page.getByTestId('totp-secret').innerText()).trim();
  await page.getByLabel('Code from the app').fill(totp(secret));
  await page.getByRole('button', { name: 'Turn on the second factor' }).click();
  await expect(page.getByText('Your authenticator app is set up')).toBeVisible();
  await page.getByRole('button', { name: /I have stored them/ }).click();
  return secret;
}

/** A new client the way the UAT guide describes it: sign up, confirm, MFA, terms, workspace, DPA. */
export async function onboardAdmin(browser: Browser, label: string, workspace: string) {
  const email = uniqueEmail(label);
  const context = await newContext(browser);
  const page = await context.newPage();
  await signUpConfirmSignIn(page, `Synthetic ${label}`, email);
  const secret = await enrolMfa(page);
  await expect(page).toHaveURL(/\/terms$/);
  for (const box of await page.getByRole('checkbox').all()) await box.check();
  await page.getByRole('button', { name: 'Accept and continue' }).click();
  await expect(page).toHaveURL(/\/workspace\/new$/);
  await page.getByLabel('Organisation name').fill(workspace);
  await page.getByLabel(/I have read and accept the Data Processing Agreement/).check();
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page).toHaveURL(/\/workspace$/);
  const tenantId = sql(`select id from tenants where name = '${workspace.replace(/'/g, "''")}'`);
  const userId = sql(`select id from users where email = '${email}'`);
  return { context, page, email, secret, userId, tenantId } satisfies Person & { tenantId: string };
}

/** Invites a member by e-mail from the Team screen and walks the invitation through as that person. */
export async function inviteMember(
  browser: Browser,
  admin: Page,
  roleLabel: string,
  label: string,
): Promise<Person> {
  const email = uniqueEmail(label);
  await admin.goto('/settings/team');
  await admin.getByLabel('Email address').fill(email);
  await admin.getByLabel('Role').selectOption({ label: roleLabel });
  await admin.getByRole('button', { name: 'Send invitation' }).click();
  await expect(admin.getByText(`Invitation sent to ${email}.`)).toBeVisible();
  const link = firstUrl(await waitForEmail(email, 'invited'));
  const context = await newContext(browser);
  const page = await context.newPage();
  const next = new URL(link).pathname + new URL(link).search;
  await page.goto(link);
  await expect(page).toHaveURL(/\/sign-in\?next=/);
  await page.getByRole('link', { name: 'Create an account' }).click();
  await signUpConfirmSignIn(page, `Synthetic ${label}`, email, next);
  await page.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(page).toHaveURL(/\/mfa\/setup$/);
  const secret = await enrolMfa(page);
  await expect(page).toHaveURL(/\/workspace$/);
  const userId = sql(`select id from users where email = '${email}'`);
  return { context, page, email, secret, userId };
}

/** A platform super admin: signs up through the API, is granted the role (setup), enrols MFA. */
export async function superAdmin(browser: Browser): Promise<BrowserContext> {
  const email = uniqueEmail('staff');
  const context = await newContext(browser);
  const origin = { origin: BASE_URL };
  const up = await context.request.post('/api/auth/sign-up/email', {
    headers: origin,
    data: {
      name: 'Synthetic Staff',
      email,
      password: PASSWORD,
      callbackURL: '/sign-in?verified=1',
    },
  });
  expect(up.status()).toBe(200);
  const verify = await context.request.get(
    firstUrl(await waitForEmail(email, 'Verify your email')),
    {
      maxRedirects: 0,
    },
  );
  expect(verify.status()).toBeLessThan(400);
  const userId = sql(`select id from users where email = '${email}'`);
  sql(
    `insert into platform_staff (id, user_id, role, updated_at) values (gen_random_uuid(), '${userId}', 'SUPER_ADMIN', now())`,
  );
  const signIn = await context.request.post('/api/auth/sign-in/email', {
    headers: origin,
    data: { email, password: PASSWORD },
  });
  expect(signIn.status()).toBe(200);
  const enable = await context.request.post('/api/auth/two-factor/enable', {
    headers: origin,
    data: { password: PASSWORD },
  });
  expect(enable.status()).toBe(200);
  const secret = new URL(((await enable.json()) as { totpURI: string }).totpURI).searchParams.get(
    'secret',
  )!;
  const confirm = await context.request.post('/api/auth/two-factor/verify-totp', {
    headers: origin,
    data: { code: totp(secret) },
  });
  expect(confirm.status()).toBe(200);
  return context;
}

export function readEnvFile(name: string): string | undefined {
  const line = readFileSync(path.join(ROOT, '.env.staging'), 'utf8')
    .split(/\r?\n/)
    .find((l) => l.startsWith(`${name}=`));
  return line?.slice(name.length + 1);
}
