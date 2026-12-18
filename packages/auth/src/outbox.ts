/**
 * Transactional outbox writer (docs/events.md, decision D-09). Call it inside the same withTenant
 * transaction as the state change, so an event exists if and only if the change committed.
 * Nothing is published from here: the worker (not built yet) delivers committed rows.
 */
import {
  assertSafeAuditMetadata,
  isUuid,
  type PlatformContext,
  type PlatformDb,
  type Prisma,
  type TenantContext,
  type TenantDb,
} from '@dpdp/database';
import { EVENT_VERSIONS, type EventByType, type EventType } from '@dpdp/shared-types';

export interface OutboxEventInput<T extends EventType> {
  type: T;
  /** Routing only (not delivered), e.g. "invitation". */
  aggregateType: string;
  aggregateId: string;
  /** Ids, enum values, counts and timestamps only (docs/events.md section 3). */
  data: EventByType[T]['data'];
}

export async function writeOutboxEvent<T extends EventType>(
  db: TenantDb,
  ctx: TenantContext,
  input: OutboxEventInput<T>,
): Promise<{ id: string }> {
  // Same backstop as audit metadata: flat, identifier-like values, no emails or free text.
  const data: unknown = input.data;
  assertSafeAuditMetadata(data);
  const payload: Prisma.InputJsonObject = {
    version: EVENT_VERSIONS[input.type],
    actor: { type: ctx.actorType, id: ctx.actorId },
    subject_ref: null,
    data: { ...data },
  };
  return db.outboxEvent.create({
    data: {
      tenantId: ctx.tenantId,
      eventType: input.type,
      aggregateType: input.aggregateType,
      aggregateId: input.aggregateId,
      payload,
    },
    select: { id: true },
  });
}

/** Events platform staff may write for a tenant (must match app_platform_outbox in migration 0008). */
export type PlatformOutboxType =
  'tenant.suspended' | 'tenant.reactivated' | 'subscription.changed' | 'support_access.requested';

/**
 * Outbox event caused by platform staff. dpdp_platform has no table access to tenant data, so the row
 * is written by the SECURITY DEFINER function app_platform_outbox(), which accepts four event types,
 * checks that the caller is active staff and (for support requests) that the grant is theirs. Call it
 * in the same withPlatform transaction as the change and its audit row.
 */
export async function writePlatformOutboxEvent<T extends PlatformOutboxType>(
  db: PlatformDb,
  ctx: PlatformContext,
  tenantId: string,
  input: OutboxEventInput<T>,
): Promise<void> {
  if (!isUuid(tenantId) || !isUuid(input.aggregateId)) {
    throw new TypeError('tenantId and aggregateId must be UUIDs');
  }
  const data: unknown = input.data;
  assertSafeAuditMetadata(data);
  const json = JSON.stringify(data);
  const version = EVENT_VERSIONS[input.type];
  void ctx; // the actor is taken from app.user_id inside the function, not from the caller
  await db.$executeRaw`SELECT app_platform_outbox(${tenantId}::uuid, ${input.type}, ${input.aggregateType}, ${input.aggregateId}::uuid, ${version}::integer, ${json}::jsonb)`;
}
