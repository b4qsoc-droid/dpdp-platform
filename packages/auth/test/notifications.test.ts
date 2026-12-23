/**
 * M33 notification inbox API: a member sees and marks only their OWN notifications, in their own
 * workspace, whatever their role; tenant status still applies to writes; staff under a support grant
 * have no inbox. Real Better Auth, Postgres, Redis. Synthetic @example.test identities only.
 */
import { randomUUID } from 'node:crypto';
import {
  auditSafeSuffix,
  seedMembership,
  seedPlatformStaff,
  seedTenant,
  type OwnerClient,
} from '@dpdp/database/test-support';
import type { Schemas } from '@dpdp/shared-types';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { loadAuthEnv } from '../src/env.js';
import { createAuthServer, type AuthServer } from '../src/server.js';
import {
  Browser,
  enrollMfa,
  ownerClient,
  selectTenant,
  signUpVerifiedAndSignIn,
  uniqueEmail,
} from './support/helpers.js';

type ErrorBody = Schemas['ErrorEnvelope'];
type Role = 'CLIENT_ADMIN' | 'PRIVACY_OFFICER' | 'CONSULTANT' | 'DEPARTMENT_OWNER' | 'AUDITOR';

let server: AuthServer;
let owner: OwnerClient;

interface Member {
  browser: Browser;
  userId: string;
  tenantId: string;
}

const code = (res: { body: unknown }) => (res.body as ErrorBody).error.code;

beforeAll(() => {
  owner = ownerClient();
  const env = loadAuthEnv({ ...process.env, NODE_ENV: 'test', REDIS_URL: inject('redisUrl') });
  server = createAuthServer({ env });
});

afterAll(async () => {
  await server.close();
  await owner.$disconnect();
});

async function newUser(label: string, mfa: boolean) {
  const browser = new Browser(server);
  const userId = await signUpVerifiedAndSignIn(browser, uniqueEmail(label));
  if (mfa) await enrollMfa(browser);
  return { browser, userId };
}

/** A workspace with NO subscription at all (the inbox does not depend on one). */
async function newWorkspace(status: Parameters<typeof seedTenant>[2] = 'ACTIVE') {
  const admin = await newUser('nt-admin', true);
  const tenant = await seedTenant(owner, admin.userId, status);
  await seedMembership(owner, tenant.id, admin.userId, 'CLIENT_ADMIN');
  if (status !== 'CLOSED') expect((await selectTenant(admin.browser, tenant.id)).status).toBe(200);
  return { tenantId: tenant.id, admin: { ...admin, tenantId: tenant.id } as Member };
}

async function addMember(tenantId: string, role: Role, mfa = true): Promise<Member> {
  const user = await newUser(`nt-${role.toLowerCase()}`, mfa);
  await seedMembership(owner, tenantId, user.userId, role);
  expect((await selectTenant(user.browser, tenantId)).status).toBe(200);
  return { ...user, tenantId };
}

const give = (
  tenantId: string,
  userId: string,
  over: {
    channel?: 'IN_APP' | 'EMAIL';
    templateKey?: string;
    subjectLine?: string;
    payload?: Record<string, string>;
    status?: 'QUEUED' | 'SENT' | 'FAILED';
    attempts?: number;
    lastError?: string | null;
    sentAt?: Date | null;
    dedupeKey?: string;
  } = {},
) =>
  owner.notification.create({
    data: {
      tenantId,
      channel: 'IN_APP',
      recipientUserId: userId,
      templateKey: 'trial_ending',
      subjectLine: 'Your trial ends soon',
      payload: { link: '/settings/subscription' },
      status: 'SENT',
      sentAt: new Date(),
      dedupeKey: `test:${randomUUID()}`,
      ...over,
    },
  });

const list = (m: Member, query = '') =>
  m.browser.json<Schemas['NotificationPage']>(`/api/v1/tenant/notifications${query}`);
const markRead = (m: Member, id: string) =>
  m.browser.json<Schemas['Notification']>(`/api/v1/tenant/notifications/${id}/read`, { body: {} });

