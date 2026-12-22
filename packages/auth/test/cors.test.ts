/**
 * CORS for the public SDK routes: only an Origin that is a VERIFIED domain of the application named
 * by the site key gets Access-Control-Allow-Origin; never a wildcard, never credentials; the
 * session/admin/auth routes get no CORS at all. The SDK routes themselves belong to D2 and are not
 * built yet, so this file registers stand-ins with the contract's paths and `auth: 'site_key'`.
 * Real Better Auth, Postgres, Redis. Synthetic @example.test identities and domains only.
 */
import { LookupHasher } from '@dpdp/crypto';
import {
  seedApplication,
  seedSubscription,
  seedTenant,
  seedUser,
  type OwnerClient,
} from '@dpdp/database/test-support';
import type { Schemas } from '@dpdp/shared-types';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { loadAuthEnv } from '../src/env.js';
import { createRouter, defineRoute, type RouteDefinition } from '../src/http.js';
import { createAuthServer, type AuthServer } from '../src/server.js';
import { ownerClient } from './support/helpers.js';

type ErrorBody = Schemas['ErrorEnvelope'];

let server: AuthServer;
let handle: (request: Request) => Promise<Response>;
let owner: OwnerClient;

const A = { host: 'www.a.example.test', origin: 'https://www.a.example.test' };
const B = { host: 'www.b.example.test', origin: 'https://www.b.example.test' };
const PENDING = { host: 'pending.a.example.test', origin: 'https://pending.a.example.test' };
const CLOSED = { host: 'www.closed.example.test', origin: 'https://www.closed.example.test' };
const INACTIVE = { host: 'www.off.example.test', origin: 'https://www.off.example.test' };
let siteKeyA: string;
let siteKeyB: string;
let siteKeyClosed: string;
let siteKeyInactive: string;

