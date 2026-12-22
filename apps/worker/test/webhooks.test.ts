/**
 * M32 signed webhooks, end to end through the relay, BullMQ and the delivery worker, with real
 * Postgres (RLS) and Redis. The receiver is an injected transport and DNS is an injected table, so
 * nothing leaves the machine; the real transport is exercised against a local server at the end.
 * Everything is synthetic (@example.test).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { EnvelopeCipher, LocalKeyProvider } from '@dpdp/crypto';
import { seedApplication, type OwnerClient } from '@dpdp/database/test-support';
import { secretContext, signBody, verifySignature, type Resolver } from '@dpdp/webhooks';
import type { Worker } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { redisConnection } from '../src/connection.js';
import type { WorkerEnv } from '../src/env.js';
import { processEvent } from '../src/events.js';
import { bullPublisher, relayOnce } from '../src/relay.js';
import type { Queues } from '../src/queues.js';
import {
  TransportError,
  classify,
  httpTransport,
  parseRetryAfter,
  retryDelayMs,
  type Transport,
  type WebhookRequest,
  type WebhookResponse,
} from '../src/webhooks.js';
import { startWorkers } from '../src/workers.js';
import {
  FakeMailer,
  addAdmin,
  captureLogs,
  clearPendingOutbox,
  dumpQueues,
  emit,
  newTenant,
  ownerClient,
  testEnv,
  testQueues,
  waitFor,
  type TestTenant,
} from './support/helpers.js';

const cipher = new EnvelopeCipher(LocalKeyProvider.fromEnv());
const hex = (n = 4) => randomBytes(n).toString('hex');
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Public addresses for the fake DNS. Anything not listed does not resolve. */
const DNS = new Map<string, string>([['hooks.example.test', '8.8.8.8']]);
const resolver: Resolver = async (host) => {
  const address = DNS.get(host);
  if (!address) throw new Error('ENOTFOUND');
  return [{ address, family: 4 }];
};

type Reply = number | { status: number; text?: string; retryAfter?: string } | Error;
interface Seen {
  request: WebhookRequest;
  body: { id: string; type: string; tenant_id: string; data: Record<string, unknown> };
}
/** A receiver: records every request and answers from `script(n)` (n counts from 1). */
function receiver(script: (n: number) => Reply = () => 200) {
  const seen: Seen[] = [];
  const send: Transport = async (request) => {
    seen.push({ request, body: JSON.parse(request.body) });
    const reply = script(seen.length);
    if (reply instanceof Error) throw reply;
    const r = typeof reply === 'number' ? { status: reply } : reply;
    return {
      status: r.status,
      text: 'text' in r ? (r.text ?? '') : '',
      retryAfter: 'retryAfter' in r ? (r.retryAfter ?? null) : null,
    } satisfies WebhookResponse;
  };
  return { seen, send };
}

let owner: OwnerClient;
let logs: ReturnType<typeof captureLogs>;
beforeAll(() => {
  owner = ownerClient();
  logs = captureLogs();
});
afterAll(async () => {
  logs.stop();
  await clearPendingOutbox(owner);
  await owner.$disconnect();
});

interface Rig {
  env: WorkerEnv;
  queues: Queues;
  workers: Worker[];
  close(): Promise<void>;
}
function rig(
  send: Transport,
  overrides: Record<string, string> = {},
  dns: Resolver = resolver,
): Rig {
  const env = testEnv({ WEBHOOK_BACKOFF_BASE_MS: '1', ...overrides });
  const queues = testQueues(env);
  const workers = startWorkers(env, redisConnection(env.REDIS_URL), queues, new FakeMailer(), {
    webhooks: { send, resolver: dns },
  });
  return {
    env,
    queues,
    workers,
    close: async () => {
      await Promise.all(workers.map((w) => w.close()));
      await queues.close();
    },
  };
}
async function relayAll(r: Rig) {
  const publish = bullPublisher(r.env, r.queues);
  for (let i = 0; i < 50; i++) if ((await relayOnce(r.env, publish)).claimed === 0) return;
}

