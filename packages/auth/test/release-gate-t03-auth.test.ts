/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are dynamic JSON checked field by field */
/**
 * T03 release gate, the parts the existing suites did not already prove (see docs/RELEASE_GATES.md):
 *
 * - public credentials are no key to the workspace or the console: a valid server API key or a valid
 *   public site key (from its own verified origin), with no session, is refused on EVERY implemented
 *   operation of docs/openapi.yaml, none of which is an API-key or site-key route today;
 * - the session limits are exactly 8 h absolute and 30 min idle: the defaults, every shipped env file,
 *   and the boundaries over HTTP (29 min idle still works, 31 min does not; 7 h 59 min still works).
 *
 * MFA, password reset, sign-out and revocation are proven in mfa.test.ts and auth-flows.test.ts.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LookupHasher, generateApiKey } from '@dpdp/crypto';
import {
  seedApplication,
  seedMembership,
  seedSubscription,
  seedTenant,
  type OwnerClient,
} from '@dpdp/database/test-support';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadAuthEnv } from '../src/env.js';
import type { AuthServer } from '../src/server.js';
import {
  Browser,
  createTestServer,
  ownerClient,
  signUpVerifiedAndSignIn,
  uniqueEmail,
} from './support/helpers.js';
import { REQUESTS, implementedOperations, randomIds, urlFor } from './support/route-cases.js';

let server: AuthServer;
let owner: OwnerClient;
let tenantId: string;
let apiKey: string;
let siteKey: string;
const SITE_ORIGIN = 'https://shop.gate-t03.example.test';

beforeAll(async () => {
  server = createTestServer();
  owner = ownerClient();
  const browser = new Browser(server);
  const userId = await signUpVerifiedAndSignIn(browser, uniqueEmail('t03-owner'));
  tenantId = (await seedTenant(owner, userId)).id;
  await seedMembership(owner, tenantId, userId, 'CLIENT_ADMIN');
  await seedSubscription(owner, tenantId, ['module.consent', 'module.compliance']);
  siteKey = (await seedApplication(owner, tenantId, userId, new URL(SITE_ORIGIN).host)).siteKey;
  const hasher = LookupHasher.fromEnv({ LOOKUP_HMAC_KEY: server.env.LOOKUP_HMAC_KEY });
  const key = generateApiKey('test', hasher);
  await owner.apiKey.create({
    data: {
      tenantId,
      name: 'T03 gate key',
      prefix: key.prefix,
      secretHash: key.secretHash,
      scopes: ['consent:write', 'consent:read', 'compliance:read'],
      createdById: userId,
    },
  });
  apiKey = key.plaintext;
});

afterAll(async () => {
  await server.close();
  await owner.$disconnect();
});

/** One request with no cookie: only the credential headers given, from the given origin. */
async function send(
  method: string,
  url: string,
  body: unknown,
  headers: Record<string, string>,
): Promise<{ status: number; code: string | undefined; cors: string | null }> {
  const h = new Headers({ ...headers, 'x-forwarded-for': '10.200.0.3' });
  if (body !== undefined) h.set('content-type', 'application/json');
  const res = await server.handle(
    new Request(new URL(url, server.env.BETTER_AUTH_URL), {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  const text = await res.text();
  const parsed = text ? (JSON.parse(text) as any) : null;
  return {
    status: res.status,
    code: parsed?.error?.code,
    cors: res.headers.get('access-control-allow-origin'),
  };
}

describe('T03: public credentials cannot call workspace or admin routes', () => {
  const operations = implementedOperations();

  it('no implemented operation is an API-key or site-key route yet (so every one must refuse them)', () => {
    const modes = new Set(server.routes.map((r) => r.auth));
    expect(modes.has('api_key')).toBe(false);
    expect(modes.has('site_key')).toBe(false);
  });

  it('a valid server API key, without a session, is 401 on every operation', async () => {
    const appOrigin = new URL(server.env.APP_BASE_URL).origin;
    for (const op of operations) {
      const req = REQUESTS[op.key]!(randomIds());
      // Our own Origin, so the request gets past the CSRF check and reaches authentication.
      const res = await send(op.method, urlFor(op, req), req.body, {
        authorization: `Bearer ${apiKey}`,
        'x-api-key': apiKey,
        origin: appOrigin,
      });
      expect([res.status, res.code], op.key).toEqual([401, 'unauthenticated']);
      expect(res.cors, op.key).toBeNull();
    }
  });

  it('a valid site key from its own verified origin, without a session, is refused on every operation and gets no CORS', async () => {
    for (const op of operations) {
      const req = REQUESTS[op.key]!(randomIds());
      const res = await send(op.method, urlFor(op, req), req.body, {
        'x-site-key': siteKey,
        origin: SITE_ORIGIN,
      });
      // Reads: not authenticated. Writes: refused earlier, as a cross-site request.
      const expected = op.method === 'GET' ? [401, 'unauthenticated'] : [403, 'invalid_origin'];
      expect([res.status, res.code], op.key).toEqual(expected);
      expect(res.cors, op.key).toBeNull();
    }
  });

  it('neither credential opens a Better Auth session', async () => {
    for (const headers of [
      { authorization: `Bearer ${apiKey}` },
      { 'x-site-key': siteKey, origin: SITE_ORIGIN },
    ]) {
      const session = await server.handle(
        new Request(new URL('/api/auth/get-session', server.env.BETTER_AUTH_URL), { headers }),
      );
      expect(session.status).toBe(200);
      expect(await session.json()).toBeNull();
      const list = await server.handle(
        new Request(new URL('/api/auth/list-sessions', server.env.BETTER_AUTH_URL), { headers }),
      );
      expect(list.status).toBe(401);
    }
  });
});

describe('T03: session limits are 8 h absolute and 30 min idle', () => {
  it('are the defaults, and every shipped environment file sets the same values', () => {
    const base = {
      APP_BASE_URL: 'http://localhost:3000',
      BETTER_AUTH_URL: 'http://localhost:3000',
      BETTER_AUTH_SECRET: 'x'.repeat(32),
      REDIS_URL: 'redis://localhost:6379',
      SMTP_HOST: 'localhost',
      SMTP_PORT: '1025',
      SMTP_FROM: 'no-reply@example.test',
      LOOKUP_HMAC_KEY: 'k',
    };
    const env = loadAuthEnv(base);
    expect(env.SESSION_MAX_AGE_SECONDS).toBe(8 * 60 * 60);
    expect(env.SESSION_IDLE_TIMEOUT_SECONDS).toBe(30 * 60);
    expect(server.env.SESSION_MAX_AGE_SECONDS).toBe(8 * 60 * 60);
    expect(server.env.SESSION_IDLE_TIMEOUT_SECONDS).toBe(30 * 60);

    const files = [
      '../../../.env.example',
      '../../../infrastructure/staging/.env.staging.example',
      '../../../infrastructure/staging/docker-compose.staging.yml',
      '../../../.github/workflows/ci.yml',
    ];
    for (const f of files) {
      const text = readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8');
      const max = /SESSION_MAX_AGE_SECONDS\W+(?:\$\{SESSION_MAX_AGE_SECONDS:-)?(\d+)/.exec(text);
      const idle =
        /SESSION_IDLE_TIMEOUT_SECONDS\W+(?:\$\{SESSION_IDLE_TIMEOUT_SECONDS:-)?(\d+)/.exec(text);
      expect(max?.[1], f).toBe('28800');
      expect(idle?.[1], f).toBe('1800');
    }
  });

  const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

  it('a session idle for 29 minutes still works; one idle for 31 minutes is ended', async () => {
    const browser = new Browser(server);
    await signUpVerifiedAndSignIn(browser, uniqueEmail('t03-idle'));
    const token = browser.sessionToken()!;
    await owner.session.update({ where: { token }, data: { updatedAt: minutesAgo(29) } });
    expect((await browser.json('/api/v1/me')).status).toBe(200);
    await owner.session.update({ where: { token }, data: { updatedAt: minutesAgo(31) } });
    expect((await browser.json('/api/v1/me')).status).toBe(401);
    expect(await owner.session.findUnique({ where: { token } })).toBeNull();
  });

  it('a session opened 7 h 59 min ago and in use still works; at 8 h 1 min it is ended though active', async () => {
    const browser = new Browser(server);
    await signUpVerifiedAndSignIn(browser, uniqueEmail('t03-absolute'));
    const token = browser.sessionToken()!;
    await owner.session.update({
      where: { token },
      data: { createdAt: minutesAgo(8 * 60 - 1), updatedAt: new Date() },
    });
    expect((await browser.json('/api/v1/me')).status).toBe(200);
    await owner.session.update({
      where: { token },
      data: { createdAt: minutesAgo(8 * 60 + 1), updatedAt: new Date() },
    });
    expect((await browser.json('/api/v1/me')).status).toBe(401);
  });
});
