/**
 * M07 / M08 / M09 routes against real Better Auth, Postgres (RLS, triggers) and Redis.
 * Every route gets a happy path and a denied path; cross-tenant objects are 404.
 * All identities and hostnames are synthetic (@example.test).
 */
import { randomUUID } from 'node:crypto';
import type { AuthServer } from '@dpdp/auth';
import { LookupHasher, parseApiKey, sha256Hex, verifyApiKeySecret } from '@dpdp/crypto';
import {
  seedApplication,
  seedMembership,
  seedSubscription,
  seedTenant,
  type OwnerClient,
} from '@dpdp/database/test-support';
import type { Schemas } from '@dpdp/shared-types';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  Browser,
  enrollMfa,
  ownerClient,
  selectTenant,
  signUpVerifiedAndSignIn,
  uniqueEmail,
} from '../../auth/test/support/helpers.js';
import { noticeContentHash } from '../src/notice-content.js';
import { approveLanguagesForTest, enableLanguagesForTest } from './support/locales.js';
import { FakeVerifier, createConsentTestServer } from './support/server.js';

type Err = Schemas['ErrorEnvelope'];
interface Actor {
  browser: Browser;
  userId: string;
}

let server: AuthServer;
let owner: OwnerClient;
const verifier = new FakeVerifier();
let hasher: LookupHasher;

let tenantA: string;
let tenantB: string;
let adminA: Actor;
let officerA: Actor;
let officer2A: Actor;
let consultantA: Actor;
let adminB: Actor;

async function newUser(label: string): Promise<Actor> {
  const browser = new Browser(server);
  const userId = await signUpVerifiedAndSignIn(browser, uniqueEmail(label));
  await enrollMfa(browser);
  return { browser, userId };
}

function call<T = unknown>(actor: Actor, method: string, path: string, body?: unknown) {
  return actor.browser.json<T>(`/api/v1${path}`, {
    method,
    ...(body === undefined ? {} : { body }),
  });
}
const code = (res: { body: unknown }) => (res.body as Err).error.code;

beforeAll(async () => {
  server = createConsentTestServer(verifier);
  owner = ownerClient();
  hasher = LookupHasher.fromEnv({ LOOKUP_HMAC_KEY: server.env.LOOKUP_HMAC_KEY });

  adminA = await newUser('admin-a');
  officerA = await newUser('officer-a');
  officer2A = await newUser('officer2-a');
  consultantA = await newUser('consultant-a');
  adminB = await newUser('admin-b');

  tenantA = (await seedTenant(owner, adminA.userId)).id;
  tenantB = (await seedTenant(owner, adminB.userId)).id;
  approveLanguagesForTest('te-IN', 'hi-IN', 'ta-IN', 'mr-IN', 'bn-IN', 'gu-IN');
  await enableLanguagesForTest(owner, tenantA, adminA.userId, [
    'hi-IN',
    'ta-IN',
    'mr-IN',
    'bn-IN',
    'gu-IN',
  ]);
  for (const t of [tenantA, tenantB]) {
    await seedSubscription(owner, t, ['module.consent', 'module.notices']);
  }
  await seedMembership(owner, tenantA, adminA.userId, 'CLIENT_ADMIN');
  await seedMembership(owner, tenantA, officerA.userId, 'PRIVACY_OFFICER');
  await seedMembership(owner, tenantA, officer2A.userId, 'PRIVACY_OFFICER');
  await seedMembership(owner, tenantA, consultantA.userId, 'CONSULTANT');
  await seedMembership(owner, tenantB, adminB.userId, 'CLIENT_ADMIN');
  for (const [a, t] of [
    [adminA, tenantA],
    [officerA, tenantA],
    [officer2A, tenantA],
    [consultantA, tenantA],
    [adminB, tenantB],
  ] as const) {
    expect((await selectTenant(a.browser, t)).status).toBe(200);
  }
});

afterAll(async () => {
  await server.close();
  await owner.$disconnect();
});

const auditActions = async (tenantId: string) =>
  (await owner.auditEvent.findMany({ where: { tenantId }, select: { action: true } })).map(
    (e) => e.action,
  );

