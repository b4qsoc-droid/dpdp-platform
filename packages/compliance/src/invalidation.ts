/**
 * Evidence invalidation (T10): the readiness side of the `evidence.invalidated` outbox event.
 *
 * D3 emits the event when accepted evidence expires or an accepted item is rejected. For every control
 * the event names that is still VERIFIED, this moves it out of VERIFIED (EXPIRED when the evidence
 * expired, IN_REVIEW when it was rejected: the review has to be redone), appends a control_status_events
 * row and emits control.status_changed. Then readiness is recomputed and stored as a system snapshot per
 * affected assessment, so the new score exists as a record and not only on the next page view.
 *
 * Idempotent: a repeated delivery finds no VERIFIED control left and, for the snapshot, the one it stored
 * for this event id. D3's service may already have moved the controls (it moves VERIFIED to IN_REVIEW in
 * its own transaction); such controls are left alone and still get the recomputed snapshot.
 * Notes on the status event are fixed codes: no evidence title, file name or person is copied.
 */
import { isUuid, type TenantDb } from '@dpdp/database';
import { SYSTEM_USER_ID, type Scope } from './common.js';
import { createSnapshot } from './readiness-service.js';
import { canTransition, type ControlStatusValue } from './state-machine.js';

export type EvidenceInvalidationReason = 'EXPIRED' | 'REJECTED';

export interface EvidenceInvalidation {
  /** The outbox event id (idempotency key for the snapshot). */
  eventId: string;
  evidenceId: string;
  reason: EvidenceInvalidationReason;
  controlIds: readonly string[];
}

export interface InvalidationOutcome {
  /** Controls moved out of VERIFIED by this call. */
  moved: number;
  /** Named controls found in this workspace (others are ignored: another tenant's id is just absent). */
  found: number;
  snapshots: number;
}

const TARGET: Record<EvidenceInvalidationReason, ControlStatusValue> = {
  EXPIRED: 'EXPIRED',
  REJECTED: 'IN_REVIEW',
};
const NOTE: Record<EvidenceInvalidationReason, string> = {
  EXPIRED: 'evidence_expired',
  REJECTED: 'evidence_rejected',
};

export async function applyEvidenceInvalidation(
  db: TenantDb,
  scope: Scope,
  input: EvidenceInvalidation,
): Promise<InvalidationOutcome> {
  const ids = [...new Set(input.controlIds.filter((id) => isUuid(id)))];
  if (ids.length === 0) return { moved: 0, found: 0, snapshots: 0 };
  const target = TARGET[input.reason];

  const controls = await db.control.findMany({
    where: { tenantId: scope.tenantId, id: { in: ids } },
    select: {
      id: true,
      assessmentId: true,
      status: true,
      applicability: true,
      assessment: { select: { status: true } },
    },
    orderBy: { id: 'asc' },
  });

  let moved = 0;
  for (const c of controls) {
    if (c.status !== 'VERIFIED' || !canTransition('VERIFIED', target)) continue;
    const done = await db.control.updateMany({
      where: { id: c.id, tenantId: scope.tenantId, status: 'VERIFIED' },
      data: { status: target },
    });
    if (done.count !== 1) continue;
    moved += 1;
    await db.controlStatusEvent.create({
      data: {
        tenantId: scope.tenantId,
        controlId: c.id,
        fromStatus: 'VERIFIED',
        toStatus: target,
        fromApplicability: c.applicability,
        toApplicability: c.applicability,
        actorType: 'SYSTEM',
        actorId: null,
        note: NOTE[input.reason],
      },
    });
    await scope.effects.emit(db, {
      type: 'control.status_changed',
      aggregateType: 'control',
      aggregateId: c.id,
      data: {
        control_id: c.id,
        assessment_id: c.assessmentId,
        from_status: 'VERIFIED',
        to_status: target,
        from_applicability: c.applicability,
        to_applicability: c.applicability,
      },
    });
  }
  if (moved > 0) {
    await scope.effects.audit(db, {
      action: 'control.evidence_invalidated',
      targetType: 'evidence',
      targetId: input.evidenceId,
      metadata: { reason: input.reason, controlCount: moved },
    });
  }

  // Recompute readiness for each affected assessment that is still live (an archived one is frozen).
  const assessments = [
    ...new Set(
      controls.filter((c) => c.assessment.status !== 'ARCHIVED').map((c) => c.assessmentId),
    ),
  ].sort();
  let snapshots = 0;
  for (const assessmentId of assessments) {
    const existing = await db.readinessResult.findFirst({
      where: {
        tenantId: scope.tenantId,
        assessmentId,
        details: { path: ['trigger_event_id'], equals: input.eventId },
      },
      select: { id: true },
    });
    if (existing) continue;
    await createSnapshot(db, { ...scope, userId: SYSTEM_USER_ID }, assessmentId, {
      triggerEventId: input.eventId,
    });
    snapshots += 1;
  }
  return { moved, found: controls.length, snapshots };
}
