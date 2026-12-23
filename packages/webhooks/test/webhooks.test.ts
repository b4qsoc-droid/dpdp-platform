/**
 * M32 endpoint API against real Better Auth, Postgres (RLS) and Redis: creation with the SSRF guard,
 * a secret shown once and stored encrypted, rotation, test, delivery log, redelivery, tenant isolation
 * and role checks. All identities and hosts are synthetic (@example.test).
 */
import type { AuthServer } from '@dpdp/auth';
import { EnvelopeCipher, LocalKeyProvider } from '@dpdp/crypto';
import {
  seedApplication,
  seedMembership,
  seedSubscription,
  seedTenant,
  type OwnerClient,
} from '@dpdp/database/test-support';
import type { Schemas } from '@dpdp/shared-types';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  Browser,
  enrollMfa,
  ownerClient,
  selectTenant,
  signUpVerifiedAndSignIn,
  uniqueEmail,
} from '../../auth/test/support/helpers.js';
import { secretContext } from '../src/index.js';
import { createWebhookTestServer } from './support/server.js';

type Err = Schemas['ErrorEnvelope'];
const code = (res: { body: unknown }) => (res.body as Err).error.code;
const logs = ['log', 'info', 'warn', 'error', 'debug'].map((m) =>
  vi.spyOn(console, m as 'log').mockImplementation(() => undefined),
);

let server: AuthServer;
let owner: OwnerClient;
let tenantA: string;
let tenantB: string;
let adminA: Browser;
let adminB: Browser;
let officerA: Browser;
let auditorA: Browser;
let applicationA: string;
const cipher = new EnvelopeCipher(LocalKeyProvider.fromEnv());

const call = <T = unknown>(b: Browser, method: string, path: string, body?: unknown) =>
  b.json<T>(`/api/v1${path}`, { method, ...(body === undefined ? {} : { body }) });

async function member(label: string) {
  const browser = new Browser(server);
  const userId = await signUpVerifiedAndSignIn(browser, uniqueEmail(label));
  await enrollMfa(browser);
  return { browser, userId };
}