describe('GET /api/v1/tenant/notifications', () => {
  it("returns only the caller's own in-app notifications, newest first, with the documented shape", async () => {
    const w = await newWorkspace();
    const other = await addMember(w.tenantId, 'PRIVACY_OFFICER');
    const first = await give(w.tenantId, w.admin.userId, {
      templateKey: 'workspace_ready',
      subjectLine: 'Your workspace is ready',
    });
    const second = await give(w.tenantId, w.admin.userId);
    await give(w.tenantId, other.userId); // someone else's
    await give(w.tenantId, w.admin.userId, {
      channel: 'EMAIL',
      status: 'QUEUED',
      sentAt: null,
      dedupeKey: `test:${randomUUID()}`,
    });

    const res = await list(w.admin);
    expect(res.status).toBe(200);
    expect(res.body.data.map((n) => n.id)).toEqual([second.id, first.id]);
    expect(res.body.next_cursor).toBeNull();
    expect(Object.keys(res.body.data[0]!).sort()).toEqual([
      'attempts',
      'channel',
      'created_at',
      'id',
      'last_error',
      'link',
      'read_at',
      'sent_at',
      'status',
      'template_key',
      'title',
    ]);
    expect(res.body.data[1]).toMatchObject({
      channel: 'IN_APP',
      template_key: 'workspace_ready',
      title: 'Your workspace is ready',
      status: 'SENT',
      read_at: null,
      link: '/settings/subscription',
    });
    expect(JSON.stringify(res.body)).not.toContain(w.admin.userId); // no recipient id in the answer
    expect((await list(other)).body.data).toHaveLength(1);
  });

  it('channel=EMAIL shows the delivery history: status, attempts, error code, sent time', async () => {
    const w = await newWorkspace();
    await give(w.tenantId, w.admin.userId, {
      channel: 'EMAIL',
      status: 'FAILED',
      attempts: 3,
      lastError: 'smtp_unreachable',
      sentAt: null,
      dedupeKey: `test:${randomUUID()}`,
    });
    await give(w.tenantId, w.admin.userId, {
      channel: 'EMAIL',
      status: 'SENT',
      attempts: 1,
      dedupeKey: `test:${randomUUID()}`,
    });
    const res = await list(w.admin, '?channel=EMAIL');
    expect(res.status).toBe(200);
    expect(
      res.body.data.map((n) => [n.status, n.attempts, n.last_error, n.sent_at !== null]),
    ).toEqual([
      ['SENT', 1, null, true],
      ['FAILED', 3, 'smtp_unreachable', false],
    ]);
    expect((await list(w.admin)).body.data).toHaveLength(0); // the default channel is IN_APP
  });

  it('paginates with a cursor and filters unread', async () => {
    const w = await newWorkspace();
    const made = [];
    for (let i = 0; i < 5; i++) made.push(await give(w.tenantId, w.admin.userId));
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 10; i++) {
      const page: Awaited<ReturnType<typeof list>> = await list(
        w.admin,
        `?limit=2${cursor ? `&cursor=${cursor}` : ''}`,
      );
      expect(page.body.data.length).toBeLessThanOrEqual(2);
      seen.push(...page.body.data.map((n) => n.id));
      cursor = page.body.next_cursor;
      if (!cursor) break;
    }
    expect(seen).toEqual(made.map((m) => m.id).reverse());
    await markRead(w.admin, made[4]!.id);
    const unread = await list(w.admin, '?unread=true');
    expect(unread.body.data.map((n) => n.id)).toEqual(
      made
        .slice(0, 4)
        .map((m) => m.id)
        .reverse(),
    );
  });

  it('rejects a bad channel, unread, limit or cursor with 400', async () => {
    const w = await newWorkspace();
    for (const q of [
      '?channel=SMS',
      '?unread=maybe',
      '?limit=0',
      '?limit=101',
      '?cursor=not-a-uuid',
    ]) {
      const res = await list(w.admin, q);
      expect([res.status, code(res)], q).toEqual([400, 'invalid_query']);
    }
  });

  it('every member role has an inbox, whatever their module grants; MFA roles still need MFA', async () => {
    const w = await newWorkspace();
    for (const role of ['PRIVACY_OFFICER', 'CONSULTANT', 'DEPARTMENT_OWNER', 'AUDITOR'] as const) {
      const m = await addMember(w.tenantId, role, role !== 'DEPARTMENT_OWNER');
      await give(w.tenantId, m.userId);
      const res = await list(m);
      expect([res.status, res.body.data?.length], role).toEqual([200, 1]);
    }
    // An AUDITOR whose session has no MFA is refused like everywhere else.
    const noMfa = await newUser('nt-nomfa', false);
    await seedMembership(owner, w.tenantId, noMfa.userId, 'AUDITOR');
    await selectTenant(noMfa.browser, w.tenantId);
    const refused = await noMfa.browser.json('/api/v1/tenant/notifications');
    expect([refused.status, code(refused)]).toEqual([403, 'mfa_required']);
  });

  it('is 401 without a session and unaffected by an expired or missing subscription', async () => {
    const w = await newWorkspace(); // no subscription at all
    await give(w.tenantId, w.admin.userId);
    expect((await new Browser(server).json('/api/v1/tenant/notifications')).status).toBe(401);
    expect((await list(w.admin)).status).toBe(200);
  });
});