async function endpoint(
  t: TestTenant,
  over: {
    url?: string;
    eventTypes?: string[];
    applicationId?: string | null;
    status?: 'ACTIVE' | 'DISABLED';
    secret?: string;
    previous?: { secret: string; validUntil: Date };
  } = {},
) {
  const secret = over.secret ?? `whsec_${hex(16)}`;
  const store = async (plaintext: string) =>
    (
      await owner.encryptedCredential.create({
        data: {
          tenantId: t.tenantId,
          purpose: 'WEBHOOK_SIGNING_SECRET',
          ciphertext: new Uint8Array(await cipher.encrypt(plaintext, secretContext(t.tenantId))),
          keyVersion: 1,
        },
      })
    ).id;
  const signingSecretId = await store(secret);
  const previousId = over.previous ? await store(over.previous.secret) : null;
  const row = await owner.webhookEndpoint.create({
    data: {
      tenantId: t.tenantId,
      url: over.url ?? 'https://hooks.example.test/in',
      eventTypes: over.eventTypes ?? ['consent.withdrawn'],
      applicationId: over.applicationId ?? null,
      status: over.status ?? 'ACTIVE',
      signingSecretId,
      previousSigningSecretId: previousId,
      previousSecretValidUntil: over.previous?.validUntil ?? null,
      createdById: t.adminId,
    },
  });
  return { id: row.id, secret };
}

const consent = (t: TestTenant, applicationId: string | null = null) =>
  emit(
    owner,
    t.tenantId,
    'consent.withdrawn',
    {
      consent_event_id: randomUUID(),
      purpose_id: randomUUID(),
      purpose_version_id: randomUUID(),
      notice_version_id: null,
      application_id: applicationId,
    },
    { type: 'WEB_SDK', id: applicationId },
  );

const rows = (endpointId: string, eventId?: string) =>
  owner.webhookDelivery.findMany({
    where: { endpointId, ...(eventId ? { outboxEventId: eventId } : {}) },
    orderBy: { attempt: 'asc' },
  });
/** Waits until at least `n` attempt rows exist and none is PENDING. */
const settled = (endpointId: string, eventId: string, n: number) =>
  waitFor(async () => {
    const list = await rows(endpointId, eventId);
    return list.length >= n && list.every((r) => r.status !== 'PENDING') ? list : null;
  }, `deliveries of ${eventId}`);
const failures = async (endpointId: string) =>
  (await owner.webhookEndpoint.findUniqueOrThrow({ where: { id: endpointId } }))
    .consecutiveFailures;
const sig = (s: Seen) => s.request.headers['x-dpdp-signature']!;
const ts = (s: Seen) => s.request.headers['x-dpdp-timestamp']!;

