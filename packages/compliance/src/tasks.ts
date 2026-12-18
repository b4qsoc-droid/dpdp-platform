/**
 * Implementation tasks (M37). One shared task table for every module; this file covers the compliance
 * side: generating one task per applicable, unverified control (idempotent), manual tasks, assignment,
 * due dates, status changes and reopen.
 *
 * Completing a task NEVER changes a control. A control becomes VERIFIED only through the state machine
 * with accepted evidence (controls.ts).
 */
import type { Prisma, TenantDb } from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import { assertWritable, requireAssessment } from './assessments.js';
import { iso, lockKey, pageOf, type PageArgs, type Scope } from './common.js';
import { lapsedVerified, sweepExpired } from './controls.js';
import { conflict, forbiddenError, notFound, unprocessable } from './errors.js';

type TaskStatus = Schemas['TaskStatus'];
type Priority = Schemas['TaskPriority'];

export const TASK_TRANSITIONS: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
  OPEN: ['IN_PROGRESS', 'BLOCKED', 'DONE', 'CANCELLED'],
  IN_PROGRESS: ['OPEN', 'BLOCKED', 'DONE', 'CANCELLED'],
  BLOCKED: ['OPEN', 'IN_PROGRESS', 'DONE', 'CANCELLED'],
  DONE: ['OPEN'], // reopen
  CANCELLED: ['OPEN'], // reopen
};

const TASK_SELECT = {
  id: true,
  title: true,
  description: true,
  status: true,
  priority: true,
  assigneeUserId: true,
  dueAt: true,
  controlId: true,
  sourceType: true,
  completedAt: true,
  reopenCount: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.TaskSelect;
type TaskRow = Prisma.TaskGetPayload<{ select: typeof TASK_SELECT }>;

export function taskView(t: TaskRow): Schemas['ComplianceTask'] {
  return {
    id: t.id,
    title: t.title,
    description: t.description,
    status: t.status,
    priority: t.priority,
    assignee_user_id: t.assigneeUserId,
    due_at: iso(t.dueAt),
    control_id: t.controlId,
    source_type: t.sourceType,
    completed_at: iso(t.completedAt),
    reopen_count: t.reopenCount,
    created_at: t.createdAt.toISOString(),
    updated_at: t.updatedAt.toISOString(),
  };
}

async function assertActiveMember(db: TenantDb, tenantId: string, userId: string) {
  const member = await db.membership.findFirst({
    where: { tenantId, userId, status: 'ACTIVE' },
    select: { id: true },
  });
  if (!member)
    throw unprocessable(
      'assignee_not_member',
      'That person is not an active member of this workspace',
    );
}

/**
 * One task per applicable, unverified control of the assessment. Re-running creates nothing that exists:
 * `dedupe_key = control:<id>` is unique per tenant, so even concurrent runs cannot double up. A control
 * that already had a task (open, done or cancelled) is not given another; reopen the old one.
 */
export async function generateTasks(
  db: TenantDb,
  scope: Scope,
  assessmentId: string,
): Promise<Schemas['GenerateTasksResponse']> {
  const { tenantId } = scope;
  await lockKey(db, `assessment:${assessmentId}`);
  const assessment = await requireAssessment(db, tenantId, assessmentId);
  assertWritable(assessment);
  await sweepExpired(db, scope, assessmentId);
  const controls = await db.control.findMany({
    where: { tenantId, assessmentId, applicability: 'APPLICABLE', status: { not: 'VERIFIED' } },
    select: {
      id: true,
      ownerUserId: true,
      dueAt: true,
      controlDefinition: { select: { title: true, isMandatory: true } },
    },
    orderBy: { id: 'asc' },
  });
  const result = await db.task.createMany({
    data: controls.map((c) => ({
      tenantId,
      title: c.controlDefinition.title,
      priority: c.controlDefinition.isMandatory ? ('HIGH' as const) : ('MEDIUM' as const),
      assigneeUserId: c.ownerUserId,
      dueAt: c.dueAt,
      sourceType: 'control',
      sourceId: c.id,
      controlId: c.id,
      dedupeKey: `control:${c.id}`,
      createdById: scope.userId,
    })),
    skipDuplicates: true,
  });
  await scope.effects.audit(db, {
    action: 'task.generated',
    targetType: 'assessment',
    targetId: assessmentId,
    metadata: { created: result.count, existing: controls.length - result.count },
  });
  return { created: result.count, existing: controls.length - result.count };
}

export interface TaskFilters {
  status?: TaskStatus | undefined;
  assigneeUserId?: string | undefined;
  controlId?: string | undefined;
  overdue?: boolean | undefined;
  restrictToUserId: string | null;
}

export async function listTasks(
  db: TenantDb,
  scope: Scope,
  filters: TaskFilters,
  page: PageArgs,
): Promise<{ data: Schemas['ComplianceTask'][]; next_cursor: string | null }> {
  const where: Prisma.TaskWhereInput = {
    tenantId: scope.tenantId,
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.restrictToUserId
      ? { assigneeUserId: filters.restrictToUserId }
      : filters.assigneeUserId
        ? { assigneeUserId: filters.assigneeUserId }
        : {}),
    ...(filters.controlId ? { controlId: filters.controlId } : {}),
    ...(filters.overdue
      ? { dueAt: { lt: scope.now }, status: { in: ['OPEN', 'IN_PROGRESS', 'BLOCKED'] } }
      : {}),
    ...(page.cursor ? { id: { gt: page.cursor } } : {}),
  };
  const rows = await db.task.findMany({
    where,
    select: TASK_SELECT,
    orderBy: { id: 'asc' },
    take: page.limit + 1,
  });
  const { data, next_cursor } = pageOf(rows, page.limit, (r) => r.id);
  return { data: data.map(taskView), next_cursor };
}

