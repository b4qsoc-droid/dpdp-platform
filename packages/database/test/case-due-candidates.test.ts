/**
 * app_case_due_candidates() (M15/M16 reminders): cross-tenant discovery, ids and due dates only, for live
 * tenants only. A SUSPENDED, CLOSED or PENDING_VERIFICATION tenant refuses writes, so a reminder job there
 * could only fail; the function lists none of its cases (the same list as app_active_tenant_ids()).
 */
import { randomUUID } from 'node:crypto';
import type { TenantStatus } from '../src/generated/prisma/enums.js';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { listCaseDueCandidates } from '../src/index.js';
import {
  createOwnerClient,
  seedTenant,
  seedUser,
  type OwnerClient,
} from '../test-support/index.js';

let owner: OwnerClient;
let userId: string;
const overdue = () => new Date(Date.now() - 3 * 86_400_000);

beforeAll(async () => {
  owner = createOwnerClient(inject('dbUrls').owner);
  userId = (await seedUser(owner)).id;
});
afterAll(async () => {
  await owner.$disconnect();
});

/** A tenant with one overdue grievance and one overdue rights request, then moved to `status`. */
async function tenantWithOverdueCases(status: TenantStatus) {
  const tenant = await seedTenant(owner, userId, 'ACTIVE');
  const grievance = await owner.grievance.create({
    data: {
      tenantId: tenant.id,
      reference: `GR-${randomUUID().slice(0, 8)}`,
      channel: 'EMAIL',
      dueAt: overdue(),
    },
  });
  const request = await owner.privacyRequest.create({
    data: {
      tenantId: tenant.id,
      reference: `PR-${randomUUID().slice(0, 8)}`,
      type: 'ACCESS',
      channel: 'EMAIL',
      dueAt: overdue(),
    },
  });
  if (status !== 'ACTIVE') {
    await owner.tenant.update({ where: { id: tenant.id }, data: { status } });
  }
  return { tenantId: tenant.id, grievance: grievance.id, request: request.id };
}

describe('app_case_due_candidates', () => {
  it('lists the overdue cases of live tenants as ids, kinds and due dates', async () => {
    const live = await tenantWithOverdueCases('ACTIVE');
    const found = (await listCaseDueCandidates(new Date(), 7)).filter(
      (c) => c.tenantId === live.tenantId,
    );
    expect(found.map((c) => [c.kind, c.itemId]).sort()).toEqual(
      [
        ['grievance', live.grievance],
        ['privacy_request', live.request],
      ].sort(),
    );
    expect(Object.keys(found[0]!).sort()).toEqual(['dueAt', 'itemId', 'kind', 'tenantId']);
  });

  it.each(['SUSPENDED', 'CLOSED', 'PENDING_VERIFICATION'] as const)(
    'lists nothing of a %s tenant, whose cases are overdue',
    async (status) => {
      const t = await tenantWithOverdueCases(status);
      const found = await listCaseDueCandidates(new Date(), 7);
      expect(found.filter((c) => c.tenantId === t.tenantId)).toEqual([]);
    },
  );

  it('a tenant that is suspended and then reactivated is listed again', async () => {
    const t = await tenantWithOverdueCases('SUSPENDED');
    expect(
      (await listCaseDueCandidates(new Date(), 7)).some((c) => c.tenantId === t.tenantId),
    ).toBe(false);
    await owner.tenant.update({ where: { id: t.tenantId }, data: { status: 'ACTIVE' } });
    expect(
      (await listCaseDueCandidates(new Date(), 7)).filter((c) => c.tenantId === t.tenantId),
    ).toHaveLength(2);
  });
});
