/**
 * M02 client onboarding: workspace provisioning (T01), terms, invitations, isolation, audit and
 * outbox. Real Better Auth, Postgres and Redis; invitation mail is captured AND delivered to Mailpit.
 * Synthetic @example.test identities only.
 *
 * Tests run in order and share fixtures. The "old terms" test comes last because it publishes a
 * newer terms version, which invalidates every earlier acceptance.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { sha256Hex } from '@dpdp/crypto';
import { seedMembership, type OwnerClient } from '@dpdp/database/test-support';
import type { Schemas } from '@dpdp/shared-types';
import { afterAll, beforeAll, describe, expect, it, inject } from 'vitest';
import type { SeedDefaultControls } from '../src/default-controls.js';
import { loadAuthEnv } from '../src/env.js';
import { requireCurrentTermsAccepted } from '../src/terms.js';
import { SmtpMailer, type MailMessage, type Mailer } from '../src/mailer.js';
import { createAuthServer, type AuthServer } from '../src/server.js';
import {
  Browser,
  enrollMfa,
  ownerClient,
  selectTenant,
  signUpVerifiedAndSignIn,
  uniqueEmail,
  waitForEmail,
} from './support/helpers.js';

type ErrorBody = Schemas['ErrorEnvelope'];
type CreateTenantResponse = Schemas['CreateTenantResponse'];

class CapturingMailer implements Mailer {
  readonly sent: MailMessage[] = [];
  constructor(private readonly inner: Mailer) {}
  async send(message: MailMessage): Promise<void> {
    this.sent.push(message);
    await this.inner.send(message);
  }
  /** Raw token from the newest invitation email to `to`. */
  inviteToken(to: string, which: 'latest' | 'first' = 'latest'): string {
    const mails = this.sent.filter((m) => m.to === to && m.subject.includes('invited'));
    const mail = which === 'latest' ? mails.at(-1) : mails.at(0);
    if (!mail) throw new Error(`no invitation email captured for ${to}`);
    const url = /(https?:\/\/\S+)/.exec(mail.text)?.[1];
    return new URL(url!).searchParams.get('token')!;
  }
}

const failingMailer: Mailer = {
  async send() {
    throw new Error('smtp down for ada@example.test');
  },
};

let server: AuthServer;
let faultyServer: AuthServer;
let smtp: SmtpMailer;
let mailer: CapturingMailer;
let owner: OwnerClient;
let faultyHook: SeedDefaultControls;

let trialPlanId: string;
let docs: { tos: string; dpa: string; privacy: string };

interface Actor {
  browser: Browser;
  userId: string;
  email: string;
}
interface Admin extends Actor {
  tenantId: string;
}

const slug = () => `org-${randomBytes(5).toString('hex')}`;
/** The DPA a client must name to create a workspace. Tests that publish a newer DPA update it. */
let currentDpaId: string;
const tenantBody = (over: Record<string, unknown> = {}) => ({
  name: 'Synthetic Org',
  slug: slug(),
  provisioning_key: randomUUID(),
  accept_dpa_document_id: currentDpaId,
  ...over,
});
const code = (res: { body: unknown }) => (res.body as ErrorBody).error.code;

async function newUser(label: string): Promise<Actor> {
  const browser = new Browser(server);
  const email = uniqueEmail(label);
  const userId = await signUpVerifiedAndSignIn(browser, email);
  return { browser, userId, email };
}

/** Accepts every user-scoped agreement at its current version. */
async function acceptCurrentTerms(actor: Actor): Promise<void> {
  const current =
    await actor.browser.json<Schemas['CurrentTermsResponse']>('/api/v1/terms/current');
  const ids = current.body.data
    .filter((d) => d.acceptance_scope === 'USER')
    .map((d) => d.agreement_document_id);
  const res = await actor.browser.json('/api/v1/terms/accept', {
    body: { agreement_document_ids: ids },
  });
  expect(res.status).toBe(200);
}

async function newAdmin(label: string): Promise<Admin> {
  const user = await newUser(label);
  await acceptCurrentTerms(user);
  const created = await user.browser.json<CreateTenantResponse>('/api/v1/tenants', {
    body: tenantBody(),
  });
  expect(created.status).toBe(201);
  await enrollMfa(user.browser);
  expect((await selectTenant(user.browser, created.body.tenant.id)).status).toBe(200);
  return { ...user, tenantId: created.body.tenant.id };
}

/** The same logged-in session, talking to another server instance. */
function onServer(actor: Actor, other: AuthServer): Browser {
  const browser = new Browser(other, actor.browser.ip);
  for (const [k, v] of actor.browser.cookies) browser.cookies.set(k, v);
  return browser;
}

const invite = (admin: Actor, body: Record<string, unknown>) =>
  admin.browser.json<Schemas['Invitation']>('/api/v1/users/invite', { body });
const accept = (actor: Actor, token: string) =>
  actor.browser.json<Schemas['AcceptInvitationResponse']>('/api/v1/invitations/accept', {
    body: { token },
  });

/** Invites `invitee` as `role` and has them accept; returns their membership id. */
async function joinAs(admin: Admin, invitee: Actor, role: string, scopes?: unknown[]) {
  const res = await invite(admin, { email: invitee.email, role, ...(scopes ? { scopes } : {}) });
  expect(res.status).toBe(201);
  const accepted = await accept(invitee, mailer.inviteToken(invitee.email));
  expect(accepted.status).toBe(200);
  return accepted.body.membership_id;
}

beforeAll(async () => {
  owner = ownerClient();
  const env = loadAuthEnv({ ...process.env, NODE_ENV: 'test', REDIS_URL: inject('redisUrl') });
  smtp = new SmtpMailer(env);
  mailer = new CapturingMailer(smtp);
  server = createAuthServer({ env, mailer });
  faultyHook = async () => {
    throw new Error('default controls hook failed');
  };
  faultyServer = createAuthServer({
    env,
    mailer: failingMailer,
    seedDefaultControls: (db, tenant) => faultyHook(db, tenant),
  });

  // Reference data the platform operator would normally maintain (synthetic, test-only).
  const suffix = randomBytes(4).toString('hex');
  trialPlanId = (
    await owner.plan.create({
      data: {
        code: `TRIAL-${suffix}`,
        name: 'Trial (test)',
        isTrial: true,
        trialDays: 14,
        // A generous seat limit: these tests invite many people. Limits are tested in entitlements.test.ts.
        entitlements: { create: [{ featureKey: 'limit.users', enabled: true, limitValue: 500 }] },
      },
    })
  ).id;
  const past = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const doc = async (
    type: 'TERMS_OF_SERVICE' | 'DATA_PROCESSING_AGREEMENT' | 'PLATFORM_PRIVACY_NOTICE',
  ) =>
    (
      await owner.agreementDocument.create({
        data: {
          type,
          version: 'test-1',
          title: `${type} (test v1)`,
          body: `${type}:test-1`,
          contentHash: sha256Hex(`${type}:test-1`),
          effectiveAt: past,
        },
      })
    ).id;
  docs = {
    tos: await doc('TERMS_OF_SERVICE'),
    dpa: await doc('DATA_PROCESSING_AGREEMENT'),
    privacy: await doc('PLATFORM_PRIVACY_NOTICE'),
  };
  currentDpaId = docs.dpa;
});

afterAll(async () => {
  await server.close();
  await faultyServer.close();
  smtp.close();
  await owner.$disconnect();
});

// ---------------------------------------------------------------------------------------

