/**
 * The real SMTP path: the worker sends through the existing SmtpMailer to Mailpit, and what lands in
 * the inbox is the safe template, nothing else.
 */
import { SmtpMailer } from '@dpdp/auth';
import type { OwnerClient } from '@dpdp/database/test-support';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { redisConnection } from '../src/connection.js';
import { bullPublisher, relayOnce } from '../src/relay.js';
import { startWorkers } from '../src/workers.js';
import {
  clearPendingOutbox,
  emit,
  newTenant,
  ownerClient,
  testEnv,
  testQueues,
  waitFor,
} from './support/helpers.js';

const base = () => `http://localhost:${process.env.MAILPIT_UI_HOST_PORT ?? '18025'}`;

interface Summary {
  ID: string;
  Subject: string;
}

async function inbox(to: string): Promise<Summary[]> {
  const res = await fetch(`${base()}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
  if (!res.ok) throw new Error(`Mailpit search failed: ${res.status}`);
  return ((await res.json()) as { messages: Summary[] }).messages;
}

let owner: OwnerClient;
beforeAll(() => {
  owner = ownerClient();
});
// One `relayOnce` claims a batch of the oldest pending events. Events other test files left behind
// would fill that batch and this test's own event would never be sent.
beforeEach(async () => {
  await clearPendingOutbox(owner);
});
afterAll(async () => {
  await clearPendingOutbox(owner);
  await owner.$disconnect();
});

describe('delivery through SMTP (Mailpit)', () => {
  it('sends the workspace-ready email with a generic subject, our own link and no personal data', async () => {
    const env = testEnv();
    const queues = testQueues(env);
    const mailer = new SmtpMailer(env);
    const workers = startWorkers(env, redisConnection(env.REDIS_URL), queues, mailer);
    try {
      const t = await newTenant(owner);
      await emit(owner, t.tenantId, 'tenant.created', {}, { type: 'USER', id: t.adminId });
      await relayOnce(env, bullPublisher(env, queues));

      const message = await waitFor(async () => (await inbox(t.adminEmail))[0], 'email in Mailpit');
      expect(message.Subject).toBe('Your workspace is ready');
      const full = (await (await fetch(`${base()}/api/v1/message/${message.ID}`)).json()) as {
        Text: string;
        To: { Address: string }[];
      };
      expect(full.To.map((a) => a.Address)).toEqual([t.adminEmail]);
      const tenant = await owner.tenant.findUniqueOrThrow({ where: { id: t.tenantId } });
      expect(full.Text).toContain('http://localhost:3000/workspace');
      expect(full.Text).not.toContain(tenant.name);
      expect(full.Text).not.toContain(tenant.slug);
      expect(full.Text).not.toContain(t.adminEmail);
      expect(full.Text.match(/https?:\/\/[^\s]+/g)).toEqual(['http://localhost:3000/workspace']);

      const row = await owner.notification.findFirstOrThrow({
        where: { tenantId: t.tenantId, channel: 'EMAIL' },
      });
      expect(row).toMatchObject({ status: 'SENT', attempts: 1, lastError: null });
    } finally {
      await Promise.all(workers.map((w) => w.close()));
      await queues.close();
      mailer.close();
    }
  });

  it('an unreachable SMTP server is recorded as smtp_unreachable (real transport error, no address kept)', async () => {
    const env = testEnv({ SMTP_PORT: '1', DELIVERY_ATTEMPTS: '1' });
    const queues = testQueues(env);
    const mailer = new SmtpMailer(env);
    const workers = startWorkers(env, redisConnection(env.REDIS_URL), queues, mailer);
    try {
      const t = await newTenant(owner);
      await emit(owner, t.tenantId, 'tenant.created', {}, { type: 'USER', id: t.adminId });
      await relayOnce(env, bullPublisher(env, queues));
      const row = await waitFor(
        () =>
          owner.notification.findFirst({
            where: { tenantId: t.tenantId, channel: 'EMAIL', status: 'FAILED' },
          }),
        'failed notification',
      );
      expect(row.lastError).toBe('smtp_unreachable');
      expect(row.attempts).toBe(1);
      expect(JSON.stringify(row)).not.toContain('@');
    } finally {
      await Promise.all(workers.map((w) => w.close()));
      await queues.close();
      mailer.close();
    }
  });
});
