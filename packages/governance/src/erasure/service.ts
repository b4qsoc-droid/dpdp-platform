/**
 * M23 erasure service. Inside the caller's withTenant() transaction.
 *
 * Erasure is manual, approval-gated and blocked by active legal holds:
 *  - every status change goes through the case engine's erasure state machine (cases/);
 *  - the legal-hold check runs when a task is created, re-checked, approved, started and
 *    completed (T08). A hold that appears after approval stops execution;
 *  - a retention rule that asks for advance notice (Rule 8(2)) makes the task wait for the notice
 *    and for the rule's own waiting period before it can start;
 *  - completion needs deletion evidence and, for a parent task, every processor task completed.
 * The platform deletes nothing itself: a person deletes data in the system that holds it and
 * records that here.
 */
import { writeAuditEvent, type Prisma, type TenantContext, type TenantDb } from '@dpdp/database';
import { applyCaseAction } from '../cases/state-machine.js';
import type { CaseAction, CaseResult } from '../cases/types.js';
import { GovernanceError } from '../errors.js';
import type { Actor } from '../inventory/service.js';
import { findBlockingHolds } from '../retention/service.js';
import type { DeletionStatus, ErasureComplete, ErasureCreate } from './schemas.js';

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const HOUR_MS = 3_600_000;

const SELECT = {
  id: true,
  source: true,
  status: true,
  retentionRuleId: true,
  privacyRequestId: true,
  subjectId: true,
  dataAssetId: true,
  vendorId: true,
  parentTaskId: true,
  scopeDescription: true,
  dueAt: true,
  advanceNoticeSentAt: true,
  holdCheckedAt: true,
  blockedByHoldId: true,
  approvedById: true,
  approvedAt: true,
  executedById: true,
  executedAt: true,
  confirmationEvidenceId: true,
  notes: true,
  createdAt: true,
  updatedAt: true,
  retentionRule: { select: { requiresAdvanceNotice: true, advanceNoticeHours: true } },
  subtasks: { select: { id: true, status: true }, orderBy: { id: 'asc' } },
} satisfies Prisma.DeletionTaskSelect;

type Row = Prisma.DeletionTaskGetPayload<{ select: typeof SELECT }>;

export interface ErasureView {
  id: string;
  source: string;
  status: string;
  retention_rule_id: string | null;
  privacy_request_id: string | null;
  subject_id: string | null;
  data_asset_id: string | null;
  vendor_id: string | null;
  parent_task_id: string | null;
  scope_description: string;
  due_at: string | null;
  requires_advance_notice: boolean;
  advance_notice_sent_at: string | null;
  /** When the rule's own waiting period ends. Null if no notice is required or not sent yet. */
  earliest_execution_at: string | null;
  hold_checked_at: string | null;
  blocked_by_hold_id: string | null;
  approved_by_id: string | null;
  approved_at: string | null;
  executed_by_id: string | null;
  executed_at: string | null;
  confirmation_evidence_id: string | null;
  notes: string | null;
  subtasks: { id: string; status: string }[];
  created_at: string;
  updated_at: string;
}

function earliestExecution(r: Pick<Row, 'advanceNoticeSentAt' | 'retentionRule'>): Date | null {
  if (!r.retentionRule?.requiresAdvanceNotice || !r.advanceNoticeSentAt) return null;
  return new Date(
    r.advanceNoticeSentAt.getTime() + (r.retentionRule.advanceNoticeHours ?? 0) * HOUR_MS,
  );
}

function view(r: Row): ErasureView {
  return {
    id: r.id,
    source: r.source,
    status: r.status,
    retention_rule_id: r.retentionRuleId,
    privacy_request_id: r.privacyRequestId,
    subject_id: r.subjectId,
    data_asset_id: r.dataAssetId,
    vendor_id: r.vendorId,
    parent_task_id: r.parentTaskId,
    scope_description: r.scopeDescription,
    due_at: iso(r.dueAt),
    requires_advance_notice: r.retentionRule?.requiresAdvanceNotice ?? false,
    advance_notice_sent_at: iso(r.advanceNoticeSentAt),
    earliest_execution_at: iso(earliestExecution(r)),
    hold_checked_at: iso(r.holdCheckedAt),
    blocked_by_hold_id: r.blockedByHoldId,
    approved_by_id: r.approvedById,
    approved_at: iso(r.approvedAt),
    executed_by_id: r.executedById,
    executed_at: iso(r.executedAt),
    confirmation_evidence_id: r.confirmationEvidenceId,
    notes: r.notes,
    subtasks: r.subtasks.map((s) => ({ id: s.id, status: s.status })),
    created_at: r.createdAt.toISOString(),
    updated_at: r.updatedAt.toISOString(),
  };
}