async function load(db: TenantDb, scope: Scope, id: string, restrictToUserId: string | null) {
  const row = await db.task.findFirst({
    where: {
      id,
      tenantId: scope.tenantId,
      ...(restrictToUserId ? { assigneeUserId: restrictToUserId } : {}),
    },
    select: { ...TASK_SELECT, dedupeKey: true },
  });
  if (!row) throw notFound();
  return row;
}

export async function getTask(
  db: TenantDb,
  scope: Scope,
  id: string,
  restrictToUserId: string | null,
) {
  return taskView(await load(db, scope, id, restrictToUserId));
}

export interface TaskCreate {
  title: string;
  description?: string | null | undefined;
  priority?: Priority | undefined;
  assigneeUserId?: string | null | undefined;
  dueAt?: Date | null | undefined;
  controlId?: string | null | undefined;
}

export async function createTask(
  db: TenantDb,
  scope: Scope,
  input: TaskCreate,
  restrictToUserId: string | null,
): Promise<Schemas['ComplianceTask']> {
  const { tenantId } = scope;
  let assignee = input.assigneeUserId ?? null;
  if (restrictToUserId) {
    // An owner-scoped contributor can only create tasks for themselves.
    if (assignee && assignee !== restrictToUserId) {
      throw forbiddenError('out_of_scope', 'You can only create tasks assigned to yourself');
    }
    assignee = restrictToUserId;
  }
  if (assignee) await assertActiveMember(db, tenantId, assignee);
  if (input.controlId) {
    const control = await db.control.findFirst({
      where: {
        id: input.controlId,
        tenantId,
        ...(restrictToUserId ? { ownerUserId: restrictToUserId } : {}),
      },
      select: { id: true },
    });
    if (!control)
      throw unprocessable('control_not_found', 'That control does not exist in this workspace');
  }
  const row = await db.task.create({
    data: {
      tenantId,
      title: input.title,
      description: input.description ?? null,
      priority: input.priority ?? 'MEDIUM',
      assigneeUserId: assignee,
      dueAt: input.dueAt ?? null,
      controlId: input.controlId ?? null,
      createdById: scope.userId,
    },
    select: TASK_SELECT,
  });
  await scope.effects.audit(db, {
    action: 'task.created',
    targetType: 'task',
    targetId: row.id,
    metadata: { priority: row.priority, hasControl: row.controlId !== null },
  });
  return taskView(row);
}

