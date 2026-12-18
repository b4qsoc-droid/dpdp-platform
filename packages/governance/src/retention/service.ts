/**
 * M22 retention rules, legal holds and the review scheduler. Inside the caller's withTenant()
 * transaction; tenant_id comes from the minted context.
 *
 * The scheduler creates REVIEW TASKS only. It never deletes data and never creates erasure work:
 * erasure is manual, approval-gated and blocked by active legal holds (M23).
 */
import {
  withTenantJob,
  writeAuditEvent,
  type Prisma,
  type TenantContext,
  type TenantDb,
  type TenantJobPayload,
} from '@dpdp/database';
import { GovernanceError, prismaCode } from '../errors.js';
import type { Actor } from '../inventory/service.js';
import {
  retentionViolations,
  type LegalHoldCreate,
  type RetentionCreate,
  type RetentionRuleState,
  type RetentionUpdate,
} from './schemas.js';

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const DAY_MS = 86_400_000;
const REVIEW_SOURCE = 'retention_rule';

const SELECT = {
  id: true,
  name: true,
  description: true,
  trigger: true,
  retentionPeriodDays: true,
  legalBasis: true,
  minimumRetentionNote: true,
  requiresAdvanceNotice: true,
  advanceNoticeHours: true,
  reviewIntervalDays: true,
  isActive: true,
  approvedById: true,
  approvedAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.RetentionRuleSelect;

type Row = Prisma.RetentionRuleGetPayload<{ select: typeof SELECT }>;

export interface RetentionRuleView {
  id: string;
  name: string;
  description: string | null;
  trigger: string;
  retention_period_days: number | null;
  legal_basis: string;
  minimum_retention_note: string | null;
  requires_advance_notice: boolean;
  advance_notice_hours: number | null;
  review_interval_days: number | null;
  is_active: boolean;
  approved_by_id: string | null;
  approved_at: string | null;
  /** Latest completed review. Null if never reviewed. */
  last_reviewed_at: string | null;
  /** When the next review is due. Null unless the rule is approved, active and has an interval. */
  next_review_due_at: string | null;
  created_at: string;
  updated_at: string;
}

/** Latest DONE review task per rule: the review history lives in tasks (M37). */
async function lastReviews(db: TenantDb, ruleIds: string[]): Promise<Map<string, Date>> {
  if (ruleIds.length === 0) return new Map();
  const tasks = await db.task.findMany({
    where: {
      sourceType: REVIEW_SOURCE,
      sourceId: { in: ruleIds },
      status: 'DONE',
      completedAt: { not: null },
    },
    select: { sourceId: true, completedAt: true },
  });
  const latest = new Map<string, Date>();
  for (const t of tasks) {
    const prev = latest.get(t.sourceId!);
    if (!prev || t.completedAt! > prev) latest.set(t.sourceId!, t.completedAt!);
  }
  return latest;
}

export function nextReviewDue(
  rule: { approvedAt: Date | null; isActive: boolean; reviewIntervalDays: number | null },
  lastReviewed: Date | undefined,
): Date | null {
  if (!rule.approvedAt || !rule.isActive || !rule.reviewIntervalDays) return null;
  const base = lastReviewed && lastReviewed > rule.approvedAt ? lastReviewed : rule.approvedAt;
  return new Date(base.getTime() + rule.reviewIntervalDays * DAY_MS);
}

function view(r: Row, last: Date | undefined): RetentionRuleView {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    trigger: r.trigger,
    retention_period_days: r.retentionPeriodDays,
    legal_basis: r.legalBasis,
    minimum_retention_note: r.minimumRetentionNote,
    requires_advance_notice: r.requiresAdvanceNotice,
    advance_notice_hours: r.advanceNoticeHours,
    review_interval_days: r.reviewIntervalDays,
    is_active: r.isActive,
    approved_by_id: r.approvedById,
    approved_at: iso(r.approvedAt),
    last_reviewed_at: iso(last ?? null),
    next_review_due_at: iso(nextReviewDue(r, last)),
    created_at: r.createdAt.toISOString(),
    updated_at: r.updatedAt.toISOString(),
  };
}

