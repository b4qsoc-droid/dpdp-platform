/**
 * Email delivery of one notification. The recipient address is resolved inside the tenant
 * transaction (app_notification_email), held in memory for the send, and never stored, queued or
 * logged. The delivery history lives on the notification row: status, attempts, last_error (a code)
 * and sent_at.
 */
import { EnvelopeCipher, LocalKeyProvider } from '@dpdp/crypto';
import { withTenantJob, resolveNotificationEmail } from '@dpdp/database';
import type { Mailer } from '@dpdp/auth';
import type { Job } from 'bullmq';
import type { WorkerEnv } from './env.js';
import { JobError, mailErrorCode, toSafeError } from './errors.js';
import { recordJobRun } from './job-runs.js';
import { absoluteLink, isSafePath } from './links.js';
import { QUEUES, type DeliveryJobData } from './queues.js';
import { TEMPLATES, isTemplateKey } from './templates.js';

export type DeliveryOutcome = 'sent' | 'skipped';

type Prepared =
  { kind: 'skip' } | { kind: 'send'; to: string; title: string; body: string; attempts: number };

/** Built on first use: the key provider is only needed for notifications to a Data Principal. */
let defaultCipher: EnvelopeCipher | undefined;
const envCipher = () => (defaultCipher ??= new EnvelopeCipher(LocalKeyProvider.fromEnv()));

export async function deliverNotification(
  job: Pick<Job<DeliveryJobData>, 'data' | 'id' | 'attemptsMade' | 'opts'>,
  env: Pick<WorkerEnv, 'APP_BASE_URL'> & { PUBLIC_BASE_URL?: string | undefined },
  mailer: Mailer,
  cipher: () => EnvelopeCipher = envCipher,
): Promise<DeliveryOutcome> {
  const payload = {
    tenantId: job.data.tenantId,
    requestId: job.data.requestId,
    triggeredBy: job.data.triggeredBy,
  };
  const notificationId = job.data.notificationId;
  const jobId = String(job.id ?? notificationId);
  const attempt = job.attemptsMade + 1;
  const finalAttempt = attempt >= (job.opts.attempts ?? 1);
  const run = (status: 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'QUEUED', error?: string) =>
    recordJobRun(payload, {
      queue: QUEUES.delivery,
      jobName: 'send-email',
      jobId,
      status,
      attempts: attempt,
      summary: { notificationId },
      ...(error ? { error } : {}),
    });

  try {
    await run('RUNNING');

    // Phase 1: decide, resolve the address, mark SENDING.
    const prepared = await withTenantJob(payload, async (db, ctx): Promise<Prepared> => {
      const n = await db.notification.findFirst({
        where: { id: notificationId, tenantId: ctx.tenantId, channel: 'EMAIL' },
        select: {
          id: true,
          status: true,
          recipientUserId: true,
          recipientAddressEnc: true,
          payload: true,
          templateKey: true,
          attempts: true,
        },
      });
      if (!n || n.status === 'SENT' || n.status === 'CANCELLED') return { kind: 'skip' };
      const cancel = async (code: string): Promise<Prepared> => {
        await db.notification.update({
          where: { id: n.id },
          data: { status: 'CANCELLED', lastError: code },
        });
        return { kind: 'skip' };
      };
      if (!isTemplateKey(n.templateKey)) return cancel('invalid_notification');
      let to: string | null;
      let link: string = TEMPLATES[n.templateKey].path;
      let origin = env.APP_BASE_URL;
      if (n.recipientUserId) {
        to = await resolveNotificationEmail(db, ctx.tenantId, n.recipientUserId);
      } else if (n.recipientAddressEnc) {
        // A Data Principal has no account: the address is stored encrypted on the notification itself
        // and decrypted here, in memory, for this send. The link points at their privacy centre.
        to = (
          await cipher().decrypt(
            n.recipientAddressEnc,
            `${ctx.tenantId}:notifications.recipient_address_enc`,
          )
        ).toString('utf8');
        const stored = (n.payload as { link?: unknown } | null)?.link;
        if (typeof stored !== 'string' || !isSafePath(stored))
          return cancel('invalid_notification');
        link = stored;
        origin = env.PUBLIC_BASE_URL ?? env.APP_BASE_URL;
      } else {
        return cancel('invalid_notification');
      }
      // The person left the workspace (or never was a member) since the event: nothing to send.
      if (!to) return cancel('recipient_unavailable');
      const template = TEMPLATES[n.templateKey];
      await db.notification.update({
        where: { id: n.id },
        data: { status: 'SENDING', attempts: { increment: 1 } },
      });
      return {
        kind: 'send',
        to,
        title: template.title,
        body: template.body.replace('{link}', absoluteLink(origin, link)),
        attempts: n.attempts + 1,
      };
    });
    if (prepared.kind === 'skip') {
      await run('SUCCEEDED');
      return 'skipped';
    }

    // Send outside any transaction. Only a code survives a failure.
    let failure: string | null = null;
    try {
      await mailer.send({ to: prepared.to, subject: prepared.title, text: prepared.body });
    } catch (err) {
      failure = mailErrorCode(err);
    }

    // Phase 2: record the outcome.
    await withTenantJob(payload, (db, ctx) =>
      db.notification.updateMany({
        where: { id: notificationId, tenantId: ctx.tenantId },
        data: failure
          ? { status: finalAttempt ? 'FAILED' : 'QUEUED', lastError: failure }
          : { status: 'SENT', sentAt: new Date(), lastError: null },
      }),
    );
    if (failure) {
      await run(finalAttempt ? 'FAILED' : 'QUEUED', failure);
      throw new JobError(failure); // BullMQ backs off and retries; the message is the code
    }
    await run('SUCCEEDED');
    return 'sent';
  } catch (err) {
    const safe = toSafeError(err);
    if (!(err instanceof JobError)) {
      await run('FAILED', safe.code).catch(() => undefined);
    }
    throw safe;
  }
}
