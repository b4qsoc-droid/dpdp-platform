/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are dynamic JSON checked field by field */
/**
 * T03 release gate, the parts the existing suites did not already prove (see docs/RELEASE_GATES.md).
 * The server is the production composition (composeRoutes), so the sweep covers every package's routes.
 *
 * - public credentials are no key to the workspace or the console: a valid server API key or a valid
 *   public site key (from its own verified origin), with no session, is refused on every implemented
 *   operation of docs/openapi.yaml that is not itself an API-key or site-key route (those four SDK and
 *   server routes accept their own credential and nothing else);
 * - the public privacy centre's portal session is no key either: a verified data principal's session
 *   is refused on every workspace, console, API-key and site-key route, and credentials without a
 *   portal session are refused on every /me route of the centre;
 * - the session limits are exactly 8 h absolute and 30 min idle: the defaults, every shipped env file,
 *   and the boundaries over HTTP (29 min idle still works, 31 min does not; 7 h 59 min still works).
 *
 * MFA, password reset, sign-out and revocation are proven in mfa.test.ts and auth-flows.test.ts.
 */
import { randomUUID } from 'node:crypto';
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
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createAuthServer, loadAuthEnv, type AuthServer } from '@dpdp/auth';
import { composeRoutes } from '@/lib/compose-routes';
import {
  Browser,
  ownerClient,
  signUpVerifiedAndSignIn,
  uniqueEmail,
} from '../../../../packages/auth/test/support/helpers.js';
import {
  REQUESTS,
  implementedOperations,
  randomIds,
  urlFor,
  type ContractOperation,
} from './route-cases.js';
import { portalSession, type PortalSession } from './seed-d2.js';

let server: AuthServer;
let owner: OwnerClient;
let tenantId: string;
let apiKey: string;
let siteKey: string;
let centreSlug: string;
let portal: PortalSession;
const SITE_ORIGIN = 'https://shop.gate-t03.example.test';

