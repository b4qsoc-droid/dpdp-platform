/**
 * Signed webhook delivery (M32, D2). Two parts, both idempotent:
 *
 *  1. `planWebhookDeliveries` runs inside the outbox consumer's tenant transaction. For an event that
 *     customers may subscribe to it creates the first attempt row (status PENDING) for every matching
 *     ACTIVE endpoint; `webhook.test` and `webhook.redelivery_requested` target one endpoint. The jobs are
 *     added to BullMQ after the commit (job id = endpoint + event + attempt, so a repeat is ignored).
 *  2. `deliverWebhook` sends one attempt: it re-checks the URL against the SSRF guard with a fresh DNS
 *     lookup, signs the envelope, posts it with a 10 s timeout and no redirects, records the outcome on
 *     the attempt row and, when the failure is retryable, creates the next PENDING row and a delayed job.
 *
 * Nothing here logs or stores a secret, a URL or a response beyond a 1 KB excerpt. Errors are codes.
 */
import http from 'node:http';
import https from 'node:https';
import { EnvelopeCipher, LocalKeyProvider } from '@dpdp/crypto';
import {
  isUuid,
  withTenantJob,
  writeAuditEvent,
  type TenantContext,
  type TenantDb,
  type TenantJobPayload,
} from '@dpdp/database';
import {
  SsrfError,
  TEST_EVENT,
  REDELIVERY_EVENT,
  dnsResolver,
  isSubscribable,
  readSigningSecret,
  signatureHeader,
  vetWebhookUrl,
  type ResolvedAddress,
  type Resolver,
} from '@dpdp/webhooks';
import type { Job } from 'bullmq';
import type { WorkerEnv } from './env.js';
import { PermanentJobError, toSafeError } from './errors.js';
import { recordJobRun } from './job-runs.js';
import { clientAdminIds, createNotifications } from './notify.js';
import {
  QUEUES,
  deliveryJobOptions,
  webhookJobOptions,
  type Queues,
  type WebhookJobData,
} from './queues.js';

// ---- transport ----------------------------------------------------------------------------

export interface WebhookRequest {
  url: URL;
  /** The address that passed the SSRF check. The connection goes here, not to a second lookup. */
  address: ResolvedAddress;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}
export interface WebhookResponse {
  status: number;
  /** At most 1 KB of the response text. */
  text: string;
  retryAfter: string | null;
}
export type Transport = (request: WebhookRequest) => Promise<WebhookResponse>;

/** Thrown by a transport. `code` is a short machine code; nothing from the library's message is kept. */
export class TransportError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'TransportError';
  }
}

const EXCERPT_BYTES = 1024;
// eslint-disable-next-line no-control-regex -- NUL and other control characters cannot be stored in text
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

function transportCode(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  const name = (err as { name?: unknown } | null)?.name;
  if (name === 'TimeoutError' || name === 'AbortError' || code === 'ABORT_ERR') return 'timeout';
  if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') return 'timeout';
  if (code === 'ECONNREFUSED') return 'connection_refused';
  if (code === 'ECONNRESET' || code === 'EPIPE') return 'connection_reset';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'dns_failed';
  if (typeof code === 'string' && /CERT|TLS|SSL|DEPTH_ZERO|SELF_SIGNED/.test(code))
    return 'tls_error';
  return 'network_error';
}

/**
 * The real transport. `lookup` is pinned to the vetted address; TLS still verifies the certificate
 * against the host name. The `http` branch exists only so the tests can talk to a local server: the
 * delivery refuses every non-https URL before it gets here (vetWebhookUrl).
 */