async function load(db: TenantDb, id: string): Promise<Row> {
  const row = await db.deletionTask.findFirst({ where: { id }, select: SELECT });
  if (!row) throw new GovernanceError('not_found', 'Not found');
  return row;
}

export async function getErasure(db: TenantDb, id: string): Promise<ErasureView> {
  return view(await load(db, id));
}

export async function listErasure(
  db: TenantDb,
  opts: { cursor: string | null; limit: number; status?: DeletionStatus },
): Promise<{ data: ErasureView[]; next_cursor: string | null }> {
  const rows = await db.deletionTask.findMany({
    where: {
      ...(opts.status ? { status: opts.status } : {}),
      ...(opts.cursor ? { id: { gt: opts.cursor } } : {}),
    },
    select: SELECT,
    orderBy: { id: 'asc' },
    take: opts.limit + 1,
  });
  const page = rows.slice(0, opts.limit);
  return {
    data: page.map(view),
    next_cursor: rows.length > opts.limit && page.length ? page[page.length - 1]!.id : null,
  };
}

/** Runs the case engine's erasure state machine. The database enum is the upper-case name. */
function step(row: Pick<Row, 'status'>, action: CaseAction, now: Date): { to: DeletionStatus } {
  const result: CaseResult = applyCaseAction(
    {
      type: 'erasure',
      status: row.status.toLowerCase() as never,
      reopenCount: 0,
      escalationLevel: 0,
      assigneeUserId: null,
      dueAt: null,
    },
    action,
    now,
  );
  if (!result.ok) {
    if (
      result.code === 'invalid_transition' ||
      result.code === 'already_closed' ||
      result.code === 'not_closed'
    ) {
      throw new GovernanceError('invalid_state', result.message);
    }
    throw new GovernanceError('validation_failed', result.message, {
      errors: [{ field: result.code.replace(/_required$/, ''), code: result.code }],
    });
  }
  return { to: result.snapshot.status.toUpperCase() as DeletionStatus };
}

const scopeOf = (r: Pick<Row, 'subjectId' | 'dataAssetId'>) => ({
  subjectId: r.subjectId,
  dataAssetId: r.dataAssetId,
});

async function setStatus(
  db: TenantDb,
  ctx: TenantContext,
  row: Row,
  to: DeletionStatus,
  data: Prisma.DeletionTaskUncheckedUpdateInput,
) {
  await db.deletionTask.update({
    where: { tenantId_id: { tenantId: ctx.tenantId, id: row.id } },
    data: { status: to, ...data },
  });
  await writeAuditEvent(db, ctx, {
    action: 'erasure.status_changed',
    targetType: 'deletion_task',
    targetId: row.id,
    metadata: { from_status: row.status, to_status: to },
  });
}

/**
 * From PENDING_REVIEW: block on an active hold, else wait for advance notice if the rule needs it.
 * Returns the row as stored.
 */
async function settle(
  db: TenantDb,
  ctx: TenantContext,
  id: string,
  actor: Actor,
  now: Date,
): Promise<Row> {
  const row = await load(db, id);
  if (row.status !== 'PENDING_REVIEW') return row;
  const holds = await findBlockingHolds(db, scopeOf(row));
  if (holds.length > 0) {
    const { to } = step(
      row,
      {
        kind: 'transition',
        to: 'blocked_by_hold',
        actorUserId: actor.userId,
        blockingHoldId: holds[0]!,
      },
      now,
    );
    await setStatus(db, ctx, row, to, { blockedByHoldId: holds[0]!, holdCheckedAt: now });
  } else if (row.retentionRule?.requiresAdvanceNotice) {
    const { to } = step(
      row,
      { kind: 'transition', to: 'awaiting_advance_notice', actorUserId: actor.userId },
      now,
    );
    await setStatus(db, ctx, row, to, { holdCheckedAt: now });
  } else {
    await db.deletionTask.update({
      where: { tenantId_id: { tenantId: ctx.tenantId, id } },
      data: { holdCheckedAt: now },
    });
  }
  return load(db, id);
}

