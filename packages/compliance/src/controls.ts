/**
 * Controls (M36 structure, M27 outcome): list, detail, status changes through the state machine,
 * owner/due/gap edits, expiry, and approval of not-applicable.
 *
 * Every status or applicability change is appended to control_status_events (append-only for dpdp_app)
 * with the actor and the reason, in the same transaction as the change. A VERIFIED control needs
 * accepted, unexpired evidence from the EvidencePort; completing a task never verifies anything.
 *
 * Separation of duties (product owner decision, 21 Dec 2026): the person who submitted a control for
 * review may not verify it while the workspace has two or more active CLIENT_ADMIN / PRIVACY_OFFICER
 * members. In a one-approver workspace they may, but only by confirming it (`confirmSelfVerification`),
 * and the control records `self_verified`. The database guard trg_controls_review_guard enforces the
 * same rule and records who submitted and who verified from the session user.
 */
import type { Prisma, TenantDb } from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import { deriveApplicability, type ApplicabilityRule, type JsonValue } from './applicability.js';
import { assertWritable, resolveAssessment } from './assessments.js';
import {
  DAY_MS,
  activeApproverCount,
  iso,
  lockKey,
  pageOf,
  type PageArgs,
  type Scope,
} from './common.js';
import { conflict, forbiddenError, invalid, notFound, unprocessable } from './errors.js';
import {
  CONTROL_TRANSITIONS,
  REVIEWER_ONLY_TARGETS,
  canTransition,
  effectiveStatus,
  type ControlStatusValue,
} from './state-machine.js';

const CONTROL_SELECT = {
  id: true,
  assessmentId: true,
  applicability: true,
  status: true,
  ownerUserId: true,
  gapDescription: true,
  naRationale: true,
  naApprovedAt: true,
  dueAt: true,
  verifiedAt: true,
  reviewSubmittedById: true,
  verifiedById: true,
  selfVerified: true,
  expiresAt: true,
  lastReviewedAt: true,
  updatedAt: true,
  controlDefinition: {
    select: {
      code: true,
      title: true,
      category: true,
      isMandatory: true,
      rule6Clause: true,
      reviewIntervalDays: true,
    },
  },
} satisfies Prisma.ControlSelect;
type ControlRow = Prisma.ControlGetPayload<{ select: typeof CONTROL_SELECT }>;

/**
 * Controls that are VERIFIED on paper but no longer qualify: the expiry passed, or the evidence port no
 * longer reports valid evidence. Reads treat these as EXPIRED; the sweep records it.
 */
export async function lapsedVerified(
  db: TenantDb,
  scope: Scope,
  controls: ReadonlyArray<{ id: string; status: ControlStatusValue; expiresAt: Date | null }>,
): Promise<Map<string, 'expiry_passed' | 'evidence_no_longer_valid'>> {
  const out = new Map<string, 'expiry_passed' | 'evidence_no_longer_valid'>();
  const stillVerified: string[] = [];
  for (const c of controls) {
    if (c.status !== 'VERIFIED') continue;
    if (c.expiresAt && c.expiresAt <= scope.now) out.set(c.id, 'expiry_passed');
    else stillVerified.push(c.id);
  }
  if (stillVerified.length > 0) {
    const valid = await scope.evidence.validEvidence(db, scope.tenantId, stillVerified, scope.now);
    for (const id of stillVerified) {
      if (!valid.has(id)) out.set(id, 'evidence_no_longer_valid');
    }
  }
  return out;
}

