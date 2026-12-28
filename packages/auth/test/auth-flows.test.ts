/**
 * T03 (auth): email verification, password reset, sign-out, session expiry (idle + absolute),
 * session revocation and rate limiting, end to end through Better Auth.
 */
import { seedMembership, seedTenant, type OwnerClient } from '@dpdp/database/test-support';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthServer } from '../src/server.js';
import {
  Browser,
  PASSWORD,
  createTestServer,
  enrollMfa,
  extractUrl,
  listEmails,
  ownerClient,
  signUpVerifiedAndSignIn,
  totp,
  uniqueEmail,
  waitForEmail,
} from './support/helpers.js';

let server: AuthServer;
let owner: OwnerClient;

/** A last-activity time just beyond the configured idle timeout. */
function idleAgo(): Date {
  return new Date(Date.now() - (server.env.SESSION_IDLE_TIMEOUT_SECONDS + 60) * 1000);
}

beforeAll(() => {
  server = createTestServer();
  owner = ownerClient();
});

afterAll(async () => {
  await server.close();
  await owner.$disconnect();
});

describe('sign-up and email verification', () => {
  it('refuses sign-in until the email is verified (via the Mailpit link)', async () => {
    const browser = new Browser(server);
    const email = uniqueEmail('verify');
    const signUp = await browser.json('/api/auth/sign-up/email', {
      body: { email, password: PASSWORD, name: 'Synthetic User' },
    });
    expect(signUp.status).toBe(200);
    expect(browser.sessionToken()).toBeUndefined(); // no auto sign-in

    const early = await browser.json('/api/auth/sign-in/email', {
      body: { email, password: PASSWORD },
    });
    expect(early.status).toBe(403);
    expect((await browser.json('/api/v1/me')).status).toBe(401);

    const link = extractUrl(await waitForEmail(email, 'Verify your email'));
    expect((await browser.fetch(link.pathname + link.search)).status).toBeLessThan(400);

    const signIn = await browser.json('/api/auth/sign-in/email', {
      body: { email, password: PASSWORD },
    });
    expect(signIn.status).toBe(200);
    const me = await browser.json<{ user: { email: string }; session: { mfa_verified: boolean } }>(
      '/api/v1/me',
    );
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(email);
    expect(me.body.session.mfa_verified).toBe(false);
  });

  it('rejects a tampered verification token', async () => {
    const browser = new Browser(server);
    const email = uniqueEmail('tamper');
    await browser.json('/api/auth/sign-up/email', {
      body: { email, password: PASSWORD, name: 'Synthetic User' },
    });
    const link = extractUrl(await waitForEmail(email, 'Verify your email'));
    const token = link.searchParams.get('token')!;
    link.searchParams.set('token', `${token.slice(0, -4)}AAAA`);
    await browser.fetch(link.pathname + link.search);
    expect(
      (await browser.json('/api/auth/sign-in/email', { body: { email, password: PASSWORD } }))
        .status,
    ).toBe(403);
  });

  it('enforces the minimum password length', async () => {
    const res = await new Browser(server).json('/api/auth/sign-up/email', {
      body: { email: uniqueEmail('short'), password: 'short-pw', name: 'Synthetic User' },
    });
    expect(res.status).toBe(400);
  });
});