describe('T05: consent.withdrawn is delivered once, signed, and retried safely', () => {
  it('delivers the envelope once with a valid signature and the documented headers', async () => {
    const t = await newTenant(owner);
    const ep = await endpoint(t);
    const rcv = receiver();
    const r = rig(rcv.send);
    try {
      const eventId = await consent(t);
      await relayAll(r);
      const list = await settled(ep.id, eventId, 1);
      await sleep(300); // a duplicate would have arrived by now

      expect(rcv.seen).toHaveLength(1);
      const seen = rcv.seen[0]!;
      expect(seen.request.url.href).toBe('https://hooks.example.test/in');
      expect(seen.request.address).toEqual({ address: '8.8.8.8', family: 4 });
      expect(seen.request.timeoutMs).toBe(10_000);
      const h = seen.request.headers;
      expect(h['x-dpdp-event-id']).toBe(eventId);
      expect(h['x-dpdp-event-type']).toBe('consent.withdrawn');
      expect(ts(seen)).toMatch(/^\d{10}$/);
      expect(verifySignature(ep.secret, sig(seen), ts(seen), seen.request.body)).toBe(true);
      expect(sig(seen).split(',')).toHaveLength(1);
      expect(seen.body).toMatchObject({
        id: eventId,
        type: 'consent.withdrawn',
        version: 1,
        tenant_id: t.tenantId,
        actor: { type: 'WEB_SDK' },
        subject_ref: null,
      });
      expect(Object.keys(seen.body.data).sort()).toEqual([
        'application_id',
        'consent_event_id',
        'notice_version_id',
        'purpose_id',
        'purpose_version_id',
      ]);

      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({
        attempt: 1,
        status: 'SUCCEEDED',
        responseStatus: 200,
        error: null,
      });
      expect(list[0]!.durationMs).toBeGreaterThanOrEqual(0);
      expect(list[0]!.deliveredAt).not.toBeNull();
    } finally {
      await r.close();
    }
  });

  it('a receiver that answers 500 twice then 200: one success, three attempts, same event id each time', async () => {
    const t = await newTenant(owner);
    const ep = await endpoint(t);
    const rcv = receiver((n) => (n <= 2 ? { status: 500, text: 'upstream down' } : 200));
    const r = rig(rcv.send);
    try {
      const eventId = await consent(t);
      await relayAll(r);
      const list = await settled(ep.id, eventId, 3);
      await sleep(200);

      expect(rcv.seen).toHaveLength(3);
      expect(new Set(rcv.seen.map((s) => s.request.headers['x-dpdp-event-id']))).toEqual(
        new Set([eventId]),
      );
      expect(new Set(rcv.seen.map((s) => s.body.id))).toEqual(new Set([eventId]));
      for (const s of rcv.seen) {
        expect(verifySignature(ep.secret, sig(s), ts(s), s.request.body)).toBe(true);
      }
      expect(list.map((x) => [x.attempt, x.status, x.responseStatus])).toEqual([
        [1, 'RETRYING', 500],
        [2, 'RETRYING', 500],
        [3, 'SUCCEEDED', 200],
      ]);
      expect(list[0]!.responseExcerpt).toBe('upstream down');
      expect(list.filter((x) => x.status === 'SUCCEEDED')).toHaveLength(1);
      expect(await failures(ep.id)).toBe(0);
    } finally {
      await r.close();
    }
  });

  it('replaying the same outbox event creates no second delivery', async () => {
    const t = await newTenant(owner);
    const ep = await endpoint(t);
    const rcv = receiver();
    const r = rig(rcv.send);
    try {
      const eventId = await consent(t);
      await relayAll(r);
      await settled(ep.id, eventId, 1);
      const job = {
        data: {
          tenantId: t.tenantId,
          requestId: null,
          triggeredBy: null,
          outboxEventId: eventId,
          eventType: 'consent.withdrawn',
        },
        id: eventId,
        attemptsMade: 0,
        opts: { attempts: 3 },
      };
      await processEvent(job, r.env, r.queues);
      await processEvent(job, r.env, r.queues);
      await sleep(300);
      expect(rcv.seen).toHaveLength(1);
      expect(await rows(ep.id, eventId)).toHaveLength(1);
    } finally {
      await r.close();
    }
  });
});

describe('who receives what', () => {
  it('only ACTIVE endpoints of the same tenant that subscribe to the type and match the application', async () => {
    const a = await newTenant(owner);
    const b = await newTenant(owner);
    const appOne = (await seedApplication(owner, a.tenantId, a.adminId, 'one.example.test')).id;
    const appTwo = (await seedApplication(owner, a.tenantId, a.adminId, 'two.example.test')).id;
    const all = await endpoint(a, { eventTypes: ['consent.withdrawn', 'consent.granted'] });
    const granted = await endpoint(a, { eventTypes: ['consent.granted'] });
    const off = await endpoint(a, { status: 'DISABLED' });
    const scopedOne = await endpoint(a, { applicationId: appOne });
    const scopedTwo = await endpoint(a, { applicationId: appTwo });
    const foreign = await endpoint(b);
    const rcv = receiver();
    const r = rig(rcv.send);
    try {
      const withApp = await consent(a, appOne);
      const noApp = await consent(a, null);
      await relayAll(r);
      await settled(all.id, withApp, 1);
      await settled(all.id, noApp, 1);
      await settled(scopedOne.id, withApp, 1);
      await sleep(300);

      expect(await rows(scopedOne.id, noApp)).toHaveLength(0); // an application endpoint skips events without one
      for (const other of [granted, off, scopedTwo, foreign]) {
        expect(await rows(other.id)).toHaveLength(0);
      }
      // withdrawn(appOne): all + scopedOne; withdrawn(no application): all.
      expect(rcv.seen).toHaveLength(3);
    } finally {
      await r.close();
    }
  });

  it('webhook.test goes to that endpoint only, whatever else subscribes', async () => {
    const t = await newTenant(owner);
    const target = await endpoint(t, { eventTypes: ['notice.published'] });
    const bystander = await endpoint(t, { eventTypes: ['webhook.test'] });
    const rcv = receiver();
    const r = rig(rcv.send);
    try {
      const eventId = await emit(owner, t.tenantId, 'webhook.test', { endpoint_id: target.id });
      await relayAll(r);
      await settled(target.id, eventId, 1);
      await sleep(200);
      expect(rcv.seen).toHaveLength(1);
      expect(rcv.seen[0]!.request.headers['x-dpdp-event-type']).toBe('webhook.test');
      expect(rcv.seen[0]!.body.data).toEqual({ endpoint_id: target.id });
      expect(await rows(bystander.id)).toHaveLength(0);
    } finally {
      await r.close();
    }
  });
});

