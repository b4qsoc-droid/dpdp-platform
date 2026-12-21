/**
 * Test harness: an in-process server (real Better Auth, real Postgres, real Redis, real SMTP
 * to Mailpit), a cookie-jar "browser", Mailpit lookups and an RFC 6238 TOTP generator.
 * All identities are synthetic (@example.test).
 */
import { createHmac, randomBytes, randomInt } from 'node:crypto';
import { createOwnerClient, type OwnerClient } from '@dpdp/database/test-support';
import { inject } from 'vitest';
import { loadAuthEnv } from '../../src/env.js';
import { createGovernanceRoutes } from '../../../governance/src/routes.js';
import { createMemoryStorage, type MemoryStorage } from '@dpdp/storage';
import { createAuthServer, type AuthServer } from '../../src/server.js';

export function createTestServer(overrides: Record<string, string> = {}): AuthServer {
  const env = loadAuthEnv({
    ...process.env,
    NODE_ENV: 'test',
    REDIS_URL: inject('redisUrl'),
    ...overrides,
  });
  return createAuthServer({ env, extraRoutes: governanceRoutes() });
}

/**
 * The D3 routes, mounted as apps/web mounts them, so the contract and release-gate tests cover them.
 * The storage is in memory: no test here needs a real object store.
 */
export function governanceRoutes(storage: MemoryStorage = createMemoryStorage()) {
  return () => createGovernanceRoutes({ storage: () => storage });
}

export function ownerClient(): OwnerClient {
  return createOwnerClient(inject('dbUrls').owner);
}

export const uniqueEmail = (label = 'user') =>
  `${label}-${randomBytes(5).toString('hex')}@example.test`;
export const PASSWORD = 'correct-horse-battery-9';

/**
 * A random client IP per browser. Test files run in fresh module scopes against one Redis db, so a
 * per-file counter would reuse addresses (and their rate-limit buckets) across files.
 */
const nextIp = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;

interface FetchOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  /** Omit the Origin header (default: our app origin on non-GET requests). */
  origin?: string | null;
}

/** Minimal browser: cookie jar, same-origin Origin header, a stable client IP. */
export class Browser {
  readonly cookies = new Map<string, string>();

  constructor(
    readonly server: AuthServer,
    readonly ip: string = nextIp(),
  ) {}