describe('password reset', () => {
  it('resets via the emailed token, revokes existing sessions, and the token is single-use', async () => {
    const email = uniqueEmail('reset');
    const oldBrowser = new Browser(server);
    await signUpVerifiedAndSignIn(oldBrowser, email);
    expect((await oldBrowser.json('/api/v1/me')).status).toBe(200);

    const anon = new Browser(server);
    expect((await anon.json('/api/auth/request-password-reset', { body: { email } })).status).toBe(
      200,
    );
    const link = extractUrl(await waitForEmail(email, 'Reset your'));
    expect(link.pathname).toBe('/reset-password');
    const token = link.searchParams.get('token')!;

    const newPassword = 'a-brand-new-passphrase-42';
    expect(
      (await anon.json('/api/auth/reset-password', { body: { token, newPassword } })).status,
    ).toBe(200);

    // Existing session revoked; old password rejected; new password accepted.
    expect((await oldBrowser.json('/api/v1/me')).status).toBe(401);
    expect(
      (await anon.json('/api/auth/sign-in/email', { body: { email, password: PASSWORD } })).status,
    ).toBe(401);
    expect(
      (await anon.json('/api/auth/sign-in/email', { body: { email, password: newPassword } }))
        .status,
    ).toBe(200);

    // Token reuse fails.
    expect(
      (
        await anon.json('/api/auth/reset-password', {
          body: { token, newPassword: 'yet-another-passphrase-7' },
        })
      ).status,
    ).toBe(400);
  });

  it('keeps MFA required at the next sign-in and audits the reset in each workspace, ids only', async () => {
    const email = uniqueEmail('reset-mfa');
    const browser = new Browser(server);
    const userId = await signUpVerifiedAndSignIn(browser, email);
    const secret = await enrollMfa(browser);
    const mine = [await seedTenant(owner, userId), await seedTenant(owner, userId)];
    await seedMembership(owner, mine[0]!.id, userId, 'CLIENT_ADMIN');
    await seedMembership(owner, mine[1]!.id, userId, 'PRIVACY_OFFICER');
    const audited = () =>
      owner.auditEvent.findMany({ where: { action: 'user.password_reset', targetId: userId } });

    const anon = new Browser(server);
    await anon.json('/api/auth/request-password-reset', { body: { email } });
    const token = extractUrl(await waitForEmail(email, 'Reset your')).searchParams.get('token')!;
    const newPassword = 'another-new-passphrase-58';
    expect(
      (await anon.json('/api/auth/reset-password', { body: { token, newPassword } })).status,
    ).toBe(200);
    expect((await browser.json('/api/v1/me')).status).toBe(401);

    // A wrong token changes nothing and writes no further row.
    expect(
      (
        await anon.json('/api/auth/reset-password', {
          body: { token: `${token.slice(0, -4)}AAAA`, newPassword: 'never-used-passphrase-31' },
        })
      ).status,
    ).toBe(400);
    expect(await audited()).toHaveLength(2);

    // The new password alone is not enough: the second factor is still asked, no session before it.
    const fresh = new Browser(server);
    const first = await fresh.json<{ twoFactorRedirect?: boolean }>('/api/auth/sign-in/email', {
      body: { email, password: newPassword },
    });
    expect(first.status).toBe(200);
    expect(first.body.twoFactorRedirect).toBe(true);
    expect(fresh.sessionToken()).toBeUndefined();
    expect(
      (await fresh.json('/api/auth/two-factor/verify-totp', { body: { code: totp(secret) } }))
        .status,
    ).toBe(200);
    const me = await fresh.json<{ session: { mfa_verified: boolean } }>('/api/v1/me');
    expect(me.status).toBe(200);
    expect(me.body.session.mfa_verified).toBe(true);

    // One row in each of the user's workspaces: ids and a flag, never the address, token or password.
    const rows = await audited();
    expect(rows.map((r) => r.tenantId).sort()).toEqual(mine.map((t) => t.id).sort());
    for (const row of rows) {
      expect(row).toMatchObject({
        actorType: 'USER',
        actorId: userId,
        targetType: 'user',
        metadata: { sessionsRevoked: true },
      });
      const stored = JSON.stringify(row, (_k, v: unknown) =>
        typeof v === 'bigint' ? v.toString() : v,
      );
      for (const secretValue of [email, token, newPassword])
        expect(stored).not.toContain(secretValue);
    }

    // The used token is refused and adds no row.
    expect(
      (
        await anon.json('/api/auth/reset-password', {
          body: { token, newPassword: 'third-passphrase-of-test-77' },
        })
      ).status,
    ).toBe(400);
    expect(await audited()).toHaveLength(2);
  });

  it('answers the same for unknown emails and sends nothing (no account enumeration)', async () => {
    const email = uniqueEmail('nobody');
    const res = await new Browser(server).json('/api/auth/request-password-reset', {
      body: { email },
    });
    expect(res.status).toBe(200);
    await new Promise((r) => setTimeout(r, 500));
    expect(await listEmails(email)).toEqual([]);
  });
});