describe('retry policy', () => {
  it('honours Retry-After on 429', async () => {
    const t = await newTenant(owner);
    const ep = await endpoint(t);
    const rcv = receiver((n) => (n === 1 ? { status: 429, retryAfter: '3' } : 200));
    const r = rig(rcv.send);
    try {
      const before = Date.now();
      const eventId = await consent(t);
      await relayAll(r);
      const first = await waitFor(async () => {
        const list = await rows(ep.id, eventId);
        return list[0]?.status === 'RETRYING' ? list[0] : null;
      }, 'first attempt');
      expect(first.responseStatus).toBe(429);
      expect(first.nextAttemptAt!.getTime() - before).toBeGreaterThanOrEqual(2900);
      await sleep(300);
      expect(rcv.seen).toHaveLength(1); // the next attempt waits for the 3 s
    } finally {
      await r.close();
    }
  });

  it.each([
    [400, 'http_400'],
    [404, 'http_404'],
    [302, 'redirect_not_followed'],
  ])(
    '%i is final: one attempt, FAILED (%s), counted against the endpoint',
    async (status, code) => {
      const t = await newTenant(owner);
      const ep = await endpoint(t);
      const rcv = receiver(() => status);
      const r = rig(rcv.send);
      try {
        const eventId = await consent(t);
        await relayAll(r);
        const list = await settled(ep.id, eventId, 1);
        await sleep(200);
        expect(rcv.seen).toHaveLength(1);
        expect(list).toHaveLength(1);
        expect(list[0]).toMatchObject({ status: 'FAILED', error: code, nextAttemptAt: null });
        expect(await failures(ep.id)).toBe(1);
      } finally {
        await r.close();
      }
    },
  );

  it('a network error is retried; after the last attempt the delivery is DEAD_LETTERED and a redelivery works', async () => {
    const t = await newTenant(owner);
    const ep = await endpoint(t);
    let healthy = false;
    const rcv = receiver(() => (healthy ? 200 : new TransportError('connection_refused')));
    const r = rig(rcv.send, { WEBHOOK_MAX_ATTEMPTS: '3' });
    try {
      const eventId = await consent(t);
      await relayAll(r);
      const dead = await settled(ep.id, eventId, 3);
      expect(dead.map((x) => [x.attempt, x.status, x.error])).toEqual([
        [1, 'RETRYING', 'connection_refused'],
        [2, 'RETRYING', 'connection_refused'],
        [3, 'DEAD_LETTERED', 'connection_refused'],
      ]);
      expect(dead[2]!.nextAttemptAt).toBeNull();
      expect(await failures(ep.id)).toBe(1);
      expect(rcv.seen).toHaveLength(3);

      // The customer fixes the receiver and presses "redeliver" (the API writes this outbox event).
      healthy = true;
      await emit(owner, t.tenantId, 'webhook.redelivery_requested', {
        endpoint_id: ep.id,
        event_id: eventId,
      });
      await relayAll(r);
      const after = await waitFor(async () => {
        const list = await rows(ep.id, eventId);
        return list.length === 4 && list[3]!.status === 'SUCCEEDED' ? list : null;
      }, 'redelivery');
      expect(after[3]).toMatchObject({ attempt: 4, status: 'SUCCEEDED', responseStatus: 200 });
      expect(rcv.seen[3]!.request.headers['x-dpdp-event-id']).toBe(eventId);
      expect(await failures(ep.id)).toBe(0);
    } finally {
      await r.close();
    }
  });

  it('a redelivery request while an attempt is in flight is ignored', async () => {
    const t = await newTenant(owner);
    const ep = await endpoint(t);
    const rcv = receiver(() => 503);
    const r = rig(rcv.send, { WEBHOOK_MAX_ATTEMPTS: '2', WEBHOOK_BACKOFF_BASE_MS: '600000' });
    try {
      const eventId = await consent(t);
      await relayAll(r);
      await waitFor(async () => (await rows(ep.id, eventId)).length === 2, 'retry scheduled');
      await emit(owner, t.tenantId, 'webhook.redelivery_requested', {
        endpoint_id: ep.id,
        event_id: eventId,
      });
      await relayAll(r);
      await sleep(400);
      expect(await rows(ep.id, eventId)).toHaveLength(2); // attempt 2 is PENDING (waiting 10 min)
      expect(rcv.seen).toHaveLength(1);
    } finally {
      await r.close();
    }
  });

  it('a redelivered series gets a fresh retry budget', async () => {
    const t = await newTenant(owner);
    const ep = await endpoint(t);
    const rcv = receiver(() => 503);
    const r = rig(rcv.send, { WEBHOOK_MAX_ATTEMPTS: '2' });
    try {
      const eventId = await consent(t);
      await relayAll(r);
      await settled(ep.id, eventId, 2);
      await emit(owner, t.tenantId, 'webhook.redelivery_requested', {
        endpoint_id: ep.id,
        event_id: eventId,
      });
      await relayAll(r);
      const list = await waitFor(async () => {
        const l = await rows(ep.id, eventId);
        return l.length === 4 && l.every((x) => x.status !== 'PENDING') ? l : null;
      }, 'second series');
      expect(list.map((x) => x.status)).toEqual([
        'RETRYING',
        'DEAD_LETTERED',
        'RETRYING',
        'DEAD_LETTERED',
      ]);
    } finally {
      await r.close();
    }
  });

  it('after N consecutive failed deliveries the endpoint is DISABLED, the admins are told and nothing more is sent', async () => {
    const t = await newTenant(owner);
    const second = await addAdmin(owner, t.tenantId);
    const ep = await endpoint(t);
    const rcv = receiver(() => 400);
    const r = rig(rcv.send, { WEBHOOK_DISABLE_AFTER: '2' });
    try {
      const e1 = await consent(t);
      const e2 = await consent(t);
      await relayAll(r);
      await settled(ep.id, e1, 1);
      await settled(ep.id, e2, 1);
      const row = await waitFor(async () => {
        const x = await owner.webhookEndpoint.findUniqueOrThrow({ where: { id: ep.id } });
        return x.status === 'DISABLED' ? x : null;
      }, 'endpoint disabled');
      expect(row.consecutiveFailures).toBe(2);

      const notes = await owner.notification.findMany({
        where: { tenantId: t.tenantId, templateKey: 'webhook_endpoint_disabled' },
      });
      expect(new Set(notes.map((n) => n.recipientUserId))).toEqual(new Set([t.adminId, second.id]));
      expect(notes.map((n) => n.channel).sort()).toEqual(['EMAIL', 'EMAIL', 'IN_APP', 'IN_APP']);
      expect(JSON.stringify(notes)).not.toContain('hooks.example.test');
      const audit = await owner.auditEvent.findMany({
        where: { tenantId: t.tenantId, action: 'webhook.auto_disabled' },
      });
      expect(audit).toHaveLength(1);

      const e3 = await consent(t);
      await relayAll(r);
      await sleep(300);
      expect(await rows(ep.id, e3)).toHaveLength(0);
      expect(rcv.seen).toHaveLength(2);
    } finally {
      await r.close();
    }
  });

  it('a success resets the counter', async () => {
    const t = await newTenant(owner);
    const ep = await endpoint(t);
    await owner.webhookEndpoint.update({ where: { id: ep.id }, data: { consecutiveFailures: 5 } });
    const r = rig(receiver().send);
    try {
      const eventId = await consent(t);
      await relayAll(r);
      await settled(ep.id, eventId, 1);
      await waitFor(async () => (await failures(ep.id)) === 0, 'counter reset');
    } finally {
      await r.close();
    }
  });
});