async function assertCreateReferences(db: TenantDb, input: ErasureCreate, vendorId?: string) {
  const bad = (field: string): never => {
    throw new GovernanceError('invalid_reference', `Unknown ${field}`, { field });
  };
  if (
    input.retention_rule_id &&
    !(await db.retentionRule.findFirst({
      where: { id: input.retention_rule_id, isActive: true },
      select: { id: true },
    }))
  )
    bad('retention_rule_id');
  if (
    input.privacy_request_id &&
    !(await db.privacyRequest.findFirst({
      where: { id: input.privacy_request_id },
      select: { id: true },
    }))
  )
    bad('privacy_request_id');
  if (
    input.subject_id &&
    !(await db.subject.findFirst({ where: { id: input.subject_id }, select: { id: true } }))
  )
    bad('subject_id');
  if (
    input.data_asset_id &&
    !(await db.dataAsset.findFirst({ where: { id: input.data_asset_id }, select: { id: true } }))
  )
    bad('data_asset_id');
  if (
    vendorId &&
    !(await db.vendor.findFirst({
      where: { id: vendorId, role: 'DATA_PROCESSOR' },
      select: { id: true },
    }))
  )
    bad('vendor_ids');
}

/** The parent task a source request already produced in this workspace (RLS scopes the query), if any. */
export async function findRequestTask(
  db: TenantDb,
  source: ErasureCreate['source'],
  sourceRequestId: string,
): Promise<{ id: string; status: string } | null> {
  return db.deletionTask.findFirst({
    where: { source, sourceRequestId, parentTaskId: null },
    select: { id: true, status: true },
  });
}

export async function createErasure(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  input: ErasureCreate,
  now: Date = new Date(),
): Promise<ErasureView> {
  await assertCreateReferences(db, input);
  // One parent task per request. Checked first: a unique violation inside a transaction aborts it. The
  // database enforces the same rule (deletion_tasks_tenant_id_source_source_request_id_key).
  const sourceRequestId =
    input.source === 'PRIVACY_REQUEST' ? (input.privacy_request_id ?? null) : null;
  if (sourceRequestId && (await findRequestTask(db, input.source, sourceRequestId))) {
    throw new GovernanceError('conflict', 'An erasure task already exists for this request');
  }
  const created = await db.deletionTask.create({
    data: {
      tenantId: ctx.tenantId,
      source: input.source,
      retentionRuleId: input.retention_rule_id ?? null,
      privacyRequestId: input.privacy_request_id ?? null,
      sourceRequestId,
      subjectId: input.subject_id ?? null,
      dataAssetId: input.data_asset_id ?? null,
      scopeDescription: input.scope_description,
      dueAt: input.due_at ? new Date(input.due_at) : null,
    },
    select: { id: true },
  });
  await writeAuditEvent(db, ctx, {
    action: 'erasure.created',
    targetType: 'deletion_task',
    targetId: created.id,
    metadata: {
      source: input.source,
      ...(input.privacy_request_id ? { privacy_request_id: input.privacy_request_id } : {}),
    },
  });
  return view(await settle(db, ctx, created.id, actor, now));
}

/** Child task per processor. The parent cannot complete until each one has completed. */
export async function createProcessorTasks(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  parentId: string,
  vendorIds: string[],
  now: Date = new Date(),
): Promise<ErasureView> {
  const parent = await load(db, parentId);
  if (parent.parentTaskId)
    throw new GovernanceError('invalid_state', 'A processor task cannot have processor tasks');
  if (['COMPLETED', 'FAILED', 'CANCELLED'].includes(parent.status)) {
    throw new GovernanceError(
      'invalid_state',
      `A ${parent.status} erasure cannot take new processor tasks`,
    );
  }
  const unique = [...new Set(vendorIds)];
  for (const vendorId of unique) {
    await assertCreateReferences(db, {} as ErasureCreate, vendorId);
    const existing = await db.deletionTask.findFirst({
      where: { parentTaskId: parentId, vendorId, status: { not: 'CANCELLED' } },
      select: { id: true },
    });
    if (existing)
      throw new GovernanceError('conflict', 'That processor already has a task for this erasure');
  }
  for (const vendorId of unique) {
    const child = await db.deletionTask.create({
      data: {
        tenantId: ctx.tenantId,
        source: parent.source,
        parentTaskId: parentId,
        vendorId,
        retentionRuleId: parent.retentionRuleId,
        privacyRequestId: parent.privacyRequestId,
        subjectId: parent.subjectId,
        dataAssetId: parent.dataAssetId,
        scopeDescription: parent.scopeDescription,
        dueAt: parent.dueAt,
      },
      select: { id: true },
    });
    await writeAuditEvent(db, ctx, {
      action: 'erasure.processor_task_created',
      targetType: 'deletion_task',
      targetId: child.id,
      metadata: { parent_task_id: parentId },
    });
    await settle(db, ctx, child.id, actor, now);
  }
  return getErasure(db, parentId);
}