// =================================================================================================
// M07
// =================================================================================================
describe('M07 applications, domains and keys', () => {
  let appId: string;
  let siteKey: string;
  let prodAppId: string;
  let domainId: string;
  let httpDomainId: string;
  let tokenSeen: string;
  const secrets: string[] = [];

  it('creates an application with a server-generated site key and audits it', async () => {
    const res = await call<Schemas['Application']>(adminA, 'POST', '/applications', {
      name: 'Marketing site',
      environment: 'DEVELOPMENT',
    });
    expect(res.status).toBe(201);
    expect(res.body.site_key).toMatch(/^sk_[0-9a-f]{32}$/);
    expect(res.body.domains).toEqual([]);
    appId = res.body.id;
    siteKey = res.body.site_key;
    const row = await owner.application.findUniqueOrThrow({ where: { id: appId } });
    expect(row.tenantId).toBe(tenantA);
    expect(await auditActions(tenantA)).toContain('application.created');

    const prod = await call<Schemas['Application']>(adminA, 'POST', '/applications', {
      name: 'Production site',
      environment: 'PRODUCTION',
    });
    prodAppId = prod.body.id;
  });

  it('rejects a tenant id or site key supplied by the client', async () => {
    for (const extra of [{ tenant_id: tenantB }, { site_key: 'sk_chosen' }]) {
      const res = await call(adminA, 'POST', '/applications', {
        name: 'Sneaky',
        environment: 'DEVELOPMENT',
        ...extra,
      });
      expect(res.status).toBe(400);
    }
  });

  it('denies creation to roles without manage on consent and to unauthenticated callers', async () => {
    const body = { name: 'Nope nope', environment: 'DEVELOPMENT' };
    // A PRIVACY_OFFICER may create (consent:manage): see "a PRIVACY_OFFICER manages applications ..." below.
    expect((await call(consultantA, 'POST', '/applications', body)).status).toBe(403);
    expect((await new Browser(server).json('/api/v1/applications', { body })).status).toBe(401);
  });

  it('lists applications with domains and key metadata, per tenant', async () => {
    const asAdmin = await call<Schemas['ApplicationPage']>(adminA, 'GET', '/applications');
    expect(asAdmin.status).toBe(200);
    expect(asAdmin.body.data.map((a) => a.id)).toEqual([appId, prodAppId]);
    // Officers read the list (tenant_admin:read); consultants have no access.
    expect((await call(officerA, 'GET', '/applications')).status).toBe(200);
    expect((await call(consultantA, 'GET', '/applications')).status).toBe(403);
    const asB = await call<Schemas['ApplicationPage']>(adminB, 'GET', '/applications');
    expect(asB.body.data).toEqual([]);
    const paged = await call<Schemas['ApplicationPage']>(adminA, 'GET', '/applications?limit=1');
    expect(paged.body.data).toHaveLength(1);
    expect(paged.body.next_cursor).toBe(appId);
    expect((await call(adminA, 'GET', '/applications?limit=0')).status).toBe(400);
  });

  it('registers a domain: lower-cased, token shown once, only its SHA-256 stored', async () => {
    const res = await call<Schemas['DomainCreated']>(
      adminA,
      'POST',
      `/applications/${appId}/domains`,
      { hostname: 'WWW.Shop.Example.Test', method: 'DNS_TXT' },
    );
    expect(res.status).toBe(201);
    expect(res.body.hostname).toBe('www.shop.example.test');
    expect(res.body.status).toBe('PENDING');
    expect(res.body.dns_txt_record_name).toBe('_dpdp-verify.www.shop.example.test');
    expect(res.body.dns_txt_record_value).toBe(`dpdp-verify=${res.body.verification_token}`);
    domainId = res.body.id;
    tokenSeen = res.body.verification_token;
    const row = await owner.applicationDomain.findUniqueOrThrow({ where: { id: domainId } });
    expect(row.verificationTokenHash).toBe(sha256Hex(tokenSeen));
    expect(JSON.stringify(row)).not.toContain(tokenSeen);

    const http = await call<Schemas['DomainCreated']>(
      adminA,
      'POST',
      `/applications/${appId}/domains`,
      { hostname: 'files.example.test', method: 'HTTP_FILE' },
    );
    httpDomainId = http.body.id;
    expect(http.status).toBe(201);
  });

  it('refuses bad hostnames and duplicates; IPs and localhost only outside production', async () => {
    const add = (id: string, hostname: string) =>
      call(adminA, 'POST', `/applications/${id}/domains`, { hostname, method: 'DNS_TXT' });
    for (const bad of ['https://a.example.test', 'a.example.test:8080', 'a.example.test/x', '']) {
      expect((await add(appId, bad)).status, bad).toBe(400);
    }
    const dup = await add(appId, 'www.shop.example.test');
    expect(dup.status).toBe(409);
    expect(code(dup)).toBe('domain_exists');
    expect(code(await add(prodAppId, '127.0.0.1'))).toBe('invalid_hostname');
    expect(code(await add(prodAppId, 'localhost'))).toBe('invalid_hostname');
    expect((await add(appId, 'localhost')).status).toBe(201);
    expect((await add(prodAppId, 'prod.example.test')).status).toBe(201);
  });

  it('verifies a domain only when the proof is present; FAILED can be retried', async () => {
    const path = `/applications/${appId}/domains/${domainId}/verify`;
    const first = await call<Schemas['DomainVerifyResult']>(adminA, 'POST', path);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ verified: false, status: 'FAILED' });

    verifier.proven.add('www.shop.example.test');
    const second = await call<Schemas['DomainVerifyResult']>(adminA, 'POST', path);
    expect(second.body).toMatchObject({ verified: true, status: 'VERIFIED' });
    const row = await owner.applicationDomain.findUniqueOrThrow({ where: { id: domainId } });
    expect(row.verifiedAt).not.toBeNull();
    // Idempotent once verified, even if the proof disappears later.
    verifier.proven.clear();
    expect((await call<Schemas['DomainVerifyResult']>(adminA, 'POST', path)).body.verified).toBe(
      true,
    );
    const actions = await auditActions(tenantA);
    expect(actions).toContain('application_domain.verified');
    expect(actions).toContain('application_domain.verification_failed');
  });

  it('answers 501 for HTTP_FILE and leaves the domain PENDING (nothing is faked)', async () => {
    const res = await call(adminA, 'POST', `/applications/${appId}/domains/${httpDomainId}/verify`);
    expect(res.status).toBe(501);
    expect(code(res)).toBe('verification_method_not_implemented');
    const row = await owner.applicationDomain.findUniqueOrThrow({ where: { id: httpDomainId } });
    expect(row.status).toBe('PENDING');
  });

  it('is 404 across tenants for applications, domains and mismatched ids', async () => {
    const domainPath = (a: string, d: string) => `/applications/${a}/domains/${d}/verify`;
    const addBody = { hostname: 'x.example.test', method: 'DNS_TXT' };
    expect((await call(adminB, 'POST', `/applications/${appId}/domains`, addBody)).status).toBe(
      404,
    );
    expect((await call(adminB, 'POST', domainPath(appId, domainId))).status).toBe(404);
    expect((await call(adminA, 'POST', domainPath(prodAppId, domainId))).status).toBe(404);
    expect((await call(adminA, 'POST', domainPath('not-a-uuid', domainId))).status).toBe(404);
    const keyBody = { name: 'Key', scopes: ['consent:read'] };
    expect((await call(adminB, 'POST', `/applications/${appId}/api-keys`, keyBody)).status).toBe(
      404,
    );
    expect(
      (await owner.applicationDomain.findUniqueOrThrow({ where: { id: domainId } })).status,
    ).toBe('VERIFIED');
  });

  describe('server keys', () => {
    const logs = ['log', 'info', 'warn', 'error', 'debug'].map((m) =>
      vi.spyOn(console, m as 'log').mockImplementation(() => undefined),
    );
    let keyId: string;
    let key1: Schemas['ApiKeyCreated'];
    let key2: Schemas['ApiKeyCreated'];
    const ping = (secret: string) =>
      new Browser(server).json<{ key_id: string }>('/api/v1/test/api-key-ping', {
        headers: { authorization: `Bearer ${secret}` },
      });
    const makeKey = (actor: Actor, id: string, body: unknown) =>
      call<Schemas['ApiKeyCreated']>(actor, 'POST', `/applications/${id}/api-keys`, body);

    it('creates a scoped key: secret shown once, only an HMAC stored', async () => {
      const res = await makeKey(adminA, appId, {
        name: 'Backend',
        scopes: ['notices:read', 'consent:write'],
      });
      expect(res.status).toBe(201);
      key1 = res.body;
      keyId = key1.id;
      secrets.push(key1.secret);
      expect(key1.secret).toMatch(/^dpdp_test_[0-9a-f]{16}_[0-9a-f]{64}$/);
      const parsed = parseApiKey(key1.secret)!;
      expect(key1.prefix).toBe(parsed.prefix);

      const row = await owner.apiKey.findUniqueOrThrow({ where: { id: keyId } });
      expect(row.tenantId).toBe(tenantA);
      expect(row.applicationId).toBe(appId);
      expect(verifyApiKeySecret(parsed.secret, row.secretHash, hasher)).toBe(true);
      expect(JSON.stringify(row)).not.toContain(parsed.secret);

      const prodKey = await makeKey(adminA, prodAppId, { name: 'Prod', scopes: ['consent:read'] });
      expect(prodKey.body.secret).toMatch(/^dpdp_live_/);
      secrets.push(prodKey.body.secret);
    });

    it('rejects scopes outside the allow-list, duplicates, empty lists and past expiry', async () => {
      const make = (b: unknown) => makeKey(adminA, appId, b);
      expect((await make({ name: 'Key', scopes: ['processing:validate'] })).status).toBe(400);
      expect((await make({ name: 'Key', scopes: ['tenant_admin:write'] })).status).toBe(400);
      expect((await make({ name: 'Key', scopes: [] })).status).toBe(400);
      expect((await make({ name: 'Key', scopes: ['consent:read', 'consent:read'] })).status).toBe(
        400,
      );
      const past = { name: 'Key', scopes: ['consent:read'], expires_at: '2020-01-01T00:00:00Z' };
      expect((await make(past)).status).toBe(400);
      expect(
        (await makeKey(officerA, appId, { name: 'Key', scopes: ['consent:read'] })).status,
      ).toBe(403);
    });

    it('authenticates with the key and enforces its scopes', async () => {
      const ok = await ping(key1.secret);
      expect(ok.status).toBe(200);
      expect(ok.body.key_id).toBe(keyId);
      const readOnly = await makeKey(adminA, appId, {
        name: 'Consent only',
        scopes: ['consent:read'],
      });
      secrets.push(readOnly.body.secret);
      const denied = await ping(readOnly.body.secret);
      expect(denied.status).toBe(403);
      expect(code(denied)).toBe('api_scope_missing');
    });

    it('API keys and site keys cannot call admin routes', async () => {
      const app = await seedApplication(owner, tenantA, adminA.userId, 'sdk.example.test');
      const adminCalls: [string, string, unknown?][] = [
        ['POST', '/applications', { name: 'By key', environment: 'DEVELOPMENT' }],
        ['GET', '/applications'],
        ['POST', `/applications/${appId}/api-keys`, { name: 'By key', scopes: ['consent:read'] }],
        ['POST', `/api-keys/${keyId}/revoke`],
        [
          'POST',
          '/purposes',
          {
            key: 'by_key',
            name: 'By key',
            description: 'By key.',
            lawful_ground: 'CONSENT',
            data_element_ids: [randomUUID()],
          },
        ],
        ['GET', '/purposes'],
        ['POST', '/notices', { name: 'By key', channel: 'WEB' }],
      ];
      for (const [method, path, body] of adminCalls) {
        const credentials: Record<string, string>[] = [
          { authorization: `Bearer ${key1.secret}` },
          { 'x-api-key': key1.secret },
          { 'x-site-key': app.siteKey },
        ];
        for (const headers of credentials) {
          const res = await new Browser(server).json(`/api/v1${path}`, {
            method,
            headers,
            ...(body === undefined ? {} : { body }),
          });
          expect(res.status, `${method} ${path}`).toBe(401);
        }
      }
      // A site key works only on SDK routes, and only from a verified origin of its application.
      const site = (key: string, origin: string) =>
        new Browser(server).json('/api/v1/test/site-key-ping', {
          headers: { 'x-site-key': key },
          origin,
        });
      expect((await site(app.siteKey, 'https://sdk.example.test')).status).toBe(200);
      expect((await site(app.siteKey, 'https://evil.example.test')).status).toBe(403);
      // The site created through the API has no verified domain for this origin.
      expect((await site(siteKey, 'https://sdk.example.test')).status).toBe(403);
    });

    it('rotates: new key works, old key is revoked at once, rotated_from_id is set', async () => {
      const res = await call<Schemas['ApiKeyCreated']>(adminA, 'POST', `/api-keys/${keyId}/rotate`);
      expect(res.status).toBe(201);
      key2 = res.body;
      secrets.push(key2.secret);
      expect(key2.rotated_from_id).toBe(keyId);
      expect(key2.scopes).toEqual(key1.scopes);
      expect(key2.prefix).not.toBe(key1.prefix);
      expect((await ping(key2.secret)).status).toBe(200);
      expect((await ping(key1.secret)).status).toBe(401);
      const old = await owner.apiKey.findUniqueOrThrow({ where: { id: keyId } });
      expect(old.revokedAt).not.toBeNull();
      expect(old.revokedById).toBe(adminA.userId);
      expect(code(await call(adminA, 'POST', `/api-keys/${keyId}/rotate`))).toBe('key_not_active');
    });

    it('revokes immediately: the key gets 401, a second revoke is 409', async () => {
      const res = await call<Schemas['ApiKeyRevoked']>(
        adminA,
        'POST',
        `/api-keys/${key2.id}/revoke`,
      );
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('REVOKED');
      const after = await ping(key2.secret);
      expect(after.status).toBe(401);
      expect(code(after)).toBe('unauthenticated');
      expect((await call(adminA, 'POST', `/api-keys/${key2.id}/revoke`)).status).toBe(409);
    });

    it('is 404 across tenants for rotate and revoke, and denied below tenant admin', async () => {
      const live = await makeKey(adminA, appId, { name: 'Another', scopes: ['notices:read'] });
      secrets.push(live.body.secret);
      expect((await call(adminB, 'POST', `/api-keys/${live.body.id}/rotate`)).status).toBe(404);
      expect((await call(adminB, 'POST', `/api-keys/${live.body.id}/revoke`)).status).toBe(404);
      expect((await call(officerA, 'POST', `/api-keys/${live.body.id}/revoke`)).status).toBe(403);
      expect((await ping(live.body.secret)).status).toBe(200);
    });

    it('lists key metadata without secrets', async () => {
      const res = await call<Schemas['ApplicationPage']>(adminA, 'GET', '/applications');
      const text = JSON.stringify(res.body);
      for (const s of secrets) expect(text).not.toContain(parseApiKey(s)!.secret);
      const keys = res.body.data.find((a) => a.id === appId)!.api_keys;
      const old = keys.find((k) => k.id === keyId)!;
      expect(old.revoked_at).not.toBeNull();
      expect(keys.find((k) => k.id === key2.id)!.rotated_from_id).toBe(keyId);
    });

    it('never stores or logs a secret or verification token', async () => {
      const needles = [tokenSeen, ...secrets.flatMap((s) => [s, parseApiKey(s)!.secret])];
      for (const table of ['api_keys', 'application_domains', 'audit_events', 'outbox_events']) {
        const rows = await owner.$queryRawUnsafe<{ r: string }[]>(
          `SELECT t::text AS r FROM ${table} t`,
        );
        const blob = rows.map((r) => r.r).join('\n');
        for (const n of needles) expect(blob, table).not.toContain(n);
      }
      const logged = logs
        .flatMap((l) => l.mock.calls)
        .map((c) => JSON.stringify(c))
        .join('\n');
      for (const n of needles) expect(logged).not.toContain(n);
      const actions = await auditActions(tenantA);
      for (const a of ['api_key.created', 'api_key.rotated', 'api_key.revoked']) {
        expect(actions).toContain(a);
      }
      logs.forEach((l) => l.mockRestore());
    });
  });

  it('a PRIVACY_OFFICER manages applications and domains (consent:manage) but never API keys (tenant_admin:manage)', async () => {
    const app = await call<Schemas['Application']>(officerA, 'POST', '/applications', {
      name: 'Officer site',
      environment: 'STAGING',
    });
    expect(app.status).toBe(201);
    const audit = await owner.auditEvent.findFirstOrThrow({
      where: { tenantId: tenantA, action: 'application.created', targetId: app.body.id },
    });
    expect(audit.actorId).toBe(officerA.userId);
    const domain = await call<Schemas['DomainCreated']>(
      officerA,
      'POST',
      `/applications/${app.body.id}/domains`,
      { hostname: 'officer.example.test', method: 'DNS_TXT' },
    );
    expect(domain.status).toBe(201);
    const verify = await call<Schemas['DomainVerifyResult']>(
      officerA,
      'POST',
      `/applications/${app.body.id}/domains/${domain.body.id}/verify`,
    );
    expect([verify.status, verify.body.status]).toEqual([200, 'FAILED']);
    // Across tenants the officer's grant is no key: B's admin gets 404 on the officer's application.
    expect(
      (
        await call(adminB, 'POST', `/applications/${app.body.id}/domains`, {
          hostname: 'b.example.test',
          method: 'DNS_TXT',
        })
      ).status,
    ).toBe(404);

    // API keys stay with CLIENT_ADMIN: create, rotate and revoke are refused and change nothing.
    const keysBefore = await owner.apiKey.count({ where: { tenantId: tenantA } });
    const made = await call(officerA, 'POST', `/applications/${app.body.id}/api-keys`, {
      name: 'Officer key',
      scopes: ['consent:read'],
    });
    expect([made.status, code(made)]).toEqual([403, 'role_not_permitted']);
    const live = await call<Schemas['ApiKeyCreated']>(
      adminA,
      'POST',
      `/applications/${app.body.id}/api-keys`,
      { name: 'Admin key', scopes: ['consent:read'] },
    );
    expect(live.status).toBe(201);
    secrets.push(live.body.secret);
    for (const action of ['rotate', 'revoke']) {
      const res = await call(officerA, 'POST', `/api-keys/${live.body.id}/${action}`);
      expect([res.status, code(res)], action).toEqual([403, 'role_not_permitted']);
    }
    expect(await owner.apiKey.count({ where: { tenantId: tenantA } })).toBe(keysBefore + 1);
    const row = await owner.apiKey.findUniqueOrThrow({ where: { id: live.body.id } });
    expect([row.revokedAt, row.rotatedFromId]).toEqual([null, null]);
  });
});

