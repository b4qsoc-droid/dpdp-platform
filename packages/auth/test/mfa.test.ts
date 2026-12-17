/**
 * T03 (admin MFA): client admins and platform staff need an MFA-verified session.
 * Enrolment alone is not enough: a session opened before enrolment stays unverified.
 */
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
  PASSWORD,
  createTestServer,
  enrollMfa,
  ownerClient,
  selectTenant,
  signInWithTotp,
  signUpVerifiedAndSignIn,
  totp,
  uniqueEmail,
} from './support/helpers.js';

let server: AuthServer;
let owner: OwnerClient;

beforeAll(() => {
  server = createTestServer();
  owner = ownerClient();
});

afterAll(async () => {
  await server.close();
  await owner.$disconnect();
});

async function adminInNewTenant() {
  const browser = new Browser(server);
  const email = uniqueEmail('admin');
  const userId = await signUpVerifiedAndSignIn(browser, email);
  const tenant = await seedTenant(owner, userId);
  await seedSubscription(owner, tenant.id, ['module.consent']);
  await seedMembership(owner, tenant.id, userId, 'CLIENT_ADMIN');
  expect((await selectTenant(browser, tenant.id)).status).toBe(200);
  return { browser, email, userId, tenantId: tenant.id };
}

describe('client admin MFA enforcement', () => {
  it('refuses admin routes until MFA is enrolled and verified in this session', async () => {
    const { browser, tenantId } = await adminInNewTenant();
    const before = await browser.json<{ error: { code: string } }>('/api/v1/tenant/members');
    expect(before.status).toBe(403);
    expect(before.body.error.code).toBe('mfa_required');

    await enrollMfa(browser);
    // Enrolment replaces the session; tenant selection must be made again on the new session.
    expect((await selectTenant(browser, tenantId)).status).toBe(200);
    expect((await browser.json('/api/v1/tenant/members')).status).toBe(200);
  });

  it('asks for TOTP at sign-in: no session before the second factor, wrong code refused', async () => {
    const { browser, email, tenantId } = await adminInNewTenant();
    const secret = await enrollMfa(browser);
    await browser.json('/api/auth/sign-out', { body: {} });

    const fresh = new Browser(server);
    const first = await fresh.json<{ twoFactorRedirect?: boolean }>('/api/auth/sign-in/email', {
      body: { email, password: PASSWORD },
    });
    expect(first.status).toBe(200);
    expect(first.body.twoFactorRedirect).toBe(true);
    expect(fresh.sessionToken()).toBeUndefined();
    expect((await fresh.json('/api/v1/me')).status).toBe(401);

    const wrong = String((Number(totp(secret)) + 1) % 1_000_000).padStart(6, '0');
    expect(
      (await fresh.json('/api/auth/two-factor/verify-totp', { body: { code: wrong } })).status,
    ).toBe(401);
    expect(
      (await fresh.json('/api/auth/two-factor/verify-totp', { body: { code: totp(secret) } }))
        .status,
    ).toBe(200);

    expect((await selectTenant(fresh, tenantId)).status).toBe(200);
    expect((await fresh.json('/api/v1/tenant/members')).status).toBe(200);
  });

  it('keeps a session opened before enrolment unverified (no MFA by association)', async () => {
    const { browser, email, tenantId } = await adminInNewTenant();
    const other = new Browser(server);
    expect(
      (await other.json('/api/auth/sign-in/email', { body: { email, password: PASSWORD } })).status,
    ).toBe(200);
    expect((await selectTenant(other, tenantId)).status).toBe(200);

    await enrollMfa(browser);
    const res = await other.json<{ error: { code: string } }>('/api/v1/tenant/members');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('mfa_required');
  });

  it('refuses "trust this device" (MFA at every sign-in)', async () => {
    const { browser, email } = await adminInNewTenant();
    const secret = await enrollMfa(browser);
    const fresh = new Browser(server);
    await fresh.json('/api/auth/sign-in/email', { body: { email, password: PASSWORD } });
    const res = await fresh.json('/api/auth/two-factor/verify-totp', {
      body: { code: totp(secret), trustDevice: true },
    });
    expect(res.status).toBe(400);
    expect(fresh.sessionToken()).toBeUndefined();
  });

  it.each(['PRIVACY_OFFICER', 'CONSULTANT', 'AUDITOR'] as const)(
    'requires MFA for %s (product decision)',
    async (role) => {
      const browser = new Browser(server);
      const userId = await signUpVerifiedAndSignIn(browser, uniqueEmail(role.toLowerCase()));
      const tenant = await seedTenant(owner, userId);
      await seedMembership(owner, tenant.id, userId, role);
      expect((await selectTenant(browser, tenant.id)).status).toBe(200);
      const res = await browser.json<{ error: { code: string } }>('/api/v1/tenant/members');
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('mfa_required');
    },
  );

  it('keeps MFA optional for DEPARTMENT_OWNER (denied only by role, never for missing MFA)', async () => {
    const browser = new Browser(server);
    const userId = await signUpVerifiedAndSignIn(browser, uniqueEmail('dept-owner'));
    const tenant = await seedTenant(owner, userId);
    await seedMembership(owner, tenant.id, userId, 'DEPARTMENT_OWNER');
    expect((await selectTenant(browser, tenant.id)).status).toBe(200);
    const res = await browser.json<{ error: { code: string } }>('/api/v1/tenant/members');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('role_not_permitted');
  });

  it('a privacy officer with a verified MFA session can read members', async () => {
    const browser = new Browser(server);
    const userId = await signUpVerifiedAndSignIn(browser, uniqueEmail('officer'));
    const tenant = await seedTenant(owner, userId);
    await seedMembership(owner, tenant.id, userId, 'PRIVACY_OFFICER');
    await enrollMfa(browser);
    await selectTenant(browser, tenant.id);
    expect((await browser.json('/api/v1/tenant/members')).status).toBe(200);
  });
});

describe('platform operator MFA', () => {
  it('requires platform staff to be MFA-verified for the admin console', async () => {
    const browser = new Browser(server);
    const email = uniqueEmail('staff');
    const userId = await signUpVerifiedAndSignIn(browser, email);
    await seedPlatformStaff(owner, userId, 'SUPPORT');

    const before = await browser.json<{ error: { code: string } }>('/api/v1/admin/tenants');
    expect(before.status).toBe(403);
    expect(before.body.error.code).toBe('mfa_required');

    const secret = await enrollMfa(browser);
    expect((await browser.json('/api/v1/admin/tenants')).status).toBe(200);

    // And again after a fresh sign-in with TOTP.
    const fresh = new Browser(server);
    await signInWithTotp(fresh, email, secret);
    expect((await fresh.json('/api/v1/admin/tenants')).status).toBe(200);
  });
});