/** Re-checks holds on a BLOCKED_BY_HOLD task: it returns to review once no hold covers it. */
export async function recheckHolds(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  id: string,
  now: Date = new Date(),
): Promise<ErasureView> {
  const row = await load(db, id);
  if (row.status !== 'BLOCKED_BY_HOLD') {
    throw new GovernanceError('invalid_state', 'Only a task blocked by a hold can be re-checked');
  }
  const holds = await findBlockingHolds(db, scopeOf(row));
  if (holds.length > 0) {
    await db.deletionTask.update({
      where: { tenantId_id: { tenantId: ctx.tenantId, id } },
      data: { holdCheckedAt: now, blockedByHoldId: holds[0]! },
    });
    return getErasure(db, id);
  }
  const { to } = step(
    row,
    { kind: 'transition', to: 'pending_review', actorUserId: actor.userId },
    now,
  );
  await setStatus(db, ctx, row, to, { blockedByHoldId: null, holdCheckedAt: now });
  return view(await settle(db, ctx, id, actor, now));
}

/** Records that the advance intimation was sent. The rule's waiting period runs from now. */
export async function recordAdvanceNotice(
  db: TenantDb,
  ctx: TenantContext,
  id: string,
  now: Date = new Date(),
): Promise<ErasureView> {
  const row = await load(db, id);
  if (row.status !== 'AWAITING_ADVANCE_NOTICE') {
    throw new GovernanceError('invalid_state', 'This task is not waiting for an advance notice');
  }
  if (row.advanceNoticeSentAt)
    throw new GovernanceError('conflict', 'The advance notice is already recorded');
  await db.deletionTask.update({
    where: { tenantId_id: { tenantId: ctx.tenantId, id } },
    data: { advanceNoticeSentAt: now },
  });
  await writeAuditEvent(db, ctx, {
    action: 'erasure.advance_notice_recorded',
    targetType: 'deletion_task',
    targetId: id,
  });
  return getErasure(db, id);
}

/**
 * Approval (route needs `approve`). The hold check runs again: if a hold now covers the task it
 * is BLOCKED_BY_HOLD instead of approved, and that is what the response shows.
 */
export async function approveErasure(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  id: string,
  now: Date = new Date(),
): Promise<ErasureView> {
  const row = await load(db, id);
  if (row.status === 'AWAITING_ADVANCE_NOTICE' && !row.advanceNoticeSentAt) {
    throw new GovernanceError('validation_failed', 'The advance notice has not been recorded', {
      errors: [{ field: 'advance_notice', code: 'not_sent' }],
    });
  }
  const holds = await findBlockingHolds(db, scopeOf(row));
  if (holds.length > 0) {
    if (row.status === 'BLOCKED_BY_HOLD') {
      await db.deletionTask.update({
        where: { tenantId_id: { tenantId: ctx.tenantId, id } },
        data: { holdCheckedAt: now },
      });
    } else {
      const { to } = step(
        row,
        {
          kind: 'transition',
          to: 'blocked_by_hold',
          actorUserId: actor.userId,
          blockingHoldId: holds[0]!,
        },
        now,
      );
      await setStatus(db, ctx, row, to, { blockedByHoldId: holds[0]!, holdCheckedAt: now });
    }
    return getErasure(db, id);
  }
  const { to } = step(
    row,
    { kind: 'transition', to: 'approved', actorUserId: actor.userId, approverUserId: actor.userId },
    now,
  );
  await setStatus(db, ctx, row, to, {
    approvedById: actor.userId,
    approvedAt: now,
    holdCheckedAt: now,
    blockedByHoldId: null,
  });
  return getErasure(db, id);
}

function refuseOnHold(holds: string[]): void {
  if (holds.length > 0) {
    throw new GovernanceError('blocked_by_hold', 'An active legal hold covers this erasure', {
      hold_count: holds.length,
    });
  }
}