describe('SSRF at delivery time', () => {
  it.each([
    [
      'a hostname that now resolves to a private address (DNS rebinding)',
      'https://rebind.example.test/in',
    ],
    ['the metadata address', 'https://169.254.169.254/latest/meta-data/'],
    ['loopback', 'https://127.0.0.1/in'],
    ['IPv6 loopback', 'https://[::1]/in'],
  ])('refuses %s without sending anything', async (_label, url) => {
    const t = await newTenant(owner);
    const ep = await endpoint(t, { url });
    const rcv = receiver();
    // rebind.example.test "was public when the endpoint was created"; now the table says private.
    const dns: Resolver = async (host) =>
      host === 'rebind.example.test' ? [{ address: '10.0.0.5', family: 4 }] : resolver(host);
    const r = rig(rcv.send, {}, dns);
    try {
      const eventId = await consent(t);
      await relayAll(r);
      const list = await settled(ep.id, eventId, 1);
      expect(rcv.seen).toHaveLength(0);
      expect(list[0]).toMatchObject({
        status: 'FAILED',
        error: 'ssrf_blocked',
        responseStatus: null,
      });
    } finally {
      await r.close();
    }
  });

  it('refuses an http:// URL that bypassed the API, and retries a host that does not resolve', async () => {
    const t = await newTenant(owner);
    const plain = await endpoint(t, { url: 'http://hooks.example.test/in' });
    const gone = await endpoint(t, { url: 'https://gone.example.test/in' });
    const rcv = receiver();
    const r = rig(rcv.send, { WEBHOOK_MAX_ATTEMPTS: '2' });
    try {
      const eventId = await consent(t);
      await relayAll(r);
      expect((await settled(plain.id, eventId, 1))[0]).toMatchObject({
        status: 'FAILED',
        error: 'not_https',
      });
      const list = await settled(gone.id, eventId, 2);
      expect(list.map((x) => [x.status, x.error])).toEqual([
        ['RETRYING', 'dns_unresolvable'],
        ['DEAD_LETTERED', 'dns_unresolvable'],
      ]);
      expect(rcv.seen).toHaveLength(0);
    } finally {
      await r.close();
    }
  });
});

