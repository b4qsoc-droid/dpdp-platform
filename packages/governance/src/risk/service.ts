/**
 * M25 privacy risk register and DPIA service. Inside the caller's withTenant() transaction.
 * Scores are computed here, never taken from the client. Accepting a risk is a decision by a
 * person with the `approve` permission and is recorded with who and when.
 */
import { writeAuditEvent, type Prisma, type TenantContext, type TenantDb } from '@dpdp/database';
import { GovernanceError, prismaCode } from '../errors.js';
import type { Actor } from '../inventory/service.js';
import {
  DPIA_TRANSITIONS,
  RISK_TRANSITIONS,
  riskSaveViolations,
  riskTransitionViolations,
  scoreOf,
  type DpiaCreate,
  type DpiaStatus,
  type DpiaUpdate,
  type RiskCreate,
  type RiskRuleState,
  type RiskStatus,
  type RiskUpdate,
} from './schemas.js';

const iso = (d: Date | null) => (d ? d.toISOString() : null);

function violations(message: string, errors: { field: string; code: string }[]): never {
  throw new GovernanceError('validation_failed', message, { errors });
}

function mapWriteError(error: unknown): never {
  if (prismaCode(error) === 'P2003') {
    throw new GovernanceError('invalid_reference', 'A referenced record does not exist');
  }
  throw error;
}

// ---- Risks ------------------------------------------------------------------------------------