describe('GET /api/v1/terms/current and POST /api/v1/terms/accept', () => {
  it('lists the current versions with per-user acceptance, and needs a session', async () => {
    expect((await new Browser(server).json('/api/v1/terms/current')).status).toBe(401);

    const user = await newUser('terms');
    const before =
      await user.browser.json<Schemas['CurrentTermsResponse']>('/api/v1/terms/current');
    expect(before.status).toBe(200);
    const byType = new Map(before.body.data.map((d) => [d.type, d]));
    expect(byType.get('TERMS_OF_SERVICE')).toMatchObject({
      agreement_document_id: docs.tos,
      version: 'test-1',
      acceptance_scope: 'USER',
      accepted: false,
      accepted_at: null,
    });
    expect(byType.get('PLATFORM_PRIVACY_NOTICE')).toMatchObject({
      agreement_document_id: docs.privacy,
      acceptance_scope: 'USER',
      accepted: false,
    });
    expect(byType.get('DATA_PROCESSING_AGREEMENT')).toMatchObject({
      agreement_document_id: docs.dpa,
      acceptance_scope: 'WORKSPACE',
      accepted: false,
    });
    expect(byType.get('TERMS_OF_SERVICE')!.content_hash).toBe(sha256Hex('TERMS_OF_SERVICE:test-1'));
  });

  it('records acceptance of current versions, idempotently, with pseudonymous hashes only', async () => {
    const user = await newUser('terms-ok');
    const first = await user.browser.json<Schemas['AcceptTermsResponse']>('/api/v1/terms/accept', {
      body: { agreement_document_ids: [docs.tos, docs.privacy] },
    });
    expect(first.status).toBe(200);
    expect(first.body.data.map((d) => d.agreement_document_id).sort()).toEqual(
      [docs.tos, docs.privacy].sort(),
    );

    const again = await user.browser.json<Schemas['AcceptTermsResponse']>('/api/v1/terms/accept', {
      body: { agreement_document_ids: [docs.tos, docs.tos] },
    });
    expect(again.status).toBe(200);
    expect(again.body.data).toHaveLength(1);
    expect(again.body.data[0]!.accepted_at).toBe(
      first.body.data.find((d) => d.agreement_document_id === docs.tos)!.accepted_at,
    );

    const rows = await owner.termsAcceptance.findMany({ where: { userId: user.userId } });
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(r.ipHash).toMatch(/^[0-9a-f]{64}$/);
      expect(r.userAgentHash).toMatch(/^[0-9a-f]{64}$/);
    }
    const current =
      await user.browser.json<Schemas['CurrentTermsResponse']>('/api/v1/terms/current');
    expect(current.body.data.find((d) => d.type === 'TERMS_OF_SERVICE')!.accepted).toBe(true);
    expect(current.body.data.find((d) => d.type === 'DATA_PROCESSING_AGREEMENT')!.accepted).toBe(
      false,
    );
  });

  it('refuses unknown ids and workspace-scoped agreements, recording nothing', async () => {
    const user = await newUser('terms-bad');
    const post = (ids: string[]) =>
      user.browser.json('/api/v1/terms/accept', { body: { agreement_document_ids: ids } });

    const unknown = await post([docs.tos, randomUUID()]);
    expect(unknown.status).toBe(422);
    expect(code(unknown)).toBe('agreement_not_current');

    const dpa = await post([docs.tos, docs.dpa]);
    expect(dpa.status).toBe(422);
    expect(code(dpa)).toBe('agreement_not_user_acceptable');

    expect(await owner.termsAcceptance.count({ where: { userId: user.userId } })).toBe(0);
    expect((await post([])).status).toBe(400);
    expect(
      (await user.browser.json('/api/v1/terms/accept', { body: { ids: [docs.tos] } })).status,
    ).toBe(400);
    // (the router validates the body before authenticating, so the body must be valid here)
    expect(
      (
        await new Browser(server).json('/api/v1/terms/accept', {
          body: { agreement_document_ids: [docs.tos] },
        })
      ).status,
    ).toBe(401);
  });
});

// ---------------------------------------------------------------------------------------

