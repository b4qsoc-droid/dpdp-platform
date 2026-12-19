import { randomUUID } from 'node:crypto';
import { can, type Action } from '@dpdp/auth';
import type { MembershipRole, TenantContext } from '@dpdp/database';
import { withTenant } from '@dpdp/database';
import { seedMembership, seedUser, type OwnerClient } from '@dpdp/database/test-support';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createInventoryRoutes } from '../src/routes.js';
import { billingWith } from './support/billing.js';
import {
  createTestTenant,
  ownerClient,
  tenantContextFor,
  type TestTenant,
} from './support/fixtures.js';

type Handler = (args: {
  ctx: unknown;
  params: Record<string, string>;
  body: unknown;
  query: URLSearchParams;
  request: Request;
}) => Promise<{ status?: number; body: unknown }>;

const routes = createInventoryRoutes();
function route(method: string, path: string) {
  const r = routes.find((x) => x.method === method && x.path === path);
  if (!r) throw new Error(`no route ${method} ${path}`);
  return r;
}

let owner: OwnerClient;
let A: TestTenant;
let B: TestTenant;
let ctxA: TenantContext;
let ctxB: TenantContext;
let deptOwnerId: string;

/** A TenantRequestContext as the router would build it. db is minted by the job helper. */
function requestCtx(
  tenant: TestTenant,
  db: TenantContext,
  role: MembershipRole,
  userId: string,
  extra: {
    scopes?: { type: 'DEPARTMENT' | 'MODULE' | 'AUDIT'; value: string }[];
    mfa?: boolean;
  } = {},
) {
  return {
    kind: 'tenant' as const,
    requestId: randomUUID(),
    session: {
      userId,
      sessionId: randomUUID(),
      sessionToken: 'synthetic-token',
      email: 'synthetic@example.test',
      emailVerified: true,
      twoFactorEnabled: true,
      mfa: extra.mfa ?? true,
      activeTenantId: tenant.tenantId,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 3_600_000),
    },
    db,
    tenantId: tenant.tenantId,
    userId,
    membershipId: randomUUID(),
    role,
    scopes: extra.scopes ?? [],
    tenantStatus: 'ACTIVE' as const,
    billing: billingWith(['module.inventory']),
    support: null,
    mfa: extra.mfa ?? true,
  };
}

async function call(
  r: ReturnType<typeof route>,
  ctx: unknown,
  opts: {
    params?: Record<string, string>;
    body?: unknown;
    query?: string;
    key?: string | null;
  } = {},
) {
  const headers = new Headers();
  if (opts.key !== null) headers.set('idempotency-key', opts.key ?? randomUUID());
  return (r.handler as unknown as Handler)({
    ctx,
    params: opts.params ?? {},
    body: opts.body,
    query: new URLSearchParams(opts.query ?? ''),
    request: new Request('http://localhost/x', { method: r.method, headers }),
  });
}

beforeAll(async () => {
  owner = ownerClient();
  A = await createTestTenant(owner);
  B = await createTestTenant(owner);
  ctxA = await tenantContextFor(A.tenantId);
  ctxB = await tenantContextFor(B.tenantId);
  const dept = await seedUser(owner);
  await seedMembership(owner, A.tenantId, dept.id, 'DEPARTMENT_OWNER');
  deptOwnerId = dept.id;
});

afterAll(async () => {
  await owner.$disconnect();
});