export const httpTransport: Transport = (req) =>
  new Promise((resolve, reject) => {
    const mod = req.url.protocol === 'http:' ? http : https;
    const signal = AbortSignal.timeout(req.timeoutMs);
    const { address, family } = req.address;
    let status = 0;
    let retryAfter: string | null = null;
    const chunks: Buffer[] = [];
    let kept = 0;
    const finish = () => {
      const text = Buffer.concat(chunks).toString('utf8').replace(CONTROL, '');
      resolve({ status, text, retryAfter });
    };
    const request = mod.request(
      {
        hostname: req.url.hostname.replace(/^\[|\]$/g, ''),
        port: req.url.port || undefined,
        path: `${req.url.pathname}${req.url.search}`,
        method: 'POST',
        agent: false,
        signal,
        headers: {
          ...req.headers,
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(req.body)),
          'user-agent': 'DPDP-Webhooks/1',
        },
        lookup: (_host, options, callback) =>
          (options as { all?: boolean }).all
            ? (callback as (e: null, a: ResolvedAddress[]) => void)(null, [{ address, family }])
            : callback(null, address, family),
      },
      (res) => {
        status = res.statusCode ?? 0;
        const ra = res.headers['retry-after'];
        retryAfter = typeof ra === 'string' ? ra : null;
        res.on('data', (chunk: Buffer) => {
          if (kept < EXCERPT_BYTES) {
            const piece = chunk.subarray(0, EXCERPT_BYTES - kept);
            chunks.push(piece);
            kept += piece.length;
          }
        });
        res.on('end', finish);
        // The receiver answered; a broken body is not a failed delivery.
        res.on('error', finish);
      },
    );
    request.on('error', (err) =>
      status ? finish() : reject(new TransportError(transportCode(err))),
    );
    request.end(req.body);
  });

// ---- retry policy -------------------------------------------------------------------------

/** Gap after attempt n, in multiples of WEBHOOK_BACKOFF_BASE_MS (30 s: 30 s, 2 m, 10 m, 30 m, 2 h, 6 h, 14 h). */
const GAP_MULTIPLIERS = [1, 4, 20, 60, 240, 720, 1680] as const;
const MAX_DELAY_MS = 24 * 3600 * 1000;

export function retryDelayMs(
  attemptsMade: number,
  baseMs: number,
  random: number,
  retryAfterMs = 0,
): number {
  const mult = GAP_MULTIPLIERS[Math.min(attemptsMade, GAP_MULTIPLIERS.length) - 1] ?? 1;
  const jittered = baseMs * mult * (0.8 + 0.4 * random);
  return Math.min(MAX_DELAY_MS, Math.max(jittered, retryAfterMs));
}

/** `Retry-After` is delta-seconds or an HTTP date. Anything else is ignored. */
export function parseRetryAfter(value: string | null, now: Date): number {
  if (!value) return 0;
  const v = value.trim();
  if (/^\d{1,9}$/.test(v)) return Number(v) * 1000;
  const at = Date.parse(v);
  return Number.isNaN(at) ? 0 : Math.max(0, at - now.getTime());
}

type Verdict =
  | { kind: 'success' }
  | { kind: 'retry'; code: string; retryAfterMs: number }
  | { kind: 'final'; code: string };

export function classify(status: number, retryAfter: string | null, now: Date): Verdict {
  if (status >= 200 && status < 300) return { kind: 'success' };
  if (status === 408 || status === 429 || status >= 500) {
    return {
      kind: 'retry',
      code: `http_${status}`,
      retryAfterMs: parseRetryAfter(retryAfter, now),
    };
  }
  // 3xx is never followed (a redirect could point inside the network); other 4xx will not change.
  return {
    kind: 'final',
    code: status >= 300 && status < 400 ? 'redirect_not_followed' : `http_${status}`,
  };
}

// ---- planning (inside the consumer's tenant transaction) -----------------------------------

export interface WebhookJobSpec {
  endpointId: string;
  outboxEventId: string;
  attempt: number;
  seriesStart: number;
}

interface StoredEvent {
  id: string;
  eventType: string;
  payload: unknown;
}

const field = (obj: unknown, key: string): unknown =>
  typeof obj === 'object' && obj !== null ? (obj as Record<string, unknown>)[key] : undefined;