function assertRules(state: RetentionRuleState): void {
  const violations = retentionViolations(state);
  if (violations.length > 0) {
    throw new GovernanceError('validation_failed', 'The rule breaks a retention rule', {
      errors: violations,
    });
  }
}

function mapWriteError(error: unknown): never {
  if (prismaCode(error) === 'P2002')
    throw new GovernanceError('conflict', 'A rule with that name exists');
  throw error;
}

export async function createRetentionRule(
  db: TenantDb,
  ctx: TenantContext,
  input: RetentionCreate,
): Promise<RetentionRuleView> {
  assertRules(input);
  try {
    const row = await db.retentionRule.create({
      data: {
        tenantId: ctx.tenantId,
        name: input.name,
        description: input.description ?? null,
        trigger: input.trigger,
        retentionPeriodDays: input.retention_period_days ?? null,
        legalBasis: input.legal_basis,
        minimumRetentionNote: input.minimum_retention_note ?? null,
        requiresAdvanceNotice: input.requires_advance_notice,
        advanceNoticeHours: input.advance_notice_hours ?? null,
        reviewIntervalDays: input.review_interval_days ?? null,
      },
      select: SELECT,
    });
    await writeAuditEvent(db, ctx, {
      action: 'retention_rule.created',
      targetType: 'retention_rule',
      targetId: row.id,
      metadata: { trigger: input.trigger, advance_notice: input.requires_advance_notice },
    });
    return view(row, undefined);
  } catch (error) {
    return mapWriteError(error);
  }
}

export async function getRetentionRule(db: TenantDb, id: string): Promise<RetentionRuleView> {
  const row = await db.retentionRule.findFirst({ where: { id }, select: SELECT });
  if (!row) throw new GovernanceError('not_found', 'Not found');
  return view(row, (await lastReviews(db, [id])).get(id));
}

export async function listRetentionRules(
  db: TenantDb,
  opts: { cursor: string | null; limit: number; active?: boolean },
): Promise<{ data: RetentionRuleView[]; next_cursor: string | null }> {
  const rows = await db.retentionRule.findMany({
    where: {
      ...(opts.active === undefined ? {} : { isActive: opts.active }),
      ...(opts.cursor ? { id: { gt: opts.cursor } } : {}),
    },
    select: SELECT,
    orderBy: { id: 'asc' },
    take: opts.limit + 1,
  });
  const page = rows.slice(0, opts.limit);
  const last = await lastReviews(
    db,
    page.map((r) => r.id),
  );
  return {
    data: page.map((r) => view(r, last.get(r.id))),
    next_cursor: rows.length > opts.limit && page.length ? page[page.length - 1]!.id : null,
  };
}