const base = 'http://localhost:3000';
const call = (
  path: string,
  init: {
    method?: string;
    origin?: string | null;
    siteKey?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {},
) => {
  const headers = new Headers(init.headers);
  if (init.origin) headers.set('origin', init.origin);
  if (init.siteKey) headers.set('x-site-key', init.siteKey);
  if (init.body !== undefined) headers.set('content-type', 'application/json');
  return handle(
    new Request(`${base}${path}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }),
  );
};
const preflight = (
  path: string,
  origin: string | null,
  opts: { method?: string; headers?: string } = {},
) => {
  const headers: Record<string, string> = {};
  if (opts.method !== null) headers['access-control-request-method'] = opts.method ?? 'POST';
  if (opts.headers) headers['access-control-request-headers'] = opts.headers;
  return call(path, { method: 'OPTIONS', origin, headers });
};
const cors = (res: Response) =>
  Object.fromEntries([...res.headers].filter(([k]) => k.startsWith('access-control-')));
const code = async (res: Response) => ((await res.json()) as ErrorBody).error.code;

/** No answer may ever carry a wildcard or allow credentials. */
function expectNeverWildcard(res: Response) {
  expect(res.headers.get('access-control-allow-origin')).not.toBe('*');
  expect(res.headers.get('access-control-allow-credentials')).toBeNull();
}

beforeAll(async () => {
  owner = ownerClient();
  const env = loadAuthEnv({ ...process.env, NODE_ENV: 'test', REDIS_URL: inject('redisUrl') });
  server = createAuthServer({ env });

  const ok = async () => ({ body: { ok: true } });
  const routes: RouteDefinition[] = [
    defineRoute({
      method: 'GET',
      path: '/api/v1/sdk/config',
      auth: 'site_key',
      permission: { action: 'read', module: 'notices' },
      handler: ok,
    }),
    defineRoute({
      method: 'POST',
      path: '/api/v1/consent/events',
      body: z.object({}).passthrough(),
      auth: 'site_key',
      permission: { action: 'create', module: 'consent' },
      handler: ok,
    }),
    defineRoute({
      method: 'POST',
      path: '/api/v1/consent/withdraw',
      body: z.object({}).passthrough(),
      auth: 'site_key',
      permission: { action: 'create', module: 'consent' },
      handler: ok,
    }),
    // Verified origin, but the SDK is not allowed to do this: a readable 403, still with CORS.
    defineRoute({
      method: 'GET',
      path: '/api/v1/test/sdk-forbidden',
      auth: 'site_key',
      permission: { action: 'read', module: 'ropa' },
      handler: ok,
    }),
  ];
  const hasher = LookupHasher.fromEnv({ LOOKUP_HMAC_KEY: env.LOOKUP_HMAC_KEY });
  const router = createRouter({ auth: server.auth, env, hasher }, [...server.routes, ...routes]);
  handle = (request) => router.handle(request);

  const user = await seedUser(owner);
  const features = ['module.consent', 'module.notices', 'module.ropa'];
  const a = await seedTenant(owner, user.id);
  const b = await seedTenant(owner, user.id);
  const closed = await seedTenant(owner, user.id, 'CLOSED');
  const appA = await seedApplication(owner, a.id, user.id, A.host);
  const appB = await seedApplication(owner, b.id, user.id, B.host);
  const appClosed = await seedApplication(owner, closed.id, user.id, CLOSED.host);
  const appInactive = await seedApplication(owner, b.id, user.id, INACTIVE.host);
  await owner.application.update({ where: { id: appInactive.id }, data: { status: 'DISABLED' } });
  for (const t of [a, b, closed]) await seedSubscription(owner, t.id, features);
  await owner.applicationDomain.create({
    data: {
      tenantId: a.id,
      applicationId: appA.id,
      hostname: PENDING.host,
      method: 'DNS_TXT',
      verificationTokenHash: 'a'.repeat(64),
      status: 'PENDING',
    },
  });
  siteKeyA = appA.siteKey;
  siteKeyB = appB.siteKey;
  siteKeyClosed = appClosed.siteKey;
  siteKeyInactive = appInactive.siteKey;
});

afterAll(async () => {
  await server.close();
  await owner.$disconnect();
});

describe('actual SDK requests', () => {
  it("echo the Origin only when it is a verified domain of the site key's application", async () => {
    for (const [path, method] of [
      ['/api/v1/sdk/config', 'GET'],
      ['/api/v1/consent/events', 'POST'],
      ['/api/v1/consent/withdraw', 'POST'],
    ] as const) {
      const res = await call(path, {
        method,
        origin: A.origin,
        siteKey: siteKeyA,
        body: method === 'POST' ? {} : undefined,
      });
      expect([path, res.status]).toEqual([path, 200]);
      expect(res.headers.get('access-control-allow-origin')).toBe(A.origin);
      expect(res.headers.get('vary')).toBe('Origin');
      expect(res.headers.get('access-control-expose-headers')).toContain('x-request-id');
      expectNeverWildcard(res);
    }
  });

  it("each application gets its own domain's origin, and only that one", async () => {
    const own = await call('/api/v1/sdk/config', { origin: B.origin, siteKey: siteKeyB });
    expect([own.status, own.headers.get('access-control-allow-origin')]).toEqual([200, B.origin]);
    const swapped = await call('/api/v1/sdk/config', { origin: A.origin, siteKey: siteKeyB });
    expect(swapped.status).toBe(403);
  });

  it('refuse an unverified (PENDING) domain: 403 and no Access-Control-Allow-Origin', async () => {
    const res = await call('/api/v1/sdk/config', { origin: PENDING.origin, siteKey: siteKeyA });
    expect(res.status).toBe(403);
    expect(await code(res)).toBe('origin_not_verified');
    expect(cors(res)).toEqual({});
    expect(res.headers.get('vary')).toBe('Origin');
  });

  it("refuse another tenant's verified domain with this site key", async () => {
    const res = await call('/api/v1/consent/events', {
      method: 'POST',
      origin: B.origin,
      siteKey: siteKeyA,
      body: {},
    });
    expect([res.status, await code(res)]).toEqual([403, 'origin_not_verified']);
    expect(cors(res)).toEqual({});
    expect(res.headers.get('vary')).toBe('Origin');
  });

  it('refuse a request without Origin, with an unknown origin, and with the literal "null"', async () => {
    for (const origin of [null, 'https://evil.example.test', 'null', `${A.origin}/path`]) {
      const res = await call('/api/v1/sdk/config', { origin, siteKey: siteKeyA });
      expect([String(origin), res.status]).toEqual([String(origin), 403]);
      expect(cors(res)).toEqual({});
      expect(res.headers.get('vary')).toBe('Origin');
    }
  });

  it('refuse an unknown, closed-tenant or disabled-application site key without CORS headers', async () => {
    const unknown = await call('/api/v1/sdk/config', {
      origin: A.origin,
      siteKey: 'sk_0000000000000000000000',
    });
    expect([unknown.status, cors(unknown)]).toEqual([401, {}]);
    const noKey = await call('/api/v1/sdk/config', { origin: A.origin });
    expect([noKey.status, cors(noKey)]).toEqual([401, {}]);
    for (const [key, o] of [
      [siteKeyClosed, CLOSED.origin],
      [siteKeyInactive, INACTIVE.origin],
    ] as const) {
      const res = await call('/api/v1/sdk/config', { origin: o, siteKey: key });
      expect([res.status, cors(res)]).toEqual([401, {}]);
    }
  });

  it('a readable error after verification still carries the headers (the SDK can show it)', async () => {
    const res = await call('/api/v1/test/sdk-forbidden', { origin: A.origin, siteKey: siteKeyA });
    expect([res.status, await code(res)]).toEqual([403, 'role_not_permitted']);
    expect(res.headers.get('access-control-allow-origin')).toBe(A.origin);
    expect(res.headers.get('vary')).toBe('Origin');
  });

  it('a malformed body is refused before authentication, so it reveals nothing and has no CORS', async () => {
    const res = await handle(
      new Request(`${base}/api/v1/consent/events`, {
        method: 'POST',
        headers: { origin: B.origin, 'x-site-key': siteKeyA, 'content-type': 'application/json' },
        body: '{not json',
      }),
    );
    expect(res.status).toBe(400);
    expect(cors(res)).toEqual({});
  });
});

describe('preflight', () => {
  it('answers a verified domain with exactly its origin, the asked method and headers, no credentials', async () => {
    const res = await preflight('/api/v1/consent/events', A.origin, {
      method: 'POST',
      headers: 'Content-Type, X-Site-Key',
    });
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect(cors(res)).toEqual({
      'access-control-allow-origin': A.origin,
      'access-control-allow-methods': 'POST',
      'access-control-allow-headers': 'content-type, x-site-key',
      'access-control-max-age': '600',
    });
    expect(res.headers.get('vary')).toBe('Origin');
    expectNeverWildcard(res);
    const withdraw = await preflight('/api/v1/consent/withdraw', A.origin, {
      method: 'POST',
      headers: 'Content-Type, X-Site-Key, X-Subject-Token, Idempotency-Key',
    });
    expect(withdraw.status).toBe(204);
    expect(withdraw.headers.get('access-control-allow-headers')).toContain('x-subject-token');
    const get = await preflight('/api/v1/sdk/config', A.origin, {
      method: 'GET',
      headers: 'x-site-key',
    });
    expect(get.headers.get('access-control-allow-origin')).toBe(A.origin);
  });

  it('gives nothing to unknown, pending, closed-tenant, disabled-application and malformed origins', async () => {
    for (const origin of [
      'https://evil.example.test',
      PENDING.origin,
      CLOSED.origin,
      INACTIVE.origin,
      'null',
      'ftp://www.a.example.test',
      `${A.origin}/path`,
      `https://user@${A.host}`,
      null,
    ]) {
      const res = await preflight('/api/v1/consent/events', origin, { headers: 'content-type' });
      expect([String(origin), res.status, cors(res)]).toEqual([String(origin), 204, {}]);
      expect(res.headers.get('vary')).toBe('Origin');
    }
  });

  it('gives nothing for a method the route does not have or a header outside the SDK list', async () => {
    for (const opts of [
      { method: 'DELETE' },
      { method: 'PUT' },
      { method: 'GET' }, // /consent/events has only POST
      { method: 'POST', headers: 'authorization' },
      { method: 'POST', headers: 'content-type, cookie' },
      { method: 'POST', headers: 'x-forwarded-for' },
      { method: null as unknown as string },
    ]) {
      const res = await preflight('/api/v1/consent/events', A.origin, opts);
      expect([JSON.stringify(opts), cors(res)]).toEqual([JSON.stringify(opts), {}]);
    }
  });

  it("is a boolean check: another tenant's domain passes the preflight, the real request does not", async () => {
    // A preflight has no site key, so it can only ask "is this a customer domain at all". The
    // answer that matters is the real request (above): site key A with B's origin is refused.
    const pre = await preflight('/api/v1/consent/events', B.origin, { headers: 'x-site-key' });
    expect(pre.headers.get('access-control-allow-origin')).toBe(B.origin);
    const real = await call('/api/v1/consent/events', {
      method: 'POST',
      origin: B.origin,
      siteKey: siteKeyA,
      body: {},
    });
    expect([real.status, cors(real)]).toEqual([403, {}]);
  });
});