export function controlView(
  c: ControlRow,
  lapsed: ReadonlyMap<string, unknown>,
): Schemas['ComplianceControl'] {
  const status: ControlStatusValue =
    c.status === 'VERIFIED' && lapsed.has(c.id) ? 'EXPIRED' : c.status;
  return {
    id: c.id,
    assessment_id: c.assessmentId,
    code: c.controlDefinition.code,
    title: c.controlDefinition.title,
    category: c.controlDefinition.category,
    is_mandatory: c.controlDefinition.isMandatory,
    rule6_clause: (c.controlDefinition.rule6Clause as Schemas['Rule6Clause'] | null) ?? null,
    applicability: c.applicability,
    status,
    owner_user_id: c.ownerUserId,
    due_at: iso(c.dueAt),
    gap_description: c.gapDescription,
    na_rationale: c.naRationale,
    na_approved_at: iso(c.naApprovedAt),
    verified_at: iso(c.verifiedAt),
    review_submitted_by_id: c.reviewSubmittedById,
    verified_by_id: c.verifiedById,
    self_verified: c.selfVerified,
    expires_at: iso(c.expiresAt),
    last_reviewed_at: iso(c.lastReviewedAt),
    updated_at: c.updatedAt.toISOString(),
  };
}

export interface ControlFilters {
  assessmentId: string | null;
  status?: ControlStatusValue | undefined;
  applicability?: Schemas['ControlApplicability'] | undefined;
  mandatory?: boolean | undefined;
  rule6Clause?: string | undefined;
  category?: string | undefined;
  ownerUserId?: string | undefined;
  /** Owner-scoped roles (department owner) see only their own controls. */
  restrictToUserId: string | null;
}

export async function listControls(
  db: TenantDb,
  scope: Scope,
  filters: ControlFilters,
  page: PageArgs,
): Promise<Schemas['ComplianceControlPage']> {
  const assessment = await resolveAssessment(db, scope.tenantId, filters.assessmentId);
  if (!assessment) return { assessment_id: null, data: [], next_cursor: null };
  const definition: Prisma.ControlDefinitionWhereInput = {
    ...(filters.mandatory !== undefined ? { isMandatory: filters.mandatory } : {}),
    ...(filters.rule6Clause ? { rule6Clause: filters.rule6Clause } : {}),
    ...(filters.category ? { category: filters.category } : {}),
  };
  const where: Prisma.ControlWhereInput = {
    tenantId: scope.tenantId,
    assessmentId: assessment.id,
    ...(filters.applicability ? { applicability: filters.applicability } : {}),
    ...(filters.restrictToUserId
      ? { ownerUserId: filters.restrictToUserId }
      : filters.ownerUserId
        ? { ownerUserId: filters.ownerUserId }
        : {}),
    ...(Object.keys(definition).length ? { controlDefinition: definition } : {}),
    ...(page.cursor ? { id: { gt: page.cursor } } : {}),
  };
  // The status filter is on the EFFECTIVE status, so a VERIFIED control past its expiry is found
  // under EXPIRED. Filter in memory only when the status is VERIFIED or EXPIRED.
  const needsEffective = filters.status === 'VERIFIED' || filters.status === 'EXPIRED';
  const dbStatus = filters.status && !needsEffective ? { status: filters.status } : {};
  const rows = await db.control.findMany({
    where: {
      ...where,
      ...dbStatus,
      ...(needsEffective ? { status: { in: ['VERIFIED', 'EXPIRED'] } } : {}),
    },
    select: CONTROL_SELECT,
    orderBy: { id: 'asc' },
    take: needsEffective ? 1000 : page.limit + 1,
  });
  const lapsed = await lapsedVerified(db, scope, rows);
  const view = rows.map((r) => controlView(r, lapsed));
  const filtered = needsEffective ? view.filter((v) => v.status === filters.status) : view;
  const { data, next_cursor } = pageOf(filtered, page.limit, (r) => r.id);
  return { assessment_id: assessment.id, data, next_cursor };
}