describe('T01: POST /api/v1/tenants provisions one workspace, atomically', () => {
  it('two users create two separate, fully provisioned workspaces', async () => {
    const [a, b] = await Promise.all([newUser('t01-a'), newUser('t01-b')]);
    await acceptCurrentTerms(a);
    await acceptCurrentTerms(b);
    const bodyA = tenantBody({ name: 'Org A' });
    const bodyB = tenantBody({ name: 'Org B' });
    const [resA, resB] = await Promise.all([
      a.browser.json<CreateTenantResponse>('/api/v1/tenants', { body: bodyA }),
      b.browser.json<CreateTenantResponse>('/api/v1/tenants', { body: bodyB }),
    ]);
    expect(resA.status).toBe(201);
    expect(resB.status).toBe(201);
    expect(resA.body.tenant.id).not.toBe(resB.body.tenant.id);

    for (const [res, user, body] of [
      [resA, a, bodyA],
      [resB, b, bodyB],
    ] as const) {
      const tenantId = res.body.tenant.id;
      const tenant = await owner.tenant.findUniqueOrThrow({ where: { id: tenantId } });
      expect(tenant).toMatchObject({
        slug: body.slug,
        name: body.name,
        status: 'PROVISIONED',
        provisioningKey: body.provisioning_key,
        createdById: user.userId,
      });
      // Server-chosen id, a UUIDv7 (version nibble 7).
      expect(tenantId[14]).toBe('7');

      const memberships = await owner.membership.findMany({ where: { tenantId } });
      expect(memberships).toHaveLength(1);
      expect(memberships[0]).toMatchObject({
        userId: user.userId,
        role: 'CLIENT_ADMIN',
        status: 'ACTIVE',
      });
      expect(res.body.membership).toEqual({ id: memberships[0]!.id, role: 'CLIENT_ADMIN' });

      const agreements = await owner.tenantAgreement.findMany({ where: { tenantId } });
      expect(agreements).toHaveLength(1);
      expect(agreements[0]).toMatchObject({
        agreementDocumentId: docs.dpa,
        acceptedById: user.userId,
      });

      const subs = await owner.subscription.findMany({ where: { tenantId } });
      expect(subs).toHaveLength(1);
      expect(subs[0]).toMatchObject({ status: 'TRIALING', planId: trialPlanId });
      expect(subs[0]!.trialEndsAt!.getTime() - subs[0]!.startsAt.getTime()).toBe(
        14 * 24 * 60 * 60 * 1000,
      );
      expect(res.body.subscription).toMatchObject({
        id: subs[0]!.id,
        status: 'TRIALING',
        trial_ends_at: subs[0]!.trialEndsAt!.toISOString(),
      });

      // The hook creates nothing yet: no invented controls.
      expect(await owner.control.count({ where: { tenantId } })).toBe(0);
    }
  });

  it('the creator can then select the workspace as its CLIENT_ADMIN', async () => {
    const admin = await newAdmin('t01-select');
    const me = await admin.browser.json<Schemas['MeResponse']>('/api/v1/me');
    expect(me.body.memberships).toEqual([
      expect.objectContaining({
        tenant_id: admin.tenantId,
        role: 'CLIENT_ADMIN',
        tenant_status: 'PROVISIONED',
      }),
    ]);
    expect(me.body.session.active_tenant_id).toBe(admin.tenantId);
    expect((await admin.browser.json('/api/v1/tenant/members')).status).toBe(200);
  });

  it('repeating the same request returns the same workspace with 200 and creates nothing new', async () => {
    const user = await newUser('t01-repeat');
    await acceptCurrentTerms(user);
    const body = tenantBody();
    const first = await user.browser.json<CreateTenantResponse>('/api/v1/tenants', { body });
    const second = await user.browser.json<CreateTenantResponse>('/api/v1/tenants', { body });
    const third = await user.browser.json<CreateTenantResponse>('/api/v1/tenants', { body });
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(third.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(third.body).toEqual(first.body);

    const tenantId = first.body.tenant.id;
    expect(await owner.tenant.count({ where: { provisioningKey: body.provisioning_key } })).toBe(1);
    expect(await owner.membership.count({ where: { tenantId } })).toBe(1);
    expect(await owner.subscription.count({ where: { tenantId } })).toBe(1);
    expect(await owner.tenantAgreement.count({ where: { tenantId } })).toBe(1);
    expect(await owner.auditEvent.count({ where: { tenantId, action: 'tenant.created' } })).toBe(1);
    expect(
      await owner.outboxEvent.count({ where: { tenantId, eventType: 'tenant.created' } }),
    ).toBe(1);
  });

  it('the same key with different details still returns the original workspace', async () => {
    const user = await newUser('t01-replay-body');
    await acceptCurrentTerms(user);
    const body = tenantBody({ name: 'First name' });
    const first = await user.browser.json<CreateTenantResponse>('/api/v1/tenants', { body });
    const replay = await user.browser.json<CreateTenantResponse>('/api/v1/tenants', {
      body: { ...body, name: 'Other name', slug: slug() },
    });
    expect(replay.status).toBe(200);
    expect(replay.body.tenant).toMatchObject({
      id: first.body.tenant.id,
      name: 'First name',
      slug: body.slug,
    });
  });

  it('parallel duplicate requests create exactly one workspace', async () => {
    const user = await newUser('t01-parallel');
    await acceptCurrentTerms(user);
    const body = tenantBody();
    const results = await Promise.all(
      Array.from({ length: 3 }, () =>
        user.browser.json<CreateTenantResponse>('/api/v1/tenants', { body }),
      ),
    );
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 200, 201]);
    const ids = new Set(results.map((r) => r.body.tenant.id));
    expect(ids.size).toBe(1);

    const tenantId = [...ids][0]!;
    expect(await owner.tenant.count({ where: { provisioningKey: body.provisioning_key } })).toBe(1);
    expect(await owner.tenant.count({ where: { slug: body.slug } })).toBe(1);
    expect(await owner.membership.count({ where: { userId: user.userId } })).toBe(1);
    expect(await owner.subscription.count({ where: { tenantId } })).toBe(1);
    expect(await owner.tenantAgreement.count({ where: { tenantId } })).toBe(1);
    expect(
      await owner.outboxEvent.count({ where: { tenantId, eventType: 'tenant.created' } }),
    ).toBe(1);
  });

  it('the same key from a different user is a 409 and creates nothing', async () => {
    const [a, b] = await Promise.all([newUser('t01-key-a'), newUser('t01-key-b')]);
    await acceptCurrentTerms(a);
    await acceptCurrentTerms(b);
    const key = randomUUID();
    const first = await a.browser.json<CreateTenantResponse>('/api/v1/tenants', {
      body: tenantBody({ provisioning_key: key }),
    });
    expect(first.status).toBe(201);
    const other = await b.browser.json('/api/v1/tenants', {
      body: tenantBody({ provisioning_key: key }),
    });
    expect(other.status).toBe(409);
    expect(code(other)).toBe('provisioning_key_conflict');
    expect(await owner.membership.count({ where: { userId: b.userId } })).toBe(0);
    expect(await owner.tenant.count({ where: { provisioningKey: key } })).toBe(1);
  });

  it('parallel requests with one key from two users: one wins, one gets 409', async () => {
    const [a, b] = await Promise.all([newUser('t01-race-a'), newUser('t01-race-b')]);
    await acceptCurrentTerms(a);
    await acceptCurrentTerms(b);
    const key = randomUUID();
    const results = await Promise.all([
      a.browser.json('/api/v1/tenants', { body: tenantBody({ provisioning_key: key }) }),
      b.browser.json('/api/v1/tenants', { body: tenantBody({ provisioning_key: key }) }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.status === 409)).toBeDefined();
    expect(code(results.find((r) => r.status === 409)!)).toBe('provisioning_key_conflict');
    expect(await owner.tenant.count({ where: { provisioningKey: key } })).toBe(1);
  });

  it('parallel requests for one slug with different keys: one wins, one gets slug_taken', async () => {
    const [a, b] = await Promise.all([newUser('t01-slug-a'), newUser('t01-slug-b')]);
    await acceptCurrentTerms(a);
    await acceptCurrentTerms(b);
    const taken = slug();
    const results = await Promise.all([
      a.browser.json('/api/v1/tenants', { body: tenantBody({ slug: taken }) }),
      b.browser.json('/api/v1/tenants', { body: tenantBody({ slug: taken }) }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(code(results.find((r) => r.status === 409)!)).toBe('slug_taken');
    expect(await owner.tenant.count({ where: { slug: taken } })).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------

describe('POST /api/v1/tenants refusals leave nothing behind', () => {
  const noRows = async (key: string, userId: string) => {
    expect(await owner.tenant.count({ where: { provisioningKey: key } })).toBe(0);
    expect(await owner.membership.count({ where: { userId } })).toBe(0);
  };

  it('is 401 without a session and 403 from a foreign origin', async () => {
    expect((await new Browser(server).json('/api/v1/tenants', { body: tenantBody() })).status).toBe(
      401,
    );
    const user = await newUser('refuse-origin');
    await acceptCurrentTerms(user);
    const res = await user.browser.json('/api/v1/tenants', {
      body: tenantBody(),
      origin: 'https://evil.example',
    });
    expect(res.status).toBe(403);
    expect(code(res)).toBe('invalid_origin');
  });

  it('refuses an unverified email', async () => {
    const user = await newUser('refuse-unverified');
    await acceptCurrentTerms(user);
    await owner.user.update({ where: { id: user.userId }, data: { emailVerified: false } });
    const body = tenantBody();
    const res = await user.browser.json('/api/v1/tenants', { body });
    expect(res.status).toBe(403);
    expect(code(res)).toBe('email_not_verified');
    await noRows(body.provisioning_key, user.userId);
  });

  it('refuses when no terms, or only some of them, have been accepted', async () => {
    const user = await newUser('refuse-terms');
    const body = tenantBody();
    const none = await user.browser.json('/api/v1/tenants', { body });
    expect(none.status).toBe(403);
    expect(code(none)).toBe('terms_not_accepted');

    // Terms of service alone are not enough: the privacy notice is required too.
    await user.browser.json('/api/v1/terms/accept', {
      body: { agreement_document_ids: [docs.tos] },
    });
    const partial = await user.browser.json('/api/v1/tenants', { body });
    expect(partial.status).toBe(403);
    expect(code(partial)).toBe('terms_not_accepted');
    await noRows(body.provisioning_key, user.userId);

    // Once everything is accepted the very same request succeeds: the key was not consumed.
    await user.browser.json('/api/v1/terms/accept', {
      body: { agreement_document_ids: [docs.privacy] },
    });
    expect((await user.browser.json('/api/v1/tenants', { body })).status).toBe(201);
  });

  it('refuses a duplicate slug, rolls back, and does not consume the provisioning key', async () => {
    const [a, b] = await Promise.all([newUser('refuse-slug-a'), newUser('refuse-slug-b')]);
    await acceptCurrentTerms(a);
    await acceptCurrentTerms(b);
    const taken = tenantBody();
    expect((await a.browser.json('/api/v1/tenants', { body: taken })).status).toBe(201);

    const clash = tenantBody({ slug: taken.slug });
    const res = await b.browser.json('/api/v1/tenants', { body: clash });
    expect(res.status).toBe(409);
    expect(code(res)).toBe('slug_taken');
    await noRows(clash.provisioning_key, b.userId);
    expect(await owner.tenantAgreement.count({ where: { acceptedById: b.userId } })).toBe(0);

    const retry = await b.browser.json('/api/v1/tenants', {
      body: { ...clash, slug: slug() },
    });
    expect(retry.status).toBe(201);
  });

  it('refuses reserved slugs, malformed input and any tenant_id in the body', async () => {
    const user = await newUser('refuse-input');
    await acceptCurrentTerms(user);
    const post = (body: unknown) => user.browser.json('/api/v1/tenants', { body });
    const reserved = await post(tenantBody({ slug: 'admin' }));
    expect(reserved.status).toBe(422);
    expect(code(reserved)).toBe('slug_reserved');
    for (const bad of [
      { slug: 'UPPER-case' },
      { slug: 'a' },
      { slug: '-lead' },
      { slug: 'double--dash' },
      { slug: 'x'.repeat(41) },
      { name: 'x' },
      { name: 'y'.repeat(121) },
      { name: 'bad\u0000name' },
      { provisioning_key: 'short' },
      { provisioning_key: 'has spaces in it' },
      { tenant_id: randomUUID() },
      { id: randomUUID() },
      { status: 'ACTIVE' },
    ]) {
      const res = await post(tenantBody(bad));
      expect(res.status, JSON.stringify(Object.keys(bad))).toBe(400);
    }
    expect((await post({ name: 'Only name' })).status).toBe(400);
    expect(await owner.membership.count({ where: { userId: user.userId } })).toBe(0);
  });

  it('is atomic: when the default-controls hook fails the whole workspace is rolled back', async () => {
    const user = await newUser('refuse-hook');
    await acceptCurrentTerms(user);
    const body = tenantBody();
    const browser = onServer(user, faultyServer);
    const failed = await browser.json('/api/v1/tenants', { body });
    expect(failed.status).toBe(500);
    await noRows(body.provisioning_key, user.userId);
    expect(await owner.tenant.count({ where: { slug: body.slug } })).toBe(0);
    expect(await owner.tenantAgreement.count({ where: { acceptedById: user.userId } })).toBe(0);

    // The hook runs inside the transaction, receives the new tenant, and its count is recorded.
    const seen: string[] = [];
    faultyHook = async (db, tenant) => {
      seen.push(tenant.id);
      expect(await db.tenant.count({ where: { id: tenant.id } })).toBe(1);
      return 3;
    };
    const ok = await browser.json<CreateTenantResponse>('/api/v1/tenants', { body });
    expect(ok.status).toBe(201);
    expect(seen).toEqual([ok.body.tenant.id]);
    const outbox = await owner.outboxEvent.findFirstOrThrow({
      where: { tenantId: ok.body.tenant.id, eventType: 'tenant.created' },
    });
    expect((outbox.payload as { data: Record<string, unknown> }).data.default_controls_seeded).toBe(
      3,
    );
  });

  it('refuses (503) when the trial plan is missing, ambiguous or has no trial length', async () => {
    // Each attempt uses its own user: a plan failure counts against the 3-per-24h quota.
    const attempt = async (expectedCode: string) => {
      const u = await newUser('refuse-plan-n');
      await acceptCurrentTerms(u);
      const body = tenantBody();
      const res = await u.browser.json('/api/v1/tenants', { body });
      expect(res.status).toBe(503);
      expect(code(res)).toBe(expectedCode);
      await noRows(body.provisioning_key, u.userId);
    };
    const user = await newUser('refuse-plan');
    await acceptCurrentTerms(user);

    await owner.plan.update({ where: { id: trialPlanId }, data: { isActive: false } });
    try {
      await attempt('trial_plan_unavailable');
    } finally {
      await owner.plan.update({ where: { id: trialPlanId }, data: { isActive: true } });
    }

    const second = await owner.plan.create({
      data: {
        code: `TRIAL2-${randomBytes(4).toString('hex')}`,
        name: 'Second trial',
        isTrial: true,
        trialDays: 7,
      },
    });
    try {
      await attempt('trial_plan_unavailable'); // two active trial plans: refuse, do not guess
    } finally {
      await owner.plan.update({ where: { id: second.id }, data: { isActive: false } });
    }

    await owner.plan.update({ where: { id: trialPlanId }, data: { trialDays: null } });
    try {
      await attempt('trial_plan_unavailable');
    } finally {
      await owner.plan.update({ where: { id: trialPlanId }, data: { trialDays: 14 } });
    }
    expect((await user.browser.json('/api/v1/tenants', { body: tenantBody() })).status).toBe(201);
  });

  it('requireCurrentTermsAccepted fails closed when an agreement type has no current version', async () => {
    const emptyDb = {
      agreementDocument: { findMany: async () => [] },
      termsAcceptance: { findMany: async () => [] },
    } as unknown as Parameters<typeof requireCurrentTermsAccepted>[0];
    await expect(requireCurrentTermsAccepted(emptyDb, randomUUID())).rejects.toMatchObject({
      status: 503,
      code: 'agreements_unavailable',
    });
  });
});

// ---------------------------------------------------------------------------------------

describe('invitations', () => {
  let admin: Admin;

  beforeAll(async () => {
    admin = await newAdmin('inv-admin');
  });

  it('stores only the SHA-256 token hash, expires in 7 days, and emails the raw token', async () => {
    const invitee = await newUser('inv-basic');
    const res = await invite(admin, { email: invitee.email.toUpperCase(), role: 'CONSULTANT' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      email: invitee.email, // normalised to lower case
      role: 'CONSULTANT',
      status: 'PENDING',
      scopes: [],
      invited_by_id: admin.userId,
      accepted_at: null,
    });
    // The response never carries the token or its hash.
    expect(JSON.stringify(res.body)).not.toMatch(/token/i);

    const token = mailer.inviteToken(invitee.email);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/); // 256 bits, base64url
    const row = await owner.invitation.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(row.tokenHash).toBe(sha256Hex(token));
    expect(row.tokenHash).not.toBe(token);
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row.tenantId).toBe(admin.tenantId);
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBeGreaterThan(
      7 * 86_400_000 - 60_000,
    );
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBeLessThan(7 * 86_400_000 + 60_000);

    // And it really went out through SMTP: Mailpit holds the same link.
    const delivered = await waitForEmail(invitee.email, 'invited to a workspace');
    expect(delivered).toContain(token);
    expect(delivered).not.toContain(admin.tenantId);
  });

  it('only a CLIENT_ADMIN can invite; others are refused and nothing is stored', async () => {
    const officer = await newUser('inv-officer');
    await joinAs(admin, officer, 'PRIVACY_OFFICER');
    await enrollMfa(officer.browser);
    expect((await selectTenant(officer.browser, admin.tenantId)).status).toBe(200);

    const consultant = await newUser('inv-consultant');
    await joinAs(admin, consultant, 'CONSULTANT');
    await enrollMfa(consultant.browser);
    expect((await selectTenant(consultant.browser, admin.tenantId)).status).toBe(200);

    const target = uniqueEmail('never-invited');
    for (const actor of [officer, consultant]) {
      const res = await invite(actor, { email: target, role: 'AUDITOR' });
      expect(res.status).toBe(403);
      expect(code(res)).toBe('role_not_permitted');
    }
    expect(await owner.invitation.count({ where: { email: target } })).toBe(0);
    expect(mailer.sent.some((m) => m.to === target)).toBe(false);

    // Read access (list) belongs to the privacy officer; the consultant has none. Neither can revoke.
    expect((await officer.browser.json('/api/v1/tenant/invitations')).status).toBe(200);
    expect((await consultant.browser.json('/api/v1/tenant/invitations')).status).toBe(403);
    const pending = await invite(admin, { email: uniqueEmail('inv-pending'), role: 'AUDITOR' });
    for (const actor of [officer, consultant]) {
      const res = await actor.browser.json(`/api/v1/tenant/invitations/${pending.body.id}/revoke`, {
        method: 'POST',
        body: {},
      });
      expect(res.status).toBe(403);
    }
    expect(
      (await owner.invitation.findUniqueOrThrow({ where: { id: pending.body.id } })).status,
    ).toBe('PENDING');

    // No session, and a session with no selected workspace, get nothing either.
    expect(
      (
        await new Browser(server).json('/api/v1/users/invite', {
          body: { email: target, role: 'AUDITOR' },
        })
      ).status,
    ).toBe(401);
    const loner = await newUser('inv-loner');
    expect((await invite(loner, { email: target, role: 'AUDITOR' })).status).toBe(409);
  });

  it('validates the request and never accepts a tenant id', async () => {
    const email = uniqueEmail('inv-validate');
    const bad: Record<string, unknown>[] = [
      { email: 'not-an-email', role: 'AUDITOR' },
      { email, role: 'OWNER' },
      { email },
      { email, role: 'AUDITOR', tenant_id: randomUUID() },
      { email, role: 'AUDITOR', token: 'x' },
      { email, role: 'AUDITOR', scopes: [{ scope_type: 'NOPE', scope_value: 'x' }] },
    ];
    for (const body of bad)
      expect((await invite(admin, body)).status, JSON.stringify(body)).toBe(400);
    expect(await owner.invitation.count({ where: { email } })).toBe(0);
  });

  it('validates scopes against the invitee role and this workspace only', async () => {
    const other = await newAdmin('inv-scope-other');
    const foreignDept = await owner.department.create({
      data: { tenantId: other.tenantId, name: 'Foreign dept' },
    });
    const dept = await owner.department.create({
      data: { tenantId: admin.tenantId, name: `Dept ${randomBytes(3).toString('hex')}` },
    });
    const email = uniqueEmail('inv-scope');
    const attempt = (role: string, scopes: unknown[]) => invite(admin, { email, role, scopes });

    const adminScoped = await attempt('CLIENT_ADMIN', [
      { scope_type: 'MODULE', scope_value: 'ropa' },
    ]);
    expect(adminScoped.status).toBe(422);
    expect(code(adminScoped)).toBe('scopes_not_applicable');

    for (const scope of [
      { scope_type: 'DEPARTMENT', scope_value: foreignDept.id }, // another tenant's department
      { scope_type: 'DEPARTMENT', scope_value: randomUUID() },
      { scope_type: 'DEPARTMENT', scope_value: 'not-a-uuid' },
      { scope_type: 'MODULE', scope_value: 'not_a_module' },
      { scope_type: 'AUDIT', scope_value: randomUUID() },
      { scope_type: 'ASSESSMENT', scope_value: randomUUID() },
    ]) {
      const res = await attempt('DEPARTMENT_OWNER', [scope]);
      expect(res.status, JSON.stringify(scope)).toBe(422);
      expect(code(res)).toBe('invalid_scope');
    }
    expect(await owner.invitation.count({ where: { email } })).toBe(0);

    const ok = await attempt('DEPARTMENT_OWNER', [
      { scope_type: 'DEPARTMENT', scope_value: dept.id },
    ]);
    expect(ok.status).toBe(201);
    expect(ok.body.scopes).toEqual([{ scope_type: 'DEPARTMENT', scope_value: dept.id }]);
  });

  it('refuses to invite someone who is already a member', async () => {
    const member = await newUser('inv-member');
    await joinAs(admin, member, 'AUDITOR');
    const res = await invite(admin, { email: member.email, role: 'CONSULTANT' });
    expect(res.status).toBe(409);
    expect(code(res)).toBe('already_member');
  });

  it('accepting creates the membership, scopes and audit trail, and the invitation becomes ACCEPTED', async () => {
    const dept = await owner.department.create({
      data: { tenantId: admin.tenantId, name: `Dept ${randomBytes(3).toString('hex')}` },
    });
    const invitee = await newUser('inv-accept');
    const invited = await invite(admin, {
      email: invitee.email,
      role: 'DEPARTMENT_OWNER',
      scopes: [
        { scope_type: 'DEPARTMENT', scope_value: dept.id },
        { scope_type: 'MODULE', scope_value: 'ropa' },
      ],
    });
    expect(invited.status).toBe(201);
    const res = await accept(invitee, mailer.inviteToken(invitee.email));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ tenant_id: admin.tenantId, role: 'DEPARTMENT_OWNER' });

    const membership = await owner.membership.findUniqueOrThrow({
      where: { id: res.body.membership_id },
      include: { scopes: true },
    });
    expect(membership).toMatchObject({
      tenantId: admin.tenantId,
      userId: invitee.userId,
      role: 'DEPARTMENT_OWNER',
      status: 'ACTIVE',
      invitedById: admin.userId,
    });
    expect(membership.scopes.map((s) => `${s.scopeType}:${s.scopeValue}`).sort()).toEqual(
      [`DEPARTMENT:${dept.id}`, 'MODULE:ropa'].sort(),
    );
    const row = await owner.invitation.findUniqueOrThrow({ where: { id: invited.body.id } });
    expect(row).toMatchObject({ status: 'ACCEPTED', acceptedUserId: invitee.userId });
    expect(row.acceptedAt).not.toBeNull();

    // The new member can now select the workspace.
    const selected = await selectTenant(invitee.browser, admin.tenantId);
    expect(selected.status).toBe(200);
    expect(selected.body).toMatchObject({ role: 'DEPARTMENT_OWNER' });
  });

  it('a used token cannot be used again (409), and a wrong account gets 404 without burning it', async () => {
    const invitee = await newUser('inv-reuse');
    const stranger = await newUser('inv-stranger');
    await invite(admin, { email: invitee.email, role: 'AUDITOR' });
    const token = mailer.inviteToken(invitee.email);

    const wrong = await accept(stranger, token);
    expect(wrong.status).toBe(404);
    expect(code(wrong)).toBe('not_found');
    expect(await owner.membership.count({ where: { userId: stranger.userId } })).toBe(0);

    expect((await accept(invitee, token)).status).toBe(200); // still valid for the right person

    const reused = await accept(invitee, token);
    expect(reused.status).toBe(409);
    expect(code(reused)).toBe('invitation_already_used');
    const byOther = await accept(stranger, token);
    expect(byOther.status).toBe(404);
    expect(
      await owner.membership.count({ where: { tenantId: admin.tenantId, userId: invitee.userId } }),
    ).toBe(1);
  });

  it('refuses an unknown token, a malformed token, an unverified email and no session', async () => {
    const invitee = await newUser('inv-refuse');
    const unknown = await accept(invitee, randomBytes(32).toString('base64url'));
    expect(unknown.status).toBe(404);
    expect(code(unknown)).toBe('not_found');
    expect((await accept(invitee, 'short')).status).toBe(400);
    expect(
      (
        await invitee.browser.json('/api/v1/invitations/accept', {
          body: { token: 'x'.repeat(30), tenant_id: admin.tenantId },
        })
      ).status,
    ).toBe(400);
    expect(
      (await accept({ ...invitee, browser: new Browser(server) }, 'a'.repeat(43))).status,
    ).toBe(401);

    await invite(admin, { email: invitee.email, role: 'AUDITOR' });
    const token = mailer.inviteToken(invitee.email);
    await owner.user.update({ where: { id: invitee.userId }, data: { emailVerified: false } });
    const unverified = await accept(invitee, token);
    expect(unverified.status).toBe(403);
    expect(code(unverified)).toBe('email_not_verified');
    await owner.user.update({ where: { id: invitee.userId }, data: { emailVerified: true } });
    expect((await accept(invitee, token)).status).toBe(200);
  });

  it('an expired token fails, and the list reports it as EXPIRED', async () => {
    const invitee = await newUser('inv-expired');
    const invited = await invite(admin, { email: invitee.email, role: 'AUDITOR' });
    await owner.invitation.update({
      where: { id: invited.body.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const res = await accept(invitee, mailer.inviteToken(invitee.email));
    expect(res.status).toBe(409);
    expect(code(res)).toBe('invitation_expired');
    expect(await owner.membership.count({ where: { userId: invitee.userId } })).toBe(0);

    const list = await admin.browser.json<Schemas['InvitationPage']>(
      '/api/v1/tenant/invitations?limit=100',
    );
    expect(list.body.data.find((i) => i.id === invited.body.id)!.status).toBe('EXPIRED');
    expect(
      (await owner.invitation.findUniqueOrThrow({ where: { id: invited.body.id } })).status,
    ).toBe('PENDING');
  });

  it('a revoked token fails; revoking twice is a 409; unknown or malformed ids are 404', async () => {
    const invitee = await newUser('inv-revoked');
    const invited = await invite(admin, { email: invitee.email, role: 'AUDITOR' });
    const revoke = (id: string) =>
      admin.browser.json<Schemas['RevokeInvitationResponse']>(
        `/api/v1/tenant/invitations/${id}/revoke`,
        {
          method: 'POST',
          body: {},
        },
      );

    const first = await revoke(invited.body.id);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ invitation_id: invited.body.id, status: 'REVOKED' });

    const second = await revoke(invited.body.id);
    expect(second.status).toBe(409);
    expect(code(second)).toBe('invitation_not_pending');

    const res = await accept(invitee, mailer.inviteToken(invitee.email));
    expect(res.status).toBe(409);
    expect(code(res)).toBe('invitation_revoked');
    expect(await owner.membership.count({ where: { userId: invitee.userId } })).toBe(0);

    expect((await revoke(randomUUID())).status).toBe(404);
    expect((await revoke('not-a-uuid')).status).toBe(404);
  });

  it('an accepted invitation cannot be revoked', async () => {
    const invitee = await newUser('inv-revoke-accepted');
    const invited = await invite(admin, { email: invitee.email, role: 'AUDITOR' });
    expect((await accept(invitee, mailer.inviteToken(invitee.email))).status).toBe(200);
    const res = await admin.browser.json(`/api/v1/tenant/invitations/${invited.body.id}/revoke`, {
      method: 'POST',
      body: {},
    });
    expect(res.status).toBe(409);
    expect(code(res)).toBe('invitation_not_pending');
  });

  it('inviting the same email again replaces the pending invitation', async () => {
    const invitee = await newUser('inv-replace');
    const first = await invite(admin, { email: invitee.email, role: 'AUDITOR' });
    const oldToken = mailer.inviteToken(invitee.email);
    const second = await invite(admin, { email: invitee.email, role: 'CONSULTANT' });
    const newToken = mailer.inviteToken(invitee.email);
    expect(newToken).not.toBe(oldToken);

    expect(
      (await owner.invitation.findUniqueOrThrow({ where: { id: first.body.id } })).status,
    ).toBe('REVOKED');
    expect(
      await owner.invitation.count({ where: { email: invitee.email, status: 'PENDING' } }),
    ).toBe(1);
    const replaced = await owner.outboxEvent.findFirstOrThrow({
      where: {
        tenantId: admin.tenantId,
        eventType: 'invitation.revoked',
        aggregateId: first.body.id,
      },
    });
    expect((replaced.payload as { data: { reason: string } }).data.reason).toBe('REPLACED');

    expect(code(await accept(invitee, oldToken))).toBe('invitation_revoked');
    const ok = await accept(invitee, newToken);
    expect(ok.status).toBe(200);
    expect(ok.body.role).toBe('CONSULTANT');
    expect(second.status).toBe(201);
  });

  it('parallel accepts of one token create exactly one membership', async () => {
    const invitee = await newUser('inv-race');
    await invite(admin, { email: invitee.email, role: 'AUDITOR' });
    const token = mailer.inviteToken(invitee.email);
    const results = await Promise.all(Array.from({ length: 5 }, () => accept(invitee, token)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== 200)) {
      expect(r.status).toBe(409);
      expect(code(r)).toBe('invitation_already_used');
    }
    expect(
      await owner.membership.count({ where: { tenantId: admin.tenantId, userId: invitee.userId } }),
    ).toBe(1);
  });

  it('a user who became a member another way gets 409 and the invitation stays pending', async () => {
    const invitee = await newUser('inv-already');
    const invited = await invite(admin, { email: invitee.email, role: 'AUDITOR' });
    await seedMembership(owner, admin.tenantId, invitee.userId, 'CONSULTANT');
    const res = await accept(invitee, mailer.inviteToken(invitee.email));
    expect(res.status).toBe(409);
    expect(code(res)).toBe('already_member');
    expect(
      (await owner.invitation.findUniqueOrThrow({ where: { id: invited.body.id } })).status,
    ).toBe('PENDING');
  });

  it('re-inviting a removed member restores the seat with the new role and only the new scopes', async () => {
    const member = await newUser('inv-reactivate');
    const membershipId = await joinAs(admin, member, 'CONSULTANT');
    await owner.membershipScope.create({
      data: { tenantId: admin.tenantId, membershipId, scopeType: 'MODULE', scopeValue: 'vendors' },
    });
    const removed = await admin.browser.json(`/api/v1/tenant/members/${membershipId}/revoke`, {
      method: 'POST',
      body: {},
    });
    expect(removed.status).toBe(200);

    expect(
      (
        await invite(admin, {
          email: member.email,
          role: 'DEPARTMENT_OWNER',
          scopes: [{ scope_type: 'MODULE', scope_value: 'ropa' }],
        })
      ).status,
    ).toBe(201);
    const res = await accept(member, mailer.inviteToken(member.email));
    expect(res.status).toBe(200);
    expect(res.body.membership_id).toBe(membershipId);

    const row = await owner.membership.findUniqueOrThrow({
      where: { id: membershipId },
      include: { scopes: true },
    });
    expect(row).toMatchObject({
      status: 'ACTIVE',
      role: 'DEPARTMENT_OWNER',
      revokedAt: null,
      revokedById: null,
    });
    expect(row.scopes.map((s) => s.scopeValue)).toEqual(['ropa']); // the stale 'vendors' scope is gone
  });

  it('a failed email returns 503; the invitation holds a token nobody has, and inviting again works', async () => {
    const invitee = await newUser('inv-mailfail');
    const browser = onServer(admin, faultyServer);
    const res = await browser.json('/api/v1/users/invite', {
      body: { email: invitee.email, role: 'AUDITOR' },
    });
    expect(res.status).toBe(503);
    expect(code(res)).toBe('email_delivery_failed');
    expect(JSON.stringify(res.body)).not.toContain(invitee.email);
    expect(mailer.sent.some((m) => m.to === invitee.email && m.subject.includes('invited'))).toBe(
      false,
    );

    expect((await invite(admin, { email: invitee.email, role: 'AUDITOR' })).status).toBe(201);
    expect((await accept(invitee, mailer.inviteToken(invitee.email))).status).toBe(200);
  });

  it('lists invitations with cursor pagination', async () => {
    const lister = await newAdmin('inv-pages');
    const emails = [uniqueEmail('pg1'), uniqueEmail('pg2'), uniqueEmail('pg3')];
    const created: string[] = [];
    for (const email of emails)
      created.push((await invite(lister, { email, role: 'AUDITOR' })).body.id);

    const page1 = await lister.browser.json<Schemas['InvitationPage']>(
      '/api/v1/tenant/invitations?limit=2',
    );
    expect(page1.status).toBe(200);
    expect(page1.body.data).toHaveLength(2);
    expect(page1.body.next_cursor).toBe(page1.body.data[1]!.id);
    const page2 = await lister.browser.json<Schemas['InvitationPage']>(
      `/api/v1/tenant/invitations?limit=2&cursor=${page1.body.next_cursor}`,
    );
    expect(page2.body.data).toHaveLength(1);
    expect(page2.body.next_cursor).toBeNull();
    expect([...page1.body.data, ...page2.body.data].map((i) => i.id)).toEqual([...created].sort());
    for (const item of [...page1.body.data, ...page2.body.data]) {
      expect(Object.keys(item).sort()).toEqual([
        'accepted_at',
        'created_at',
        'email',
        'expires_at',
        'id',
        'invited_by_id',
        'role',
        'scopes',
        'status',
      ]);
    }

    for (const q of ['limit=0', 'limit=101', 'limit=abc', 'cursor=not-a-uuid']) {
      expect((await lister.browser.json(`/api/v1/tenant/invitations?${q}`)).status, q).toBe(400);
    }
  });
});

// ---------------------------------------------------------------------------------------

describe('tenant isolation: a CLIENT_ADMIN of another workspace sees and changes nothing', () => {
  let adminA: Admin;
  let adminB: Admin;
  let inviteeEmail: string;
  let invitationId: string;
  let token: string;

  beforeAll(async () => {
    adminA = await newAdmin('iso-a');
    adminB = await newAdmin('iso-b');
    inviteeEmail = uniqueEmail('iso-invitee');
    const res = await invite(adminA, { email: inviteeEmail, role: 'AUDITOR' });
    invitationId = res.body.id;
    token = mailer.inviteToken(inviteeEmail);
  });

  it("B cannot list A's invitations", async () => {
    const own = await invite(adminB, { email: uniqueEmail('iso-b-own'), role: 'AUDITOR' });
    const listB = await adminB.browser.json<Schemas['InvitationPage']>(
      '/api/v1/tenant/invitations',
    );
    expect(listB.status).toBe(200);
    expect(listB.body.data.map((i) => i.id)).toEqual([own.body.id]);
    expect(JSON.stringify(listB.body)).not.toContain(inviteeEmail);
    // A tenant id in the query string changes nothing.
    const sneaky = await adminB.browser.json<Schemas['InvitationPage']>(
      `/api/v1/tenant/invitations?tenant_id=${adminA.tenantId}`,
    );
    expect(sneaky.body.data.map((i) => i.id)).toEqual([own.body.id]);
    const listA = await adminA.browser.json<Schemas['InvitationPage']>(
      '/api/v1/tenant/invitations',
    );
    expect(listA.body.data.map((i) => i.id)).toContain(invitationId);
  });

  it("B cannot revoke A's invitation (404), and it stays pending", async () => {
    const res = await adminB.browser.json(`/api/v1/tenant/invitations/${invitationId}/revoke`, {
      method: 'POST',
      body: {},
    });
    expect(res.status).toBe(404);
    expect(code(res)).toBe('not_found');
    expect((await owner.invitation.findUniqueOrThrow({ where: { id: invitationId } })).status).toBe(
      'PENDING',
    );
  });

  it("B cannot accept A's token (404) and gains no membership in A", async () => {
    const res = await accept(adminB, token);
    expect(res.status).toBe(404);
    expect(code(res)).toBe('not_found');
    expect(
      await owner.membership.count({ where: { tenantId: adminA.tenantId, userId: adminB.userId } }),
    ).toBe(0);
    expect((await owner.invitation.findUniqueOrThrow({ where: { id: invitationId } })).status).toBe(
      'PENDING',
    );
  });

  it("B cannot invite into A: the workspace always comes from B's own session", async () => {
    const email = uniqueEmail('iso-into-a');
    const res = await invite(adminB, { email, role: 'AUDITOR', tenant_id: adminA.tenantId });
    expect(res.status).toBe(400);
    const ok = await invite(adminB, { email, role: 'AUDITOR' });
    expect(ok.status).toBe(201);
    expect((await owner.invitation.findUniqueOrThrow({ where: { id: ok.body.id } })).tenantId).toBe(
      adminB.tenantId,
    );
  });
});

// ---------------------------------------------------------------------------------------

describe('audit events and outbox rows', () => {
  it('are written for create tenant, invite, accept and revoke, with ids only', async () => {
    const admin = await newAdmin('audit-admin');
    const invitee = await newUser('audit-invitee');
    const revokee = uniqueEmail('audit-revokee');

    const invited = await invite(admin, { email: invitee.email, role: 'PRIVACY_OFFICER' });
    const accepted = await accept(invitee, mailer.inviteToken(invitee.email));
    const toRevoke = await invite(admin, { email: revokee, role: 'AUDITOR' });
    await admin.browser.json(`/api/v1/tenant/invitations/${toRevoke.body.id}/revoke`, {
      method: 'POST',
      body: {},
    });

    const tenantId = admin.tenantId;
    const audit = await owner.auditEvent.findMany({ where: { tenantId }, orderBy: { seq: 'asc' } });
    const byAction = (action: string) => audit.filter((e) => e.action === action);

    // create tenant
    const created = byAction('tenant.created');
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      actorType: 'USER',
      actorId: admin.userId,
      targetType: 'tenant',
      targetId: tenantId,
    });
    expect(created[0]!.metadata).toEqual({
      status: 'PROVISIONED',
      planCode: expect.any(String),
      defaultControlsSeeded: 0,
    });
    expect(byAction('membership.created').map((e) => e.metadata)).toEqual(
      expect.arrayContaining([
        { role: 'CLIENT_ADMIN', reactivated: false },
        { role: 'PRIVACY_OFFICER', reactivated: false },
      ]),
    );
    expect(byAction('agreement.accepted_by_workspace')).toHaveLength(1);
    expect(byAction('subscription.started')).toHaveLength(1);

    // invite
    const invitedAudit = byAction('invitation.created');
    expect(invitedAudit.map((e) => e.targetId).sort()).toEqual(
      [invited.body.id, toRevoke.body.id].sort(),
    );
    expect(invitedAudit.every((e) => e.actorId === admin.userId)).toBe(true);

    // accept (actor is the invitee, not the admin)
    const acceptedAudit = byAction('invitation.accepted');
    expect(acceptedAudit).toHaveLength(1);
    expect(acceptedAudit[0]).toMatchObject({ actorId: invitee.userId, targetId: invited.body.id });
    expect(acceptedAudit[0]!.metadata).toMatchObject({
      role: 'PRIVACY_OFFICER',
      membershipId: accepted.body.membership_id,
    });

    // revoke
    const revokedAudit = byAction('invitation.revoked');
    expect(revokedAudit).toHaveLength(1);
    expect(revokedAudit[0]).toMatchObject({ actorId: admin.userId, targetId: toRevoke.body.id });
    expect(revokedAudit[0]!.metadata).toEqual({ role: 'AUDITOR', reason: 'REVOKED_BY_ADMIN' });

    // Audit rows are hash-chained and hold no personal data.
    const chain = await owner.$queryRaw<
      { ok: boolean }[]
    >`SELECT ok FROM app_verify_audit_chain(${tenantId}::uuid)`;
    expect(chain[0]!.ok).toBe(true);
    const asJson = (v: unknown) =>
      JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x));
    const everything = asJson(audit);
    for (const email of [admin.email, invitee.email, revokee])
      expect(everything).not.toContain(email);
    expect(everything).not.toContain('Synthetic Org');

    // outbox: one row per business event, in the documented envelope
    const outbox = await owner.outboxEvent.findMany({
      where: { tenantId },
      orderBy: { id: 'asc' },
    });
    const events = (type: string) => outbox.filter((e) => e.eventType === type);
    expect(events('tenant.created')).toHaveLength(1);
    expect(events('invitation.created')).toHaveLength(2);
    expect(events('invitation.accepted')).toHaveLength(1);
    expect(events('invitation.revoked')).toHaveLength(1);
    expect(outbox).toHaveLength(5);

    const tenantEvent = events('tenant.created')[0]!;
    expect(tenantEvent).toMatchObject({
      aggregateType: 'tenant',
      aggregateId: tenantId,
      dispatchedAt: null,
    });
    expect(tenantEvent.payload).toEqual({
      version: 1,
      actor: { type: 'USER', id: admin.userId },
      subject_ref: null,
      data: {
        tenant_id: tenantId,
        membership_id: expect.any(String),
        subscription_id: expect.any(String),
        plan_id: trialPlanId,
        default_controls_seeded: 0,
      },
    });
    expect(events('invitation.accepted')[0]!.payload).toEqual({
      version: 1,
      actor: { type: 'USER', id: invitee.userId },
      subject_ref: null,
      data: {
        invitation_id: invited.body.id,
        membership_id: accepted.body.membership_id,
        role: 'PRIVACY_OFFICER',
      },
    });
    expect(events('invitation.revoked')[0]!.payload).toMatchObject({
      data: { invitation_id: toRevoke.body.id, role: 'AUDITOR', reason: 'REVOKED_BY_ADMIN' },
    });
    const outboxText = JSON.stringify(outbox);
    for (const email of [admin.email, invitee.email, revokee])
      expect(outboxText).not.toContain(email);
    expect(outboxText).not.toContain('Synthetic Org');
  });
});