/** APPROVED -> IN_PROGRESS. Refused while a hold applies or the rule's waiting period runs. */
export async function startErasure(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  id: string,
  now: Date = new Date(),
): Promise<ErasureView> {
  const row = await load(db, id);
  const { to } = step(
    row,
    { kind: 'transition', to: 'in_progress', actorUserId: actor.userId },
    now,
  );
  refuseOnHold(await findBlockingHolds(db, scopeOf(row)));
  if (row.retentionRule?.requiresAdvanceNotice) {
    const earliest = earliestExecution(row);
    if (!earliest || earliest > now) {
      throw new GovernanceError(
        'validation_failed',
        "The rule's advance-notice waiting period has not ended",
        {
          errors: [{ field: 'advance_notice', code: 'waiting_period_not_elapsed' }],
        },
      );
    }
  }
  await setStatus(db, ctx, row, to, { holdCheckedAt: now });
  return getErasure(db, id);
}

/**
 * IN_PROGRESS -> COMPLETED. Needs deletion evidence, no active hold, and (for a parent) every
 * processor task completed. Records the operator and time, and emits `deletion_task.completed`.
 */
export async function completeErasure(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  id: string,
  input: ErasureComplete,
  now: Date = new Date(),
): Promise<ErasureView> {
  const row = await load(db, id);
  const { to } = step(
    row,
    {
      kind: 'transition',
      to: 'completed',
      actorUserId: actor.userId,
      confirmationEvidenceId: input.confirmation_evidence_id,
    },
    now,
  );
  const evidence = await db.evidence.findFirst({
    where: { id: input.confirmation_evidence_id },
    select: { status: true },
  });
  if (!evidence || ['REJECTED', 'EXPIRED', 'SUPERSEDED'].includes(evidence.status)) {
    throw new GovernanceError('invalid_reference', 'Unknown or unusable evidence', {
      field: 'confirmation_evidence_id',
    });
  }
  refuseOnHold(await findBlockingHolds(db, scopeOf(row)));
  const open = row.subtasks.filter((s) => s.status !== 'COMPLETED');
  if (open.length > 0) {
    throw new GovernanceError('validation_failed', 'Processor tasks are still open', {
      errors: [{ field: 'subtasks', code: 'processor_tasks_open' }],
    });
  }
  await setStatus(db, ctx, row, to, {
    executedById: actor.userId,
    executedAt: now,
    confirmationEvidenceId: input.confirmation_evidence_id,
    holdCheckedAt: now,
    ...(input.notes ? { notes: input.notes } : {}),
  });
  await db.outboxEvent.create({
    data: {
      tenantId: ctx.tenantId,
      eventType: 'deletion_task.completed',
      aggregateType: 'deletion_task',
      aggregateId: id,
      payload: {
        version: 1,
        actor: { type: ctx.actorType, id: ctx.actorId },
        subject_ref: null,
        data: { deletion_task_id: id, records_deleted: input.records_deleted },
      },
      occurredAt: now,
    },
  });
  return getErasure(db, id);
}

async function endWithReason(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  id: string,
  to: 'failed' | 'cancelled',
  reason: string,
  now: Date,
): Promise<ErasureView> {
  const row = await load(db, id);
  const out = step(row, { kind: 'transition', to, actorUserId: actor.userId, reason }, now);
  await setStatus(db, ctx, row, out.to, { notes: reason });
  return getErasure(db, id);
}

export const failErasure = (
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  id: string,
  reason: string,
  now: Date = new Date(),
) => endWithReason(db, ctx, actor, id, 'failed', reason, now);
export const cancelErasure = (
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  id: string,
  reason: string,
  now: Date = new Date(),
) => endWithReason(db, ctx, actor, id, 'cancelled', reason, now);

/** A FAILED task can be reopened for another attempt. Completed and cancelled tasks are final. */
export async function reopenErasure(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  id: string,
  reason: string,
  now: Date = new Date(),
): Promise<ErasureView> {
  const row = await load(db, id);
  const result = applyCaseAction(
    {
      type: 'erasure',
      status: row.status.toLowerCase() as never,
      reopenCount: 0,
      escalationLevel: 0,
      assigneeUserId: null,
      dueAt: null,
    },
    { kind: 'reopen', actorUserId: actor.userId, reason },
    now,
  );
  if (!result.ok) throw new GovernanceError('invalid_state', result.message);
  await setStatus(db, ctx, row, result.snapshot.status.toUpperCase() as DeletionStatus, {
    notes: reason,
    approvedById: null,
    approvedAt: null,
    executedById: null,
    executedAt: null,
  });
  return view(await settle(db, ctx, id, actor, now));
}