/** Editing an approved rule clears the approval: the legal owner approves the new wording. */
export async function updateRetentionRule(
  db: TenantDb,
  ctx: TenantContext,
  id: string,
  patch: RetentionUpdate,
): Promise<RetentionRuleView> {
  const current = await db.retentionRule.findFirst({ where: { id }, select: SELECT });
  if (!current) throw new GovernanceError('not_found', 'Not found');
  assertRules({
    retention_period_days:
      patch.retention_period_days !== undefined
        ? patch.retention_period_days
        : current.retentionPeriodDays,
    review_interval_days:
      patch.review_interval_days !== undefined
        ? patch.review_interval_days
        : current.reviewIntervalDays,
    requires_advance_notice: patch.requires_advance_notice ?? current.requiresAdvanceNotice,
    advance_notice_hours:
      patch.advance_notice_hours !== undefined
        ? patch.advance_notice_hours
        : current.advanceNoticeHours,
  });
  const data: Prisma.RetentionRuleUncheckedUpdateInput = {};
  if (patch.name !== undefined) data.name = patch.name;
  if (patch.description !== undefined) data.description = patch.description;
  if (patch.trigger !== undefined) data.trigger = patch.trigger;
  if (patch.retention_period_days !== undefined)
    data.retentionPeriodDays = patch.retention_period_days;
  if (patch.legal_basis !== undefined) data.legalBasis = patch.legal_basis;
  if (patch.minimum_retention_note !== undefined)
    data.minimumRetentionNote = patch.minimum_retention_note;
  if (patch.requires_advance_notice !== undefined)
    data.requiresAdvanceNotice = patch.requires_advance_notice;
  if (patch.advance_notice_hours !== undefined)
    data.advanceNoticeHours = patch.advance_notice_hours;
  if (patch.review_interval_days !== undefined)
    data.reviewIntervalDays = patch.review_interval_days;
  if (patch.is_active !== undefined) data.isActive = patch.is_active;
  // Changing what the rule says (anything but switching it on or off) needs approving again.
  const contentChanged = Object.keys(patch).some((k) => k !== 'is_active');
  const resetApproval = contentChanged && current.approvedAt !== null;
  if (resetApproval) Object.assign(data, { approvedById: null, approvedAt: null });
  try {
    const row = await db.retentionRule.update({
      where: { tenantId_id: { tenantId: ctx.tenantId, id } },
      data,
      select: SELECT,
    });
    await writeAuditEvent(db, ctx, {
      action: 'retention_rule.updated',
      targetType: 'retention_rule',
      targetId: id,
      metadata: { field_count: Object.keys(patch).length, approval_reset: resetApproval },
    });
    return view(row, (await lastReviews(db, [id])).get(id));
  } catch (error) {
    return mapWriteError(error);
  }
}

/** The legal owner approves a rule. The route requires the `approve` permission. */
export async function approveRetentionRule(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  id: string,
  now: Date = new Date(),
): Promise<RetentionRuleView> {
  const rule = await db.retentionRule.findFirst({ where: { id }, select: SELECT });
  if (!rule) throw new GovernanceError('not_found', 'Not found');
  if (!rule.isActive)
    throw new GovernanceError('invalid_state', 'An inactive rule cannot be approved');
  if (rule.approvedAt) throw new GovernanceError('invalid_state', 'The rule is already approved');
  const row = await db.retentionRule.update({
    where: { tenantId_id: { tenantId: ctx.tenantId, id } },
    data: { approvedById: actor.userId, approvedAt: now },
    select: SELECT,
  });
  await writeAuditEvent(db, ctx, {
    action: 'retention_rule.approved',
    targetType: 'retention_rule',
    targetId: id,
  });
  return view(row, (await lastReviews(db, [id])).get(id));
}

/**
 * Records that a person reviewed the rule: completes the open review task (or logs a completed
 * one). The next review is due one interval after this moment.
 */
export async function recordRetentionReview(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  id: string,
  now: Date = new Date(),
): Promise<RetentionRuleView> {
  const rule = await db.retentionRule.findFirst({
    where: { id },
    select: { id: true, name: true, approvedAt: true },
  });
  if (!rule) throw new GovernanceError('not_found', 'Not found');
  if (!rule.approvedAt)
    throw new GovernanceError('invalid_state', 'Only an approved rule can be reviewed');
  const open = await db.task.findFirst({
    where: {
      sourceType: REVIEW_SOURCE,
      sourceId: id,
      status: { in: ['OPEN', 'IN_PROGRESS', 'BLOCKED'] },
    },
    select: { id: true },
  });
  if (open) {
    await db.task.update({
      where: { tenantId_id: { tenantId: ctx.tenantId, id: open.id } },
      data: { status: 'DONE', completedById: actor.userId, completedAt: now },
    });
  } else {
    await db.task.create({
      data: {
        tenantId: ctx.tenantId,
        title: `Review retention rule: ${rule.name}`,
        status: 'DONE',
        sourceType: REVIEW_SOURCE,
        sourceId: id,
        createdById: actor.userId,
        completedById: actor.userId,
        completedAt: now,
      },
    });
  }
  await writeAuditEvent(db, ctx, {
    action: 'retention_rule.reviewed',
    targetType: 'retention_rule',
    targetId: id,
  });
  return getRetentionRule(db, id);
}