describe('route table', () => {
  it('declares tenant auth and a permission on every route, and no tenant id in a path', () => {
    expect(routes.map((r) => `${r.method} ${r.path}`).sort()).toEqual([
      'GET /api/v1/data-assets',
      'GET /api/v1/data-assets/:id',
      'PATCH /api/v1/data-assets/:id',
      'POST /api/v1/data-assets',
      'POST /api/v1/data-assets/import',
    ]);
    for (const r of routes) {
      expect(r.auth).toBe('tenant');
      expect('permission' in r && r.permission.module).toBe('inventory');
      expect(r.path).not.toMatch(/tenant/i);
    }
  });

  // The router runs can(ctx, permission) before the handler. Check what each role gets.
  const matrix: Record<MembershipRole, Partial<Record<Action, boolean>>> = {
    CLIENT_ADMIN: { read: true, create: true, update: true },
    PRIVACY_OFFICER: { read: true, create: true, update: true },
    CONSULTANT: { read: true, create: true, update: true },
    AUDITOR: { read: true, create: false, update: false },
    DEPARTMENT_OWNER: { read: false, create: true, update: false }, // object routes only, via ownership
  };
  for (const [role, expected] of Object.entries(matrix) as [
    MembershipRole,
    Record<string, boolean>,
  ][]) {
    it(`${role}: route-level permission matches the intended access`, () => {
      const ctx = requestCtx(A, ctxA, role, randomUUID(), {
        scopes: role === 'AUDITOR' ? [{ type: 'AUDIT', value: randomUUID() }] : [],
      });
      for (const r of routes) {
        if (!('permission' in r)) continue;
        const allowed = can(ctx, r.permission.action, { module: r.permission.module }).allowed;
        // DEPARTMENT_OWNER list/read/update need an object, so the module-level check refuses them.
        expect(allowed, `${role} ${r.method} ${r.path}`).toBe(
          expected[r.permission.action] ?? false,
        );
      }
    });
  }

  it('an unentitled tenant, an MFA-less admin and a suspended tenant are denied', () => {
    const base = requestCtx(A, ctxA, 'CLIENT_ADMIN', randomUUID());
    expect(
      can({ ...base, billing: billingWith([]) }, 'read', { module: 'inventory' }),
    ).toMatchObject({
      allowed: false,
      reason: 'module_not_entitled',
    });
    expect(can({ ...base, mfa: false }, 'read', { module: 'inventory' })).toMatchObject({
      allowed: false,
      reason: 'mfa_required',
    });
    expect(
      can({ ...base, tenantStatus: 'SUSPENDED' }, 'create', { module: 'inventory' }),
    ).toMatchObject({ allowed: false, reason: 'tenant_suspended' });
  });
});