export interface TaskPatch {
  title?: string | undefined;
  description?: string | null | undefined;
  priority?: Priority | undefined;
  assigneeUserId?: string | null | undefined;
  dueAt?: Date | null | undefined;
  status?: TaskStatus | undefined;
}

export async function updateTask(
  db: TenantDb,
  scope: Scope,
  id: string,
  patch: TaskPatch,
  restrictToUserId: string | null,
): Promise<Schemas['ComplianceTask']> {
  const { tenantId } = scope;
  await lockKey(db, `task:${id}`);
  const task = await load(db, scope, id, restrictToUserId);
  const data: Prisma.TaskUncheckedUpdateManyInput = {};
  if (patch.title !== undefined) data.title = patch.title;
  if (patch.description !== undefined) data.description = patch.description;
  if (patch.priority !== undefined) data.priority = patch.priority;
  if (patch.dueAt !== undefined) data.dueAt = patch.dueAt;
  const assigneeChanged =
    patch.assigneeUserId !== undefined && patch.assigneeUserId !== task.assigneeUserId;
  if (patch.assigneeUserId !== undefined) {
    if (restrictToUserId)
      throw forbiddenError('out_of_scope', 'Only an approver or contributor can reassign a task');
    if (patch.assigneeUserId) await assertActiveMember(db, tenantId, patch.assigneeUserId);
    data.assigneeUserId = patch.assigneeUserId;
  }
  let statusChanged = false;
  if (patch.status !== undefined && patch.status !== task.status) {
    if (!TASK_TRANSITIONS[task.status].includes(patch.status)) {
      throw conflict(
        'invalid_transition',
        `A task cannot move from ${task.status} to ${patch.status}`,
      );
    }
    statusChanged = true;
    data.status = patch.status;
    if (patch.status === 'DONE') {
      data.completedAt = scope.now;
      data.completedById = scope.userId;
    } else if (task.status === 'DONE' || task.status === 'CANCELLED') {
      // Reopen.
      data.completedAt = null;
      data.completedById = null;
      data.reopenCount = task.reopenCount + 1;
    }
  }
  const updated = await db.task.updateMany({
    where: { id, tenantId, status: task.status },
    data,
  });
  if (updated.count !== 1)
    throw conflict('stale_task', 'The task changed in the meantime; reload and try again');
  await scope.effects.audit(db, {
    action: 'task.updated',
    targetType: 'task',
    targetId: id,
    metadata: {
      statusChanged,
      assigneeChanged,
      dueAtChanged: patch.dueAt !== undefined,
      reopened:
        statusChanged &&
        patch.status === 'OPEN' &&
        (task.status === 'DONE' || task.status === 'CANCELLED'),
    },
  });
  if (statusChanged && patch.status) {
    await scope.effects.emit(db, {
      type: 'task.status_changed',
      aggregateType: 'task',
      aggregateId: id,
      data: { task_id: id, from_status: task.status, to_status: patch.status },
    });
  }
  return getTask(db, scope, id, restrictToUserId);
}

export async function deleteTask(
  db: TenantDb,
  scope: Scope,
  id: string,
  restrictToUserId: string | null,
): Promise<void> {
  const task = await load(db, scope, id, restrictToUserId);
  if (task.sourceType !== null || task.dedupeKey !== null || task.status !== 'OPEN') {
    throw conflict(
      'task_not_deletable',
      'Only a task created by hand and still OPEN can be deleted; cancel others instead',
    );
  }
  const links = await db.evidenceLink.count({ where: { tenantId: scope.tenantId, taskId: id } });
  if (links > 0)
    throw conflict('task_not_deletable', 'The task has evidence linked to it; cancel it instead');
  await db.task.delete({ where: { id } });
  await scope.effects.audit(db, { action: 'task.deleted', targetType: 'task', targetId: id });
}

export { lapsedVerified };