describe('secret rotation overlap', () => {
  it('sends two signatures while the old secret is valid and only the new one after', async () => {
    const t = await newTenant(owner);
    const oldSecret = `whsec_${hex(16)}`;
    const newSecret = `whsec_${hex(16)}`;
    const during = await endpoint(t, {
      url: 'https://hooks.example.test/during',
      secret: newSecret,
      previous: { secret: oldSecret, validUntil: new Date(Date.now() + 3600_000) },
    });
    const expired = await endpoint(t, {
      url: 'https://hooks.example.test/expired',
      secret: newSecret,
      previous: { secret: oldSecret, validUntil: new Date(Date.now() - 1000) },
    });
    const rcv = receiver();
    const r = rig(rcv.send);
    try {
      const eventId = await consent(t);
      await relayAll(r);
      await settled(during.id, eventId, 1);
      await settled(expired.id, eventId, 1);
      const at = (path: string) => rcv.seen.find((s) => s.request.url.pathname === path)!;

      const both = at('/during');
      const body = both.request.body;
      expect(sig(both)).toBe(
        `v1=${signBody(newSecret, Number(ts(both)), body)},v1=${signBody(oldSecret, Number(ts(both)), body)}`,
      );
      expect(verifySignature(newSecret, sig(both), ts(both), body)).toBe(true);
      expect(verifySignature(oldSecret, sig(both), ts(both), body)).toBe(true);

      const only = at('/expired');
      expect(sig(only)).toBe(`v1=${signBody(newSecret, Number(ts(only)), only.request.body)}`);
      expect(verifySignature(newSecret, sig(only), ts(only), only.request.body)).toBe(true);
      expect(verifySignature(oldSecret, sig(only), ts(only), only.request.body)).toBe(false);
    } finally {
      await r.close();
    }
  });
});

describe('secrets and URLs stay out of storage, queues and logs', () => {
  it('no secret or URL in delivery rows, job runs, queue payloads, notifications or log lines', async () => {
    const t = await newTenant(owner);
    const secret = `whsec_${hex(16)}`;
    const mark = `MARK${hex(4)}`;
    const ep = await endpoint(t, { secret, url: `https://hooks.example.test/in?token=${mark}` });
    const rcv = receiver((n) => (n === 1 ? 500 : 200));
    const r = rig(rcv.send);
    try {
      const eventId = await consent(t);
      await relayAll(r);
      await settled(ep.id, eventId, 2);
      const haystack = JSON.stringify([
        await rows(ep.id),
        await owner.jobRun.findMany({ where: { tenantId: t.tenantId } }),
        await owner.notification.findMany({ where: { tenantId: t.tenantId } }),
        await dumpQueues(r.queues),
        logs.lines,
      ]);
      expect(haystack).not.toContain(secret);
      expect(haystack).not.toContain(mark);
      const creds = await owner.encryptedCredential.findMany({ where: { tenantId: t.tenantId } });
      for (const c of creds) expect(Buffer.from(c.ciphertext).includes(secret)).toBe(false);
    } finally {
      await r.close();
    }
  });
});