const RISK_SELECT = {
  id: true,
  title: true,
  description: true,
  category: true,
  likelihood: true,
  impact: true,
  inherentScore: true,
  treatment: true,
  treatmentPlan: true,
  residualLikelihood: true,
  residualImpact: true,
  residualScore: true,
  status: true,
  ownerUserId: true,
  processingActivityId: true,
  dataAssetId: true,
  vendorId: true,
  dpiaId: true,
  approvedById: true,
  approvedAt: true,
  dueAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.RiskSelect;

type RiskRow = Prisma.RiskGetPayload<{ select: typeof RISK_SELECT }>;

export interface RiskView {
  id: string;
  title: string;
  description: string | null;
  category: string | null;
  likelihood: number;
  impact: number;
  inherent_score: number;
  treatment: string | null;
  treatment_plan: string | null;
  residual_likelihood: number | null;
  residual_impact: number | null;
  residual_score: number | null;
  status: string;
  owner_user_id: string | null;
  processing_activity_id: string | null;
  data_asset_id: string | null;
  vendor_id: string | null;
  dpia_id: string | null;
  approved_by_id: string | null;
  approved_at: string | null;
  due_at: string | null;
  created_at: string;
  updated_at: string;
}

function riskView(r: RiskRow): RiskView {
  return {
    id: r.id,
    title: r.title,
    description: r.description,
    category: r.category,
    likelihood: r.likelihood,
    impact: r.impact,
    inherent_score: r.inherentScore,
    treatment: r.treatment,
    treatment_plan: r.treatmentPlan,
    residual_likelihood: r.residualLikelihood,
    residual_impact: r.residualImpact,
    residual_score: r.residualScore,
    status: r.status,
    owner_user_id: r.ownerUserId,
    processing_activity_id: r.processingActivityId,
    data_asset_id: r.dataAssetId,
    vendor_id: r.vendorId,
    dpia_id: r.dpiaId,
    approved_by_id: r.approvedById,
    approved_at: iso(r.approvedAt),
    due_at: iso(r.dueAt),
    created_at: r.createdAt.toISOString(),
    updated_at: r.updatedAt.toISOString(),
  };
}

async function assertRiskReferences(db: TenantDb, r: Partial<RiskCreate>) {
  const bad = (field: string): never => {
    throw new GovernanceError('invalid_reference', `Unknown ${field}`, { field });
  };
  if (
    r.owner_user_id &&
    !(await db.membership.findFirst({
      where: { userId: r.owner_user_id, status: 'ACTIVE' },
      select: { id: true },
    }))
  )
    bad('owner_user_id');
  if (
    r.processing_activity_id &&
    !(await db.processingActivity.findFirst({
      where: { id: r.processing_activity_id },
      select: { id: true },
    }))
  )
    bad('processing_activity_id');
  if (
    r.data_asset_id &&
    !(await db.dataAsset.findFirst({ where: { id: r.data_asset_id }, select: { id: true } }))
  )
    bad('data_asset_id');
  if (
    r.vendor_id &&
    !(await db.vendor.findFirst({ where: { id: r.vendor_id }, select: { id: true } }))
  )
    bad('vendor_id');
  if (r.dpia_id && !(await db.dpia.findFirst({ where: { id: r.dpia_id }, select: { id: true } })))
    bad('dpia_id');
}

export async function createRisk(
  db: TenantDb,
  ctx: TenantContext,
  input: RiskCreate,
): Promise<RiskView> {
  const state: RiskRuleState = { ...input };
  const bad = riskSaveViolations(state);
  if (bad.length) violations('The risk breaks a rule', bad);
  await assertRiskReferences(db, input);
  try {
    const row = await db.risk.create({
      data: {
        tenantId: ctx.tenantId,
        title: input.title,
        description: input.description ?? null,
        category: input.category ?? null,
        likelihood: input.likelihood,
        impact: input.impact,
        inherentScore: scoreOf(input.likelihood, input.impact),
        treatment: input.treatment ?? null,
        treatmentPlan: input.treatment_plan ?? null,
        residualLikelihood: input.residual_likelihood ?? null,
        residualImpact: input.residual_impact ?? null,
        residualScore:
          input.residual_likelihood != null && input.residual_impact != null
            ? scoreOf(input.residual_likelihood, input.residual_impact)
            : null,
        ownerUserId: input.owner_user_id ?? null,
        processingActivityId: input.processing_activity_id ?? null,
        dataAssetId: input.data_asset_id ?? null,
        vendorId: input.vendor_id ?? null,
        dpiaId: input.dpia_id ?? null,
        dueAt: input.due_at ? new Date(input.due_at) : null,
      },
      select: RISK_SELECT,
    });
    await writeAuditEvent(db, ctx, {
      action: 'risk.created',
      targetType: 'risk',
      targetId: row.id,
      metadata: { inherent_score: row.inherentScore },
    });
    return riskView(row);
  } catch (error) {
    return mapWriteError(error);
  }
}

export async function getRisk(db: TenantDb, id: string): Promise<RiskView> {
  const row = await db.risk.findFirst({ where: { id }, select: RISK_SELECT });
  if (!row) throw new GovernanceError('not_found', 'Not found');
  return riskView(row);
}

export async function getRiskAccessFacts(db: TenantDb, id: string) {
  const row = await db.risk.findFirst({ where: { id }, select: { ownerUserId: true } });
  if (!row) throw new GovernanceError('not_found', 'Not found');
  return { ownerUserId: row.ownerUserId, departmentId: null };
}

export async function listRisks(
  db: TenantDb,
  opts: { cursor: string | null; limit: number; status?: RiskStatus },
): Promise<{ data: RiskView[]; next_cursor: string | null }> {
  const rows = await db.risk.findMany({
    where: {
      ...(opts.status ? { status: opts.status } : {}),
      ...(opts.cursor ? { id: { gt: opts.cursor } } : {}),
    },
    select: RISK_SELECT,
    orderBy: { id: 'asc' },
    take: opts.limit + 1,
  });
  const page = rows.slice(0, opts.limit);
  return {
    data: page.map(riskView),
    next_cursor: rows.length > opts.limit && page.length ? page[page.length - 1]!.id : null,
  };
}

/**
 * Edits recompute the scores. Changing the assessment of an ACCEPTED risk (scores, treatment,
 * plan or residual) sends it back to ASSESSED and clears the approval: a person accepts again.
 */
export async function updateRisk(
  db: TenantDb,
  ctx: TenantContext,
  id: string,
  patch: RiskUpdate,
): Promise<RiskView> {
  const cur = await db.risk.findFirst({ where: { id }, select: RISK_SELECT });
  if (!cur) throw new GovernanceError('not_found', 'Not found');
  if (cur.status === 'CLOSED')
    throw new GovernanceError('invalid_state', 'A closed risk cannot be edited');
  const pick = <T>(p: T | undefined, c: T) => (p !== undefined ? p : c);
  const state: RiskRuleState = {
    likelihood: patch.likelihood ?? cur.likelihood,
    impact: patch.impact ?? cur.impact,
    treatment: pick(patch.treatment, cur.treatment),
    treatment_plan: pick(patch.treatment_plan, cur.treatmentPlan),
    residual_likelihood: pick(patch.residual_likelihood, cur.residualLikelihood),
    residual_impact: pick(patch.residual_impact, cur.residualImpact),
  };
  const bad = riskSaveViolations(state);
  if (bad.length) violations('The risk breaks a rule', bad);
  await assertRiskReferences(db, patch);

  const data: Prisma.RiskUncheckedUpdateInput = {
    inherentScore: scoreOf(state.likelihood, state.impact),
    residualScore:
      state.residual_likelihood != null && state.residual_impact != null
        ? scoreOf(state.residual_likelihood, state.residual_impact)
        : null,
  };
  if (patch.title !== undefined) data.title = patch.title;
  if (patch.description !== undefined) data.description = patch.description;
  if (patch.category !== undefined) data.category = patch.category;
  if (patch.likelihood !== undefined) data.likelihood = patch.likelihood;
  if (patch.impact !== undefined) data.impact = patch.impact;
  if (patch.treatment !== undefined) data.treatment = patch.treatment;
  if (patch.treatment_plan !== undefined) data.treatmentPlan = patch.treatment_plan;
  if (patch.residual_likelihood !== undefined) data.residualLikelihood = patch.residual_likelihood;
  if (patch.residual_impact !== undefined) data.residualImpact = patch.residual_impact;
  if (patch.owner_user_id !== undefined) data.ownerUserId = patch.owner_user_id;
  if (patch.processing_activity_id !== undefined)
    data.processingActivityId = patch.processing_activity_id;
  if (patch.data_asset_id !== undefined) data.dataAssetId = patch.data_asset_id;
  if (patch.vendor_id !== undefined) data.vendorId = patch.vendor_id;
  if (patch.dpia_id !== undefined) data.dpiaId = patch.dpia_id;
  if (patch.due_at !== undefined) data.dueAt = patch.due_at ? new Date(patch.due_at) : null;

  const assessmentChanged = [
    'likelihood',
    'impact',
    'treatment',
    'treatment_plan',
    'residual_likelihood',
    'residual_impact',
  ].some((k) => k in patch);
  const reset = cur.status === 'ACCEPTED' && assessmentChanged;
  if (reset) Object.assign(data, { status: 'ASSESSED', approvedById: null, approvedAt: null });
  try {
    const row = await db.risk.update({
      where: { tenantId_id: { tenantId: ctx.tenantId, id } },
      data,
      select: RISK_SELECT,
    });
    await writeAuditEvent(db, ctx, {
      action: 'risk.updated',
      targetType: 'risk',
      targetId: id,
      metadata: {
        field_count: Object.keys(patch).length,
        inherent_score: row.inherentScore,
        approval_reset: reset,
      },
    });
    return riskView(row);
  } catch (error) {
    return mapWriteError(error);
  }
}

/** Guarded move. The route requires `approve` for ACCEPTED, which records the approver. */
export async function transitionRisk(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  id: string,
  to: RiskStatus,
  now: Date = new Date(),
): Promise<RiskView> {
  const cur = await db.risk.findFirst({ where: { id }, select: RISK_SELECT });
  if (!cur) throw new GovernanceError('not_found', 'Not found');
  if (!RISK_TRANSITIONS[cur.status].includes(to)) {
    throw new GovernanceError('invalid_state', `A ${cur.status} risk cannot move to ${to}`);
  }
  const bad = riskTransitionViolations(to, {
    likelihood: cur.likelihood,
    impact: cur.impact,
    treatment: cur.treatment,
    treatment_plan: cur.treatmentPlan,
    residual_likelihood: cur.residualLikelihood,
    residual_impact: cur.residualImpact,
  });
  if (bad.length) violations('The risk cannot enter that status yet', bad);
  const row = await db.risk.update({
    where: { tenantId_id: { tenantId: ctx.tenantId, id } },
    data: {
      status: to,
      ...(to === 'ACCEPTED' ? { approvedById: actor.userId, approvedAt: now } : {}),
      ...(to === 'ASSESSED' ? { approvedById: null, approvedAt: null } : {}),
    },
    select: RISK_SELECT,
  });
  await writeAuditEvent(db, ctx, {
    action: 'risk.status_changed',
    targetType: 'risk',
    targetId: id,
    metadata: { from_status: cur.status, to_status: to },
  });
  return riskView(row);
}

// ---- DPIA -------------------------------------------------------------------------------------

const DPIA_SELECT = {
  id: true,
  title: true,
  processingActivityId: true,
  status: true,
  isSdfPeriodic: true,
  scheduledFor: true,
  conductedAt: true,
  isIndependentAssessor: true,
  summary: true,
  outcome: true,
  reportEvidenceId: true,
  approvedById: true,
  approvedAt: true,
  nextDueAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.DpiaSelect;

export interface DpiaView {
  id: string;
  title: string;
  processing_activity_id: string | null;
  status: string;
  is_sdf_periodic: boolean;
  scheduled_for: string | null;
  conducted_at: string | null;
  is_independent_assessor: boolean;
  summary: string | null;
  outcome: string | null;
  report_evidence_id: string | null;
  approved_by_id: string | null;
  approved_at: string | null;
  next_due_at: string | null;
  created_at: string;
  updated_at: string;
}

function dpiaView(d: Prisma.DpiaGetPayload<{ select: typeof DPIA_SELECT }>): DpiaView {
  return {
    id: d.id,
    title: d.title,
    processing_activity_id: d.processingActivityId,
    status: d.status,
    is_sdf_periodic: d.isSdfPeriodic,
    scheduled_for: iso(d.scheduledFor),
    conducted_at: iso(d.conductedAt),
    is_independent_assessor: d.isIndependentAssessor,
    summary: d.summary,
    outcome: d.outcome,
    report_evidence_id: d.reportEvidenceId,
    approved_by_id: d.approvedById,
    approved_at: iso(d.approvedAt),
    next_due_at: iso(d.nextDueAt),
    created_at: d.createdAt.toISOString(),
    updated_at: d.updatedAt.toISOString(),
  };
}

async function assertDpiaReferences(
  db: TenantDb,
  r: { processing_activity_id?: string | null; report_evidence_id?: string | null },
) {
  const bad = (field: string): never => {
    throw new GovernanceError('invalid_reference', `Unknown ${field}`, { field });
  };
  if (
    r.processing_activity_id &&
    !(await db.processingActivity.findFirst({
      where: { id: r.processing_activity_id },
      select: { id: true },
    }))
  )
    bad('processing_activity_id');
  if (
    r.report_evidence_id &&
    !(await db.evidence.findFirst({ where: { id: r.report_evidence_id }, select: { id: true } }))
  )
    bad('report_evidence_id');
}

export async function createDpia(
  db: TenantDb,
  ctx: TenantContext,
  input: DpiaCreate,
): Promise<DpiaView> {
  await assertDpiaReferences(db, input);
  try {
    const row = await db.dpia.create({
      data: {
        tenantId: ctx.tenantId,
        title: input.title,
        processingActivityId: input.processing_activity_id ?? null,
        scheduledFor: input.scheduled_for ? new Date(input.scheduled_for) : null,
        isIndependentAssessor: input.is_independent_assessor,
      },
      select: DPIA_SELECT,
    });
    await writeAuditEvent(db, ctx, {
      action: 'dpia.created',
      targetType: 'dpia',
      targetId: row.id,
    });
    return dpiaView(row);
  } catch (error) {
    return mapWriteError(error);
  }
}

export async function getDpia(db: TenantDb, id: string): Promise<DpiaView> {
  const row = await db.dpia.findFirst({ where: { id }, select: DPIA_SELECT });
  if (!row) throw new GovernanceError('not_found', 'Not found');
  return dpiaView(row);
}

export async function listDpias(
  db: TenantDb,
  opts: { cursor: string | null; limit: number; status?: DpiaStatus },
): Promise<{ data: DpiaView[]; next_cursor: string | null }> {
  const rows = await db.dpia.findMany({
    where: {
      ...(opts.status ? { status: opts.status } : {}),
      ...(opts.cursor ? { id: { gt: opts.cursor } } : {}),
    },
    select: DPIA_SELECT,
    orderBy: { id: 'asc' },
    take: opts.limit + 1,
  });
  const page = rows.slice(0, opts.limit);
  return {
    data: page.map(dpiaView),
    next_cursor: rows.length > opts.limit && page.length ? page[page.length - 1]!.id : null,
  };
}

export async function updateDpia(
  db: TenantDb,
  ctx: TenantContext,
  id: string,
  patch: DpiaUpdate,
): Promise<DpiaView> {
  const cur = await db.dpia.findFirst({ where: { id }, select: { status: true } });
  if (!cur) throw new GovernanceError('not_found', 'Not found');
  if (cur.status === 'APPROVED') {
    throw new GovernanceError('invalid_state', 'An approved DPIA is final. Schedule a new one.');
  }
  await assertDpiaReferences(db, patch);
  const data: Prisma.DpiaUncheckedUpdateInput = {};
  if (patch.title !== undefined) data.title = patch.title;
  if (patch.processing_activity_id !== undefined)
    data.processingActivityId = patch.processing_activity_id;
  if (patch.scheduled_for !== undefined)
    data.scheduledFor = patch.scheduled_for ? new Date(patch.scheduled_for) : null;
  if (patch.conducted_at !== undefined)
    data.conductedAt = patch.conducted_at ? new Date(patch.conducted_at) : null;
  if (patch.is_independent_assessor !== undefined)
    data.isIndependentAssessor = patch.is_independent_assessor;
  if (patch.summary !== undefined) data.summary = patch.summary;
  if (patch.outcome !== undefined) data.outcome = patch.outcome;
  if (patch.report_evidence_id !== undefined) data.reportEvidenceId = patch.report_evidence_id;
  if (patch.next_due_at !== undefined)
    data.nextDueAt = patch.next_due_at ? new Date(patch.next_due_at) : null;
  try {
    await db.dpia.update({ where: { tenantId_id: { tenantId: ctx.tenantId, id } }, data });
    await writeAuditEvent(db, ctx, {
      action: 'dpia.updated',
      targetType: 'dpia',
      targetId: id,
      metadata: { field_count: Object.keys(patch).length },
    });
    return await getDpia(db, id);
  } catch (error) {
    return mapWriteError(error);
  }
}

/** Guarded move. The route requires `approve` for APPROVED. Approval needs a summary and outcome. */
export async function transitionDpia(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  id: string,
  to: DpiaStatus,
  now: Date = new Date(),
): Promise<DpiaView> {
  const cur = await db.dpia.findFirst({
    where: { id },
    select: { status: true, summary: true, outcome: true, conductedAt: true },
  });
  if (!cur) throw new GovernanceError('not_found', 'Not found');
  if (!DPIA_TRANSITIONS[cur.status].includes(to)) {
    throw new GovernanceError('invalid_state', `A ${cur.status} DPIA cannot move to ${to}`);
  }
  const bad: { field: string; code: string }[] = [];
  if ((to === 'IN_REVIEW' || to === 'APPROVED') && !cur.summary)
    bad.push({ field: 'summary', code: 'required' });
  if (to === 'APPROVED' && !cur.outcome) bad.push({ field: 'outcome', code: 'required' });
  if (bad.length) violations('The DPIA cannot enter that status yet', bad);
  await db.dpia.update({
    where: { tenantId_id: { tenantId: ctx.tenantId, id } },
    data: {
      status: to,
      ...(to === 'IN_PROGRESS' && !cur.conductedAt ? { conductedAt: now } : {}),
      ...(to === 'APPROVED' ? { approvedById: actor.userId, approvedAt: now } : {}),
    },
  });
  await writeAuditEvent(db, ctx, {
    action: 'dpia.status_changed',
    targetType: 'dpia',
    targetId: id,
    metadata: { from_status: cur.status, to_status: to },
  });
  return getDpia(db, id);
}