export async function getControlDetail(
  db: TenantDb,
  scope: Scope,
  id: string,
  restrictToUserId: string | null,
): Promise<Schemas['ComplianceControlDetail']> {
  const row = await db.control.findFirst({
    where: {
      id,
      tenantId: scope.tenantId,
      ...(restrictToUserId ? { ownerUserId: restrictToUserId } : {}),
    },
    select: {
      ...CONTROL_SELECT,
      controlDefinition: {
        select: {
          ...CONTROL_SELECT.controlDefinition.select,
          description: true,
          evidenceCriteria: true,
          requirementLinks: {
            select: {
              requirement: {
                select: {
                  reference: true,
                  title: true,
                  summary: true,
                  sourceCitation: true,
                  effectiveAt: true,
                  sortOrder: true,
                },
              },
            },
          },
        },
      },
      tasks: { select: { id: true, status: true }, orderBy: { id: 'asc' } },
    },
  });
  if (!row) throw notFound();
  const [events, evidence, lapsed, approverCount] = await Promise.all([
    db.controlStatusEvent.findMany({
      where: { tenantId: scope.tenantId, controlId: id },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: 50,
    }),
    scope.evidence.validEvidence(db, scope.tenantId, [id], scope.now),
    lapsedVerified(db, scope, [row]),
    activeApproverCount(db, scope.tenantId),
  ]);
  const base = controlView(row, lapsed);
  const criteria = (row.controlDefinition.evidenceCriteria ?? []) as Array<{
    criterion: string;
    evidenceType: string;
  }>;
  return {
    ...base,
    description: row.controlDefinition.description,
    evidence_criteria: criteria.map((c) => ({
      criterion: c.criterion,
      evidence_type: c.evidenceType,
    })),
    requirements: row.controlDefinition.requirementLinks
      .map((l) => l.requirement)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((r) => ({
        reference: r.reference,
        title: r.title,
        summary: r.summary,
        source_citation: r.sourceCitation,
        effective_at: iso(r.effectiveAt),
      })),
    evidence: (evidence.get(id) ?? []).map((e) => ({
      evidence_id: e.evidenceId,
      expires_at: iso(e.expiresAt),
    })),
    tasks: row.tasks,
    status_events: events.map((e) => ({
      id: e.id,
      from_status: e.fromStatus,
      to_status: e.toStatus,
      from_applicability: e.fromApplicability,
      to_applicability: e.toApplicability,
      actor_type: e.actorType,
      actor_id: e.actorId,
      note: e.note,
      occurred_at: e.occurredAt.toISOString(),
    })),
    allowed_status_changes:
      base.applicability === 'NOT_APPLICABLE_APPROVED' ? [] : [...CONTROL_TRANSITIONS[base.status]],
    approver_count: approverCount,
  };
}

async function assertActiveMember(db: TenantDb, tenantId: string, userId: string) {
  const member = await db.membership.findFirst({
    where: { tenantId, userId, status: 'ACTIVE' },
    select: { id: true },
  });
  if (!member)
    throw unprocessable(
      'owner_not_member',
      'That person is not an active member of this workspace',
    );
}

export interface ControlPatch {
  status?: ControlStatusValue | undefined;
  reason?: string | undefined;
  ownerUserId?: string | null | undefined;
  gapDescription?: string | null | undefined;
  dueAt?: Date | null | undefined;
  /** With status VERIFIED: the submitter, as the only approver, confirms verifying their own submission. */
  confirmSelfVerification?: boolean | undefined;
}