describe('everything else gets no CORS', () => {
  it('session, tenant, platform and public routes answer neither preflight nor requests with CORS headers', async () => {
    for (const path of [
      '/api/v1/me',
      '/api/v1/tenant/members',
      '/api/v1/admin/tenants',
      '/api/v1/terms/current',
      '/api/v1/nope',
    ]) {
      const pre = await preflight(path, A.origin, { headers: 'content-type' });
      expect([path, cors(pre)]).toEqual([path, {}]);
      expect(pre.headers.get('vary')).toBeNull();
      const get = await call(path, { origin: A.origin });
      expect([path, cors(get)]).toEqual([path, {}]);
      expect(get.headers.get('vary')).toBeNull();
    }
  });

  it('a cross-origin write to a cookie route is still refused as a CSRF attempt', async () => {
    const res = await call('/api/v1/session/tenant', {
      method: 'PUT',
      origin: A.origin,
      body: { tenant_id: '018f0000-0000-7000-8000-000000000000' },
      headers: { cookie: 'dpdp.session_token=forged' },
    });
    expect(res.status).toBe(403);
    expect(cors(res)).toEqual({});
  });

  it('Better Auth endpoints get no CORS headers', async () => {
    const pre = await preflight('/api/auth/sign-in/email', A.origin, { headers: 'content-type' });
    expect(pre.headers.get('access-control-allow-origin')).toBeNull();
    const post = await call('/api/auth/sign-in/email', {
      method: 'POST',
      origin: A.origin,
      body: { email: 'nobody@example.test', password: 'not-a-real-password' },
    });
    expect(post.headers.get('access-control-allow-origin')).toBeNull();
    expectNeverWildcard(post);
  });
});
