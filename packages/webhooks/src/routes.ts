/**
 * M32 webhook endpoints (D2): create, list, read, update, rotate the secret, test, delivery log and
 * redelivery. `manage` on consent (CLIENT_ADMIN and PRIVACY_OFFICER), the same grant as applications and
 * the privacy centre settings. The routes never call a receiver and never touch a queue: a test or a
 * redelivery is an outbox row that the worker (apps/worker/src/webhooks.ts) turns into a delivery.
 */
import { HttpError, defineRoute, notFound, parsePage, toPage, writeOutboxEvent } from '@dpdp/auth';
import { EnvelopeCipher, LocalKeyProvider } from '@dpdp/crypto';
import { withTenant, writeAuditEvent, type TenantDb } from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import { z } from 'zod';
import { WEBHOOK_EVENT_TYPES } from './event-types.js';
import { generateSigningSecret } from './signing.js';
import { storeSigningSecret } from './secrets.js';
import { SsrfError, vetWebhookUrl, type Resolver, dnsResolver } from './ssrf.js';

export interface WebhookRoutesOptions {
  cipher?: EnvelopeCipher;
  /** Test seam. Defaults to the system resolver. */
  resolver?: Resolver;
}

/** How long a rotated-out secret keeps signing, alongside the new one. */
export const PREVIOUS_SECRET_GRACE_MS = 24 * 3600 * 1000;

const MANAGE = { action: 'manage', module: 'consent' } as const;
const eventTypes = z.array(z.enum(WEBHOOK_EVENT_TYPES)).min(1).max(WEBHOOK_EVENT_TYPES.length);
const unique = (a: readonly string[]) => new Set(a).size === a.length;

const SSRF_MESSAGES: Record<string, string> = {
  invalid_url: 'The URL is not valid',
  not_https: 'The URL must use https',
  blocked_address: 'The host resolves to an address that is not publicly routable',
  unresolvable: 'The host name does not resolve',
};

const id = (value: string | undefined) => {
  if (!value || !/^[0-9a-f-]{36}$/i.test(value)) throw notFound();
  return value;
};