async function createEndpoint(over: Record<string, unknown> = {}, browser = adminA) {
  const res = await call<Schemas['WebhookCreated']>(browser, 'POST', '/webhooks', {
    url: 'https://hooks.example.test/in',
    event_types: ['consent.withdrawn'],
    ...over,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
}

beforeAll(async () => {
  server = createWebhookTestServer();
  owner = ownerClient();
  const a = await member('wh-admin-a');
  const b = await member('wh-admin-b');
  const officer = await member('wh-officer');
  const auditor = await member('wh-auditor');
  adminA = a.browser;
  adminB = b.browser;
  officerA = officer.browser;
  auditorA = auditor.browser;
  tenantA = (await seedTenant(owner, a.userId)).id;
  tenantB = (await seedTenant(owner, b.userId)).id;
  for (const t of [tenantA, tenantB]) await seedSubscription(owner, t, ['module.consent']);
  await seedMembership(owner, tenantA, a.userId, 'CLIENT_ADMIN');
  await seedMembership(owner, tenantB, b.userId, 'CLIENT_ADMIN');
  await seedMembership(owner, tenantA, officer.userId, 'PRIVACY_OFFICER');
  await seedMembership(owner, tenantA, auditor.userId, 'AUDITOR');
  for (const [br, t] of [
    [adminA, tenantA],
    [adminB, tenantB],
    [officerA, tenantA],
    [auditorA, tenantA],
  ] as const) {
    expect((await selectTenant(br, t)).status).toBe(200);
  }
  applicationA = (await seedApplication(owner, tenantA, a.userId, 'shop.example.test')).id;
});

afterAll(async () => {
  await server.close();
  await owner.$disconnect();
});

describe('create', () => {
  it('returns the secret once, stores it encrypted and never logs or audits it', async () => {
    const created = await createEndpoint({ description: 'Orders system' });
    expect(created.signing_secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    expect(created.status).toBe('ACTIVE');
    expect(created.event_types).toEqual(['consent.withdrawn']);

    // Not readable again.
    for (const path of ['/webhooks', `/webhooks/${created.id}`]) {
      expect(JSON.stringify((await call(adminA, 'GET', path)).body)).not.toContain('whsec_');
    }
    // At rest: ciphertext only, decryptable with the tenant context and no other.
    const row = await owner.webhookEndpoint.findUniqueOrThrow({
      where: { id: created.id },
      include: { signingSecret: true },
    });
    expect(row.signingSecret.purpose).toBe('WEBHOOK_SIGNING_SECRET');
    expect(Buffer.from(row.signingSecret.ciphertext).includes(created.signing_secret)).toBe(false);
    expect(await cipher.decryptToString(row.signingSecret.ciphertext, secretContext(tenantA))).toBe(
      created.signing_secret,
    );
    await expect(
      cipher.decryptToString(row.signingSecret.ciphertext, secretContext(tenantB)),
    ).rejects.toThrow();
    // Not in the audit trail, the outbox or any log line.
    const audit = await owner.auditEvent.findMany({ where: { tenantId: tenantA } });
    expect(JSON.stringify(audit, (_k, v) => (typeof v === 'bigint' ? String(v) : v))).not.toContain(
      created.signing_secret,
    );
    expect(audit.some((e) => e.action === 'webhook.created' && e.targetId === created.id)).toBe(
      true,
    );
    const out = await owner.outboxEvent.findMany({ where: { tenantId: tenantA } });
    expect(JSON.stringify(out)).not.toContain(created.signing_secret);
    for (const spy of logs) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain(created.signing_secret);
    }
  });

  it('accepts an application of the same workspace and refuses another workspace’s', async () => {
    const ok = await createEndpoint({ application_id: applicationA });
    expect(ok.application_id).toBe(applicationA);
    const foreign = await call(adminB, 'POST', '/webhooks', {
      url: 'https://hooks.example.test/in',
      event_types: ['consent.granted'],
      application_id: applicationA,
    });
    expect(foreign.status).toBe(404);
  });

  it.each([
    ['http://hooks.example.test/in', 'not_https'],
    ['https://localhost/in', 'blocked'],
    ['https://127.0.0.1/in', 'blocked'],
    ['https://10.0.0.5/in', 'blocked'],
    ['https://100.64.1.1/in', 'blocked'],
    ['https://169.254.169.254/latest/meta-data/', 'blocked'],
    ['https://[::1]/in', 'blocked'],
    ['https://[fd00::1]/in', 'blocked'],
    ['https://internal.example.test/in', 'blocked'],
    ['https://v6private.example.test/in', 'blocked'],
    ['https://mixed.example.test/in', 'blocked'],
    ['https://nowhere.example.test/in', 'unresolvable'],
    ['https://user:pw@hooks.example.test/in', 'invalid'],
  ])('refuses %s', async (url) => {
    const before = await owner.webhookEndpoint.count({ where: { tenantId: tenantA } });
    const res = await call(adminA, 'POST', '/webhooks', {
      url,
      event_types: ['consent.withdrawn'],
    });
    expect(res.status).toBe(400);
    expect(code(res)).toBe('invalid_webhook_url');
    expect(await owner.webhookEndpoint.count({ where: { tenantId: tenantA } })).toBe(before);
  });

  it('accepts a public IPv6 host', async () => {
    expect((await createEndpoint({ url: 'https://v6.example.test/in' })).id).toBeTruthy();
  });

  it.each([
    [{ event_types: ['incident.created'] }],
    [{ event_types: ['webhook.test'] }],
    [{ event_types: ['consent.denied'] }],
    [{ event_types: [] }],
    [{ event_types: ['consent.granted', 'consent.granted'] }],
    [{ tenant_id: '00000000-0000-4000-8000-000000000000' }],
    [{ description: '' }],
  ])('rejects a body with %j', async (over) => {
    const res = await call(adminA, 'POST', '/webhooks', {
      url: 'https://hooks.example.test/in',
      event_types: ['consent.granted'],
      ...over,
    });
    expect(res.status).toBe(400);
  });
});

describe('read, update, rotate', () => {
  it('lists with a cursor and reads one', async () => {
    for (let i = 0; i < 3; i++) await createEndpoint();
    const first = await call<Schemas['WebhookPage']>(adminA, 'GET', '/webhooks?limit=2');
    expect(first.body.data).toHaveLength(2);
    expect(first.body.next_cursor).toBeTruthy();
    const next = await call<Schemas['WebhookPage']>(
      adminA,
      'GET',
      `/webhooks?limit=2&cursor=${first.body.next_cursor}`,
    );
    expect(next.body.data[0]!.id).not.toBe(first.body.data[0]!.id);
    const one = await call<Schemas['Webhook']>(
      adminA,
      'GET',
      `/webhooks/${first.body.data[0]!.id}`,
    );
    expect(one.status).toBe(200);
  });

  it('updates description and events, disables, and a re-enable resets the failure counter', async () => {
    const e = await createEndpoint();
    const patch = await call<Schemas['Webhook']>(adminA, 'PATCH', `/webhooks/${e.id}`, {
      description: 'renamed',
      event_types: ['consent.granted', 'notice.published'],
    });
    expect(patch.status).toBe(200);
    expect(patch.body.description).toBe('renamed');
    expect(patch.body.event_types).toEqual(['consent.granted', 'notice.published']);

    await owner.webhookEndpoint.update({ where: { id: e.id }, data: { consecutiveFailures: 7 } });
    const off = await call<Schemas['Webhook']>(adminA, 'PATCH', `/webhooks/${e.id}`, {
      status: 'DISABLED',
    });
    expect(off.body.status).toBe('DISABLED');
    expect(off.body.consecutive_failures).toBe(7);
    const on = await call<Schemas['Webhook']>(adminA, 'PATCH', `/webhooks/${e.id}`, {
      status: 'ACTIVE',
    });
    expect(on.body.status).toBe('ACTIVE');
    expect(on.body.consecutive_failures).toBe(0);

    expect((await call(adminA, 'PATCH', `/webhooks/${e.id}`, {})).status).toBe(400);
    expect(
      (await call(adminA, 'PATCH', `/webhooks/${e.id}`, { url: 'https://x.test' })).status,
    ).toBe(400);
    const audit = await owner.auditEvent.count({
      where: { tenantId: tenantA, targetId: e.id, action: 'webhook.updated' },
    });
    expect(audit).toBe(3);
  });

  it('rotates: new secret once, old one kept for 24 h, a second rotation retires the oldest', async () => {
    const e = await createEndpoint();
    const first = await owner.webhookEndpoint.findUniqueOrThrow({ where: { id: e.id } });
    const t0 = Date.now();
    const r = await call<Schemas['WebhookSecretRotated']>(
      adminA,
      'POST',
      `/webhooks/${e.id}/rotate-secret`,
    );
    expect(r.status).toBe(200);
    expect(r.body.signing_secret).not.toBe(e.signing_secret);
    const until = Date.parse(r.body.previous_secret_valid_until);
    expect(Math.abs(until - (t0 + 24 * 3600_000))).toBeLessThan(10_000);

    const row = await owner.webhookEndpoint.findUniqueOrThrow({
      where: { id: e.id },
      include: { signingSecret: true, previousSigningSecret: true },
    });
    expect(row.previousSigningSecretId).toBe(first.signingSecretId);
    expect(row.previousSecretValidUntil?.getTime()).toBe(until);
    expect(await cipher.decryptToString(row.signingSecret.ciphertext, secretContext(tenantA))).toBe(
      r.body.signing_secret,
    );
    expect(
      await cipher.decryptToString(row.previousSigningSecret!.ciphertext, secretContext(tenantA)),
    ).toBe(e.signing_secret);
    const shown = await call<Schemas['Webhook']>(adminA, 'GET', `/webhooks/${e.id}`);
    expect(shown.body.previous_secret_valid_until).toBe(r.body.previous_secret_valid_until);
    expect(JSON.stringify(shown.body)).not.toContain('whsec_');

    const again = await call<Schemas['WebhookSecretRotated']>(
      adminA,
      'POST',
      `/webhooks/${e.id}/rotate-secret`,
    );
    const after = await owner.webhookEndpoint.findUniqueOrThrow({ where: { id: e.id } });
    expect(after.previousSigningSecretId).toBe(row.signingSecretId);
    expect(again.body.signing_secret).not.toBe(r.body.signing_secret);
    const retired = await owner.encryptedCredential.findUniqueOrThrow({
      where: { id: first.signingSecretId },
    });
    expect(retired.revokedAt).not.toBeNull();
  });
});

describe('test and redelivery requests', () => {
  it('test writes one webhook.test outbox row for this endpoint; a disabled endpoint is refused', async () => {
    const e = await createEndpoint();
    const res = await call<Schemas['WebhookQueued']>(adminA, 'POST', `/webhooks/${e.id}/test`);
    expect(res.status).toBe(202);
    const row = await owner.outboxEvent.findUniqueOrThrow({ where: { id: res.body.event_id } });
    expect(row.eventType).toBe('webhook.test');
    expect(row.tenantId).toBe(tenantA);
    expect(row.payload).toMatchObject({ data: { endpoint_id: e.id } });
    await call(adminA, 'PATCH', `/webhooks/${e.id}`, { status: 'DISABLED' });
    const off = await call(adminA, 'POST', `/webhooks/${e.id}/test`);
    expect(off.status).toBe(409);
    expect(code(off)).toBe('endpoint_disabled');
  });

  it('lists deliveries newest first with no payload, and redelivers only a finished one', async () => {
    const e = await createEndpoint();
    const event = await owner.outboxEvent.create({
      data: {
        tenantId: tenantA,
        eventType: 'consent.withdrawn',
        aggregateType: 'consent',
        aggregateId: e.id,
        payload: { version: 1, actor: { type: 'SYSTEM', id: null }, subject_ref: null, data: {} },
        dispatchedAt: new Date(),
      },
    });
    const mk = (attempt: number, status: 'RETRYING' | 'DEAD_LETTERED' | 'PENDING') =>
      owner.webhookDelivery.create({
        data: {
          tenantId: tenantA,
          endpointId: e.id,
          outboxEventId: event.id,
          attempt,
          status,
          responseStatus: status === 'PENDING' ? null : 500,
          responseExcerpt: status === 'PENDING' ? null : 'oops',
          error: status === 'PENDING' ? null : 'http_500',
          durationMs: 12,
        },
      });
    const one = await mk(1, 'RETRYING');
    const two = await mk(2, 'PENDING');

    const log = await call<Schemas['WebhookDeliveryList']>(
      adminA,
      'GET',
      `/webhooks/${e.id}/deliveries?limit=1`,
    );
    expect(log.body.data.map((d) => d.attempt)).toEqual([2]);
    expect(log.body.next_cursor).toBeTruthy();
    const rest = await call<Schemas['WebhookDeliveryList']>(
      adminA,
      'GET',
      `/webhooks/${e.id}/deliveries?cursor=${log.body.next_cursor}`,
    );
    expect(rest.body.data[0]).toMatchObject({
      id: one.id,
      event_id: event.id,
      event_type: 'consent.withdrawn',
      status: 'RETRYING',
      response_status: 500,
      error: 'http_500',
    });
    expect(JSON.stringify(log.body)).not.toContain('payload');

    // The latest attempt is still in flight.
    const busy = await call(adminA, 'POST', `/webhooks/deliveries/${one.id}/redeliver`);
    expect(busy.status).toBe(409);
    expect(code(busy)).toBe('delivery_in_progress');

    await owner.webhookDelivery.update({
      where: { id: two.id },
      data: { status: 'DEAD_LETTERED' },
    });
    const ok = await call<Schemas['WebhookQueued']>(
      adminA,
      'POST',
      `/webhooks/deliveries/${one.id}/redeliver`,
    );
    expect(ok.status).toBe(202);
    expect(ok.body.event_id).toBe(event.id);
    const req = await owner.outboxEvent.findFirstOrThrow({
      where: { tenantId: tenantA, eventType: 'webhook.redelivery_requested', aggregateId: e.id },
    });
    expect(req.payload).toMatchObject({ data: { endpoint_id: e.id, event_id: event.id } });

    await call(adminA, 'PATCH', `/webhooks/${e.id}`, { status: 'DISABLED' });
    const off = await call(adminA, 'POST', `/webhooks/deliveries/${one.id}/redeliver`);
    expect(off.status).toBe(409);
  });
});

describe('isolation and roles', () => {
  it('another workspace’s endpoint and delivery are 404 on every route', async () => {
    const mine = await createEndpoint({}, adminA);
    const event = await owner.outboxEvent.create({
      data: {
        tenantId: tenantA,
        eventType: 'consent.withdrawn',
        aggregateType: 'consent',
        aggregateId: mine.id,
        payload: { version: 1, actor: { type: 'SYSTEM', id: null }, subject_ref: null, data: {} },
      },
    });
    const delivery = await owner.webhookDelivery.create({
      data: {
        tenantId: tenantA,
        endpointId: mine.id,
        outboxEventId: event.id,
        attempt: 1,
        status: 'DEAD_LETTERED',
      },
    });
    const probes: [string, string, unknown?][] = [
      ['GET', `/webhooks/${mine.id}`],
      ['PATCH', `/webhooks/${mine.id}`, { status: 'DISABLED' }],
      ['POST', `/webhooks/${mine.id}/rotate-secret`],
      ['POST', `/webhooks/${mine.id}/test`],
      ['GET', `/webhooks/${mine.id}/deliveries`],
      ['POST', `/webhooks/deliveries/${delivery.id}/redeliver`],
      ['GET', '/webhooks/not-a-uuid'],
    ];
    for (const [method, path, body] of probes) {
      const res = await call(adminB, method, path, body);
      expect(res.status, `${method} ${path}`).toBe(404);
    }
    const listed = await call<Schemas['WebhookPage']>(adminB, 'GET', '/webhooks');
    expect(listed.body.data.some((w) => w.id === mine.id)).toBe(false);
    const untouched = await owner.webhookEndpoint.findUniqueOrThrow({ where: { id: mine.id } });
    expect(untouched.status).toBe('ACTIVE');
  });

  it('CLIENT_ADMIN and PRIVACY_OFFICER (consent:manage) use every webhook route; an AUDITOR is 403, no session is 401', async () => {
    const e = await createEndpoint();
    const probes: [string, string, unknown?][] = [
      ['GET', '/webhooks'],
      [
        'POST',
        '/webhooks',
        { url: 'https://hooks.example.test/x', event_types: ['consent.granted'] },
      ],
      ['GET', `/webhooks/${e.id}`],
      ['PATCH', `/webhooks/${e.id}`, { status: 'DISABLED' }],
      ['POST', `/webhooks/${e.id}/rotate-secret`],
      ['POST', `/webhooks/${e.id}/test`],
      ['GET', `/webhooks/${e.id}/deliveries`],
      ['POST', `/webhooks/deliveries/${e.id}/redeliver`],
    ];
    for (const [method, path, body] of probes) {
      const refused = await call(auditorA, method, path, body);
      expect([refused.status, code(refused)], `${method} ${path}`).toEqual([
        403,
        'role_not_permitted',
      ]);
      expect((await call(new Browser(server), method, path, body)).status).toBe(401);
    }
    expect((await owner.webhookEndpoint.findUniqueOrThrow({ where: { id: e.id } })).status).toBe(
      'ACTIVE',
    );
    // The officer passes the permission check on every route (product owner decision, 22 Dec 2026). The
    // redelivery probe names an endpoint id, not a delivery, so it is the ordinary 404 of a missing object.
    // The PATCH (it disables the endpoint) goes last, as a disabled endpoint cannot be tested (409).
    const officerProbes = [
      ...probes.filter(([method]) => method !== 'PATCH'),
      ...probes.filter(([method]) => method === 'PATCH'),
    ];
    for (const [method, path, body] of officerProbes) {
      const res = await call(officerA, method, path, body);
      const label = `${method} ${path} ${JSON.stringify(res.body)}`;
      if (path.startsWith('/webhooks/deliveries/')) {
        expect([res.status, code(res)], label).toEqual([404, 'not_found']);
      } else {
        expect(res.status, label).toBeGreaterThanOrEqual(200);
        expect(res.status, label).toBeLessThan(300);
      }
    }
    expect((await owner.webhookEndpoint.findUniqueOrThrow({ where: { id: e.id } })).status).toBe(
      'DISABLED',
    );
  });
});