export async function updateControl(
  db: TenantDb,
  scope: Scope,
  id: string,
  patch: ControlPatch,
  options: { mayReview: boolean; restrictToUserId: string | null },
): Promise<Schemas['ComplianceControlDetail']> {
  const { tenantId } = scope;
  await lockKey(db, `control:${id}`);
  const control = await db.control.findFirst({
    where: {
      id,
      tenantId,
      ...(options.restrictToUserId ? { ownerUserId: options.restrictToUserId } : {}),
    },
    select: {
      id: true,
      assessmentId: true,
      status: true,
      applicability: true,
      expiresAt: true,
      ownerUserId: true,
      reviewSubmittedById: true,
      controlDefinition: { select: { reviewIntervalDays: true } },
      assessment: { select: { status: true } },
    },
  });
  if (!control) throw notFound();
  assertWritable(control.assessment);

  const data: Prisma.ControlUncheckedUpdateManyInput = {};
  const ownerChanges = patch.ownerUserId !== undefined && patch.ownerUserId !== control.ownerUserId;
  if (patch.ownerUserId !== undefined) {
    if (options.restrictToUserId) {
      throw forbiddenError(
        'out_of_scope',
        'Only an approver or contributor can reassign a control',
      );
    }
    if (patch.ownerUserId) await assertActiveMember(db, tenantId, patch.ownerUserId);
    data.ownerUserId = patch.ownerUserId;
  }
  if (patch.gapDescription !== undefined) data.gapDescription = patch.gapDescription;
  if (patch.dueAt !== undefined) data.dueAt = patch.dueAt;

  let eventNote: string | null = null;
  let toStatus: ControlStatusValue | null = null;
  let selfVerified = false;
  if (patch.status !== undefined && patch.status !== control.status) {
    toStatus = patch.status;
    if (!patch.reason) throw invalid('reason_required', 'A status change needs a reason');
    eventNote = patch.reason;
    if (control.applicability === 'NOT_APPLICABLE_APPROVED') {
      throw conflict(
        'control_not_applicable',
        'The control is approved not applicable: withdraw that first',
      );
    }
    if (!canTransition(control.status, toStatus)) {
      throw conflict(
        'invalid_transition',
        `A control cannot move from ${control.status} to ${toStatus}`,
      );
    }
    if (REVIEWER_ONLY_TARGETS.has(toStatus) && !options.mayReview) {
      throw forbiddenError(
        'approval_required',
        `Only an approver can set a control to ${toStatus}`,
      );
    }
    const ownSubmission = toStatus === 'VERIFIED' && control.reviewSubmittedById === scope.userId;
    // Who may verify is decided first; it does not depend on what is on file.
    if (ownSubmission && (await activeApproverCount(db, tenantId)) > 1) {
      throw conflict(
        'verifier_must_differ',
        'You submitted this control for review: another client admin or privacy officer must verify it',
      );
    }
    if (toStatus === 'VERIFIED') {
      if (control.applicability === 'UNDETERMINED') {
        throw conflict(
          'applicability_undetermined',
          'Answer the questionnaire first: it is not known whether this control applies',
        );
      }
      const valid =
        (await scope.evidence.validEvidence(db, tenantId, [id], scope.now)).get(id) ?? [];
      if (valid.length === 0) {
        throw conflict(
          'evidence_required',
          'A control needs accepted, unexpired evidence to be verified',
        );
      }
      // Asked last, once everything else would let the verification through.
      if (ownSubmission && !patch.confirmSelfVerification) {
        throw conflict(
          'self_verification_unconfirmed',
          'You are the only approver in this workspace: confirm that you verify a control you submitted yourself',
        );
      }
      selfVerified = ownSubmission;
      const limits = valid.flatMap((e) => (e.expiresAt ? [e.expiresAt.getTime()] : []));
      const days = control.controlDefinition.reviewIntervalDays;
      if (days) limits.push(scope.now.getTime() + days * DAY_MS);
      data.status = 'VERIFIED';
      // The verifier and the submitter are recorded by the database from the session user.
      data.selfVerified = selfVerified;
      data.verifiedAt = scope.now;
      data.expiresAt = limits.length ? new Date(Math.min(...limits)) : null;
      data.lastReviewedAt = scope.now;
    } else {
      data.status = toStatus;
      if (toStatus === 'FAILED') data.lastReviewedAt = scope.now;
    }
  } else if (patch.status !== undefined) {
    throw conflict('no_change', `The control is already ${control.status}`);
  }
  if (Object.keys(data).length === 0) throw invalid('empty_patch', 'Nothing to change');

  const updated = await db.control.updateMany({
    where: { id, tenantId, status: control.status, applicability: control.applicability },
    data,
  });
  if (updated.count !== 1)
    throw conflict('stale_control', 'The control changed in the meantime; reload and try again');

  if (toStatus) {
    await db.controlStatusEvent.create({
      data: {
        tenantId,
        controlId: id,
        fromStatus: control.status,
        toStatus,
        fromApplicability: control.applicability,
        toApplicability: control.applicability,
        actorType: scope.actor.type,
        actorId: scope.actor.id,
        note: eventNote,
      },
    });
    await scope.effects.audit(db, {
      action: 'control.status_changed',
      targetType: 'control',
      targetId: id,
      metadata: {
        fromStatus: control.status,
        toStatus,
        ...(toStatus === 'VERIFIED' ? { selfVerified } : {}),
      },
    });
    await scope.effects.emit(db, {
      type: 'control.status_changed',
      aggregateType: 'control',
      aggregateId: id,
      data: {
        control_id: id,
        assessment_id: control.assessmentId,
        from_status: control.status,
        to_status: toStatus,
        from_applicability: control.applicability,
        to_applicability: control.applicability,
      },
    });
  }
  if (ownerChanges || patch.gapDescription !== undefined || patch.dueAt !== undefined) {
    await scope.effects.audit(db, {
      action: 'control.updated',
      targetType: 'control',
      targetId: id,
      metadata: {
        ownerChanged: ownerChanges,
        gapDescriptionChanged: patch.gapDescription !== undefined,
        dueAtChanged: patch.dueAt !== undefined,
      },
    });
  }
  return getControlDetail(db, scope, id, options.restrictToUserId);
}