export async function planWebhookDeliveries(
  db: TenantDb,
  ctx: TenantContext,
  event: StoredEvent,
): Promise<WebhookJobSpec[]> {
  const data = field(event.payload, 'data');

  if (event.eventType === REDELIVERY_EVENT) {
    const endpointId = field(data, 'endpoint_id');
    const originalId = field(data, 'event_id');
    if (!isUuid(endpointId) || !isUuid(originalId)) throw new PermanentJobError('invalid_event');
    const endpoint = await db.webhookEndpoint.findFirst({
      where: { id: endpointId, tenantId: ctx.tenantId, status: 'ACTIVE' },
      select: { id: true },
    });
    const latest = await db.webhookDelivery.findFirst({
      where: { tenantId: ctx.tenantId, endpointId, outboxEventId: originalId },
      orderBy: { attempt: 'desc' },
      select: { attempt: true, status: true },
    });
    // Nothing to redeliver, or an attempt is still in flight (also the case when this event is replayed).
    if (!endpoint || !latest || latest.status === 'PENDING' || latest.status === 'RETRYING')
      return [];
    const attempt = latest.attempt + 1;
    await db.webhookDelivery.create({
      data: { tenantId: ctx.tenantId, endpointId, outboxEventId: originalId, attempt },
    });
    return [{ endpointId, outboxEventId: originalId, attempt, seriesStart: attempt }];
  }

  let endpointIds: string[];
  if (event.eventType === TEST_EVENT) {
    const endpointId = field(data, 'endpoint_id');
    if (!isUuid(endpointId)) throw new PermanentJobError('invalid_event');
    const rows = await db.webhookEndpoint.findMany({
      where: { id: endpointId, tenantId: ctx.tenantId, status: 'ACTIVE' },
      select: { id: true },
    });
    endpointIds = rows.map((r) => r.id);
  } else if (isSubscribable(event.eventType)) {
    const applicationId = field(data, 'application_id');
    const rows = await db.webhookEndpoint.findMany({
      where: {
        tenantId: ctx.tenantId,
        status: 'ACTIVE',
        eventTypes: { has: event.eventType },
        // An endpoint tied to an application receives only that application's events.
        OR: [{ applicationId: null }, ...(isUuid(applicationId) ? [{ applicationId }] : [])],
      },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    endpointIds = rows.map((r) => r.id);
  } else {
    return [];
  }
  if (endpointIds.length === 0) return [];
  await db.webhookDelivery.createMany({
    data: endpointIds.map((endpointId) => ({
      tenantId: ctx.tenantId,
      endpointId,
      outboxEventId: event.id,
      attempt: 1,
    })),
    skipDuplicates: true,
  });
  return endpointIds.map((endpointId) => ({
    endpointId,
    outboxEventId: event.id,
    attempt: 1,
    seriesStart: 1,
  }));
}

export const webhookJobId = (s: { endpointId: string; outboxEventId: string; attempt: number }) =>
  `wh-${s.endpointId}-${s.outboxEventId}-${s.attempt}`;

/** After the commit. A repeat add of the same job id is ignored by BullMQ. */
export async function enqueueWebhookJobs(
  env: WorkerEnv,
  queues: Queues,
  payload: TenantJobPayload,
  specs: readonly WebhookJobSpec[],
  delayMs = 0,
): Promise<void> {
  for (const spec of specs) {
    await queues.webhooks.add(
      'deliver-webhook',
      { ...payload, ...spec },
      webhookJobOptions(env, webhookJobId(spec), delayMs),
    );
  }
}

// ---- delivery -----------------------------------------------------------------------------

export interface WebhookDeps {
  send?: Transport;
  resolver?: Resolver;
  cipher?: () => EnvelopeCipher;
  now?: () => Date;
  random?: () => number;
}

export type WebhookOutcome =
  'skipped' | 'succeeded' | 'retry_scheduled' | 'failed' | 'dead_lettered';

let defaultCipher: EnvelopeCipher | undefined;
const envCipher = () => (defaultCipher ??= new EnvelopeCipher(LocalKeyProvider.fromEnv()));

type Prepared =
  | { kind: 'skip' }
  | { kind: 'reschedule'; next: number; delayMs: number }
  | { kind: 'send'; url: string; envelope: string; eventType: string; secrets: string[] };

export async function deliverWebhook(
  job: Pick<Job<WebhookJobData>, 'data' | 'id' | 'attemptsMade' | 'opts'>,
  env: WorkerEnv,
  queues: Queues,
  deps: WebhookDeps = {},
): Promise<WebhookOutcome> {
  const send = deps.send ?? httpTransport;
  const resolver = deps.resolver ?? dnsResolver;
  const now = deps.now ?? (() => new Date());
  const random = deps.random ?? Math.random;
  const cipher = deps.cipher ?? envCipher;
  const { endpointId, outboxEventId, attempt, seriesStart } = job.data;
  const payload: TenantJobPayload = {
    tenantId: job.data.tenantId,
    requestId: job.data.requestId,
    triggeredBy: job.data.triggeredBy,
  };
  const jobId = String(job.id ?? webhookJobId(job.data));
  const summary = { endpointId, outboxEventId, attempt };
  const tries = job.attemptsMade + 1;
  const run = (status: 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'QUEUED', error?: string) =>
    recordJobRun(payload, {
      queue: QUEUES.webhooks,
      jobName: 'deliver-webhook',
      jobId,
      status,
      attempts: tries,
      summary,
      ...(error ? { error } : {}),
    });

  try {
    await run('RUNNING');

    // Phase 1: is this attempt still ours to send, and with which secrets?
    const prepared = await withTenantJob(payload, async (db, ctx): Promise<Prepared> => {
      const row = await db.webhookDelivery.findFirst({
        where: { tenantId: ctx.tenantId, endpointId, outboxEventId, attempt },
        select: { id: true, status: true, nextAttemptAt: true },
      });
      if (!row) return { kind: 'skip' };
      if (row.status === 'RETRYING') {
        // A crash between recording this attempt and queueing the next: queue it now (same job id).
        const next = await db.webhookDelivery.findFirst({
          where: { tenantId: ctx.tenantId, endpointId, outboxEventId, attempt: attempt + 1 },
          select: { status: true, nextAttemptAt: true },
        });
        return next?.status === 'PENDING'
          ? {
              kind: 'reschedule',
              next: attempt + 1,
              delayMs: Math.max(0, (next.nextAttemptAt?.getTime() ?? 0) - now().getTime()),
            }
          : { kind: 'skip' };
      }
      if (row.status !== 'PENDING') return { kind: 'skip' };
      const fail = async (error: string): Promise<Prepared> => {
        await db.webhookDelivery.updateMany({
          where: { id: row.id, tenantId: ctx.tenantId, status: 'PENDING' },
          data: { status: 'FAILED', error, nextAttemptAt: null },
        });
        return { kind: 'skip' };
      };
      const endpoint = await db.webhookEndpoint.findFirst({
        where: { id: endpointId, tenantId: ctx.tenantId },
        select: {
          url: true,
          status: true,
          signingSecretId: true,
          previousSigningSecretId: true,
          previousSecretValidUntil: true,
        },
      });
      if (!endpoint || endpoint.status !== 'ACTIVE') return fail('endpoint_disabled');
      const event = await db.outboxEvent.findFirst({
        where: { id: outboxEventId, tenantId: ctx.tenantId },
        select: { id: true, eventType: true, payload: true, occurredAt: true },
      });
      if (!event) return fail('event_not_found');
      const current = await readSigningSecret(db, cipher(), ctx.tenantId, endpoint.signingSecretId);
      if (!current) return fail('secret_unavailable');
      const secrets = [current];
      if (
        endpoint.previousSigningSecretId &&
        endpoint.previousSecretValidUntil &&
        endpoint.previousSecretValidUntil > now()
      ) {
        const previous = await readSigningSecret(
          db,
          cipher(),
          ctx.tenantId,
          endpoint.previousSigningSecretId,
        );
        if (previous) secrets.push(previous);
      }
      const stored = event.payload;
      const envelope = JSON.stringify({
        id: event.id,
        type: event.eventType,
        version: field(stored, 'version') ?? 1,
        tenant_id: ctx.tenantId,
        occurred_at: event.occurredAt.toISOString(),
        actor: field(stored, 'actor') ?? { type: 'SYSTEM', id: null },
        subject_ref: field(stored, 'subject_ref') ?? null,
        data: field(stored, 'data') ?? {},
      });
      return { kind: 'send', url: endpoint.url, envelope, eventType: event.eventType, secrets };
    });

    if (prepared.kind === 'reschedule') {
      await enqueueWebhookJobs(
        env,
        queues,
        payload,
        [{ endpointId, outboxEventId, attempt: prepared.next, seriesStart }],
        prepared.delayMs,
      );
      await run('SUCCEEDED');
      return 'retry_scheduled';
    }
    if (prepared.kind === 'skip') {
      await run('SUCCEEDED');
      return 'skipped';
    }

    // Phase 2: the network, outside any transaction.
    const started = now();
    let verdict: Verdict;
    let status: number | null = null;
    let excerpt: string | null = null;
    try {
      const target = await vetWebhookUrl(prepared.url, resolver);
      const timestamp = Math.floor(started.getTime() / 1000);
      const response = await send({
        url: target.url,
        address: target.address,
        timeoutMs: env.WEBHOOK_TIMEOUT_MS,
        body: prepared.envelope,
        headers: {
          'x-dpdp-event-id': outboxEventId,
          'x-dpdp-event-type': prepared.eventType,
          'x-dpdp-timestamp': String(timestamp),
          'x-dpdp-signature': signatureHeader(prepared.secrets, timestamp, prepared.envelope),
        },
      });
      status = response.status;
      excerpt = response.text || null;
      verdict = classify(response.status, response.retryAfter, now());
    } catch (err) {
      if (err instanceof SsrfError) {
        // A name that now resolves to a private address (DNS rebinding) is never retried into.
        verdict =
          err.code === 'unresolvable'
            ? { kind: 'retry', code: 'dns_unresolvable', retryAfterMs: 0 }
            : { kind: 'final', code: err.code === 'blocked_address' ? 'ssrf_blocked' : err.code };
      } else if (err instanceof TransportError) {
        verdict = { kind: 'retry', code: err.code, retryAfterMs: 0 };
      } else {
        verdict = { kind: 'retry', code: 'network_error', retryAfterMs: 0 };
      }
    }
    const durationMs = Math.max(0, now().getTime() - started.getTime());

    // Phase 3: record the outcome, schedule the next attempt, count the failure.
    const attemptsInSeries = attempt - seriesStart + 1;
    const exhausted = attemptsInSeries >= env.WEBHOOK_MAX_ATTEMPTS;
    const next =
      verdict.kind === 'retry' && !exhausted
        ? {
            attempt: attempt + 1,
            delayMs: retryDelayMs(
              attemptsInSeries,
              env.WEBHOOK_BACKOFF_BASE_MS,
              random(),
              verdict.retryAfterMs,
            ),
          }
        : null;
    const finalStatus =
      verdict.kind === 'success'
        ? 'SUCCEEDED'
        : verdict.kind === 'final'
          ? 'FAILED'
          : next
            ? 'RETRYING'
            : 'DEAD_LETTERED';
    const errorCode = verdict.kind === 'success' ? null : verdict.code;

    const recorded = await withTenantJob(payload, async (db, ctx) => {
      const at = now();
      const done = await db.webhookDelivery.updateMany({
        where: { tenantId: ctx.tenantId, endpointId, outboxEventId, attempt, status: 'PENDING' },
        data: {
          status: finalStatus,
          responseStatus: status,
          responseExcerpt: excerpt,
          error: errorCode,
          durationMs,
          deliveredAt: finalStatus === 'SUCCEEDED' ? at : null,
          nextAttemptAt: next ? new Date(at.getTime() + next.delayMs) : null,
        },
      });
      // Another run recorded this attempt first (a stalled job): nothing more to do.
      if (done.count !== 1) return { pendingEmailIds: [] as string[] };
      if (next) {
        await db.webhookDelivery.createMany({
          data: [
            {
              tenantId: ctx.tenantId,
              endpointId,
              outboxEventId,
              attempt: next.attempt,
              nextAttemptAt: new Date(at.getTime() + next.delayMs),
            },
          ],
          skipDuplicates: true,
        });
      }
      let pendingEmailIds: string[] = [];
      if (finalStatus === 'SUCCEEDED') {
        await db.webhookEndpoint.updateMany({
          where: { id: endpointId, tenantId: ctx.tenantId, consecutiveFailures: { gt: 0 } },
          data: { consecutiveFailures: 0 },
        });
      } else if (finalStatus === 'FAILED' || finalStatus === 'DEAD_LETTERED') {
        const endpoint = await db.webhookEndpoint.update({
          where: { tenantId_id: { tenantId: ctx.tenantId, id: endpointId } },
          data: { consecutiveFailures: { increment: 1 } },
          select: { consecutiveFailures: true },
        });
        if (endpoint.consecutiveFailures >= env.WEBHOOK_DISABLE_AFTER) {
          const disabled = await db.webhookEndpoint.updateMany({
            where: { id: endpointId, tenantId: ctx.tenantId, status: 'ACTIVE' },
            data: { status: 'DISABLED' },
          });
          if (disabled.count === 1) {
            await writeAuditEvent(db, ctx, {
              action: 'webhook.auto_disabled',
              targetType: 'webhook_endpoint',
              targetId: endpointId,
              metadata: { consecutiveFailures: endpoint.consecutiveFailures },
            });
            const admins = await clientAdminIds(db, ctx);
            const result = await createNotifications(
              db,
              ctx,
              admins.map((userId) => ({
                userId,
                template: 'webhook_endpoint_disabled' as const,
                channels: ['IN_APP', 'EMAIL'] as const,
                dedupe: `webhook-disabled:${endpointId}:${endpoint.consecutiveFailures}`,
                relatedType: 'webhook_endpoint',
                relatedId: endpointId,
              })),
              at,
            );
            pendingEmailIds = result.pendingEmailIds;
          }
        }
      }
      return { pendingEmailIds };
    });

    // After the commit; repeats are ignored (same job ids).
    if (next) {
      await enqueueWebhookJobs(
        env,
        queues,
        payload,
        [{ endpointId, outboxEventId, attempt: next.attempt, seriesStart }],
        next.delayMs,
      );
    }
    for (const id of recorded.pendingEmailIds) {
      await queues.delivery.add(
        'send-email',
        { ...payload, notificationId: id },
        deliveryJobOptions(env, id),
      );
    }
    await run('SUCCEEDED');
    return finalStatus === 'SUCCEEDED'
      ? 'succeeded'
      : finalStatus === 'RETRYING'
        ? 'retry_scheduled'
        : finalStatus === 'DEAD_LETTERED'
          ? 'dead_lettered'
          : 'failed';
  } catch (err) {
    const safe = toSafeError(err);
    await run(
      tries >= (job.opts.attempts ?? 1) || safe instanceof PermanentJobError ? 'FAILED' : 'QUEUED',
      safe.code,
    ).catch(() => undefined);
    throw safe;
  }
}