describe('sign-out, revocation and expiry', () => {
  it('sign-out deletes the session server-side (a replayed cookie is refused)', async () => {
    const browser = new Browser(server);
    await signUpVerifiedAndSignIn(browser, uniqueEmail('signout'));
    const stolen = browser.clone();
    expect((await browser.json('/api/auth/sign-out', { body: {} })).status).toBe(200);
    expect((await stolen.json('/api/v1/me')).status).toBe(401);
  });

  it('revoke-other-sessions logs out other devices immediately', async () => {
    const email = uniqueEmail('revoke');
    const laptop = new Browser(server);
    await signUpVerifiedAndSignIn(laptop, email);
    const phone = new Browser(server);
    expect(
      (await phone.json('/api/auth/sign-in/email', { body: { email, password: PASSWORD } })).status,
    ).toBe(200);
    expect((await phone.json('/api/v1/me')).status).toBe(200);

    expect((await laptop.json('/api/auth/revoke-other-sessions', { body: {} })).status).toBe(200);
    expect((await phone.json('/api/v1/me')).status).toBe(401);
    expect((await laptop.json('/api/v1/me')).status).toBe(200);
  });

  it('expires idle sessions after the idle timeout (/api/v1)', async () => {
    const browser = new Browser(server);
    await signUpVerifiedAndSignIn(browser, uniqueEmail('idle'));
    const token = browser.sessionToken()!;
    await owner.session.update({ where: { token }, data: { updatedAt: idleAgo() } });
    expect((await browser.json('/api/v1/me')).status).toBe(401);
    expect(await owner.session.findUnique({ where: { token } })).toBeNull();
  });

  it('expires idle sessions on the Better Auth endpoints (/api/auth/*)', async () => {
    const browser = new Browser(server);
    await signUpVerifiedAndSignIn(browser, uniqueEmail('idle-ba'));
    const token = browser.sessionToken()!;
    expect((await browser.json('/api/auth/list-sessions')).status).toBe(200);
    await owner.session.update({ where: { token }, data: { updatedAt: idleAgo() } });
    expect((await browser.json('/api/auth/list-sessions')).status).toBe(401);
    expect(await owner.session.findUnique({ where: { token } })).toBeNull();
  });

  it('enforces the absolute session lifetime even while the session is in use', async () => {
    const browser = new Browser(server);
    await signUpVerifiedAndSignIn(browser, uniqueEmail('absolute'));
    const token = browser.sessionToken()!;
    const maxAgeMs = server.env.SESSION_MAX_AGE_SECONDS * 1000;
    await owner.session.update({
      where: { token },
      data: { createdAt: new Date(Date.now() - maxAgeMs - 60_000) },
    });
    expect((await browser.json('/api/v1/me')).status).toBe(401);
    expect(await owner.session.findUnique({ where: { token } })).toBeNull();
  });

  it('issues Better Auth sessions with the same 8-hour absolute expiry, never extended by use', async () => {
    expect(server.env.SESSION_MAX_AGE_SECONDS).toBe(8 * 60 * 60);
    const browser = new Browser(server);
    await signUpVerifiedAndSignIn(browser, uniqueEmail('fixed-expiry'));
    const token = browser.sessionToken()!;
    const initial = (await owner.session.findUnique({ where: { token } }))!;
    const lifetimeMs = initial.expiresAt.getTime() - initial.createdAt.getTime();
    expect(Math.abs(lifetimeMs - server.env.SESSION_MAX_AGE_SECONDS * 1000)).toBeLessThan(5_000);

    // Make the session look 10 minutes stale so any refresh logic would fire, then use it.
    await owner.session.update({
      where: { token },
      data: { updatedAt: new Date(Date.now() - 10 * 60 * 1000) },
    });
    expect((await browser.json('/api/auth/get-session')).status).toBe(200);
    expect((await browser.json('/api/v1/me')).status).toBe(200);
    const after = (await owner.session.findUnique({ where: { token } }))!;
    expect(after.expiresAt.getTime()).toBe(initial.expiresAt.getTime());
  });

  it('refuses a session past its expiry on /api/auth/* even when it was recently active', async () => {
    const browser = new Browser(server);
    await signUpVerifiedAndSignIn(browser, uniqueEmail('expired-ba'));
    const token = browser.sessionToken()!;
    await owner.session.update({
      where: { token },
      data: { expiresAt: new Date(Date.now() - 1000), updatedAt: new Date() },
    });
    const session = await browser.json<unknown>('/api/auth/get-session');
    expect(session.status).toBe(200);
    expect(session.body).toBeNull();
    expect((await browser.json('/api/auth/list-sessions')).status).toBe(401);
    expect((await browser.json('/api/v1/me')).status).toBe(401);
  });

  it('records activity on use without moving the absolute expiry', async () => {
    const browser = new Browser(server);
    await signUpVerifiedAndSignIn(browser, uniqueEmail('slide'));
    const token = browser.sessionToken()!;
    const stale = new Date(Date.now() - 10 * 60 * 1000);
    await owner.session.update({ where: { token }, data: { updatedAt: stale } });
    const before = (await owner.session.findUnique({ where: { token } }))!;
    expect((await browser.json('/api/v1/me')).status).toBe(200);
    const after = (await owner.session.findUnique({ where: { token } }))!;
    expect(after.updatedAt.getTime()).toBeGreaterThan(stale.getTime() + 9 * 60 * 1000);
    expect(after.expiresAt.getTime()).toBe(before.expiresAt.getTime());
  });
});

describe('rate limiting', () => {
  it('limits sign-in attempts per IP', async () => {
    const browser = new Browser(server, '203.0.113.10');
    const statuses: number[] = [];
    for (let i = 0; i < server.env.RATE_LIMIT_AUTH_PER_MINUTE + 2; i++) {
      statuses.push(
        (
          await browser.json('/api/auth/sign-in/email', {
            body: { email: uniqueEmail('rl'), password: 'wrong-password-123' },
          })
        ).status,
      );
    }
    expect(statuses.slice(0, server.env.RATE_LIMIT_AUTH_PER_MINUTE).every((s) => s === 401)).toBe(
      true,
    );
    expect(statuses.at(-1)).toBe(429);
  });

  it('limits sign-in attempts per email across many IPs', async () => {
    const email = uniqueEmail('rl-email');
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      const browser = new Browser(server, `203.0.113.${100 + i}`);
      statuses.push(
        (
          await browser.json('/api/auth/sign-in/email', {
            body: { email, password: 'wrong-password-123' },
          })
        ).status,
      );
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
  });

  it('limits password reset requests per email', async () => {
    const email = uniqueEmail('rl-reset');
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      const browser = new Browser(server, `203.0.113.${200 + i}`);
      statuses.push(
        (await browser.json('/api/auth/request-password-reset', { body: { email } })).status,
      );
    }
    expect(statuses).toEqual([200, 200, 200, 429]);
  });
});