/** An approver confirms what the answers proposed: the control leaves the readiness score, with a rationale. */
export async function approveNotApplicable(
  db: TenantDb,
  scope: Scope,
  id: string,
  rationale: string,
): Promise<Schemas['ComplianceControlDetail']> {
  const { tenantId } = scope;
  await lockKey(db, `control:${id}`);
  const control = await db.control.findFirst({
    where: { id, tenantId },
    select: {
      id: true,
      assessmentId: true,
      status: true,
      applicability: true,
      assessment: { select: { status: true } },
    },
  });
  if (!control) throw notFound();
  assertWritable(control.assessment);
  if (control.applicability !== 'NOT_APPLICABLE_PROPOSED') {
    throw conflict(
      'not_proposed',
      'Only a control the answers propose as not applicable can be approved as such',
    );
  }
  const done = await db.control.updateMany({
    where: { id, tenantId, applicability: 'NOT_APPLICABLE_PROPOSED' },
    data: {
      applicability: 'NOT_APPLICABLE_APPROVED',
      naRationale: rationale,
      naApprovedById: scope.userId,
      naApprovedAt: scope.now,
    },
  });
  if (done.count !== 1) throw conflict('stale_control', 'The control changed in the meantime');
  await db.controlStatusEvent.create({
    data: {
      tenantId,
      controlId: id,
      fromStatus: control.status,
      toStatus: control.status,
      fromApplicability: 'NOT_APPLICABLE_PROPOSED',
      toApplicability: 'NOT_APPLICABLE_APPROVED',
      actorType: scope.actor.type,
      actorId: scope.actor.id,
      note: rationale,
    },
  });
  await scope.effects.audit(db, {
    action: 'control.not_applicable_approved',
    targetType: 'control',
    targetId: id,
    metadata: { status: control.status },
  });
  await scope.effects.emit(db, {
    type: 'control.status_changed',
    aggregateType: 'control',
    aggregateId: id,
    data: {
      control_id: id,
      assessment_id: control.assessmentId,
      from_status: control.status,
      to_status: control.status,
      from_applicability: 'NOT_APPLICABLE_PROPOSED',
      to_applicability: 'NOT_APPLICABLE_APPROVED',
    },
  });
  return getControlDetail(db, scope, id, null);
}

