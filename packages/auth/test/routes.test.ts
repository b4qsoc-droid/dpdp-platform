/**
 * Route authorisation and tenant isolation (T02/T03). Every route gets a happy path, a
 * denied path and a cross-tenant test. Tenant input in body, query or headers is ignored.
 */
import { randomUUID } from 'node:crypto';
import {
  seedMembership,
  seedPlatformStaff,
  seedSubscription,
  seedTenant,
  type OwnerClient,
} from '@dpdp/database/test-support';
import type { Schemas } from '@dpdp/shared-types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthServer } from '../src/server.js';
import {
  Browser,
  createTestServer,
  enrollMfa,
  ownerClient,
  selectTenant,
  signUpVerifiedAndSignIn,
  uniqueEmail,
} from './support/helpers.js';

let server: AuthServer;
let owner: OwnerClient;

interface Actor {
  browser: Browser;
  userId: string;
}

let tenantA: string;
let tenantB: string;
let adminA: Actor; // CLIENT_ADMIN of A
let adminB: Actor; // CLIENT_ADMIN of B
let officerA: Actor; // PRIVACY_OFFICER of A
let auditorA: Actor; // AUDITOR of A
let memberA: { membershipId: string; userId: string; browser: Browser }; // CONSULTANT of A, revoked later
let memberB: { membershipId: string };

type ErrorBody = Schemas['ErrorEnvelope'];

async function newUser(label: string, mfa = false): Promise<Actor> {
  const browser = new Browser(server);
  const userId = await signUpVerifiedAndSignIn(browser, uniqueEmail(label));
  if (mfa) await enrollMfa(browser);
  return { browser, userId };
}

beforeAll(async () => {
  server = createTestServer();
  owner = ownerClient();

  // All roles here require MFA (product decision), so every actor enrols.
  adminA = await newUser('admin-a', true);
  adminB = await newUser('admin-b', true);
  officerA = await newUser('officer-a', true);
  auditorA = await newUser('auditor-a', true);
  const consultant = await newUser('consultant-a', true);
  const consultantB = await newUser('consultant-b');

  tenantA = (await seedTenant(owner, adminA.userId)).id;
  tenantB = (await seedTenant(owner, adminB.userId)).id;
  await seedSubscription(owner, tenantA, ['module.consent']);
  await seedSubscription(owner, tenantB, ['module.consent']);
  await seedMembership(owner, tenantA, adminA.userId, 'CLIENT_ADMIN');
  await seedMembership(owner, tenantB, adminB.userId, 'CLIENT_ADMIN');
  await seedMembership(owner, tenantA, officerA.userId, 'PRIVACY_OFFICER');
  await seedMembership(owner, tenantA, auditorA.userId, 'AUDITOR');
  const mA = await seedMembership(owner, tenantA, consultant.userId, 'CONSULTANT');
  const mB = await seedMembership(owner, tenantB, consultantB.userId, 'CONSULTANT');
  memberA = { membershipId: mA.id, userId: consultant.userId, browser: consultant.browser };
  memberB = { membershipId: mB.id };

  for (const [actor, tenant] of [
    [adminA, tenantA],
    [adminB, tenantB],
    [officerA, tenantA],
    [auditorA, tenantA],
    [{ browser: memberA.browser, userId: memberA.userId }, tenantA],
  ] as const) {
    expect((await selectTenant(actor.browser, tenant)).status).toBe(200);
  }
});

afterAll(async () => {
  await server.close();
  await owner.$disconnect();
});

describe('error envelope', () => {
  it('uses { error: { code, message, request_id } } and echoes the request id header', async () => {
    const res = await new Browser(server).fetch('/api/v1/me');
    const body = (await res.json()) as ErrorBody;
    expect(res.status).toBe(401);
    expect(Object.keys(body.error).sort()).toEqual(['code', 'message', 'request_id']);
    expect(body.error.request_id).toBe(res.headers.get('x-request-id'));
  });
});

describe('GET /api/v1/me', () => {
  it('returns the user and only their ACTIVE memberships', async () => {
    const me = await adminA.browser.json<Schemas['MeResponse']>('/api/v1/me');
    expect(me.status).toBe(200);
    expect(me.body.user.id).toBe(adminA.userId);
    expect(me.body.memberships.map((m) => m.tenant_id)).toEqual([tenantA]);
    expect(me.body.session.mfa_verified).toBe(true);
  });

  it('is 401 without a session, and with an API-key style credential instead of a session', async () => {
    expect((await new Browser(server).json('/api/v1/me')).status).toBe(401);
    const apiKeyOnly = await new Browser(server).json('/api/v1/me', {
      headers: { authorization: `Bearer dpdp_live_${'0'.repeat(16)}_${'0'.repeat(64)}` },
    });
    expect(apiKeyOnly.status).toBe(401);
  });
});

