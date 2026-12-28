/**
 * M06 dashboard API: real counts or an honest "no data" reason per section, never a placeholder.
 * Real Better Auth, Postgres (RLS) and Redis; the clock is fixed so overdue / due-this-week are exact.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createMemoryStorage } from '@dpdp/storage';
import type { OwnerClient } from '@dpdp/database/test-support';
import type { Schemas } from '@dpdp/shared-types';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { loadAuthEnv } from '../src/env.js';
import { createAuthServer, type AuthServer } from '../src/server.js';
import { ownerClient } from './support/helpers.js';
import { call, harness, seedAssessment, type Workspace } from './support/tenants.js';

let server: AuthServer;
let owner: OwnerClient;
let full: string;
let noCompliance: string;
const now = new Date('2026-12-18T10:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const at = (days: number) => new Date(now.getTime() + days * DAY);
const h = harness(
  () => server,
  () => owner,
);
const get = (a: Workspace['admin']) => call<Schemas['Dashboard']>(a, 'GET', '/api/v1/dashboard');

beforeAll(async () => {
  owner = ownerClient();
  const env = loadAuthEnv({ ...process.env, NODE_ENV: 'test', REDIS_URL: inject('redisUrl') });
  server = createAuthServer({
    env,
    storage: createMemoryStorage({ now: () => now }),
    now: () => now,
  });
  full = (await h.plan(h.allModules())).id;
  noCompliance = (await h.plan(h.allModules().filter((m) => m !== 'module.compliance'))).id;
});
afterAll(async () => {
  await server.close();
  await owner.$disconnect();
});

const task = (
  tenantId: string,
  userId: string,
  over: {
    status?: 'OPEN' | 'IN_PROGRESS' | 'BLOCKED' | 'DONE';
    dueAt?: Date | null;
    assignee?: string;
  },
) =>
  owner.task.create({
    data: {
      tenantId,
      title: 'Synthetic task',
      status: over.status ?? 'OPEN',
      dueAt: over.dueAt === undefined ? null : over.dueAt,
      createdById: userId,
      ...(over.assignee ? { assigneeUserId: over.assignee } : {}),
    },
  });

describe('a workspace with nothing yet', () => {
  it('has real zero counts where counting is meaningful, and says NO_ASSESSMENT where it is not', async () => {
    const ws = await h.workspace(full);
    const r = await get(ws.admin);
    expect(r.status).toBe(200);
    expect(r.body.generated_at).toBe(now.toISOString());
    // No assessment: no score, no zero percent, no empty control table.
    expect(r.body.readiness).toBeNull();
    expect(r.body.controls).toBeNull();
    expect(r.body.unavailable).toEqual({ readiness: 'NO_ASSESSMENT', controls: 'NO_ASSESSMENT' });
    expect(r.body.tasks).toEqual({ open_count: 0, overdue_count: 0, due_this_week_count: 0 });
    expect(r.body.members).toEqual({ active_count: 1 });
    expect(r.body.invitations).toEqual({ pending_count: 0 });
    expect(r.body.subscription).toMatchObject({ status: 'ACTIVE', trial_ends_at: null });
  });
});

describe('real figures', () => {
  it('tasks: open, overdue and due this week from the fixed clock; done tasks and other workspaces are not counted', async () => {
    const ws = await h.workspace(full);
    const other = await h.workspace(full);
    const t = (over: Parameters<typeof task>[2]) => task(ws.tenantId, ws.admin.userId, over);
    await t({ status: 'OPEN', dueAt: at(-2) }); // overdue
    await t({ status: 'IN_PROGRESS', dueAt: at(-1) }); // overdue
    await t({ status: 'BLOCKED', dueAt: at(3) }); // due this week
    await t({ status: 'OPEN', dueAt: at(6.9) }); // due this week
    await t({ status: 'OPEN', dueAt: at(7) }); // exactly a week away: next week
    await t({ status: 'OPEN', dueAt: at(30) });
    await t({ status: 'OPEN', dueAt: null });
    await t({ status: 'DONE', dueAt: at(-5) });
    await task(other.tenantId, other.admin.userId, { status: 'OPEN', dueAt: at(-1) });
    const r = await get(ws.admin);
    expect(r.body.tasks).toEqual({ open_count: 7, overdue_count: 2, due_this_week_count: 2 });
  });

  it('members and invitations: only ACTIVE members and unexpired PENDING invitations', async () => {
    const ws = await h.workspace(full);
    await ws.as('PRIVACY_OFFICER');
    await ws.as('CONSULTANT');
    const invite = (status: 'PENDING' | 'REVOKED', expiresAt: Date) =>
      owner.invitation.create({
        data: {
          tenantId: ws.tenantId,
          email: `${randomBytes(4).toString('hex')}@example.test`,
          role: 'PRIVACY_OFFICER',
          tokenHash: createHash('sha256').update(randomBytes(16)).digest('hex'),
          status,
          expiresAt,
          invitedById: ws.admin.userId,
        },
      });
    await invite('PENDING', at(3));
    await invite('PENDING', at(-1)); // lapsed
    await invite('REVOKED', at(3));
    const r = await get(ws.admin);
    expect(r.body.members).toEqual({ active_count: 3 });
    expect(r.body.invitations).toEqual({ pending_count: 1 });
  });

  it('trial end comes from the subscription as stored', async () => {
    const ws = await h.workspace(full);
    // The request context judges the subscription (TRIALING vs EXPIRED) with the real clock, not the
    // server's fixed `now`, so the stored trial end must lie ahead of the real date or the test breaks
    // as time passes. Nine days ahead of whichever clock is later keeps it in the future for both.
    const trialEnd = new Date(Math.max(Date.now(), now.getTime()) + 9 * DAY);
    await owner.subscription.updateMany({
      where: { tenantId: ws.tenantId },
      data: { status: 'TRIALING', trialEndsAt: trialEnd },
    });
    const r = await get(ws.admin);
    expect(r.body.subscription).toMatchObject({
      status: 'TRIALING',
      trial_ends_at: trialEnd.toISOString(),
    });
    expect(r.body.subscription?.plan_name).toBe('Plan (test)');
  });

  it('controls and readiness: counts by status, score from the verified share, blockers named', async () => {
    const ws = await h.workspace(full);
    const seeded = await seedAssessment(owner, ws.tenantId, ws.admin.userId, [
      'VERIFIED',
      'VERIFIED',
      'GAP',
      'UNKNOWN',
    ]);
    const r = await get(ws.admin);
    expect(r.status).toBe(200);
    expect(r.body.unavailable).toEqual({});
    expect(r.body.controls).toMatchObject({
      assessment_id: seeded.assessmentId,
      total_count: 4,
      not_applicable_approved_count: 0,
    });
    // Four controls, none missing from the by-status map, and they add up.
    const by = r.body.controls!.by_status;
    expect(Object.values(by).reduce((a, b) => a + b, 0)).toBe(4);
    expect(by.GAP).toBe(1);
    expect(by.UNKNOWN).toBe(1);
    const readiness = r.body.readiness!;
    expect(readiness.label).toBe('Readiness score, not a legal opinion');
    expect(readiness.assessment_id).toBe(seeded.assessmentId);
    expect(readiness.applicable_count).toBe(4);
    expect(readiness.ready_for_final_assessment).toBe(false);
    expect(readiness.score_percent).toBeGreaterThanOrEqual(0);
    expect(readiness.score_percent).toBeLessThanOrEqual(100);
    expect(readiness.blocker_count).toBeGreaterThanOrEqual(2);
    expect(readiness.blockers.length).toBeLessThanOrEqual(5);
    expect(readiness.blockers.map((b) => b.control_code)).toEqual(
      expect.arrayContaining(['TEST-CTL-3', 'TEST-CTL-4']),
    );
    for (const blocker of readiness.blockers) expect(blocker.reason).toEqual(expect.any(String));
  });

  it('reading never writes: no audit rows, no outbox events, no readiness snapshots', async () => {
    const ws = await h.workspace(full);
    await seedAssessment(owner, ws.tenantId, ws.admin.userId, ['GAP']);
    const count = async () => ({
      audit: await owner.auditEvent.count({ where: { tenantId: ws.tenantId } }),
      outbox: await owner.outboxEvent.count({ where: { tenantId: ws.tenantId } }),
      snapshots: await owner.readinessResult.count({ where: { tenantId: ws.tenantId } }),
    });
    const before = await count();
    await get(ws.admin);
    await get(ws.admin);
    expect(await count()).toEqual(before);
  });
});

describe('what each role may see', () => {
  it('a plan without the compliance module: those sections are NOT_IN_PLAN, the rest still work', async () => {
    const ws = await h.workspace(noCompliance);
    const r = await get(ws.admin);
    expect(r.status).toBe(200);
    expect(r.body.readiness).toBeNull();
    expect(r.body.tasks).toBeNull();
    expect(r.body.controls).toBeNull();
    expect(r.body.unavailable).toMatchObject({
      readiness: 'NOT_IN_PLAN',
      tasks: 'NOT_IN_PLAN',
      controls: 'NOT_IN_PLAN',
    });
    expect(r.body.members).toEqual({ active_count: 1 });
  });

  it('DEPARTMENT_OWNER: only own tasks and controls, no readiness, no workspace administration', async () => {
    const ws = await h.workspace(full);
    const dept = await ws.as('DEPARTMENT_OWNER');
    await task(ws.tenantId, ws.admin.userId, { dueAt: at(-1) }); // not theirs
    await task(ws.tenantId, ws.admin.userId, { dueAt: at(2), assignee: dept.userId });
    await seedAssessment(
      owner,
      ws.tenantId,
      ws.admin.userId,
      ['GAP', 'GAP', 'VERIFIED'],
      dept.userId,
    );
    const r = await get(dept);
    expect(r.status).toBe(200);
    expect(r.body.tasks).toEqual({ open_count: 1, overdue_count: 0, due_this_week_count: 1 });
    expect(r.body.controls?.total_count).toBe(1);
    expect(r.body.controls?.by_status.GAP).toBe(1);
    expect(r.body.readiness).toBeNull();
    expect(r.body.unavailable.readiness).toBe('NOT_PERMITTED');
    expect(r.body.members).toBeNull();
    expect(r.body.invitations).toBeNull();
    expect(r.body.subscription).toBeNull();
    expect(r.body.unavailable).toMatchObject({
      members: 'NOT_PERMITTED',
      invitations: 'NOT_PERMITTED',
      subscription: 'NOT_PERMITTED',
    });
  });

  it('PRIVACY_OFFICER and CONSULTANT see compliance figures; CONSULTANT does not see invitations', async () => {
    const ws = await h.workspace(full);
    await seedAssessment(owner, ws.tenantId, ws.admin.userId, ['GAP']);
    const officer = await ws.as('PRIVACY_OFFICER');
    const consultant = await ws.as('CONSULTANT');
    for (const a of [officer, consultant]) {
      const r = await get(a);
      expect(r.status).toBe(200);
      expect(r.body.readiness).not.toBeNull();
      expect(r.body.tasks).not.toBeNull();
    }
    expect((await get(consultant)).body.invitations).toBeNull();
  });

  it('requires a session in a workspace', async () => {
    const lone = await h.person('lone', false);
    const r = await call(lone, 'GET', '/api/v1/dashboard');
    expect([401, 403, 409]).toContain(r.status);
  });
});