/** Takes an approved not-applicable back: the control counts again (proposed if the answers still say so). */
export async function withdrawNotApplicable(
  db: TenantDb,
  scope: Scope,
  id: string,
): Promise<Schemas['ComplianceControlDetail']> {
  const { tenantId } = scope;
  await lockKey(db, `control:${id}`);
  const control = await db.control.findFirst({
    where: { id, tenantId },
    select: {
      id: true,
      assessmentId: true,
      status: true,
      applicability: true,
      assessment: { select: { status: true } },
      controlDefinition: { select: { applicabilityRule: true } },
    },
  });
  if (!control) throw notFound();
  assertWritable(control.assessment);
  if (control.applicability !== 'NOT_APPLICABLE_APPROVED') {
    throw conflict('not_approved_na', 'The control is not approved as not applicable');
  }
  const answers = await db.applicabilityAnswer.findMany({
    where: { tenantId, assessmentId: control.assessmentId },
    select: { answer: true, question: { select: { key: true } } },
  });
  const map = new Map<string, JsonValue>(
    answers.map((a) => [a.question.key, a.answer as JsonValue]),
  );
  const next = deriveApplicability(
    control.controlDefinition.applicabilityRule as ApplicabilityRule | null,
    map,
  );
  const done = await db.control.updateMany({
    where: { id, tenantId, applicability: 'NOT_APPLICABLE_APPROVED' },
    data: { applicability: next, naRationale: null, naApprovedById: null, naApprovedAt: null },
  });
  if (done.count !== 1) throw conflict('stale_control', 'The control changed in the meantime');
  await db.controlStatusEvent.create({
    data: {
      tenantId,
      controlId: id,
      fromStatus: control.status,
      toStatus: control.status,
      fromApplicability: 'NOT_APPLICABLE_APPROVED',
      toApplicability: next,
      actorType: scope.actor.type,
      actorId: scope.actor.id,
      note: 'approval_withdrawn',
    },
  });
  await scope.effects.audit(db, {
    action: 'control.not_applicable_withdrawn',
    targetType: 'control',
    targetId: id,
    metadata: { status: control.status },
  });
  await scope.effects.emit(db, {
    type: 'control.status_changed',
    aggregateType: 'control',
    aggregateId: id,
    data: {
      control_id: id,
      assessment_id: control.assessmentId,
      from_status: control.status,
      to_status: control.status,
      from_applicability: 'NOT_APPLICABLE_APPROVED',
      to_applicability: next,
    },
  });
  return getControlDetail(db, scope, id, null);
}

/**
 * Moves VERIFIED controls that no longer qualify to EXPIRED (system actor), one event each. Idempotent.
 * Called before anything that writes derived state (snapshot, task generation, status changes).
 */
export async function sweepExpired(
  db: TenantDb,
  scope: Scope,
  assessmentId: string,
): Promise<number> {
  const verified = await db.control.findMany({
    where: { tenantId: scope.tenantId, assessmentId, status: 'VERIFIED' },
    select: { id: true, assessmentId: true, status: true, applicability: true, expiresAt: true },
  });
  const lapsed = await lapsedVerified(db, scope, verified);
  let moved = 0;
  for (const c of verified) {
    const why = lapsed.get(c.id);
    if (!why) continue;
    const done = await db.control.updateMany({
      where: { id: c.id, tenantId: scope.tenantId, status: 'VERIFIED' },
      data: { status: 'EXPIRED' },
    });
    if (done.count !== 1) continue;
    moved += 1;
    await db.controlStatusEvent.create({
      data: {
        tenantId: scope.tenantId,
        controlId: c.id,
        fromStatus: 'VERIFIED',
        toStatus: 'EXPIRED',
        fromApplicability: c.applicability,
        toApplicability: c.applicability,
        actorType: 'SYSTEM',
        actorId: null,
        note: why,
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
        to_status: 'EXPIRED',
        from_applicability: c.applicability,
        to_applicability: c.applicability,
      },
    });
  }
  if (moved > 0) {
    await scope.effects.audit(db, {
      action: 'control.expired',
      targetType: 'assessment',
      targetId: assessmentId,
      metadata: { count: moved },
    });
  }
  return moved;
}

export { effectiveStatus };