  async fetch(path: string, options: FetchOptions = {}): Promise<Response> {
    const method = options.method ?? (options.body === undefined ? 'GET' : 'POST');
    const headers = new Headers(options.headers);
    headers.set('x-forwarded-for', this.ip);
    headers.set('user-agent', 'vitest-browser');
    if (this.cookies.size)
      headers.set('cookie', [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '));
    const origin =
      options.origin === undefined
        ? method === 'GET'
          ? null
          : new URL(this.server.env.APP_BASE_URL).origin
        : options.origin;
    if (origin) headers.set('origin', origin);
    if (options.body !== undefined) headers.set('content-type', 'application/json');
    const response = await this.server.handle(
      new Request(new URL(path, this.server.env.BETTER_AUTH_URL), {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        redirect: 'manual',
      }),
    );
    for (const cookie of response.headers.getSetCookie()) this.store(cookie);
    return response;
  }

  async json<T = Record<string, unknown>>(
    path: string,
    options: FetchOptions = {},
  ): Promise<{ status: number; body: T }> {
    const res = await this.fetch(path, options);
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
  }

  /** Copies cookies to a new browser (simulates a stolen/replayed cookie). */
  clone(): Browser {
    const other = new Browser(this.server, this.ip);
    for (const [k, v] of this.cookies) other.cookies.set(k, v);
    return other;
  }

  sessionToken(): string | undefined {
    const raw = [...this.cookies].find(([k]) => k.endsWith('session_token'))?.[1];
    return raw ? decodeURIComponent(raw).split('.')[0] : undefined;
  }

  private store(setCookie: string) {
    const [pair, ...attrs] = setCookie.split(';');
    const eq = pair!.indexOf('=');
    const name = pair!.slice(0, eq).trim();
    const value = pair!.slice(eq + 1).trim();
    const expired =
      value === '' ||
      attrs.some((a) => /^\s*max-age=0\s*$/i.test(a)) ||
      attrs.some(
        (a) => /^\s*expires=/i.test(a) && new Date(a.split('=')[1]!).getTime() < Date.now(),
      );
    if (expired) this.cookies.delete(name);
    else this.cookies.set(name, value);
  }
}

// ---- Mailpit ---------------------------------------------------------------------

function mailpitBase(): string {
  return `http://localhost:${process.env.MAILPIT_UI_HOST_PORT ?? '18025'}`;
}

interface MailpitSummary {
  ID: string;
  Subject: string;
}

export async function listEmails(to: string): Promise<MailpitSummary[]> {
  const res = await fetch(
    `${mailpitBase()}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`,
  );
  if (!res.ok) throw new Error(`Mailpit search failed: ${res.status}`);
  return ((await res.json()) as { messages: MailpitSummary[] }).messages;
}

/** Waits for the newest email to `to` whose subject contains `subject`, returns its text. */
export async function waitForEmail(
  to: string,
  subject: string,
  timeoutMs = 10_000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const match = (await listEmails(to)).find((m) => m.Subject.includes(subject));
    if (match) {
      const res = await fetch(`${mailpitBase()}/api/v1/message/${match.ID}`);
      return ((await res.json()) as { Text: string }).Text;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`No email "${subject}" for ${to} within ${timeoutMs} ms`);
}

export function extractUrl(text: string): URL {
  const m = /(https?:\/\/[^\s]+)/.exec(text);
  if (!m) throw new Error('No URL in email');
  return new URL(m[1]!);
}

// ---- TOTP (RFC 6238, SHA-1, 6 digits, 30 s) ------------------------------------

function base32Decode(input: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of input.replace(/=+$/, '').toUpperCase()) {
    const v = alphabet.indexOf(c);
    if (v < 0) throw new Error('bad base32');
    bits += v.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

export function totp(secretBase32: string, at = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const hmac = createHmac('sha1', base32Decode(secretBase32)).update(counter).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const code = (hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return code.toString().padStart(6, '0');
}

// ---- Flows -------------------------------------------------------------------------

/** Signs up, follows the verification link from Mailpit, and signs in. Returns the user id. */
export async function signUpVerifiedAndSignIn(
  browser: Browser,
  email: string,
  password = PASSWORD,
): Promise<string> {
  const signUp = await browser.json<{ user: { id: string } }>('/api/auth/sign-up/email', {
    body: { email, password, name: 'Synthetic User' },
  });
  if (signUp.status !== 200)
    throw new Error(`sign-up failed: ${signUp.status} ${JSON.stringify(signUp.body)}`);
  const link = extractUrl(await waitForEmail(email, 'Verify your email'));
  const verify = await browser.fetch(link.pathname + link.search);
  if (verify.status >= 400) throw new Error(`verify failed: ${verify.status}`);
  const signIn = await browser.json('/api/auth/sign-in/email', { body: { email, password } });
  if (signIn.status !== 200)
    throw new Error(`sign-in failed: ${signIn.status} ${JSON.stringify(signIn.body)}`);
  return signUp.body.user.id;
}

/** Enrols TOTP for the signed-in user and returns the base32 secret. */
export async function enrollMfa(browser: Browser, password = PASSWORD): Promise<string> {
  const enable = await browser.json<{ totpURI: string }>('/api/auth/two-factor/enable', {
    body: { password },
  });
  if (enable.status !== 200)
    throw new Error(`enable failed: ${enable.status} ${JSON.stringify(enable.body)}`);
  const secret = new URL(enable.body.totpURI).searchParams.get('secret')!;
  const verify = await browser.json('/api/auth/two-factor/verify-totp', {
    body: { code: totp(secret) },
  });
  if (verify.status !== 200)
    throw new Error(`verify-totp failed: ${verify.status} ${JSON.stringify(verify.body)}`);
  return secret;
}

export async function signInWithTotp(
  browser: Browser,
  email: string,
  secret: string,
  password = PASSWORD,
) {
  const first = await browser.json<{ twoFactorRedirect?: boolean }>('/api/auth/sign-in/email', {
    body: { email, password },
  });
  if (first.status !== 200 || !first.body.twoFactorRedirect)
    throw new Error(`expected 2FA challenge: ${first.status}`);
  const second = await browser.json('/api/auth/two-factor/verify-totp', {
    body: { code: totp(secret) },
  });
  if (second.status !== 200)
    throw new Error(`verify-totp failed: ${second.status} ${JSON.stringify(second.body)}`);
}

export async function selectTenant(browser: Browser, tenantId: string) {
  return browser.json('/api/v1/session/tenant', { method: 'PUT', body: { tenant_id: tenantId } });
}