describe('PUT /api/v1/session/tenant', () => {
  it('refuses a tenant the user is not a member of (cross-tenant) without revealing it exists', async () => {
    const cross = await selectTenant(adminA.browser, tenantB);
    const unknown = await selectTenant(adminA.browser, randomUUID());
    expect(cross.status).toBe(403);
    expect(unknown.status).toBe(403);
    expect((cross.body as ErrorBody).error.code).toBe((unknown.body as ErrorBody).error.code);
  });

  it('validates the body and needs a session and same-origin request', async () => {
    const put = (b: Browser, body: unknown, origin?: string) =>
      b.json('/api/v1/session/tenant', { method: 'PUT', body, ...(origin ? { origin } : {}) });
    expect((await put(adminA.browser, { tenant_id: 'not-a-uuid' })).status).toBe(400);
    expect((await put(adminA.browser, { tenant_id: tenantA, extra: 1 })).status).toBe(400);
    expect((await put(adminA.browser, { tenantId: tenantA })).status).toBe(400);
    expect((await put(new Browser(server), { tenant_id: tenantA })).status).toBe(401);
    expect((await put(adminA.browser, { tenant_id: tenantA }, 'https://evil.example')).status).toBe(
      403,
    );
  });

  it('tenant routes need a selected tenant', async () => {
    const fresh = await newUser('no-tenant');
    const res = await fresh.browser.json<ErrorBody>('/api/v1/tenant/members');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('tenant_not_selected');
  });
});

describe('GET /api/v1/tenant/members', () => {
  type Page = Schemas['MemberPage'];

  it('lists only the session tenant members', async () => {
    const res = await adminA.browser.json<Page>('/api/v1/tenant/members');
    expect(res.status).toBe(200);
    const ids = res.body.data.map((m) => m.user.id);
    expect(ids).toEqual(expect.arrayContaining([adminA.userId, officerA.userId, auditorA.userId]));
    expect(ids).not.toContain(adminB.userId);
    expect(res.body.next_cursor).toBeNull();
  });

  it('paginates with cursor and limit, and validates them', async () => {
    const first = await adminA.browser.json<Page>('/api/v1/tenant/members?limit=2');
    expect(first.body.data).toHaveLength(2);
    expect(first.body.next_cursor).toBe(first.body.data[1]!.membership_id);
    const second = await adminA.browser.json<Page>(
      `/api/v1/tenant/members?limit=2&cursor=${first.body.next_cursor}`,
    );
    const all = await adminA.browser.json<Page>('/api/v1/tenant/members?limit=100');
    expect([...first.body.data, ...second.body.data].map((m) => m.membership_id)).toEqual(
      all.body.data.slice(0, 4).map((m) => m.membership_id),
    );
    for (const q of ['limit=0', 'limit=101', 'limit=abc', 'cursor=not-a-uuid']) {
      const bad = await adminA.browser.json<ErrorBody>(`/api/v1/tenant/members?${q}`);
      expect(bad.status, q).toBe(400);
      expect(bad.body.error.code).toBe('invalid_query');
    }
  });

  it('ignores tenant ids in query string and headers, and a cross-tenant cursor leaks nothing', async () => {
    const res = await adminA.browser.json<Page>(
      `/api/v1/tenant/members?tenantId=${tenantB}&tenant_id=${tenantB}&cursor=${memberB.membershipId}`,
      { headers: { 'x-tenant-id': tenantB } },
    );
    expect(res.status).toBe(200);
    expect(res.body.data.map((m) => m.user.id)).not.toContain(adminB.userId);
  });

  it('allows PRIVACY_OFFICER (read), denies AUDITOR by role, and is 401 without a session', async () => {
    expect((await officerA.browser.json('/api/v1/tenant/members')).status).toBe(200);
    const auditor = await auditorA.browser.json<ErrorBody>('/api/v1/tenant/members');
    expect(auditor.status).toBe(403);
    expect(auditor.body.error.code).toBe('role_not_permitted');
    expect((await new Browser(server).json('/api/v1/tenant/members')).status).toBe(401);
  });
});

