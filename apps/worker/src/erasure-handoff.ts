/**
 * Hand-off of an approved erasure request (D2) to D3's erasure tasks (M23).
 *
 * D2 emits `privacy_request.erasure_approved` ({ case_id, case_type, subject_id }) through the outbox when a
 * person approves the erasure action. `subject_id` is null for a staff-intake request with no consent subject:
 * the task is then created with no subject (subject-level legal holds cannot apply to it, and staff locate the
 * records manually; the erasure screen says so). The relay delivers it here, inside the event's tenant transaction
 * (`withTenantJob`), so the tenant comes from the outbox row and never from the event body.
 *
 * What it does: creates one erasure task through D3's own service (`createErasure`, source
 * PRIVACY_REQUEST), so legal holds, approval and the processor tasks apply exactly as for any other task.
 * What it never does: delete anything. The platform tracks the work; the deletion happens in the client's
 * systems.
 *
 * Idempotent: one parent task per request, enforced by the service and by the database
 * (`deletion_tasks_tenant_id_source_source_request_id_key`). A redelivery finds the task and does nothing.
 *
 * Fails closed: an event that cannot be resolved to an approved request of this tenant creates nothing and
 * fails the job (recorded in `job_runs`, logged with codes and ids only), it is never silently dropped.
 */
import { SYSTEM_USER_ID } from '@dpdp/compliance';
import { isUuid, type TenantContext, type TenantDb } from '@dpdp/database';
import { GovernanceError, createErasure, findRequestTask } from '@dpdp/governance';
import { JobError, PermanentJobError } from './errors.js';
import { log } from './log.js';

/** The request states at or after the approval of the action (a later state does not undo it). */
const APPROVED_STATES = ['ACTION_APPROVED', 'RESPONDED', 'CLOSED'];

export interface ErasureHandoffOutcome {
  erasureTaskId: string;
  /** False when the request already had its task (a redelivery). */
  created: boolean;
}

function field(obj: unknown, key: string): unknown {
  return typeof obj === 'object' && obj !== null
    ? (obj as Record<string, unknown>)[key]
    : undefined;
}

function reject(code: string, outboxEventId: string, privacyRequestId?: string): never {
  log('error', 'erasure_handoff_rejected', {
    code,
    outbox_event_id: outboxEventId,
    ...(privacyRequestId ? { privacy_request_id: privacyRequestId } : {}),
  });
  throw new PermanentJobError(code);
}

export async function applyErasureApproved(
  db: TenantDb,
  ctx: TenantContext,
  event: { id: string; payload: unknown },
  now: Date,
): Promise<ErasureHandoffOutcome> {
  const data = field(event.payload, 'data');
  const caseId = field(data, 'case_id');
  const rawSubjectId = field(data, 'subject_id');
  // The key must be present: a uuid, or null for a request with no consent subject.
  const subjectId = rawSubjectId === null ? null : isUuid(rawSubjectId) ? rawSubjectId : undefined;
  if (!isUuid(caseId) || subjectId === undefined || field(data, 'case_type') !== 'ERASURE') {
    return reject('invalid_event', event.id);
  }

  // The request must exist in this tenant (RLS scopes the read; the tenant filter is explicit as well),
  // be an erasure request about this subject (or about none: both null), and already be approved. Anything else creates nothing.
  const request = await db.privacyRequest.findFirst({
    where: { id: caseId, tenantId: ctx.tenantId },
    select: { id: true, type: true, status: true, subjectId: true, dueAt: true },
  });
  if (!request) return reject('request_not_found', event.id, caseId);
  if (request.type !== 'ERASURE' || request.subjectId !== subjectId) {
    return reject('request_mismatch', event.id, caseId);
  }
  if (!APPROVED_STATES.includes(request.status)) {
    return reject('request_not_approved', event.id, caseId);
  }

  const existing = await findRequestTask(db, 'PRIVACY_REQUEST', caseId);
  if (existing) return { erasureTaskId: existing.id, created: false };

  if (
    subjectId !== null &&
    !(await db.subject.findFirst({ where: { id: subjectId, tenantId: ctx.tenantId } }))
  ) {
    return reject('subject_not_found', event.id, caseId);
  }

  try {
    const task = await createErasure(
      db,
      ctx,
      { userId: SYSTEM_USER_ID },
      {
        source: 'PRIVACY_REQUEST',
        // Ids only: a person opens the request in the privacy workspace to see what must be erased.
        scope_description: `Erasure approved for privacy request ${caseId}`,
        privacy_request_id: caseId,
        subject_id: subjectId,
        ...(request.dueAt ? { due_at: request.dueAt.toISOString() } : {}),
      },
      now,
    );
    return { erasureTaskId: task.id, created: true };
  } catch (err) {
    // Two deliveries racing for the same request: the loser retries and then finds the winner's task.
    if (err instanceof GovernanceError && err.code === 'conflict') {
      throw new JobError('handoff_conflict');
    }
    if (err instanceof GovernanceError) return reject(`governance_${err.code}`, event.id, caseId);
    throw err;
  }
}