describe('handlers', () => {
  it('create requires an Idempotency-Key, and replays the first result for the same key and body', async () => {
    const admin = requestCtx(A, ctxA, 'CLIENT_ADMIN', A.adminUserId);
    const create = route('POST', '/api/v1/data-assets');
    await expect(
      call(create, admin, { body: { name: 'No key', asset_type: 'OTHER' }, key: null }),
    ).rejects.toMatchObject({ status: 400, code: 'invalid_idempotency_key' });
    await expect(
      call(create, admin, { body: { name: 'Bad key', asset_type: 'OTHER' }, key: 'short' }),
    ).rejects.toMatchObject({ status: 400 });

    const key = `key-${randomUUID()}`;
    const body = { name: 'Idempotent asset', asset_type: 'DATABASE' };
    const first = await call(create, admin, { body, key });
    const second = await call(create, admin, { body, key });
    expect(first.status).toBe(201);
    expect(second).toEqual(first);
    const count = await withTenant(ctxA, (db) =>
      db.dataAsset.count({ where: { name: 'Idempotent asset' } }),
    );
    expect(count).toBe(1);

    await expect(
      call(create, admin, { body: { ...body, name: 'Different body' }, key }),
    ).rejects.toMatchObject({ status: 409, code: 'idempotency_key_reused' });
  });

  it('maps conflicts to 409 and bad references to 422', async () => {
    const admin = requestCtx(A, ctxA, 'CLIENT_ADMIN', A.adminUserId);
    const create = route('POST', '/api/v1/data-assets');
    await call(create, admin, { body: { name: 'Dup route', asset_type: 'OTHER' } });
    await expect(
      call(create, admin, { body: { name: 'Dup route', asset_type: 'OTHER' } }),
    ).rejects.toMatchObject({ status: 409, code: 'conflict' });
    await expect(
      call(create, admin, {
        body: { name: 'Bad ref', asset_type: 'OTHER', department_id: randomUUID() },
      }),
    ).rejects.toMatchObject({ status: 422, code: 'invalid_reference' });
  });

  it('another tenant gets 404 for read and update, and a non-UUID id is also 404', async () => {
    const adminA = requestCtx(A, ctxA, 'CLIENT_ADMIN', A.adminUserId);
    const adminB = requestCtx(B, ctxB, 'CLIENT_ADMIN', B.adminUserId);
    const created = (
      await call(route('POST', '/api/v1/data-assets'), adminA, {
        body: { name: 'A only', asset_type: 'OTHER' },
      })
    ).body as { id: string };
    for (const [method, body] of [
      ['GET', undefined],
      ['PATCH', { name: 'x' }],
    ] as const) {
      await expect(
        call(route(method, '/api/v1/data-assets/:id'), adminB, {
          params: { id: created.id },
          body,
        }),
      ).rejects.toMatchObject({ status: 404 });
    }
    await expect(
      call(route('GET', '/api/v1/data-assets/:id'), adminA, { params: { id: 'not-a-uuid' } }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('a department owner can change only entries they own', async () => {
    const adminA = requestCtx(A, ctxA, 'CLIENT_ADMIN', A.adminUserId);
    const mine = (
      await call(route('POST', '/api/v1/data-assets'), adminA, {
        body: { name: 'Dept mine', asset_type: 'OTHER', owner_user_id: deptOwnerId },
      })
    ).body as { id: string };
    const notMine = (
      await call(route('POST', '/api/v1/data-assets'), adminA, {
        body: { name: 'Dept not mine', asset_type: 'OTHER' },
      })
    ).body as { id: string };
    const dept = requestCtx(A, ctxA, 'DEPARTMENT_OWNER', deptOwnerId, { mfa: false });
    const patch = route('PATCH', '/api/v1/data-assets/:id');
    await expect(
      call(patch, dept, { params: { id: mine.id }, body: { safeguards: 'MFA enforced' } }),
    ).resolves.toMatchObject({ body: { safeguards: 'MFA enforced' } });
    await expect(
      call(patch, dept, { params: { id: notMine.id }, body: { safeguards: 'x' } }),
    ).rejects.toMatchObject({ status: 403, code: 'out_of_scope' });
  });

  it('lists with limit and cursor validation', async () => {
    const admin = requestCtx(A, ctxA, 'CLIENT_ADMIN', A.adminUserId);
    const list = route('GET', '/api/v1/data-assets');
    const page = (await call(list, admin, { query: 'limit=2' })).body as {
      data: unknown[];
      next_cursor: string | null;
    };
    expect(page.data).toHaveLength(2);
    expect(page.next_cursor).not.toBeNull();
    await expect(call(list, admin, { query: 'limit=0' })).rejects.toMatchObject({ status: 400 });
    await expect(call(list, admin, { query: 'limit=101' })).rejects.toMatchObject({ status: 400 });
    await expect(call(list, admin, { query: 'cursor=nope' })).rejects.toMatchObject({
      status: 400,
    });
    await expect(call(list, admin, { query: 'status=DELETED' })).rejects.toMatchObject({
      status: 400,
    });
  });

  it('import returns 201 on success and a 422 row-level report on failure', async () => {
    const admin = requestCtx(A, ctxA, 'CLIENT_ADMIN', A.adminUserId);
    const importRoute = route('POST', '/api/v1/data-assets/import');
    const ok = await call(importRoute, admin, {
      body: { csv: 'name,asset_type\nImported one,OTHER\nImported two,DATABASE' },
    });
    expect(ok).toEqual({ status: 201, body: { imported: 2 } });
    const bad = await call(importRoute, admin, {
      body: { csv: 'name,asset_type\nOk row,OTHER\n,OTHER' },
    });
    expect(bad.status).toBe(422);
    expect(bad.body).toMatchObject({
      error: {
        code: 'import_rejected',
        details: { errors: [{ row: 3, column: 'name', code: 'required' }] },
      },
    });
    expect(await withTenant(ctxA, (db) => db.dataAsset.count({ where: { name: 'Ok row' } }))).toBe(
      0,
    );
  });
});
