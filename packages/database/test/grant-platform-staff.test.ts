/** The local-development staff grant script: idempotent, role-changing, and honest about a missing user. */
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { grantPlatformStaff } from '../scripts/grant-platform-staff.js';
import { createOwnerClient, seedUser, type OwnerClient } from '../test-support/index.js';

let owner: OwnerClient;
const url = () => inject('dbUrls').owner;

beforeAll(() => {
  owner = createOwnerClient(url());
});
afterAll(async () => {
  await owner.$disconnect();
});

describe('grantPlatformStaff', () => {
  it('grants, then updates the role and reactivates', async () => {
    const user = await seedUser(owner);
    expect(await grantPlatformStaff(url(), user.email.toUpperCase(), 'OPERATOR')).toBe('granted');
    const first = await owner.platformStaff.findUniqueOrThrow({ where: { userId: user.id } });
    expect(first.role).toBe('OPERATOR');
    expect(first.isActive).toBe(true);

    await owner.platformStaff.update({ where: { userId: user.id }, data: { isActive: false } });
    expect(await grantPlatformStaff(url(), user.email, 'SUPER_ADMIN')).toBe('updated');
    const second = await owner.platformStaff.findUniqueOrThrow({ where: { userId: user.id } });
    expect(second.id).toBe(first.id);
    expect(second.role).toBe('SUPER_ADMIN');
    expect(second.isActive).toBe(true);
  });

  it('reports a user that does not exist and creates nothing', async () => {
    const before = await owner.platformStaff.count();
    expect(await grantPlatformStaff(url(), 'nobody-here@example.test', 'SUPPORT')).toBe(
      'no_such_user',
    );
    expect(await owner.platformStaff.count()).toBe(before);
  });
});