// =================================================================================================
// M08
// =================================================================================================
describe('M08 data elements and purposes', () => {
  let emailEl: string;
  let nameEl: string;
  let otherTenantEl: string;
  let purposeId: string;
  let v1: string;

  const newPurpose = (actor: Actor, over: Record<string, unknown> = {}) =>
    call<Schemas['PurposeCreated']>(actor, 'POST', '/purposes', {
      key: 'marketing_email',
      name: 'Marketing emails',
      description: 'Send product updates by email.',
      lawful_ground: 'CONSENT',
      data_element_ids: [emailEl],
      retention_summary: 'Until consent is withdrawn.',
      ...over,
    });
  const transition = (actor: Actor, action: 'submit' | 'approve', id: string) =>
    call<Schemas['PurposeVersionTransition']>(actor, 'POST', `/purpose-versions/${id}/${action}`);

  it('creates and lists data elements; names are unique per tenant; tenants are isolated', async () => {
    const a = await call<Schemas['DataElement']>(officerA, 'POST', '/data-elements', {
      name: 'Email address',
    });
    expect(a.status).toBe(201);
    emailEl = a.body.id;
    const n = await call<Schemas['DataElement']>(officerA, 'POST', '/data-elements', {
      name: 'Full name',
      description: 'As given.',
    });
    nameEl = n.body.id;
    expect((await call(officerA, 'POST', '/data-elements', { name: 'Email address' })).status).toBe(
      409,
    );
    const b = await call<Schemas['DataElement']>(adminB, 'POST', '/data-elements', {
      name: 'Email address',
    });
    otherTenantEl = b.body.id;
    const list = await call<Schemas['DataElementPage']>(adminA, 'GET', '/data-elements');
    expect(list.body.data.map((e) => e.id)).toEqual([emailEl, nameEl]);
    const listB = await call<Schemas['DataElementPage']>(adminB, 'GET', '/data-elements');
    expect(listB.body.data.map((e) => e.id)).toEqual([otherTenantEl]);
    expect(
      (await call(consultantA, 'POST', '/data-elements', { name: 'Phone number' })).status,
    ).toBe(403);
  });

  it('creates a purpose with its first version as DRAFT, owner defaulting to the caller', async () => {
    const res = await newPurpose(officerA);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ key: 'marketing_email', version: 1, status: 'DRAFT' });
    purposeId = res.body.id;
    v1 = res.body.version_id;
    const row = await owner.purpose.findUniqueOrThrow({ where: { id: purposeId } });
    expect(row.ownerUserId).toBe(officerA.userId);
    const version = await owner.purposeVersion.findUniqueOrThrow({ where: { id: v1 } });
    expect(version.createdById).toBe(officerA.userId);
    expect(await auditActions(tenantA)).toEqual(
      expect.arrayContaining(['purpose.created', 'purpose_version.created']),
    );
  });

  it('validates key format, uniqueness, lawful ground, data elements and owner', async () => {
    const dup = await newPurpose(officerA);
    expect(dup.status).toBe(409);
    expect(code(dup)).toBe('purpose_key_exists');
    for (const key of ['Bad Key', 'marketing-email', '1abc', 'a']) {
      expect((await newPurpose(officerA, { key })).status, key).toBe(400);
    }
    const base = { key: 'analytics' };
    const legit = { ...base, lawful_ground: 'LEGITIMATE_USE' };
    expect(code(await newPurpose(officerA, legit))).toBe('invalid_ground');
    expect(code(await newPurpose(officerA, { ...legit, legitimate_use_clause: 'S7_A' }))).toBe(
      'invalid_ground',
    );
    const consentWithClause = {
      ...base,
      legitimate_use_clause: 'S7_A',
      ground_rationale: 'Because.',
    };
    expect(code(await newPurpose(officerA, consentWithClause))).toBe('invalid_ground');
    expect((await newPurpose(officerA, { ...base, legitimate_use_clause: 'S7_Z' })).status).toBe(
      400,
    );
    expect((await newPurpose(officerA, { ...base, data_element_ids: [] })).status).toBe(400);
    expect(code(await newPurpose(officerA, { ...base, data_element_ids: [randomUUID()] }))).toBe(
      'unknown_data_element',
    );
    // Another tenant's data element looks exactly like a missing one.
    expect(code(await newPurpose(officerA, { ...base, data_element_ids: [otherTenantEl] }))).toBe(
      'unknown_data_element',
    );
    expect(code(await newPurpose(officerA, { ...base, owner_user_id: adminB.userId }))).toBe(
      'invalid_owner',
    );
    expect((await newPurpose(officerA, { ...base, tenant_id: tenantB })).status).toBe(400);
    // Nothing was left behind by the failed attempts (each runs in one transaction).
    expect(await owner.purpose.count({ where: { key: 'analytics' } })).toBe(0);
    const ok = await newPurpose(officerA, {
      ...legit,
      legitimate_use_clause: 'S7_B',
      ground_rationale: 'Documented by the legal owner.',
      owner_user_id: officer2A.userId,
    });
    expect(ok.status).toBe(201);
    const row = await owner.purpose.findUniqueOrThrow({ where: { id: ok.body.id } });
    expect(row.ownerUserId).toBe(officer2A.userId);
  });

  it('denies purpose creation to a consultant and to unauthenticated callers', async () => {
    expect((await newPurpose(consultantA, { key: 'consultant_try' })).status).toBe(403);
    const valid = {
      key: 'anon_try',
      name: 'Anon',
      description: 'Anon.',
      lawful_ground: 'CONSENT',
      data_element_ids: [emailEl],
    };
    expect((await new Browser(server).json('/api/v1/purposes', { body: valid })).status).toBe(401);
  });

  it('runs DRAFT -> PENDING_APPROVAL -> APPROVED; the creator cannot approve; invalid moves are 409', async () => {
    expect(code(await transition(officerA, 'approve', v1))).toBe('invalid_transition');
    const submit = await transition(officerA, 'submit', v1);
    expect(submit.status).toBe(200);
    expect(submit.body.status).toBe('PENDING_APPROVAL');
    expect((await transition(officerA, 'submit', v1)).status).toBe(409);

    const self = await transition(officerA, 'approve', v1);
    expect(self.status).toBe(403);
    expect(code(self)).toBe('self_approval');
    expect((await transition(consultantA, 'approve', v1)).status).toBe(403);
    // Cross-tenant: indistinguishable from a missing object.
    expect((await transition(adminB, 'approve', v1)).status).toBe(404);
    expect((await transition(adminB, 'submit', v1)).status).toBe(404);

    const ok = await transition(officer2A, 'approve', v1);
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('APPROVED');
    const row = await owner.purposeVersion.findUniqueOrThrow({ where: { id: v1 } });
    expect(row.approvedById).toBe(officer2A.userId);
    expect(row.approvedAt).not.toBeNull();
    expect((await transition(officer2A, 'approve', v1)).status).toBe(409);
    expect((await transition(adminA, 'submit', v1)).status).toBe(409);
    expect(await auditActions(tenantA)).toEqual(
      expect.arrayContaining(['purpose_version.submitted', 'purpose_version.approved']),
    );
  });

  it('lets a client admin approve a version created by an officer', async () => {
    const p = await newPurpose(officerA, { key: 'support_calls', name: 'Support calls' });
    await transition(officerA, 'submit', p.body.version_id);
    expect((await transition(adminA, 'approve', p.body.version_id)).status).toBe(200);
  });

  it('creates a new DRAFT from the latest version, with optional overrides', async () => {
    const path = `/purposes/${purposeId}/versions`;
    const copy = await call<Schemas['PurposeVersionCreated']>(officerA, 'POST', path, {});
    expect(copy.status).toBe(201);
    expect(copy.body).toMatchObject({ version: 2, status: 'DRAFT', purpose_id: purposeId });
    const row = await owner.purposeVersion.findUniqueOrThrow({
      where: { id: copy.body.id },
      include: { dataElements: true },
    });
    expect(row.name).toBe('Marketing emails');
    expect(row.dataElements.map((d) => d.dataElementId)).toEqual([emailEl]);

    const edited = await call<Schemas['PurposeVersionCreated']>(officerA, 'POST', path, {
      name: 'Marketing and offers',
      data_element_ids: [emailEl, nameEl],
    });
    expect(edited.body.version).toBe(3);
    const list = await call<Schemas['PurposePage']>(adminA, 'GET', '/purposes');
    const p = list.body.data.find((x) => x.id === purposeId)!;
    expect(p.versions.map((v) => [v.version, v.status])).toEqual([
      [1, 'APPROVED'],
      [2, 'DRAFT'],
      [3, 'DRAFT'],
    ]);
    expect([...p.versions[2]!.data_element_ids].sort()).toEqual([emailEl, nameEl].sort());

    expect((await call(adminB, 'POST', path, {})).status).toBe(404);
    expect((await call(consultantA, 'POST', path, {})).status).toBe(403);
    expect((await call<Schemas['PurposePage']>(adminB, 'GET', '/purposes')).body.data).toEqual([]);
  });

  it('keeps an approved purpose version immutable in the database', async () => {
    const edit = (data: object) => owner.purposeVersion.update({ where: { id: v1 }, data });
    await expect(edit({ name: 'Edited after approval' })).rejects.toThrow(/APPROVED and immutable/);
    await expect(edit({ lawfulGround: 'LEGITIMATE_USE' })).rejects.toThrow(/immutable/);
    await expect(owner.purposeVersion.delete({ where: { id: v1 } })).rejects.toThrow(
      /cannot be deleted/,
    );
    expect((await owner.purposeVersion.findUniqueOrThrow({ where: { id: v1 } })).name).toBe(
      'Marketing emails',
    );
  });
});

