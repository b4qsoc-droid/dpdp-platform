import {
  createEvidenceLinksPort,
  SYSTEM_USER_ID,
  type EvidencePort,
  type Scope,
} from '@dpdp/compliance';
import { writeOutboxEvent } from '@dpdp/auth';
import { writeAuditEvent, type TenantContext } from '@dpdp/database';

/**
 * The compliance service's scope for work the worker does on its own account: the audit and outbox rows
 * carry actor SYSTEM, and no person is recorded as the author.
 */
export function jobScope(
  ctx: TenantContext,
  now: Date,
  evidence: EvidencePort = createEvidenceLinksPort(),
): Scope {
  return {
    tenantId: ctx.tenantId,
    userId: SYSTEM_USER_ID,
    actor: { type: ctx.actorType, id: ctx.actorId },
    effects: {
      audit: async (db, event) => {
        await writeAuditEvent(db, ctx, event);
      },
      emit: async (db, event) => {
        await writeOutboxEvent(db, ctx, event);
      },
    },
    evidence,
    now,
  };
}
