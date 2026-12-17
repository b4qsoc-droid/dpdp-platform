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
let adminA: Actor; // CLIENT_ADMIN of A, MFA verified
let adminB: Actor; // CLIENT_ADMIN of B, MFA verified
let officerA: Actor; // PRIVACY_OFFICER of A
let auditorA: Actor; // AUDITOR of A
let memberA: { membershipId: string; userId: string; browser: Browser }; // CONSULTANT of A, to be revoked
let memberB: { membershipId: string };

async function newUser(label: string): Promise<Actor> {
  const browser = new Browser(server);
  const userId = await signUpVerifiedAndSignIn(browser, uniqueEmail(label));
  return { browser, userId };
}

beforeAll(async () => {
  server = createTestServer();
  owner = ownerClient();

  adminA = await newUser('admin-a');
  adminB = await newUser('admin-b');
  officerA = await newUser('officer-a');
  auditorA = await newUser('auditor-a');
  const consultant = await newUser('consultant-a');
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

  await enrollMfa(adminA.browser);
  await enrollMfa(adminB.browser);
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

type Members = { members: { id: string; user: { id: string; email: string } }[] };

describe('GET /api/v1/me', () => {
  it('returns the user and only their ACTIVE memberships', async () => {
    const me = await adminA.browser.json<{
      user: { id: string };
      memberships: { tenantId: string }[];
    }>('/api/v1/me');
    expect(me.status).toBe(200);
    expect(me.body.user.id).toBe(adminA.userId);
    expect(me.body.memberships.map((m) => m.tenantId)).toEqual([tenantA]);
  });

  it('is 401 without a session, and with an API-key style credential instead of a session', async () => {
    expect((await new Browser(server).json('/api/v1/me')).status).toBe(401);
    expect(
      (
        await new Browser(server).json('/api/v1/me', {
          headers: { authorization: `Bearer dpdp_live_${'0'.repeat(16)}_${'0'.repeat(64)}` },
        })
      ).status,
    ).toBe(401);
  });
});

describe('PUT /api/v1/session/tenant', () => {
  it('refuses a tenant the user is not a member of (cross-tenant) without revealing it exists', async () => {
    const cross = await adminA.browser.json<{ error: { code: string } }>('/api/v1/session/tenant', {
      method: 'PUT',
      body: { tenantId: tenantB },
    });
    const unknown = await adminA.browser.json<{ error: { code: string } }>(
      '/api/v1/session/tenant',
      { method: 'PUT', body: { tenantId: randomUUID() } },
    );
    expect(cross.status).toBe(403);
    expect(unknown.status).toBe(403);
    expect(cross.body.error.code).toBe(unknown.body.error.code);
  });

  it('validates the body and needs a session and same-origin request', async () => {
    expect(
      (
        await adminA.browser.json('/api/v1/session/tenant', {
          method: 'PUT',
          body: { tenantId: 'not-a-uuid' },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await adminA.browser.json('/api/v1/session/tenant', {
          method: 'PUT',
          body: { tenantId: tenantA, extra: 1 },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await new Browser(server).json('/api/v1/session/tenant', {
          method: 'PUT',
          body: { tenantId: tenantA },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await adminA.browser.json('/api/v1/session/tenant', {
          method: 'PUT',
          body: { tenantId: tenantA },
          origin: 'https://evil.example',
        })
      ).status,
    ).toBe(403);
  });

  it('tenant routes need a selected tenant', async () => {
    const fresh = await newUser('no-tenant');
    const res = await fresh.browser.json<{ error: { code: string } }>('/api/v1/tenant/members');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('tenant_not_selected');
  });
});

describe('GET /api/v1/tenant/members', () => {
  it('lists only the session tenant members', async () => {
    const res = await adminA.browser.json<Members>('/api/v1/tenant/members');
    expect(res.status).toBe(200);
    const ids = res.body.members.map((m) => m.user.id);
    expect(ids).toEqual(expect.arrayContaining([adminA.userId, officerA.userId, auditorA.userId]));
    expect(ids).not.toContain(adminB.userId);
  });

  it('ignores tenant ids in query string and headers (cross-tenant)', async () => {
    const res = await adminA.browser.json<Members>(
      `/api/v1/tenant/members?tenantId=${tenantB}&tenant_id=${tenantB}`,
      {
        headers: { 'x-tenant-id': tenantB },
      },
    );
    expect(res.status).toBe(200);
    expect(res.body.members.map((m) => m.user.id)).not.toContain(adminB.userId);
  });

  it('allows PRIVACY_OFFICER (read), denies AUDITOR, and is 401 without a session', async () => {
    expect((await officerA.browser.json('/api/v1/tenant/members')).status).toBe(200);
    const auditor = await auditorA.browser.json<{ error: { code: string } }>(
      '/api/v1/tenant/members',
    );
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
    actor.browser.json<{ error?: { code: string }; status?: string }>(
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

  it('revokes, audits, and the revoked user loses access immediately (tenantId in body ignored)', async () => {
    expect((await memberA.browser.json('/api/v1/me')).status).toBe(200);
    const res = await revoke(adminA, memberA.membershipId, { body: { tenantId: tenantB } });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('REVOKED');

    const row = await owner.membership.findUnique({ where: { id: memberA.membershipId } });
    expect(row).toMatchObject({ status: 'REVOKED', revokedById: adminA.userId });
    const audit = await owner.auditEvent.findFirst({
      where: { tenantId: tenantA, action: 'membership.revoked', targetId: memberA.membershipId },
    });
    expect(audit).toMatchObject({ actorId: adminA.userId, actorType: 'USER' });
    expect(audit!.metadata).toEqual({ role: 'CONSULTANT', previousStatus: 'ACTIVE' });

    // Revoked role loses access: tenant routes and re-selection both refused.
    const after = await memberA.browser.json<{ error: { code: string } }>('/api/v1/tenant/members');
    expect(after.status).toBe(403);
    expect(after.body.error.code).toBe('no_active_membership');
    expect((await selectTenant(memberA.browser, tenantA)).status).toBe(403);
    expect((await revoke(adminA, memberA.membershipId)).body.error?.code).toBe('already_revoked');
  });

  it('suspended tenant: reads still work, changes are refused', async () => {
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
    const tenantAdmin = await adminA.browser.json<{ error: { code: string } }>(
      '/api/v1/admin/tenants',
    );
    expect(tenantAdmin.status).toBe(403);
    expect(tenantAdmin.body.error.code).toBe('not_platform_staff');

    const former = await newUser('former-staff');
    await seedPlatformStaff(owner, former.userId, 'SUPER_ADMIN', false);
    await enrollMfa(former.browser);
    expect((await former.browser.json('/api/v1/admin/tenants')).status).toBe(403);
  });

  it('lists tenants with counts only; the operator cannot enter a tenant workspace', async () => {
    const staff = await newUser('operator');
    await seedPlatformStaff(owner, staff.userId, 'OPERATOR');
    await enrollMfa(staff.browser);
    const res = await staff.browser.json<{ tenants: Record<string, unknown>[] }>(
      '/api/v1/admin/tenants',
    );
    expect(res.status).toBe(200);
    const a = res.body.tenants.find((t) => t.id === tenantA)!;
    expect(Object.keys(a).sort()).toEqual([
      'activeMembers',
      'applications',
      'createdAt',
      'id',
      'name',
      'slug',
      'status',
    ]);
    expect(a.activeMembers).toBeGreaterThan(0);

    // No membership -> no tenant context -> no tenant data.
    expect((await selectTenant(staff.browser, tenantA)).status).toBe(403);
    expect((await staff.browser.json('/api/v1/tenant/members')).status).toBe(409);
  });
});

describe('route table', () => {
  it('returns 404 for unknown routes and 405 for wrong methods', async () => {
    expect((await adminA.browser.json('/api/v1/nope')).status).toBe(404);
    expect((await adminA.browser.json('/api/v1/me', { method: 'DELETE' })).status).toBe(405);
  });
});