// ---- Scheduler: review tasks only -------------------------------------------------------------

export interface ReviewScanResult {
  tasks_created: number;
}

const REVIEW_BATCH = 500;

/**
 * Creates one OPEN review task for every approved, active rule whose review is due and that has
 * no open review task. It creates tasks and audit events and nothing else: no deletion tasks and
 * no data changes.
 */
export async function createDueRetentionReviewTasks(
  db: TenantDb,
  ctx: TenantContext,
  now: Date = new Date(),
): Promise<ReviewScanResult> {
  const rules = await db.retentionRule.findMany({
    where: { isActive: true, approvedAt: { not: null }, reviewIntervalDays: { not: null } },
    select: { id: true, name: true, approvedAt: true, isActive: true, reviewIntervalDays: true },
    orderBy: { id: 'asc' },
    take: REVIEW_BATCH,
  });
  const last = await lastReviews(
    db,
    rules.map((r) => r.id),
  );
  const openTasks = await db.task.findMany({
    where: {
      sourceType: REVIEW_SOURCE,
      sourceId: { in: rules.map((r) => r.id) },
      status: { in: ['OPEN', 'IN_PROGRESS', 'BLOCKED'] },
    },
    select: { sourceId: true },
  });
  const hasOpen = new Set(openTasks.map((t) => t.sourceId));
  let created = 0;
  for (const rule of rules) {
    const due = nextReviewDue(rule, last.get(rule.id));
    if (!due || due > now || hasOpen.has(rule.id)) continue;
    const task = await db.task.create({
      data: {
        tenantId: ctx.tenantId,
        title: `Review retention rule: ${rule.name}`,
        description: 'Scheduled review. Confirm the legal basis and period are still correct.',
        status: 'OPEN',
        priority: 'MEDIUM',
        dueAt: due,
        sourceType: REVIEW_SOURCE,
        sourceId: rule.id,
      },
      select: { id: true },
    });
    await writeAuditEvent(db, ctx, {
      action: 'retention_rule.review_due',
      targetType: 'retention_rule',
      targetId: rule.id,
      metadata: { task_id: task.id },
    });
    created += 1;
  }
  return { tasks_created: created };
}

/** Nightly job entry point for apps/worker (queue `reminders`, one job per tenant). */
export function runRetentionReviewJob(payload: TenantJobPayload, now: Date = new Date()) {
  return withTenantJob(payload, (db, ctx) => createDueRetentionReviewTasks(db, ctx, now));
}

// ---- Legal holds ------------------------------------------------------------------------------

const HOLD_SELECT = {
  id: true,
  name: true,
  reason: true,
  status: true,
  subjectId: true,
  dataAssetId: true,
  processingActivityId: true,
  scopeDescription: true,
  startsAt: true,
  releasedAt: true,
  createdById: true,
  releasedById: true,
} satisfies Prisma.LegalHoldSelect;

export interface LegalHoldView {
  id: string;
  name: string;
  reason: string;
  status: string;
  subject_id: string | null;
  data_asset_id: string | null;
  processing_activity_id: string | null;
  scope_description: string | null;
  starts_at: string;
  released_at: string | null;
  created_by_id: string;
  released_by_id: string | null;
}

function holdView(h: Prisma.LegalHoldGetPayload<{ select: typeof HOLD_SELECT }>): LegalHoldView {
  return {
    id: h.id,
    name: h.name,
    reason: h.reason,
    status: h.status,
    subject_id: h.subjectId,
    data_asset_id: h.dataAssetId,
    processing_activity_id: h.processingActivityId,
    scope_description: h.scopeDescription,
    starts_at: h.startsAt.toISOString(),
    released_at: iso(h.releasedAt),
    created_by_id: h.createdById,
    released_by_id: h.releasedById,
  };
}