// ---------------------------------------------------------------------------------------

describe('GET /api/v1/terms/{id}', () => {
  it('returns the stored text, whose SHA-256 is the content hash, for any effective version', async () => {
    const user = await newUser('terms-body');
    for (const [id, type] of [
      [docs.tos, 'TERMS_OF_SERVICE'],
      [docs.dpa, 'DATA_PROCESSING_AGREEMENT'],
      [docs.privacy, 'PLATFORM_PRIVACY_NOTICE'],
    ] as const) {
      const res = await user.browser.json<Schemas['AgreementDocument']>(`/api/v1/terms/${id}`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        agreement_document_id: id,
        type,
        version: 'test-1',
        body: `${type}:test-1`,
      });
      expect(sha256Hex(res.body.body!)).toBe(res.body.content_hash);
    }
    // Registering /terms/{id} did not shadow /terms/current.
    const current =
      await user.browser.json<Schemas['CurrentTermsResponse']>('/api/v1/terms/current');
    expect(current.status).toBe(200);
    expect(current.body.data.length).toBeGreaterThanOrEqual(3);
  });

  it('returns a null body for a version stored without text', async () => {
    const user = await newUser('terms-nobody');
    const doc = await owner.agreementDocument.create({
      data: {
        type: 'ACCEPTABLE_USE_POLICY',
        version: 'no-body',
        title: 'AUP (object-stored)',
        contentHash: 'c'.repeat(64),
        effectiveAt: new Date(Date.now() - 1000),
      },
    });
    const res = await user.browser.json<Schemas['AgreementDocument']>(`/api/v1/terms/${doc.id}`);
    expect(res.status).toBe(200);
    expect(res.body.body).toBeNull();
  });

  it('is 404 for a draft that is not yet effective, an unknown id and a malformed id, and 401 without a session', async () => {
    const user = await newUser('terms-404');
    const future = await owner.agreementDocument.create({
      data: {
        type: 'ACCEPTABLE_USE_POLICY',
        version: 'future',
        title: 'AUP (not yet effective)',
        body: 'not published yet',
        contentHash: sha256Hex('not published yet'),
        effectiveAt: new Date(Date.now() + 7 * 86_400_000),
      },
    });
    for (const id of [future.id, randomUUID(), 'not-a-uuid', 'accept']) {
      const res = await user.browser.json(`/api/v1/terms/${id}`);
      expect(res.status, id).toBe(404);
      expect(code(res)).toBe('not_found');
    }
    expect((await new Browser(server).json(`/api/v1/terms/${docs.tos}`)).status).toBe(401);
  });
});