type EndpointRow = {
  id: string;
  url: string;
  description: string | null;
  eventTypes: string[];
  applicationId: string | null;
  status: 'ACTIVE' | 'DISABLED' | 'FAILING';
  consecutiveFailures: number;
  previousSecretValidUntil: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

const endpointSelect = {
  id: true,
  url: true,
  description: true,
  eventTypes: true,
  applicationId: true,
  status: true,
  consecutiveFailures: true,
  previousSecretValidUntil: true,
  createdAt: true,
  updatedAt: true,
} as const;

function present(row: EndpointRow, now = new Date()): Schemas['Webhook'] {
  return {
    id: row.id,
    url: row.url,
    description: row.description,
    event_types: row.eventTypes as Schemas['WebhookEventType'][],
    application_id: row.applicationId,
    // FAILING is never written; show it as disabled rather than invent a state.
    status: row.status === 'ACTIVE' ? 'ACTIVE' : 'DISABLED',
    consecutive_failures: row.consecutiveFailures,
    previous_secret_valid_until:
      row.previousSecretValidUntil && row.previousSecretValidUntil > now
        ? row.previousSecretValidUntil.toISOString()
        : null,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function webhookRoutes(options: WebhookRoutesOptions = {}) {
  let cipher = options.cipher;
  const getCipher = () => (cipher ??= new EnvelopeCipher(LocalKeyProvider.fromEnv()));
  const resolver = options.resolver ?? dnsResolver;

  async function vet(url: string) {
    try {
      await vetWebhookUrl(url, resolver);
    } catch (error) {
      if (error instanceof SsrfError) {
        throw new HttpError(400, 'invalid_webhook_url', SSRF_MESSAGES[error.code]!);
      }
      throw error;
    }
  }

  async function endpointOr404(db: TenantDb, tenantId: string, endpointId: string) {
    const row = await db.webhookEndpoint.findFirst({
      where: { id: endpointId, tenantId },
      select: { ...endpointSelect, signingSecretId: true, previousSigningSecretId: true },
    });
    if (!row) throw notFound();
    return row;
  }

  const create = defineRoute({
    method: 'POST',
    path: '/api/v1/webhooks',
    auth: 'tenant',
    permission: MANAGE,
    body: z
      .object({
        url: z.string().min(1).max(2048),
        description: z.string().trim().min(1).max(200).optional(),
        event_types: eventTypes,
        application_id: z.uuid().optional(),
      })
      .strict()
      .refine((b) => unique(b.event_types), 'duplicate event_types'),
    handler: async ({ ctx, body }) => {
      // The DNS lookup runs outside the database transaction.
      await vet(body.url);
      const secret = generateSigningSecret();
      const row = await withTenant(ctx.db, async (db) => {
        if (body.application_id) {
          const app = await db.application.findFirst({
            where: { id: body.application_id, tenantId: ctx.tenantId },
            select: { id: true },
          });
          if (!app) throw notFound();
        }
        const secretId = await storeSigningSecret(db, getCipher(), {
          tenantId: ctx.tenantId,
          plaintext: secret,
          userId: ctx.userId,
        });
        const created = await db.webhookEndpoint.create({
          data: {
            tenantId: ctx.tenantId,
            url: body.url,
            description: body.description ?? null,
            eventTypes: body.event_types,
            applicationId: body.application_id ?? null,
            signingSecretId: secretId,
            createdById: ctx.userId,
          },
          select: endpointSelect,
        });
        await writeAuditEvent(db, ctx.db, {
          action: 'webhook.created',
          targetType: 'webhook_endpoint',
          targetId: created.id,
          metadata: {
            eventTypeCount: body.event_types.length,
            scopedToApplication: !!body.application_id,
          },
        });
        return created;
      });
      const response: Schemas['WebhookCreated'] = { ...present(row), signing_secret: secret };
      return { status: 201, body: response };
    },
  });

  const list = defineRoute({
    method: 'GET',
    path: '/api/v1/webhooks',
    auth: 'tenant',
    permission: MANAGE,
    handler: async ({ ctx, query }) => {
      const page = parsePage(query);
      const rows = await withTenant(ctx.db, (db) =>
        db.webhookEndpoint.findMany({
          where: { tenantId: ctx.tenantId, ...(page.cursor ? { id: { gt: page.cursor } } : {}) },
          select: endpointSelect,
          orderBy: { id: 'asc' },
          take: page.limit + 1,
        }),
      );
      const { data, next_cursor } = toPage(rows, page.limit, (r) => r.id);
      const body: Schemas['WebhookPage'] = { data: data.map((r) => present(r)), next_cursor };
      return { body };
    },
  });

  const read = defineRoute({
    method: 'GET',
    path: '/api/v1/webhooks/:id',
    auth: 'tenant',
    permission: MANAGE,
    handler: async ({ ctx, params }) => {
      const row = await withTenant(ctx.db, (db) => endpointOr404(db, ctx.tenantId, id(params.id)));
      return { body: present(row) satisfies Schemas['Webhook'] };
    },
  });

  const update = defineRoute({
    method: 'PATCH',
    path: '/api/v1/webhooks/:id',
    auth: 'tenant',
    permission: MANAGE,
    body: z
      .object({
        description: z.string().trim().min(1).max(200).nullable().optional(),
        event_types: eventTypes.optional(),
        status: z.enum(['ACTIVE', 'DISABLED']).optional(),
      })
      .strict()
      .refine((b) => Object.keys(b).length > 0, 'nothing to change')
      .refine((b) => !b.event_types || unique(b.event_types), 'duplicate event_types'),
    handler: async ({ ctx, params, body }) => {
      const endpointId = id(params.id);
      const row = await withTenant(ctx.db, async (db) => {
        await endpointOr404(db, ctx.tenantId, endpointId);
        const updated = await db.webhookEndpoint.update({
          where: { tenantId_id: { tenantId: ctx.tenantId, id: endpointId } },
          data: {
            ...(body.description !== undefined ? { description: body.description } : {}),
            ...(body.event_types ? { eventTypes: body.event_types } : {}),
            ...(body.status
              ? {
                  status: body.status,
                  ...(body.status === 'ACTIVE' ? { consecutiveFailures: 0 } : {}),
                }
              : {}),
          },
          select: endpointSelect,
        });
        await writeAuditEvent(db, ctx.db, {
          action: 'webhook.updated',
          targetType: 'webhook_endpoint',
          targetId: endpointId,
          metadata: {
            changedDescription: body.description !== undefined,
            changedEventTypes: !!body.event_types,
            status: body.status ?? null,
          },
        });
        return updated;
      });
      return { body: present(row) satisfies Schemas['Webhook'] };
    },
  });

  const rotate = defineRoute({
    method: 'POST',
    path: '/api/v1/webhooks/:id/rotate-secret',
    auth: 'tenant',
    permission: MANAGE,
    handler: async ({ ctx, params }) => {
      const endpointId = id(params.id);
      const secret = generateSigningSecret();
      const validUntil = new Date(Date.now() + PREVIOUS_SECRET_GRACE_MS);
      await withTenant(ctx.db, async (db) => {
        const endpoint = await endpointOr404(db, ctx.tenantId, endpointId);
        const newId = await storeSigningSecret(db, getCipher(), {
          tenantId: ctx.tenantId,
          plaintext: secret,
          userId: ctx.userId,
        });
        // Guarded on the secret we read: two concurrent rotations cannot both win.
        const moved = await db.webhookEndpoint.updateMany({
          where: {
            id: endpointId,
            tenantId: ctx.tenantId,
            signingSecretId: endpoint.signingSecretId,
          },
          data: {
            signingSecretId: newId,
            previousSigningSecretId: endpoint.signingSecretId,
            previousSecretValidUntil: validUntil,
          },
        });
        if (moved.count !== 1) {
          throw new HttpError(409, 'rotation_conflict', 'The secret was rotated concurrently');
        }
        // A secret that was already "previous" is retired at once: only one old secret is ever valid.
        if (endpoint.previousSigningSecretId) {
          await db.encryptedCredential.updateMany({
            where: {
              id: endpoint.previousSigningSecretId,
              tenantId: ctx.tenantId,
              revokedAt: null,
            },
            data: { revokedAt: new Date() },
          });
        }
        await writeAuditEvent(db, ctx.db, {
          action: 'webhook.secret_rotated',
          targetType: 'webhook_endpoint',
          targetId: endpointId,
          metadata: { previousValidUntil: validUntil.toISOString() },
        });
      });
      const body: Schemas['WebhookSecretRotated'] = {
        id: endpointId,
        signing_secret: secret,
        previous_secret_valid_until: validUntil.toISOString(),
      };
      return { body };
    },
  });

  const test = defineRoute({
    method: 'POST',
    path: '/api/v1/webhooks/:id/test',
    auth: 'tenant',
    permission: MANAGE,
    handler: async ({ ctx, params }) => {
      const endpointId = id(params.id);
      const event = await withTenant(ctx.db, async (db) => {
        const endpoint = await endpointOr404(db, ctx.tenantId, endpointId);
        if (endpoint.status !== 'ACTIVE') {
          throw new HttpError(409, 'endpoint_disabled', 'Enable the endpoint before testing it');
        }
        const row = await writeOutboxEvent(db, ctx.db, {
          type: 'webhook.test',
          aggregateType: 'webhook_endpoint',
          aggregateId: endpointId,
          data: { endpoint_id: endpointId },
        });
        await writeAuditEvent(db, ctx.db, {
          action: 'webhook.test_requested',
          targetType: 'webhook_endpoint',
          targetId: endpointId,
          metadata: { eventId: row.id },
        });
        return row;
      });
      const body: Schemas['WebhookQueued'] = { status: 'QUEUED', event_id: event.id };
      return { status: 202, body };
    },
  });

  const deliveries = defineRoute({
    method: 'GET',
    path: '/api/v1/webhooks/:id/deliveries',
    auth: 'tenant',
    permission: MANAGE,
    handler: async ({ ctx, params, query }) => {
      const endpointId = id(params.id);
      const page = parsePage(query);
      const rows = await withTenant(ctx.db, async (db) => {
        await endpointOr404(db, ctx.tenantId, endpointId);
        return db.webhookDelivery.findMany({
          where: {
            tenantId: ctx.tenantId,
            endpointId,
            ...(page.cursor ? { id: { lt: page.cursor } } : {}),
          },
          select: {
            id: true,
            outboxEventId: true,
            outboxEvent: { select: { eventType: true } },
            attempt: true,
            status: true,
            responseStatus: true,
            responseExcerpt: true,
            error: true,
            durationMs: true,
            nextAttemptAt: true,
            deliveredAt: true,
            createdAt: true,
          },
          orderBy: { id: 'desc' },
          take: page.limit + 1,
        });
      });
      const { data, next_cursor } = toPage(rows, page.limit, (r) => r.id);
      const body: Schemas['WebhookDeliveryList'] = {
        data: data.map((r) => ({
          id: r.id,
          event_id: r.outboxEventId,
          event_type: r.outboxEvent.eventType,
          attempt: r.attempt,
          status: r.status as Schemas['WebhookDelivery']['status'],
          response_status: r.responseStatus,
          response_excerpt: r.responseExcerpt,
          error: r.error,
          duration_ms: r.durationMs,
          next_attempt_at: r.nextAttemptAt?.toISOString() ?? null,
          delivered_at: r.deliveredAt?.toISOString() ?? null,
          created_at: r.createdAt.toISOString(),
        })),
        next_cursor,
      };
      return { body };
    },
  });

  const redeliver = defineRoute({
    method: 'POST',
    path: '/api/v1/webhooks/deliveries/:id/redeliver',
    auth: 'tenant',
    permission: MANAGE,
    handler: async ({ ctx, params }) => {
      const deliveryId = id(params.id);
      const result = await withTenant(ctx.db, async (db) => {
        const delivery = await db.webhookDelivery.findFirst({
          where: { id: deliveryId, tenantId: ctx.tenantId },
          select: { endpointId: true, outboxEventId: true },
        });
        if (!delivery) throw notFound();
        const endpoint = await endpointOr404(db, ctx.tenantId, delivery.endpointId);
        if (endpoint.status !== 'ACTIVE') {
          throw new HttpError(409, 'endpoint_disabled', 'Enable the endpoint before redelivering');
        }
        const latest = await db.webhookDelivery.findFirst({
          where: {
            tenantId: ctx.tenantId,
            endpointId: delivery.endpointId,
            outboxEventId: delivery.outboxEventId,
          },
          orderBy: { attempt: 'desc' },
          select: { status: true },
        });
        if (latest?.status === 'PENDING' || latest?.status === 'RETRYING') {
          throw new HttpError(409, 'delivery_in_progress', 'An attempt is still in flight');
        }
        await writeOutboxEvent(db, ctx.db, {
          type: 'webhook.redelivery_requested',
          aggregateType: 'webhook_endpoint',
          aggregateId: delivery.endpointId,
          data: { endpoint_id: delivery.endpointId, event_id: delivery.outboxEventId },
        });
        await writeAuditEvent(db, ctx.db, {
          action: 'webhook.redelivery_requested',
          targetType: 'webhook_delivery',
          targetId: deliveryId,
          metadata: { endpointId: delivery.endpointId, eventId: delivery.outboxEventId },
        });
        return delivery;
      });
      const body: Schemas['WebhookQueued'] = { status: 'QUEUED', event_id: result.outboxEventId };
      return { status: 202, body };
    },
  });

  return [create, list, read, update, rotate, test, deliveries, redeliver];
}