beforeAll(async () => {
  server = createAuthServer({
    env: loadAuthEnv({ ...process.env, NODE_ENV: 'test', REDIS_URL: inject('redisUrl') }),
    extraRoutes: composeRoutes,
  });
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
  // A published privacy centre, and a verified data principal's portal session on it.
  centreSlug = `gate-t03-${randomUUID().slice(0, 8)}`;
  await owner.privacyCentre.create({
    data: {
      tenantId,
      slug: centreSlug,
      displayName: 'T03 gate centre',
      isPublished: true,
      publishedAt: new Date(),
    },
  });
  portal = await portalSession(
    server,
    centreSlug,
    `portal-${randomUUID().slice(0, 8)}@example.test`,
    'privacy_request',
  );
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

/** The auth modes of the routes that serve an operation, as a set ("tenant", "public", "api_key", "site_key"...). */
const modesOf = (op: ContractOperation): Set<string> =>
  new Set(
    server.routes
      .filter(
        (r) =>
          r.method === op.method &&
          r.path.replace(/^\/api\/v1/, '').replace(/:([A-Za-z_]+)/g, '{$1}') === op.path,
      )
      .map((r) => r.auth),
  );
/** The data principal's own routes of the public privacy centre (they need the portal session). */
const isPortalMe = (op: ContractOperation) => op.path.includes('/me/');
/** A request for the operation, with the real centre slug where the path has one. */
const requestFor = (op: ContractOperation) => REQUESTS[op.key]!({ ...randomIds(), centreSlug });

describe('T03: public credentials cannot call workspace or admin routes', () => {
  const operations = implementedOperations();
  const KEYED = [
    'GET /sdk/config',
    'POST /consent/events',
    'POST /consent/withdraw',
    'POST /processing/validate',
  ];

  it('the only API-key and site-key routes are the four SDK and server routes; every other operation must refuse both', () => {
    const keyed = operations
      .filter((o) => modesOf(o).has('api_key') || modesOf(o).has('site_key'))
      .map((o) => o.key);
    expect(keyed.sort()).toEqual([...KEYED].sort());
    // The public privacy centre is public or portal-session; it never takes a key.
    for (const op of operations.filter((o) => modesOf(o).has('public'))) {
      expect([...modesOf(op)], op.key).toEqual(['public']);
    }
  });

  it("no API-key or site-key route declares 'manage' (can() reads a key's manage as <module>:write, and consent:write is a scope keys hold)", () => {
    const keyed = server.routes.filter((r) => r.auth === 'api_key' || r.auth === 'site_key');
    expect(keyed.length).toBeGreaterThan(0);
    for (const r of keyed) {
      const p = (r as { permission?: { action: string } }).permission;
      expect(p?.action, `${r.method} ${r.path}`).not.toBe('manage');
    }
  });

  it('a valid server API key, without a session, is 401 on every operation that is not an API-key route', async () => {
    const appOrigin = new URL(server.env.APP_BASE_URL).origin;
    let accepted = 0;
    for (const op of operations) {
      const modes = modesOf(op);
      if (modes.has('public') && !isPortalMe(op)) continue; // anonymous by design
      const req = requestFor(op);
      // Our own Origin, so the request gets past the CSRF check and reaches authentication.
      const res = await send(op.method, urlFor(op, req), req.body, {
        authorization: `Bearer ${apiKey}`,
        'x-api-key': apiKey,
        origin: appOrigin,
        'idempotency-key': `idem_${randomUUID().replaceAll('-', '')}`,
      });
      if (modes.has('api_key')) {
        // Its own credential: past authentication (the request itself may still be refused by the handler).
        expect(res.status, op.key).not.toBe(401);
        expect(res.status, op.key).toBeLessThan(500);
        accepted++;
      } else {
        expect([res.status, res.code], op.key).toEqual([401, 'unauthenticated']);
      }
      expect(res.cors, op.key).toBeNull();
    }
    expect(accepted).toBeGreaterThan(0);
  });

  it('a valid site key from its own verified origin, without a session, is refused on every operation that is not a site-key route, and gets no CORS there', async () => {
    let accepted = 0;
    for (const op of operations) {
      const modes = modesOf(op);
      if (modes.has('public') && !isPortalMe(op)) continue; // anonymous by design
      const req = requestFor(op);
      const res = await send(op.method, urlFor(op, req), req.body, {
        'x-site-key': siteKey,
        origin: SITE_ORIGIN,
        'idempotency-key': `idem_${randomUUID().replaceAll('-', '')}`,
      });
      if (modes.has('site_key')) {
        // Its own credential from its own origin: the router echoes the origin only after it verified the
        // key and the origin, so the CORS header proves the credential was accepted (a decision without an
        // sdk_token is still a 401 from the handler).
        expect(res.status, op.key).toBeLessThan(500);
        expect(res.cors, op.key).toBe(SITE_ORIGIN);
        accepted++;
        continue;
      }
      expect(res.cors, op.key).toBeNull();
      if (modes.has('public')) {
        expect([res.status, res.code], op.key).toEqual([401, 'unauthenticated']);
      } else if (modes.has('api_key') && modes.size === 1) {
        expect([res.status, res.code], op.key).toEqual([401, 'unauthenticated']);
      } else {
        // Reads: not authenticated. Writes: refused earlier, as a cross-site request.
        const expected = op.method === 'GET' ? [401, 'unauthenticated'] : [403, 'invalid_origin'];
        expect([res.status, res.code], op.key).toEqual(expected);
      }
    }
    expect(accepted).toBe(3);
  });

  it('a withdrawal proves who the subject is: signed token for identified refs, bound sdk_token for anonymous ones, anon_ reserved', async () => {
    const withdraw = (headers: Record<string, string>, body: Record<string, unknown>) =>
      send(
        'POST',
        '/api/v1/consent/withdraw',
        { purpose_id: randomUUID(), ...body },
        {
          'idempotency-key': `idem_${randomUUID().replaceAll('-', '')}`,
          ...headers,
        },
      );
    const site = { 'x-site-key': siteKey, origin: SITE_ORIGIN };
    const anon = `anon_${randomUUID().replaceAll('-', '')}`;
    // Site key, identified or unnamed subject, no signed token: 401, before anything is read.
    for (const body of [{}, { subject_ref: 'user-42' }]) {
      const r = await withdraw(site, body);
      expect([r.status, r.code], JSON.stringify(body)).toEqual([401, 'subject_token_required']);
    }
    // Site key, anonymous ref: no sdk_token bound to it, no withdrawal.
    const noSdk = await withdraw(site, { subject_ref: anon });
    expect([noSdk.status, noSdk.code]).toEqual([401, 'unauthenticated']);
    // The anon_ prefix is reserved: any other anon_ ref from a site key is refused. (API keys: consent.test.ts.)
    const reserved = await withdraw(site, { subject_ref: 'anon_not-the-sdk-form' });
    expect([reserved.status, reserved.code]).toEqual([422, 'reserved_subject_ref']);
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

describe('T03: the privacy-centre portal session is no key to anything else (T03.7)', () => {
  const operations = implementedOperations();

  it('a verified data principal is refused on every workspace, console, API-key and site-key operation', async () => {
    const appOrigin = new URL(server.env.APP_BASE_URL).origin;
    let swept = 0;
    for (const op of operations) {
      if (modesOf(op).has('public')) continue;
      const req = requestFor(op);
      const res = await send(op.method, urlFor(op, req), req.body, {
        cookie: [...portal.browser.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
        'x-csrf-token': portal.csrf,
        origin: appOrigin,
        'idempotency-key': `idem_${randomUUID().replaceAll('-', '')}`,
      });
      expect([res.status, res.code], op.key).toEqual([401, 'unauthenticated']);
      expect(res.cors, op.key).toBeNull();
      swept++;
    }
    expect(swept).toBe(operations.filter((o) => !modesOf(o).has('public')).length);
    expect(swept).toBeGreaterThan(140);
  });

  it('the portal session is bound to its own purpose: a request-purpose session cannot read grievances or consents', async () => {
    for (const path of ['/me/grievances', '/me/consents']) {
      const res = await portal.browser.json<any>(
        `/api/v1/public/privacy-centres/${centreSlug}${path}`,
      );
      expect([res.status, res.body?.error?.code], path).toEqual([403, 'wrong_purpose']);
    }
  });

  it('without a portal session, every /me route of the centre is 401, even with the API key, the site key or a workspace-style header', async () => {
    const routes = operations.filter((o) => isPortalMe(o));
    expect(routes.length).toBe(10);
    for (const op of routes) {
      const req = requestFor(op);
      for (const headers of [
        {},
        { authorization: `Bearer ${apiKey}` },
        { 'x-site-key': siteKey, origin: SITE_ORIGIN },
      ]) {
        const res = await send(op.method, urlFor(op, req), req.body, headers);
        expect([res.status, res.code], op.key).toEqual([401, 'unauthenticated']);
      }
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
      '../../../../.env.example',
      '../../../../infrastructure/staging/.env.staging.example',
      '../../../../infrastructure/staging/docker-compose.staging.yml',
      '../../../../.github/workflows/ci.yml',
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