describe('POST /api/v1/tenant/members/:membershipId/revoke', () => {
  const revoke = (
    actor: { browser: Browser },
    id: string,
    opts: { body?: unknown; origin?: string | null } = {},
  ) =>
    actor.browser.json<ErrorBody & Schemas['RevokeMembershipResponse']>(
      `/api/v1/tenant/members/${id}/revoke`,
      {
        method: 'POST',
        body: opts.body ?? {},
        ...(opts.origin !== undefined ? { origin: opts.origin } : {}),
      },
    );

  it('cannot revoke another tenant membership by guessing its id (cross-tenant)', async () => {
    const res = await revoke(adminA, memberB.membershipId);
    expect(res.status).toBe(404);
    expect(
      (await owner.membership.findUnique({ where: { id: memberB.membershipId } }))!.status,
    ).toBe('ACTIVE');
  });

  it('refuses non-admins, CSRF and self-revocation', async () => {
    expect((await revoke(officerA, memberA.membershipId)).status).toBe(403);
    expect((await revoke(adminA, memberA.membershipId, { origin: null })).status).toBe(403);
    expect(
      (await revoke(adminA, memberA.membershipId, { origin: 'https://evil.example' })).status,
    ).toBe(403);
    const self = await owner.membership.findFirst({
      where: { tenantId: tenantA, userId: adminA.userId },
    });
    expect((await revoke(adminA, self!.id)).body.error?.code).toBe('cannot_revoke_self');
    expect((await revoke(adminA, 'not-a-uuid')).status).toBe(404);
  });

  it('revokes, audits, and the revoked user loses access immediately (tenant_id in body ignored)', async () => {
    expect((await memberA.browser.json('/api/v1/me')).status).toBe(200);
    const res = await revoke(adminA, memberA.membershipId, { body: { tenant_id: tenantB } });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ membership_id: memberA.membershipId, status: 'REVOKED' });

    const row = await owner.membership.findUnique({ where: { id: memberA.membershipId } });
    expect(row).toMatchObject({ status: 'REVOKED', revokedById: adminA.userId });
    const audit = await owner.auditEvent.findFirst({
      where: { tenantId: tenantA, action: 'membership.revoked', targetId: memberA.membershipId },
    });
    expect(audit).toMatchObject({ actorId: adminA.userId, actorType: 'USER' });
    expect(audit!.metadata).toEqual({ role: 'CONSULTANT', previousStatus: 'ACTIVE' });

    const after = await memberA.browser.json<ErrorBody>('/api/v1/tenant/members');
    expect(after.status).toBe(403);
    expect(after.body.error.code).toBe('no_active_membership');
    expect((await selectTenant(memberA.browser, tenantA)).status).toBe(403);
    expect((await revoke(adminA, memberA.membershipId)).body.error?.code).toBe('already_revoked');
  });

  it('suspended tenant: reads still work, every write is refused with tenant_suspended', async () => {
    const extra = await newUser('suspended-target');
    const m = await seedMembership(owner, tenantA, extra.userId, 'AUDITOR');
    await owner.tenant.update({ where: { id: tenantA }, data: { status: 'SUSPENDED' } });
    try {
      expect((await adminA.browser.json('/api/v1/tenant/members')).status).toBe(200);
      const res = await revoke(adminA, m.id);
      expect(res.status).toBe(403);
      expect(res.body.error?.code).toBe('tenant_suspended');
    } finally {
      await owner.tenant.update({ where: { id: tenantA }, data: { status: 'ACTIVE' } });
    }
  });
});

describe('GET /api/v1/admin/tenants (platform operator)', () => {
  it('is refused to anonymous users, tenant admins and inactive staff', async () => {
    expect((await new Browser(server).json('/api/v1/admin/tenants')).status).toBe(401);
    const tenantAdmin = await adminA.browser.json<ErrorBody>('/api/v1/admin/tenants');
    expect(tenantAdmin.status).toBe(403);
    expect(tenantAdmin.body.error.code).toBe('not_platform_staff');

    const former = await newUser('former-staff', true);
    await seedPlatformStaff(owner, former.userId, 'SUPER_ADMIN', false);
    expect((await former.browser.json('/api/v1/admin/tenants')).status).toBe(403);
  });

  it('lists tenants with counts only, paginated; the operator cannot enter a tenant workspace', async () => {
    const staff = await newUser('operator', true);
    await seedPlatformStaff(owner, staff.userId, 'OPERATOR');
    // The test database is shared by every suite in the run, so follow the cursor until tenant A
    // turns up instead of assuming it sits within the first 100 tenants.
    let cursor: string | null = null;
    let a: Schemas['PlatformTenant'] | undefined;
    for (let page = 0; page < 200 && !a; page += 1) {
      const res: { status: number; body: Schemas['PlatformTenantPage'] } = await staff.browser.json<
        Schemas['PlatformTenantPage']
      >(`/api/v1/admin/tenants?limit=100${cursor ? `&cursor=${cursor}` : ''}`);
      expect(res.status).toBe(200);
      a = res.body.data.find((t) => t.id === tenantA);
      cursor = res.body.next_cursor;
      if (!cursor) break;
    }
    if (!a) throw new Error('tenant A not listed');
    expect(Object.keys(a).sort()).toEqual([
      'active_members',
      'applications',
      'created_at',
      'id',
      'name',
      'slug',
      'status',
    ]);
    expect(a.active_members).toBeGreaterThan(0);
    const one = await staff.browser.json<Schemas['PlatformTenantPage']>(
      '/api/v1/admin/tenants?limit=1',
    );
    expect(one.body.data).toHaveLength(1);
    expect(one.body.next_cursor).toBe(one.body.data[0]!.id);

    // No membership and no support grant -> no tenant context -> no tenant data (404, not 403:
    // the workspace is not theirs to see).
    expect((await selectTenant(staff.browser, tenantA)).status).toBe(404);
    expect((await staff.browser.json('/api/v1/tenant/members')).status).toBe(409);
  });
});

describe('route table', () => {
  it('returns 404 for unknown routes and 405 for wrong methods', async () => {
    expect((await adminA.browser.json('/api/v1/nope')).status).toBe(404);
    expect((await adminA.browser.json('/api/v1/me', { method: 'DELETE' })).status).toBe(405);
  });
});