export async function createLegalHold(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  input: LegalHoldCreate,
): Promise<LegalHoldView> {
  const bad = (field: string): never => {
    throw new GovernanceError('invalid_reference', `Unknown ${field}`, { field });
  };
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
    input.processing_activity_id &&
    !(await db.processingActivity.findFirst({
      where: { id: input.processing_activity_id },
      select: { id: true },
    }))
  )
    bad('processing_activity_id');
  const row = await db.legalHold.create({
    data: {
      tenantId: ctx.tenantId,
      name: input.name,
      reason: input.reason,
      subjectId: input.subject_id ?? null,
      dataAssetId: input.data_asset_id ?? null,
      processingActivityId: input.processing_activity_id ?? null,
      scopeDescription: input.scope_description ?? null,
      createdById: actor.userId,
    },
    select: HOLD_SELECT,
  });
  await writeAuditEvent(db, ctx, {
    action: 'legal_hold.created',
    targetType: 'legal_hold',
    targetId: row.id,
    metadata: {
      has_subject: !!input.subject_id,
      has_asset: !!input.data_asset_id,
      has_activity: !!input.processing_activity_id,
    },
  });
  return holdView(row);
}

export async function getLegalHold(db: TenantDb, id: string): Promise<LegalHoldView> {
  const row = await db.legalHold.findFirst({ where: { id }, select: HOLD_SELECT });
  if (!row) throw new GovernanceError('not_found', 'Not found');
  return holdView(row);
}

export async function listLegalHolds(
  db: TenantDb,
  opts: { cursor: string | null; limit: number; status?: 'ACTIVE' | 'RELEASED' },
): Promise<{ data: LegalHoldView[]; next_cursor: string | null }> {
  const rows = await db.legalHold.findMany({
    where: {
      ...(opts.status ? { status: opts.status } : {}),
      ...(opts.cursor ? { id: { gt: opts.cursor } } : {}),
    },
    select: HOLD_SELECT,
    orderBy: { id: 'asc' },
    take: opts.limit + 1,
  });
  const page = rows.slice(0, opts.limit);
  return {
    data: page.map(holdView),
    next_cursor: rows.length > opts.limit && page.length ? page[page.length - 1]!.id : null,
  };
}

/** A hold is released by a person with the `approve` permission, once, with history kept. */
export async function releaseLegalHold(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  id: string,
  now: Date = new Date(),
): Promise<LegalHoldView> {
  const hold = await db.legalHold.findFirst({ where: { id }, select: { status: true } });
  if (!hold) throw new GovernanceError('not_found', 'Not found');
  if (hold.status !== 'ACTIVE')
    throw new GovernanceError('invalid_state', 'The hold is already released');
  const row = await db.legalHold.update({
    where: { tenantId_id: { tenantId: ctx.tenantId, id } },
    data: { status: 'RELEASED', releasedAt: now, releasedById: actor.userId },
    select: HOLD_SELECT,
  });
  await writeAuditEvent(db, ctx, {
    action: 'legal_hold.released',
    targetType: 'legal_hold',
    targetId: id,
  });
  return holdView(row);
}

export interface HoldScope {
  subjectId?: string | null;
  dataAssetId?: string | null;
  processingActivityId?: string | null;
}

/**
 * Active holds that cover this scope: a hold on the same subject, asset or activity, or a hold
 * with no target (workspace-wide, described in words). M23 erasure calls this and must refuse to
 * delete while any hold is returned (T08).
 */
export async function findBlockingHolds(db: TenantDb, scope: HoldScope): Promise<string[]> {
  const branches: Prisma.LegalHoldWhereInput[] = [
    { subjectId: null, dataAssetId: null, processingActivityId: null },
  ];
  if (scope.subjectId) branches.push({ subjectId: scope.subjectId });
  if (scope.dataAssetId) branches.push({ dataAssetId: scope.dataAssetId });
  if (scope.processingActivityId)
    branches.push({ processingActivityId: scope.processingActivityId });
  const holds = await db.legalHold.findMany({
    where: { status: 'ACTIVE', OR: branches },
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  return holds.map((h) => h.id);
}