// ---------------------------------------------------------------------------------------

describe('POST /api/v1/tenants requires an explicit acceptance of the current DPA', () => {
  it('refuses a missing, unknown or non-DPA id with 422, and records nothing', async () => {
    const user = await newUser('dpa-refuse');
    await acceptCurrentTerms(user);
    const key = randomUUID();
    const attempt = (accept_dpa_document_id: unknown) =>
      user.browser.json('/api/v1/tenants', {
        body: tenantBody({ provisioning_key: key, accept_dpa_document_id }),
      });

    const withoutDpa: Record<string, unknown> = tenantBody({ provisioning_key: key });
    delete withoutDpa.accept_dpa_document_id;
    const missing = await user.browser.json('/api/v1/tenants', { body: withoutDpa });
    expect(missing.status).toBe(422);
    expect(code(missing)).toBe('dpa_acceptance_required');

    for (const wrong of [randomUUID(), docs.tos, docs.privacy, 'not-a-uuid', '']) {
      const res = await attempt(wrong);
      expect(res.status, String(wrong)).toBe(422);
      expect(code(res)).toBe('dpa_not_current');
    }
    expect((await attempt(12345)).status).toBe(400); // wrong JSON type is a malformed body
    expect(await owner.tenant.count({ where: { provisioningKey: key } })).toBe(0);
    expect(await owner.tenantAgreement.count({ where: { acceptedById: user.userId } })).toBe(0);
    expect(await owner.membership.count({ where: { userId: user.userId } })).toBe(0);
  });

  it('records the TenantAgreement from the id the caller sent, and refused attempts use no quota', async () => {
    const user = await newUser('dpa-accept');
    await acceptCurrentTerms(user);
    // Five refusals first. If they counted against the 3-per-24h quota the creation below would be 429.
    for (let i = 0; i < 5; i++) {
      const res = await user.browser.json('/api/v1/tenants', {
        body: tenantBody({ accept_dpa_document_id: randomUUID() }),
      });
      expect(res.status).toBe(422);
    }
    const body = tenantBody({ accept_dpa_document_id: docs.dpa.toUpperCase() }); // case-insensitive uuid
    const res = await user.browser.json<CreateTenantResponse>('/api/v1/tenants', { body });
    expect(res.status).toBe(201);
    const agreements = await owner.tenantAgreement.findMany({
      where: { tenantId: res.body.tenant.id },
    });
    expect(agreements).toHaveLength(1);
    expect(agreements[0]).toMatchObject({
      agreementDocumentId: docs.dpa,
      acceptedById: user.userId,
    });
  });
});

