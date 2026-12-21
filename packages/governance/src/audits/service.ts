/**
 * M30 audits and findings service. Inside the caller's withTenant() transaction.
 *
 * A finding moves OPEN -> REMEDIATION -> RETEST -> CLOSED. It cannot close without a passed
 * retest recorded after it entered RETEST. Accepting the risk instead needs the `approve`
 * permission (route) and a written plan. Nothing here is a legal opinion on an audit result.
 */
import { writeAuditEvent, type Prisma, type TenantContext, type TenantDb } from '@dpdp/database';
import { GovernanceError, prismaCode } from '../errors.js';
import type { Actor } from '../inventory/service.js';
import {
  AUDIT_TRANSITIONS,
  FINDING_TRANSITIONS,
  type AuditCreate,
  type AuditStatus,
  type AuditUpdate,
  type FindingCreate,
  type FindingStatus,
  type FindingUpdate,
} from './schemas.js';

const iso = (d: Date | null) => (d ? d.toISOString() : null);

function violations(message: string, errors: { field: string; code: string }[]): never {
  throw new GovernanceError('validation_failed', message, { errors });
}

// ---- Audits -----------------------------------------------------------------------------------

const AUDIT_SELECT = {
  id: true,
  title: true,
  auditType: true,
  status: true,
  scopeDescription: true,
  startsAt: true,
  endsAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.AuditSelect;

export interface AuditView {
  id: string;
  title: string;
  audit_type: string;
  status: string;
  scope_description: string | null;
  starts_at: string | null;
  ends_at: string | null;
  finding_counts: Record<string, number>;
  created_at: string;
  updated_at: string;
}

async function countsFor(
  db: TenantDb,
  auditIds: string[],
): Promise<Map<string, Record<string, number>>> {
  const out = new Map<string, Record<string, number>>();
  if (auditIds.length === 0) return out;
  const groups = await db.finding.groupBy({
    by: ['auditId', 'status'],
    where: { auditId: { in: auditIds } },
    _count: { _all: true },
  });
  for (const g of groups) {
    const m = out.get(g.auditId!) ?? {};
    m[g.status] = g._count._all;
    out.set(g.auditId!, m);
  }
  return out;
}

function auditView(
  r: Prisma.AuditGetPayload<{ select: typeof AUDIT_SELECT }>,
  counts: Record<string, number> | undefined,
): AuditView {
  return {
    id: r.id,
    title: r.title,
    audit_type: r.auditType,
    status: r.status,
    scope_description: r.scopeDescription,
    starts_at: iso(r.startsAt),
    ends_at: iso(r.endsAt),
    finding_counts: counts ?? {},
    created_at: r.createdAt.toISOString(),
    updated_at: r.updatedAt.toISOString(),
  };
}

export async function createAudit(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  input: AuditCreate,
): Promise<AuditView> {
  const row = await db.audit.create({
    data: {
      tenantId: ctx.tenantId,
      title: input.title,
      auditType: input.audit_type,
      scopeDescription: input.scope_description ?? null,
      startsAt: input.starts_at ? new Date(input.starts_at) : null,
      endsAt: input.ends_at ? new Date(input.ends_at) : null,
      createdById: actor.userId,
    },
    select: AUDIT_SELECT,
  });
  await writeAuditEvent(db, ctx, {
    action: 'audit.created',
    targetType: 'audit',
    targetId: row.id,
    metadata: { audit_type: input.audit_type },
  });
  return auditView(row, undefined);
}

export async function getAudit(db: TenantDb, id: string): Promise<AuditView> {
  const row = await db.audit.findFirst({ where: { id }, select: AUDIT_SELECT });
  if (!row) throw new GovernanceError('not_found', 'Not found');
  return auditView(row, (await countsFor(db, [id])).get(id));
}

/** `onlyIds` limits a scoped auditor to the audits they are assigned to. */
export async function listAudits(
  db: TenantDb,
  opts: { cursor: string | null; limit: number; status?: AuditStatus; onlyIds?: string[] },
): Promise<{ data: AuditView[]; next_cursor: string | null }> {
  const idFilter = {
    ...(opts.onlyIds ? { in: opts.onlyIds } : {}),
    ...(opts.cursor ? { gt: opts.cursor } : {}),
  };
  const rows = await db.audit.findMany({
    where: {
      ...(opts.status ? { status: opts.status } : {}),
      ...(Object.keys(idFilter).length ? { id: idFilter } : {}),
    },
    select: AUDIT_SELECT,
    orderBy: { id: 'asc' },
    take: opts.limit + 1,
  });
  const page = rows.slice(0, opts.limit);
  const counts = await countsFor(
    db,
    page.map((r) => r.id),
  );
  return {
    data: page.map((r) => auditView(r, counts.get(r.id))),
    next_cursor: rows.length > opts.limit && page.length ? page[page.length - 1]!.id : null,
  };
}

export async function updateAudit(
  db: TenantDb,
  ctx: TenantContext,
  id: string,
  patch: AuditUpdate,
): Promise<AuditView> {
  const cur = await db.audit.findFirst({
    where: { id },
    select: { status: true, startsAt: true, endsAt: true },
  });
  if (!cur) throw new GovernanceError('not_found', 'Not found');
  if (cur.status === 'CLOSED')
    throw new GovernanceError('invalid_state', 'A closed audit cannot be edited');
  const starts =
    patch.starts_at !== undefined
      ? patch.starts_at
        ? new Date(patch.starts_at)
        : null
      : cur.startsAt;
  const ends =
    patch.ends_at !== undefined ? (patch.ends_at ? new Date(patch.ends_at) : null) : cur.endsAt;
  if (starts && ends && ends <= starts) {
    violations('The dates are not in order', [{ field: 'ends_at', code: 'before_starts_at' }]);
  }
  const data: Prisma.AuditUncheckedUpdateInput = {};
  if (patch.title !== undefined) data.title = patch.title;
  if (patch.audit_type !== undefined) data.auditType = patch.audit_type;
  if (patch.scope_description !== undefined) data.scopeDescription = patch.scope_description;
  if (patch.starts_at !== undefined) data.startsAt = starts;
  if (patch.ends_at !== undefined) data.endsAt = ends;
  await db.audit.update({ where: { tenantId_id: { tenantId: ctx.tenantId, id } }, data });
  await writeAuditEvent(db, ctx, {
    action: 'audit.updated',
    targetType: 'audit',
    targetId: id,
    metadata: { field_count: Object.keys(patch).length },
  });
  return getAudit(db, id);
}

/** Guarded status move. The route requires `approve` to close an audit. */
export async function transitionAudit(
  db: TenantDb,
  ctx: TenantContext,
  id: string,
  to: AuditStatus,
): Promise<AuditView> {
  const cur = await db.audit.findFirst({ where: { id }, select: { status: true } });
  if (!cur) throw new GovernanceError('not_found', 'Not found');
  if (!AUDIT_TRANSITIONS[cur.status].includes(to)) {
    throw new GovernanceError('invalid_state', `A ${cur.status} audit cannot move to ${to}`);
  }
  await db.audit.update({
    where: { tenantId_id: { tenantId: ctx.tenantId, id } },
    data: { status: to },
  });
  await writeAuditEvent(db, ctx, {
    action: 'audit.status_changed',
    targetType: 'audit',
    targetId: id,
    metadata: { from_status: cur.status, to_status: to },
  });
  return getAudit(db, id);
}

// ---- Findings ---------------------------------------------------------------------------------

const FINDING_SELECT = {
  id: true,
  auditId: true,
  assessmentId: true,
  controlId: true,
  title: true,
  description: true,
  severity: true,
  status: true,
  remediationPlan: true,
  ownerUserId: true,
  dueAt: true,
  retestedAt: true,
  retestResult: true,
  closedById: true,
  closedAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.FindingSelect;

type FindingRow = Prisma.FindingGetPayload<{ select: typeof FINDING_SELECT }>;

export interface FindingView {
  id: string;
  audit_id: string | null;
  assessment_id: string | null;
  control_id: string | null;
  title: string;
  description: string;
  severity: string;
  status: string;
  remediation_plan: string | null;
  owner_user_id: string | null;
  due_at: string | null;
  retested_at: string | null;
  retest_result: string | null;
  closed_by_id: string | null;
  closed_at: string | null;
  created_at: string;
  updated_at: string;
}

const findingView = (r: FindingRow): FindingView => ({
  id: r.id,
  audit_id: r.auditId,
  assessment_id: r.assessmentId,
  control_id: r.controlId,
  title: r.title,
  description: r.description,
  severity: r.severity,
  status: r.status,
  remediation_plan: r.remediationPlan,
  owner_user_id: r.ownerUserId,
  due_at: iso(r.dueAt),
  retested_at: iso(r.retestedAt),
  retest_result: r.retestResult,
  closed_by_id: r.closedById,
  closed_at: iso(r.closedAt),
  created_at: r.createdAt.toISOString(),
  updated_at: r.updatedAt.toISOString(),
});

async function loadFinding(db: TenantDb, id: string): Promise<FindingRow> {
  const row = await db.finding.findFirst({ where: { id }, select: FINDING_SELECT });
  if (!row) throw new GovernanceError('not_found', 'Not found');
  return row;
}

async function assertOwner(db: TenantDb, userId: string | null | undefined) {
  if (
    userId &&
    !(await db.membership.findFirst({ where: { userId, status: 'ACTIVE' }, select: { id: true } }))
  ) {
    throw new GovernanceError('invalid_reference', 'Unknown owner', { field: 'owner_user_id' });
  }
}

export async function createFinding(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  input: FindingCreate,
): Promise<FindingView> {
  // The API schema checks this too; the service does not rely on it.
  if (!input.audit_id && !input.assessment_id && !input.control_id) {
    violations('A finding belongs to an audit, an assessment or a control', [
      { field: 'audit_id', code: 'parent_required' },
    ]);
  }
  const bad = (field: string): never => {
    throw new GovernanceError('invalid_reference', `Unknown ${field}`, { field });
  };
  if (input.audit_id) {
    const audit = await db.audit.findFirst({
      where: { id: input.audit_id },
      select: { status: true },
    });
    if (!audit) bad('audit_id');
    if (audit!.status === 'CLOSED')
      throw new GovernanceError('invalid_state', 'A closed audit takes no new findings');
  }
  if (
    input.assessment_id &&
    !(await db.assessment.findFirst({ where: { id: input.assessment_id }, select: { id: true } }))
  )
    bad('assessment_id');
  if (
    input.control_id &&
    !(await db.control.findFirst({ where: { id: input.control_id }, select: { id: true } }))
  )
    bad('control_id');
  await assertOwner(db, input.owner_user_id);
  try {
    const row = await db.finding.create({
      data: {
        tenantId: ctx.tenantId,
        auditId: input.audit_id ?? null,
        assessmentId: input.assessment_id ?? null,
        controlId: input.control_id ?? null,
        title: input.title,
        description: input.description,
        severity: input.severity,
        remediationPlan: input.remediation_plan ?? null,
        ownerUserId: input.owner_user_id ?? null,
        dueAt: input.due_at ? new Date(input.due_at) : null,
        createdById: actor.userId,
      },
      select: FINDING_SELECT,
    });
    await writeAuditEvent(db, ctx, {
      action: 'finding.created',
      targetType: 'finding',
      targetId: row.id,
      metadata: { severity: input.severity },
    });
    return findingView(row);
  } catch (error) {
    if (prismaCode(error) === 'P2003')
      throw new GovernanceError('invalid_reference', 'A referenced record does not exist');
    throw error;
  }
}

export async function getFinding(db: TenantDb, id: string): Promise<FindingView> {
  return findingView(await loadFinding(db, id));
}

/** Facts for object-level authorisation: the owner and the audit the finding belongs to. */
export async function getFindingAccessFacts(db: TenantDb, id: string) {
  const row = await db.finding.findFirst({
    where: { id },
    select: { ownerUserId: true, auditId: true },
  });
  if (!row) throw new GovernanceError('not_found', 'Not found');
  return { ownerUserId: row.ownerUserId, departmentId: null, auditId: row.auditId };
}

export async function listFindings(
  db: TenantDb,
  opts: {
    cursor: string | null;
    limit: number;
    status?: FindingStatus;
    auditId?: string;
    controlId?: string;
    onlyAuditIds?: string[];
  },
): Promise<{ data: FindingView[]; next_cursor: string | null }> {
  // A scoped auditor sees findings of their audits only; an explicit audit_id narrows further.
  if (opts.onlyAuditIds && opts.auditId && !opts.onlyAuditIds.includes(opts.auditId)) {
    return { data: [], next_cursor: null };
  }
  const auditFilter = opts.auditId
    ? opts.auditId
    : opts.onlyAuditIds
      ? { in: opts.onlyAuditIds }
      : undefined;
  const rows = await db.finding.findMany({
    where: {
      ...(opts.status ? { status: opts.status } : {}),
      ...(auditFilter ? { auditId: auditFilter } : {}),
      ...(opts.controlId ? { controlId: opts.controlId } : {}),
      ...(opts.cursor ? { id: { gt: opts.cursor } } : {}),
    },
    select: FINDING_SELECT,
    orderBy: { id: 'asc' },
    take: opts.limit + 1,
  });
  const page = rows.slice(0, opts.limit);
  return {
    data: page.map(findingView),
    next_cursor: rows.length > opts.limit && page.length ? page[page.length - 1]!.id : null,
  };
}

export async function updateFinding(
  db: TenantDb,
  ctx: TenantContext,
  id: string,
  patch: FindingUpdate,
): Promise<FindingView> {
  const cur = await loadFinding(db, id);
  if (cur.status === 'CLOSED' || cur.status === 'RISK_ACCEPTED') {
    throw new GovernanceError('invalid_state', `A ${cur.status} finding cannot be edited`);
  }
  await assertOwner(db, patch.owner_user_id);
  const data: Prisma.FindingUncheckedUpdateInput = {};
  if (patch.title !== undefined) data.title = patch.title;
  if (patch.description !== undefined) data.description = patch.description;
  if (patch.severity !== undefined) data.severity = patch.severity;
  if (patch.remediation_plan !== undefined) data.remediationPlan = patch.remediation_plan;
  if (patch.owner_user_id !== undefined) data.ownerUserId = patch.owner_user_id;
  if (patch.due_at !== undefined) data.dueAt = patch.due_at ? new Date(patch.due_at) : null;
  const row = await db.finding.update({
    where: { tenantId_id: { tenantId: ctx.tenantId, id } },
    data,
    select: FINDING_SELECT,
  });
  await writeAuditEvent(db, ctx, {
    action: 'finding.updated',
    targetType: 'finding',
    targetId: id,
    metadata: { field_count: Object.keys(patch).length },
  });
  return findingView(row);
}

/**
 * Guarded move. REMEDIATION needs a plan, an owner and a due date. Entering RETEST clears any old
 * retest result, so a stale pass cannot close the finding. CLOSED needs a passed retest.
 * RISK_ACCEPTED needs a written plan; the route requires the `approve` permission.
 */
export async function transitionFinding(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  id: string,
  to: FindingStatus,
  now: Date = new Date(),
): Promise<FindingView> {
  const cur = await loadFinding(db, id);
  if (!FINDING_TRANSITIONS[cur.status].includes(to)) {
    throw new GovernanceError('invalid_state', `A ${cur.status} finding cannot move to ${to}`);
  }
  const bad: { field: string; code: string }[] = [];
  if (to === 'REMEDIATION' && cur.status === 'OPEN') {
    if (!cur.remediationPlan) bad.push({ field: 'remediation_plan', code: 'required' });
    if (!cur.ownerUserId) bad.push({ field: 'owner_user_id', code: 'required' });
    if (!cur.dueAt) bad.push({ field: 'due_at', code: 'required' });
  }
  if (to === 'RISK_ACCEPTED' && !cur.remediationPlan)
    bad.push({ field: 'remediation_plan', code: 'required' });
  if (to === 'CLOSED' && cur.retestResult !== 'PASSED')
    bad.push({ field: 'retest_result', code: 'passed_retest_required' });
  if (bad.length) violations('The finding cannot enter that status yet', bad);

  const data: Prisma.FindingUncheckedUpdateInput = { status: to };
  if (to === 'RETEST') Object.assign(data, { retestedAt: null, retestResult: null });
  if (to === 'CLOSED' || to === 'RISK_ACCEPTED')
    Object.assign(data, { closedById: actor.userId, closedAt: now });
  const row = await db.finding.update({
    where: { tenantId_id: { tenantId: ctx.tenantId, id } },
    data,
    select: FINDING_SELECT,
  });
  await writeAuditEvent(db, ctx, {
    action: 'finding.status_changed',
    targetType: 'finding',
    targetId: id,
    metadata: { from_status: cur.status, to_status: to },
  });
  return findingView(row);
}

/** Records the retest result. A failed retest sends the finding back to REMEDIATION. */
export async function recordRetest(
  db: TenantDb,
  ctx: TenantContext,
  id: string,
  result: 'PASSED' | 'FAILED',
  now: Date = new Date(),
): Promise<FindingView> {
  const cur = await loadFinding(db, id);
  if (cur.status !== 'RETEST')
    throw new GovernanceError('invalid_state', 'Only a finding in RETEST can be retested');
  const row = await db.finding.update({
    where: { tenantId_id: { tenantId: ctx.tenantId, id } },
    data: {
      retestedAt: now,
      retestResult: result,
      ...(result === 'FAILED' ? { status: 'REMEDIATION' } : {}),
    },
    select: FINDING_SELECT,
  });
  await writeAuditEvent(db, ctx, {
    action: 'finding.retested',
    targetType: 'finding',
    targetId: id,
    metadata: { result },
  });
  return findingView(row);
}