// =================================================================================================
// M09
// =================================================================================================
describe('M09 notices', () => {
  let appId: string;
  let noticeId: string;
  let approvedPv: string;
  let draftPv: string;
  let retirablePurpose: string;
  let nv1: string;
  let nv2: string;

  const content = (links: unknown[] | null = null) => ({
    sections: [
      {
        heading: 'How we use your data',
        paragraphs: ['We use your email address to send product updates.'],
        links: links ?? [
          { label: 'Withdraw consent', href: '/privacy/withdraw', kind: 'WITHDRAWAL' },
          { label: 'Your rights', href: 'https://www.example.test/rights', kind: 'RIGHTS' },
        ],
      },
    ],
  });
  const versionBody = (over: Record<string, unknown> = {}) => ({
    locale: 'en-IN',
    title: 'Privacy notice',
    content: content(),
    purposes: [{ purpose_version_id: approvedPv, is_optional: true, display_order: 0 }],
    ...over,
  });
  const addVersion = (actor: Actor, id: string, over: Record<string, unknown> = {}) =>
    call<Schemas['NoticeVersionSummary']>(
      actor,
      'POST',
      `/notices/${id}/versions`,
      versionBody(over),
    );
  const approve = (actor: Actor, id: string) =>
    call<Schemas['NoticeVersionSummary']>(actor, 'POST', `/notice-versions/${id}/approve`);
  const publish = (actor: Actor, notice: string, version: string) =>
    call<Schemas['NoticePublished']>(actor, 'POST', `/notices/${notice}/publish`, {
      notice_version_id: version,
    });
  const outbox = () =>
    owner.outboxEvent.findMany({
      where: { tenantId: tenantA, eventType: 'notice.published' },
      orderBy: { id: 'asc' },
    });
  const approvedPurpose = async (key: string) => {
    const el = await owner.dataElement.findFirstOrThrow({
      where: { tenantId: tenantA, name: 'Email address' },
    });
    const p = await call<Schemas['PurposeCreated']>(officerA, 'POST', '/purposes', {
      key,
      name: key,
      description: `Purpose ${key}.`,
      lawful_ground: 'CONSENT',
      data_element_ids: [el.id],
    });
    await call(officerA, 'POST', `/purpose-versions/${p.body.version_id}/submit`);
    await call(officer2A, 'POST', `/purpose-versions/${p.body.version_id}/approve`);
    return p.body;
  };

  beforeAll(async () => {
    const newsletter = await approvedPurpose('newsletter');
    retirablePurpose = newsletter.id;
    approvedPv = newsletter.version_id;
    const el = await owner.dataElement.findFirstOrThrow({
      where: { tenantId: tenantA, name: 'Email address' },
    });
    const research = await call<Schemas['PurposeCreated']>(officerA, 'POST', '/purposes', {
      key: 'research',
      name: 'Research',
      description: 'Product research.',
      lawful_ground: 'CONSENT',
      data_element_ids: [el.id],
    });
    draftPv = research.body.version_id;
    const app = await call<Schemas['Application']>(adminA, 'POST', '/applications', {
      name: 'Notice site',
      environment: 'DEVELOPMENT',
    });
    appId = app.body.id;
  });

  it('creates a notice, optionally tied to an application of the same tenant', async () => {
    const res = await call<Schemas['CreatedResource']>(officerA, 'POST', '/notices', {
      name: 'Website notice',
      channel: 'WEB',
      application_id: appId,
    });
    expect(res.status).toBe(201);
    noticeId = res.body.id;
    const row = await owner.notice.findUniqueOrThrow({ where: { id: noticeId } });
    expect(row).toMatchObject({ tenantId: tenantA, applicationId: appId, isLegacyNotice: false });
    const legacy = await call(officerA, 'POST', '/notices', {
      name: 'Legacy notice',
      channel: 'EMAIL',
      is_legacy_notice: true,
    });
    expect(legacy.status).toBe(201);

    const b = await call<Schemas['Application']>(adminB, 'POST', '/applications', {
      name: 'B site',
      environment: 'DEVELOPMENT',
    });
    const cross = await call(officerA, 'POST', '/notices', {
      name: 'Cross app',
      channel: 'WEB',
      application_id: b.body.id,
    });
    expect(code(cross)).toBe('unknown_application');
    expect((await call(officerA, 'POST', '/notices', { name: 'Bad', channel: 'FAX' })).status).toBe(
      400,
    );
    const withTenant = { name: 'Tenant', channel: 'WEB', tenant_id: tenantB };
    expect((await call(officerA, 'POST', '/notices', withTenant)).status).toBe(400);
    expect(
      (
        await new Browser(server).json('/api/v1/notices', {
          body: { name: 'Anon notice', channel: 'WEB' },
        })
      ).status,
    ).toBe(401);
  });

  it('creates a DRAFT version linking only APPROVED purpose versions', async () => {
    const res = await addVersion(officerA, noticeId);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      version: 1,
      locale: 'en-IN',
      status: 'DRAFT',
      content_hash: null,
    });
    nv1 = res.body.id;
    // A consultant may draft (notices: create).
    expect((await addVersion(consultantA, noticeId, { locale: 'hi-IN' })).status).toBe(201);

    const unapproved = await addVersion(officerA, noticeId, {
      purposes: [{ purpose_version_id: draftPv }],
    });
    expect(unapproved.status).toBe(409);
    expect(code(unapproved)).toBe('purpose_version_not_approved');
    const unknown = await addVersion(officerA, noticeId, {
      purposes: [{ purpose_version_id: randomUUID() }],
    });
    expect(code(unknown)).toBe('unknown_purpose_version');
    expect((await addVersion(officerA, noticeId, { purposes: [] })).status).toBe(400);
    const twice = {
      purposes: [{ purpose_version_id: approvedPv }, { purpose_version_id: approvedPv }],
    };
    expect((await addVersion(officerA, noticeId, twice)).status).toBe(400);
    expect((await addVersion(adminB, noticeId)).status).toBe(404);
    expect((await addVersion(officerA, randomUUID())).status).toBe(404);
  });

  it('lists notices with version summaries (no content), tenant-scoped and session-only', async () => {
    const res = await call<Schemas['NoticePage']>(officerA, 'GET', '/notices');
    expect(res.status).toBe(200);
    const mine = res.body.data.find((n) => n.id === noticeId)!;
    expect(mine.versions.map((v) => [v.locale, v.version, v.status])).toEqual([
      ['en-IN', 1, 'DRAFT'],
      ['hi-IN', 1, 'DRAFT'],
    ]);
    expect(JSON.stringify(res.body)).not.toContain('paragraphs');
    // Another tenant sees none of it, and a role without notices:read is refused.
    const other = await call<Schemas['NoticePage']>(adminB, 'GET', '/notices');
    expect(other.body.data.some((n) => n.id === noticeId)).toBe(false);
    expect((await new Browser(server).json('/api/v1/notices')).status).toBe(401);
  });

  it('accepts only structured, HTML-free content with https or relative links', async () => {
    const bad = (c: unknown) => addVersion(officerA, noticeId, { content: c });
    const sec = (s: Record<string, unknown>) => ({
      sections: [{ heading: 'H', paragraphs: ['p'], ...s }],
    });
    const link = (href: string) => ({ links: [{ label: 'x', href, kind: 'OTHER' }] });
    expect((await bad(sec({ paragraphs: ['<script>alert(1)</script>'] }))).status).toBe(400);
    expect((await bad(sec({ heading: '<b>bold</b>' }))).status).toBe(400);
    expect((await bad(sec(link('javascript:alert(1)')))).status).toBe(400);
    expect((await bad(sec(link('http://example.test')))).status).toBe(400);
    expect((await bad(sec(link('//evil.example.test')))).status).toBe(400);
    expect((await bad('<p>raw html</p>')).status).toBe(400);
    expect((await addVersion(officerA, noticeId, { title: '<img src=x>' })).status).toBe(400);
    expect((await addVersion(officerA, noticeId, { locale: 'EN_in' })).status).toBe(400);
    // No pre-selected consent: there is no "checked" style field on content or purpose links.
    expect((await bad(sec({ default_checked: true }))).status).toBe(400);
    const preChecked = { purposes: [{ purpose_version_id: approvedPv, default_checked: true }] };
    expect((await addVersion(officerA, noticeId, preChecked)).status).toBe(400);
    // Nothing from the refused requests was stored (nv1 and the consultant's hi draft).
    expect(await owner.noticeVersion.count({ where: { noticeId } })).toBe(2);
  });

  it('refuses a notice language the workspace may not use (M35)', async () => {
    // Approved on the platform (simulated) but this workspace has not enabled it.
    const notEnabled = await addVersion(officerA, noticeId, { locale: 'te-IN' });
    expect(notEnabled.status).toBe(400);
    expect(code(notEnabled)).toBe('language_not_enabled');
    // Never approved by the platform (Phase 1: English only).
    const unavailable = await addVersion(officerA, noticeId, { locale: 'fr-FR' });
    expect(unavailable.status).toBe(400);
    expect(code(unavailable)).toBe('language_not_available');
  });

  it('refuses approval without a withdrawal link and a rights or grievance link (400)', async () => {
    const draft = async (links: unknown[]) =>
      (await addVersion(officerA, noticeId, { locale: 'ta-IN', content: content(links) })).body.id;
    const noLinks = await draft([]);
    const res = await approve(officerA, noLinks);
    expect(res.status).toBe(400);
    expect(code(res)).toBe('notice_content_incomplete');
    const onlyWithdraw = await draft([{ label: 'W', href: '/w', kind: 'WITHDRAWAL' }]);
    expect(code(await approve(officerA, onlyWithdraw))).toBe('notice_content_incomplete');
    const onlyRights = await draft([{ label: 'R', href: '/r', kind: 'GRIEVANCE' }]);
    expect(code(await approve(officerA, onlyRights))).toBe('notice_content_incomplete');
    expect((await owner.noticeVersion.findUniqueOrThrow({ where: { id: noLinks } })).status).toBe(
      'DRAFT',
    );
  });

  it('approves a DRAFT, computing the SHA-256 of the canonical content; others cannot', async () => {
    expect((await approve(consultantA, nv1)).status).toBe(403);
    expect((await approve(adminB, nv1)).status).toBe(404);
    const res = await approve(officerA, nv1);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('APPROVED');
    expect(res.body.content_hash).toMatch(/^[0-9a-f]{64}$/);

    const stored = await call<Schemas['NoticeVersion']>(
      officerA,
      'GET',
      `/notices/${noticeId}/versions/${nv1}`,
    );
    expect(stored.body.content_hash).toBe(res.body.content_hash);
    // A third party can recompute the hash from what the API returns.
    const recomputed = noticeContentHash({
      locale: stored.body.locale,
      title: stored.body.title,
      content: stored.body.content,
      purposes: stored.body.purposes.map((p) => ({
        purposeVersionId: p.purpose_version_id,
        isOptional: p.is_optional,
        displayOrder: p.display_order,
      })),
    });
    expect(recomputed).toBe(res.body.content_hash);
    expect((await approve(officerA, nv1)).status).toBe(409);
  });

  it('refuses to publish a DRAFT, a foreign version, or as a role without approval rights', async () => {
    const draft = (await addVersion(officerA, noticeId, { locale: 'mr-IN' })).body.id;
    expect(code(await publish(officerA, noticeId, draft))).toBe('invalid_transition');
    expect((await publish(consultantA, noticeId, nv1)).status).toBe(403);
    expect((await publish(adminB, noticeId, nv1)).status).toBe(404);
    const other = await call<Schemas['CreatedResource']>(officerA, 'POST', '/notices', {
      name: 'Other notice',
      channel: 'WEB',
    });
    expect((await publish(officerA, other.body.id, nv1)).status).toBe(404);
    expect((await call(officerA, 'POST', `/notices/${noticeId}/publish`, {})).status).toBe(400);
    expect(await outbox()).toHaveLength(0);
  });

  it('T04: publishes V1, then V2 supersedes V1 and V1 keeps its content and hash', async () => {
    const pub1 = await publish(officerA, noticeId, nv1);
    expect(pub1.status).toBe(200);
    expect(pub1.body).toMatchObject({ status: 'PUBLISHED', superseded_version_id: null });
    const before = await owner.noticeVersion.findUniqueOrThrow({ where: { id: nv1 } });
    expect(before.status).toBe('PUBLISHED');

    nv2 = (await addVersion(officerA, noticeId, { title: 'Privacy notice (revised)' })).body.id;
    const v2 = await call<Schemas['NoticeVersion']>(
      officerA,
      'GET',
      `/notices/${noticeId}/versions/${nv2}`,
    );
    expect(v2.body.version).toBe(2);
    expect((await approve(officerA, nv2)).body.content_hash).not.toBe(before.contentHash);
    const pub2 = await publish(officerA, noticeId, nv2);
    expect(pub2.status).toBe(200);
    expect(pub2.body.superseded_version_id).toBe(nv1);

    const after = await call<Schemas['NoticeVersion']>(
      officerA,
      'GET',
      `/notices/${noticeId}/versions/${nv1}`,
    );
    expect(after.body.status).toBe('SUPERSEDED');
    expect(after.body.superseded_at).not.toBeNull();
    expect(after.body.content_hash).toBe(before.contentHash);
    expect(after.body.content).toEqual(before.content);
    expect(after.body.title).toBe(before.title);
    const published = await owner.noticeVersion.findMany({
      where: { noticeId, locale: 'en-IN', status: 'PUBLISHED' },
    });
    expect(published.map((r) => r.id)).toEqual([nv2]);

    // Publishing a SUPERSEDED or already PUBLISHED version again is a conflict.
    expect((await publish(officerA, noticeId, nv1)).status).toBe(409);
    expect((await publish(officerA, noticeId, nv2)).status).toBe(409);
  });

  it('writes one notice.published outbox event per publish, in the same transaction', async () => {
    const events = await outbox();
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      tenantId: tenantA,
      aggregateType: 'notice',
      aggregateId: noticeId,
      dispatchedAt: null,
    });
    expect(events[0]!.payload).toEqual({
      version: 1,
      actor: { type: 'USER', id: officerA.userId },
      subject_ref: null,
      data: { notice_id: noticeId, notice_version_id: nv1, locale: 'en-IN' },
    });
    const second = events[1]!.payload as { data: { notice_version_id: string } };
    expect(second.data.notice_version_id).toBe(nv2);
    expect(await owner.outboxEvent.count({ where: { tenantId: tenantB } })).toBe(0);
  });

  it('GET returns the exact stored content; it is 404 across tenants and for the wrong notice', async () => {
    const res = await call<Schemas['NoticeVersion']>(
      officerA,
      'GET',
      `/notices/${noticeId}/versions/${nv2}`,
    );
    expect(res.status).toBe(200);
    const row = await owner.noticeVersion.findUniqueOrThrow({ where: { id: nv2 } });
    expect(res.body.content).toEqual(row.content);
    expect(res.body.status).toBe('PUBLISHED');
    expect(res.body.purposes).toEqual([
      { purpose_version_id: approvedPv, is_optional: true, display_order: 0 },
    ]);
    expect((await call(adminB, 'GET', `/notices/${noticeId}/versions/${nv2}`)).status).toBe(404);
    expect((await call(officerA, 'GET', `/notices/${randomUUID()}/versions/${nv2}`)).status).toBe(
      404,
    );
    expect((await call(officerA, 'GET', `/notices/${noticeId}/versions/nope`)).status).toBe(404);
  });

  it('keeps approved and published notice versions immutable in the database', async () => {
    const edit = (id: string, data: object) => owner.noticeVersion.update({ where: { id }, data });
    await expect(edit(nv2, { content: { sections: [] } })).rejects.toThrow(/immutable/);
    await expect(edit(nv2, { contentHash: 'f'.repeat(64) })).rejects.toThrow(/immutable/);
    await expect(edit(nv1, { title: 'Rewritten history' })).rejects.toThrow(/immutable/);
    await expect(owner.noticeVersion.delete({ where: { id: nv2 } })).rejects.toThrow(
      /cannot be deleted/,
    );
    const approved = (await addVersion(officerA, noticeId, { locale: 'bn-IN' })).body.id;
    await approve(officerA, approved);
    await expect(edit(approved, { title: 'Changed' })).rejects.toThrow(/cannot change/);
  });

  it('retiring a purpose is refused while a published notice lists it, then allowed', async () => {
    const retire = (actor: Actor) => call(actor, 'POST', `/purposes/${retirablePurpose}/retire`);
    expect(code(await retire(officerA))).toBe('purpose_in_published_notice');
    expect((await retire(consultantA)).status).toBe(403);
    expect((await retire(adminB)).status).toBe(404);

    // A new published version without the purpose releases it.
    const other = await approvedPurpose('service_updates');
    const nv3 = (
      await addVersion(officerA, noticeId, { purposes: [{ purpose_version_id: other.version_id }] })
    ).body.id;
    await approve(officerA, nv3);
    await publish(officerA, noticeId, nv3);

    const res = await retire(officerA);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: retirablePurpose, status: 'RETIRED' });
    const versions = await owner.purposeVersion.findMany({
      where: { purposeId: retirablePurpose },
    });
    expect(versions.every((v) => v.status === 'RETIRED')).toBe(true);
    expect((await retire(officerA)).status).toBe(409);
    const newVersion = await call(officerA, 'POST', `/purposes/${retirablePurpose}/versions`, {});
    expect(newVersion.status).toBe(409);
    // A retired purpose version can no longer go into a notice.
    const stale = await addVersion(officerA, noticeId, { locale: 'gu-IN' });
    expect(code(stale)).toBe('purpose_version_not_approved');
  });

  it('audits notice transitions with identifiers only', async () => {
    const events = await owner.auditEvent.findMany({
      where: { tenantId: tenantA, action: { startsWith: 'notice' } },
    });
    expect(events.map((e) => e.action)).toEqual(
      expect.arrayContaining([
        'notice.created',
        'notice_version.created',
        'notice_version.approved',
        'notice_version.published',
      ]),
    );
    const superseding = events.find(
      (e) =>
        e.action === 'notice_version.published' &&
        (e.metadata as Record<string, unknown>).supersededVersionId === nv1,
    );
    expect(superseding).toBeDefined();
    expect(JSON.stringify(events.map((e) => e.metadata))).not.toMatch(
      /withdraw consent|email address|privacy notice/i,
    );
  });
});