// ---------------------------------------------------------------------------------------

describe('POST /api/v1/tenants rate limit: 3 attempts per user per 24 hours', () => {
  it('allows three creations, answers the 4th with 429 and Retry-After, and creates nothing', async () => {
    const user = await newUser('rate');
    await acceptCurrentTerms(user);
    const first = tenantBody();
    for (const body of [first, tenantBody(), tenantBody()]) {
      const res = await user.browser.json<CreateTenantResponse>('/api/v1/tenants', { body });
      expect(res.status).toBe(201);
    }
    expect(await owner.membership.count({ where: { userId: user.userId } })).toBe(3);

    const fourth = tenantBody();
    const res = await user.browser.fetch('/api/v1/tenants', { body: fourth });
    expect(res.status).toBe(429);
    const retryAfter = Number(res.headers.get('retry-after'));
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(24 * 60 * 60);
    const envelope = (await res.json()) as ErrorBody;
    expect(envelope.error.code).toBe('rate_limited');
    expect(envelope.error.request_id).toBe(res.headers.get('x-request-id'));
    expect(await owner.tenant.count({ where: { provisioningKey: fourth.provisioning_key } })).toBe(
      0,
    );
    expect(await owner.membership.count({ where: { userId: user.userId } })).toBe(3);

    // A replay of an existing workspace is not an attempt: it still answers 200 over the limit.
    const replay = await user.browser.json<CreateTenantResponse>('/api/v1/tenants', {
      body: first,
    });
    expect(replay.status).toBe(200);
  });

  it('is per user: one user hitting the limit does not affect another', async () => {
    const [a, b] = await Promise.all([newUser('rate-a'), newUser('rate-b')]);
    await acceptCurrentTerms(a);
    await acceptCurrentTerms(b);
    for (let i = 0; i < 3; i++) {
      expect((await a.browser.json('/api/v1/tenants', { body: tenantBody() })).status).toBe(201);
    }
    expect((await a.browser.json('/api/v1/tenants', { body: tenantBody() })).status).toBe(429);
    expect((await b.browser.json('/api/v1/tenants', { body: tenantBody() })).status).toBe(201);
  });

  it('counts attempts that fail after the checks (duplicate slug) but not refusals before any write', async () => {
    const [a, b] = await Promise.all([newUser('rate-slug-a'), newUser('rate-slug-b')]);
    await acceptCurrentTerms(a);
    await acceptCurrentTerms(b);
    const taken = tenantBody();
    expect((await a.browser.json('/api/v1/tenants', { body: taken })).status).toBe(201);
    for (let i = 0; i < 3; i++) {
      const res = await b.browser.json('/api/v1/tenants', {
        body: tenantBody({ slug: taken.slug }),
      });
      expect(res.status).toBe(409);
    }
    expect((await b.browser.json('/api/v1/tenants', { body: tenantBody() })).status).toBe(429);
  });
});