describe('policy helpers', () => {
  it('backoff follows the schedule with jitter; Retry-After is a floor capped at 24 h', () => {
    const base = 30_000;
    const gaps = [1, 2, 3, 4, 5, 6, 7].map((n) => retryDelayMs(n, base, 0.5));
    expect(gaps).toEqual([30_000, 120_000, 600_000, 1_800_000, 7_200_000, 21_600_000, 50_400_000]);
    const total = gaps.reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThan(22 * 3600_000);
    expect(total).toBeLessThan(24 * 3600_000);
    expect(retryDelayMs(1, base, 0)).toBeCloseTo(24_000, 3);
    expect(retryDelayMs(1, base, 1)).toBeCloseTo(36_000, 3);
    expect(retryDelayMs(1, base, 0.5, 90_000)).toBe(90_000);
    expect(retryDelayMs(1, base, 0.5, 90 * 24 * 3600_000)).toBe(24 * 3600_000);
  });

  it('parses Retry-After seconds and dates and ignores junk', () => {
    const now = new Date('2026-12-24T10:00:00Z');
    expect(parseRetryAfter('120', now)).toBe(120_000);
    expect(parseRetryAfter('Thu, 24 Dec 2026 10:01:00 GMT', now)).toBe(60_000);
    expect(parseRetryAfter('Thu, 24 Dec 2026 09:00:00 GMT', now)).toBe(0);
    expect(parseRetryAfter('soon', now)).toBe(0);
    expect(parseRetryAfter(null, now)).toBe(0);
  });

  it('classifies statuses', () => {
    const now = new Date();
    expect(classify(204, null, now).kind).toBe('success');
    for (const s of [408, 429, 500, 502, 503]) expect(classify(s, null, now).kind).toBe('retry');
    for (const s of [301, 302, 307, 400, 401, 403, 404, 410, 422]) {
      expect(classify(s, null, now).kind).toBe('final');
    }
  });
});

describe('the real transport (local HTTP server, pinned address)', () => {
  let server: http.Server;
  let port: number;
  const received: { headers: http.IncomingHttpHeaders; body: string }[] = [];
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        received.push({ headers: req.headers, body });
        if (req.url === '/redirect') return void res.writeHead(302, { location: '/landed' }).end();
        if (req.url === '/big') return void res.writeHead(200).end('x'.repeat(5000));
        if (req.url === '/limited') {
          return void res.writeHead(429, { 'retry-after': '7' }).end('slow\u0000down');
        }
        if (req.url === '/hang') return;
        res.writeHead(200).end('ok');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });
  const call = (path: string, over: Partial<WebhookRequest> = {}) =>
    httpTransport({
      // This host name resolves nowhere: only the pinned address can reach the server.
      url: new URL(`http://pinned.example.test:${port}${path}`),
      address: { address: '127.0.0.1', family: 4 },
      headers: { 'x-dpdp-event-id': 'e1' },
      body: '{"a":1}',
      timeoutMs: 2000,
      ...over,
    });

  it('connects to the pinned address and posts the body and headers', async () => {
    expect(await call('/in')).toEqual({ status: 200, text: 'ok', retryAfter: null });
    const got = received.at(-1)!;
    expect(got.body).toBe('{"a":1}');
    expect(got.headers['x-dpdp-event-id']).toBe('e1');
    expect(got.headers['content-type']).toBe('application/json');
    expect(got.headers.host).toBe(`pinned.example.test:${port}`);
  });

  it('does not follow a redirect, keeps at most 1 KB of text, strips control characters, reads Retry-After', async () => {
    const before = received.length;
    expect((await call('/redirect')).status).toBe(302);
    expect(received.length).toBe(before + 1);
    expect((await call('/big')).text).toHaveLength(1024);
    expect(await call('/limited')).toEqual({ status: 429, text: 'slowdown', retryAfter: '7' });
  });

  it('reports a timeout and a refused connection as codes', async () => {
    await expect(call('/hang', { timeoutMs: 150 })).rejects.toMatchObject({ code: 'timeout' });
    await expect(
      call('/in', { url: new URL('http://pinned.example.test:1/x') }),
    ).rejects.toMatchObject({ code: 'connection_refused' });
  });
});
