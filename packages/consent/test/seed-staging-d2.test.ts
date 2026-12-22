/** The D2 staging seed: synthetic, idempotent, nothing approved, nothing reachable, no real text. */
import {
  seedMembership,
  seedTenant,
  seedUser,
  type OwnerClient,
} from '@dpdp/database/test-support';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ownerClient } from '../../auth/test/support/helpers.js';
import { STAGING_DOMAIN, seedD2Staging } from '../scripts/seed-staging-d2.js';

let owner: OwnerClient;
let slug: string;
let tenantId: string;

beforeAll(async () => {
  owner = ownerClient();
  const admin = await seedUser(owner);
  const tenant = await seedTenant(owner, admin.id);
  await seedMembership(owner, tenant.id, admin.id, 'CLIENT_ADMIN');
  slug = tenant.slug;
  tenantId = tenant.id;
});
afterAll(async () => {
  await owner.$disconnect();
});

describe('seedD2Staging', () => {
  it('creates the synthetic set, approves nothing, and reaches nothing', async () => {
    const r = await seedD2Staging(owner, slug);
    expect(r.created).toHaveLength(6);
    const domain = await owner.applicationDomain.findFirstOrThrow({ where: { tenantId } });
    expect(domain.hostname).toBe(STAGING_DOMAIN);
    expect(domain.hostname.endsWith('.example.test')).toBe(true);
    expect(domain.status).toBe('PENDING');
    const nv = await owner.noticeVersion.findFirstOrThrow({ where: { tenantId } });
    expect(nv.status).toBe('DRAFT');
    expect(nv.title).toContain('STAGING ONLY – synthetic notice, not legal text');
    const pv = await owner.purposeVersion.findFirstOrThrow({ where: { tenantId } });
    expect(pv.status).toBe('DRAFT');
    const centre = await owner.privacyCentre.findUniqueOrThrow({ where: { tenantId } });
    expect(centre.isPublished).toBe(true);
    const hook = await owner.webhookEndpoint.findFirstOrThrow({ where: { tenantId } });
    expect(hook.status).toBe('DISABLED');
    expect(new URL(hook.url).hostname.endsWith('.example.test')).toBe(true);
  });

  it('is safe to run again: nothing new is created', async () => {
    const r = await seedD2Staging(owner, slug);
    expect(r.created).toEqual([]);
    expect(await owner.application.count({ where: { tenantId } })).toBe(1);
    expect(await owner.webhookEndpoint.count({ where: { tenantId } })).toBe(1);
  });

  it('refuses an unknown workspace and one without a CLIENT_ADMIN', async () => {
    await expect(seedD2Staging(owner, 'no-such-workspace')).rejects.toThrow(/no workspace/);
    const u = await seedUser(owner);
    const empty = await seedTenant(owner, u.id);
    await expect(seedD2Staging(owner, empty.slug)).rejects.toThrow(/CLIENT_ADMIN/);
  });
});