// ---------------------------------------------------------------------------------------

// Keep this block last: it publishes a newer terms version, which invalidates earlier acceptances.
describe('a newer terms version', () => {
  it('requires fresh acceptance: an acceptance of the old version no longer lets a workspace be created', async () => {
    const user = await newUser('old-terms');
    await acceptCurrentTerms(user); // accepts test-1 of both user agreements
    const control = await newUser('old-terms-control');
    await acceptCurrentTerms(control);
    expect((await user.browser.json('/api/v1/tenants', { body: tenantBody() })).status).toBe(201);

    const v2 = await owner.agreementDocument.create({
      data: {
        type: 'TERMS_OF_SERVICE',
        version: 'test-2',
        title: 'TERMS_OF_SERVICE (test v2)',
        body: 'TERMS_OF_SERVICE:test-2',
        contentHash: sha256Hex('TERMS_OF_SERVICE:test-2'),
        effectiveAt: new Date(Date.now() - 1000),
      },
    });

    const body = tenantBody();
    const refused = await control.browser.json('/api/v1/tenants', { body });
    expect(refused.status).toBe(403);
    expect(code(refused)).toBe('terms_not_accepted');
    await expect(
      owner.tenant.count({ where: { provisioningKey: body.provisioning_key } }),
    ).resolves.toBe(0);

    const current =
      await control.browser.json<Schemas['CurrentTermsResponse']>('/api/v1/terms/current');
    expect(current.body.data.find((d) => d.type === 'TERMS_OF_SERVICE')).toMatchObject({
      agreement_document_id: v2.id,
      version: 'test-2',
      accepted: false,
    });
    expect(current.body.data.find((d) => d.type === 'PLATFORM_PRIVACY_NOTICE')!.accepted).toBe(
      true,
    );

    // The superseded version can no longer be accepted; the current one can.
    const old = await control.browser.json('/api/v1/terms/accept', {
      body: { agreement_document_ids: [docs.tos] },
    });
    expect(old.status).toBe(422);
    expect(code(old)).toBe('agreement_not_current');
    expect((await control.browser.json('/api/v1/tenants', { body })).status).toBe(403);
    expect(
      (
        await control.browser.json('/api/v1/terms/accept', {
          body: { agreement_document_ids: [v2.id] },
        })
      ).status,
    ).toBe(200);
    expect((await control.browser.json('/api/v1/tenants', { body })).status).toBe(201);

    // A replay by an existing owner is still honoured (idempotency does not re-check terms).
    expect((await control.browser.json('/api/v1/tenants', { body })).status).toBe(200);
  });
});

