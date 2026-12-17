/**
 * Tenant resolution from API keys and site keys (no session). The tenant comes from the
 * credential row only; a forged tenant header or body never changes it.
 */
import { randomUUID } from 'node:crypto';
import { LookupHasher, generateApiKey } from '@dpdp/crypto';
import { withTenant } from '@dpdp/database';
import {
  seedApplication,
  seedSubscription,
  seedTenant,
  seedUser,
  type OwnerClient,
} from '@dpdp/database/test-support';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { can } from '../src/rbac.js';
import { resolveApiKeyContext, resolveSiteKeyContext, type ResolverDeps } from '../src/resolve.js';
import type { AuthServer } from '../src/server.js';
import { createTestServer, ownerClient } from './support/helpers.js';

let server: AuthServer;
let owner: OwnerClient;
let deps: ResolverDeps;
let hasher: LookupHasher;
let tenantA: string;
let tenantB: string;
let appA: { id: string; siteKey: string };

async function insertKey(
  tenantId: string,
  createdById: string,
  extra: { scopes?: string[]; revokedAt?: Date; expiresAt?: Date } = {},
) {
  const key = generateApiKey('test', hasher);
  await owner.apiKey.create({
    data: {
      tenantId,
      name: 'test key',
      prefix: key.prefix,
      secretHash: key.secretHash,
      scopes: extra.scopes ?? ['consent:write', 'consent:read'],
      createdById,
      revokedAt: extra.revokedAt ?? null,
      expiresAt: extra.expiresAt ?? null,
    },
  });
  return key.plaintext;
}

const req = (headers: Record<string, string>) =>
  new Request('http://localhost:3000/api/v1/consent/events', { method: 'POST', headers });

beforeAll(async () => {
  server = createTestServer();
  owner = ownerClient();
  hasher = LookupHasher.fromEnv({ LOOKUP_HMAC_KEY: server.env.LOOKUP_HMAC_KEY });
  deps = { auth: server.auth, env: server.env, hasher };
  const u = await seedUser(owner);
  tenantA = (await seedTenant(owner, u.id)).id;
  tenantB = (await seedTenant(owner, u.id)).id;
  await seedSubscription(owner, tenantA, ['module.consent', 'module.ropa']);
  appA = await seedApplication(owner, tenantA, u.id, 'shop.a.example.test');
  await seedApplication(owner, tenantB, u.id, 'shop.b.example.test');
});

afterAll(async () => {
  await server.close();
  await owner.$disconnect();
});

describe('API key resolution', () => {
  it('derives the tenant from the key; tenant headers are ignored', async () => {
    const key = await insertKey(tenantA, randomUUID());
    const ctx = await resolveApiKeyContext(
      deps,
      req({ authorization: `Bearer ${key}`, 'x-tenant-id': tenantB }),
      randomUUID(),
    );
    expect(ctx.tenantId).toBe(tenantA);
    expect(ctx.db.actorType).toBe('API_KEY');
    expect(can(ctx, 'create', { module: 'consent' })).toEqual({ allowed: true });
    expect(can(ctx, 'read', { module: 'ropa' })).toEqual({
      allowed: false,
      reason: 'api_scope_missing',
    });
    // The minted context only ever sees tenant A rows.
    const tenants = await withTenant(ctx.db, (db) => db.tenant.findMany({ select: { id: true } }));
    expect(tenants.map((t) => t.id)).toEqual([tenantA]);
  });

  it('refuses wrong secrets, revoked, expired, malformed and missing keys with the same 401', async () => {
    const good = await insertKey(tenantA, randomUUID());
    const wrongSecret = good.slice(0, -1) + (good.endsWith('0') ? '1' : '0');
    const revoked = await insertKey(tenantA, randomUUID(), { revokedAt: new Date() });
    const expired = await insertKey(tenantA, randomUUID(), {
      expiresAt: new Date(Date.now() - 1000),
    });
    const unknown = generateApiKey('test', hasher).plaintext;
    for (const header of [
      `Bearer ${wrongSecret}`,
      `Bearer ${revoked}`,
      `Bearer ${expired}`,
      `Bearer ${unknown}`,
      'Bearer nonsense',
      '',
    ]) {
      await expect(
        resolveApiKeyContext(deps, req(header ? { authorization: header } : {}), randomUUID()),
      ).rejects.toMatchObject({
        status: 401,
        code: 'unauthenticated',
      });
    }
  });

  it('a key of tenant B never resolves to tenant A', async () => {
    const keyB = await insertKey(tenantB, randomUUID());
    const ctx = await resolveApiKeyContext(deps, req({ 'x-api-key': keyB }), randomUUID());
    expect(ctx.tenantId).toBe(tenantB);
  });
});

describe('site key resolution', () => {
  it('accepts the site key only from a verified origin of the same application', async () => {
    const ctx = await resolveSiteKeyContext(
      deps,
      req({ 'x-site-key': appA.siteKey, origin: 'https://shop.a.example.test' }),
      randomUUID(),
    );
    expect(ctx.tenantId).toBe(tenantA);
    expect(ctx.db.actorType).toBe('WEB_SDK');
    expect(can(ctx, 'create', { module: 'consent' })).toEqual({ allowed: true });
    expect(can(ctx, 'read', { module: 'consent' })).toEqual({
      allowed: false,
      reason: 'role_not_permitted',
    });
  });

  it('refuses tenant B domain, missing origin and unknown keys', async () => {
    const run = (headers: Record<string, string>) =>
      resolveSiteKeyContext(deps, req(headers), randomUUID());
    await expect(
      run({ 'x-site-key': appA.siteKey, origin: 'https://shop.b.example.test' }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(run({ 'x-site-key': appA.siteKey })).rejects.toMatchObject({ status: 403 });
    await expect(run({ 'x-site-key': appA.siteKey, origin: 'not a url' })).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      run({ 'x-site-key': 'sk_0000000000000000unknown', origin: 'https://shop.a.example.test' }),
    ).rejects.toMatchObject({
      status: 401,
    });
    await expect(run({})).rejects.toMatchObject({ status: 401 });
  });
});