describe('POST /api/v1/tenant/notifications/{id}/read', () => {
  it("marks the caller's notification read, idempotently", async () => {
    const w = await newWorkspace();
    const n = await give(w.tenantId, w.admin.userId);
    const first = await markRead(w.admin, n.id);
    expect(first.status).toBe(200);
    expect(first.body.read_at).not.toBeNull();
    const again = await markRead(w.admin, n.id);
    expect(again.body.read_at).toBe(first.body.read_at);
    expect(
      (await owner.notification.findUniqueOrThrow({ where: { id: n.id } })).readAt,
    ).not.toBeNull();
  });

  it("another tenant's admin gets 404 for a notification of this tenant, and changes nothing", async () => {
    const a = await newWorkspace();
    const b = await newWorkspace();
    const n = await give(a.tenantId, a.admin.userId);
    const res = await markRead(b.admin, n.id);
    expect([res.status, code(res)]).toEqual([404, 'not_found']);
    expect((await owner.notification.findUniqueOrThrow({ where: { id: n.id } })).readAt).toBeNull();
    expect((await list(b.admin)).body.data).toEqual([]);
    // Not even the id of a notification in B's own tenant that belongs to A's user gets through.
    const crossRow = await give(b.tenantId, a.admin.userId);
    expect((await markRead(b.admin, crossRow.id)).status).toBe(404);
  });

  it("a colleague in the same workspace gets 404 for someone else's notification", async () => {
    const w = await newWorkspace();
    const colleague = await addMember(w.tenantId, 'PRIVACY_OFFICER');
    const n = await give(w.tenantId, w.admin.userId);
    expect((await markRead(colleague, n.id)).status).toBe(404);
    expect((await owner.notification.findUniqueOrThrow({ where: { id: n.id } })).readAt).toBeNull();
    for (const bad of ['not-a-uuid', randomUUID()])
      expect((await markRead(w.admin, bad)).status).toBe(404);
  });

  it('works for an expired subscription, but a suspended workspace refuses writes', async () => {
    const plan = await owner.plan.create({
      data: { code: `P-${auditSafeSuffix()}`, name: 'Test', isActive: false },
    });
    const w = await newWorkspace();
    await owner.subscription.create({
      data: {
        tenantId: w.tenantId,
        planId: plan.id,
        status: 'ACTIVE',
        startsAt: new Date(Date.now() - 864e5),
        currentPeriodEnd: new Date(Date.now() - 1000),
      },
    });
    const n = await give(w.tenantId, w.admin.userId);
    expect((await markRead(w.admin, n.id)).status).toBe(200); // not a 402

    const m = await give(w.tenantId, w.admin.userId);
    await owner.tenant.update({ where: { id: w.tenantId }, data: { status: 'SUSPENDED' } });
    expect((await list(w.admin)).status).toBe(200); // reads stay open
    const res = await markRead(w.admin, m.id);
    expect([res.status, code(res)]).toEqual([403, 'tenant_suspended']);
  });
});

describe('platform staff under a support grant have no inbox', () => {
  it('GET and POST are refused for staff even when notifications exist for their user id', async () => {
    const w = await newWorkspace();
    const staff = await newUser('nt-staff', true);
    await seedPlatformStaff(owner, staff.userId, 'SUPPORT');
    const now = new Date();
    await owner.supportAccessGrant.create({
      data: {
        tenantId: w.tenantId,
        staffUserId: staff.userId,
        reason: 'synthetic reason text',
        requestedDurationMinutes: 30,
        status: 'APPROVED',
        decidedById: w.admin.userId,
        decidedAt: now,
        startsAt: now,
        expiresAt: new Date(now.getTime() + 30 * 60_000),
      },
    });
    expect((await selectTenant(staff.browser, w.tenantId)).status).toBe(200);
    const n = await give(w.tenantId, staff.userId, {
      channel: 'EMAIL',
      status: 'QUEUED',
      sentAt: null,
    });
    const listed = await staff.browser.json('/api/v1/tenant/notifications');
    expect([listed.status, code(listed)]).toEqual([403, 'role_not_permitted']);
    const read = await staff.browser.json(`/api/v1/tenant/notifications/${n.id}/read`, {
      body: {},
    });
    expect([read.status, code(read)]).toEqual([403, 'role_not_permitted']);
  });
});

describe('links', () => {
  it('only a path inside the application is returned as a link', async () => {
    const w = await newWorkspace();
    const bad = [
      'https://evil.example.test/x',
      '//evil.example.test',
      '/a/../b',
      'javascript:alert(1)',
      '/ok path',
    ];
    for (const link of bad) await give(w.tenantId, w.admin.userId, { payload: { link } });
    await give(w.tenantId, w.admin.userId, { payload: { link: '/settings/support-access' } });
    await give(w.tenantId, w.admin.userId, { payload: {} });
    const links = (await list(w.admin)).body.data.map((n) => n.link);
    expect(links.filter((l) => l !== null)).toEqual(['/settings/support-access']);
  });
});