// Last: it publishes a newer DPA, so tests that follow would need the new id (they use currentDpaId).
describe('a newer DPA version', () => {
  it('makes the old id a 422 and records the new one', async () => {
    const user = await newUser('new-dpa');
    await acceptCurrentTerms(user);
    const oldId = currentDpaId;
    const v2 = await owner.agreementDocument.create({
      data: {
        type: 'DATA_PROCESSING_AGREEMENT',
        version: 'test-2',
        title: 'DATA_PROCESSING_AGREEMENT (test v2)',
        body: 'DATA_PROCESSING_AGREEMENT:test-2',
        contentHash: sha256Hex('DATA_PROCESSING_AGREEMENT:test-2'),
        effectiveAt: new Date(Date.now() - 1000),
      },
    });
    currentDpaId = v2.id;

    const stale = await user.browser.json('/api/v1/tenants', {
      body: tenantBody({ accept_dpa_document_id: oldId }),
    });
    expect(stale.status).toBe(422);
    expect(code(stale)).toBe('dpa_not_current');

    const terms = await user.browser.json<Schemas['CurrentTermsResponse']>('/api/v1/terms/current');
    expect(terms.body.data.find((d) => d.type === 'DATA_PROCESSING_AGREEMENT')).toMatchObject({
      agreement_document_id: v2.id,
      version: 'test-2',
    });

    const ok = await user.browser.json<CreateTenantResponse>('/api/v1/tenants', {
      body: tenantBody(),
    });
    expect(ok.status).toBe(201);
    const agreement = await owner.tenantAgreement.findFirstOrThrow({
      where: { tenantId: ok.body.tenant.id },
    });
    expect(agreement.agreementDocumentId).toBe(v2.id);
  });
});
