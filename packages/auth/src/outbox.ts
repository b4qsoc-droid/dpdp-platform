/**
 * Transactional outbox writer (docs/events.md, decision D-09). Call it inside the same withTenant
 * transaction as the state change, so an event exists if and only if the change committed.
 * Nothing is published from here: the worker (not built yet) delivers committed rows.
 */
import {
  assertSafeAuditMetadata,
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
