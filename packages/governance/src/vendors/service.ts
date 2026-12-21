/**
 * M24 vendors service. Inside the caller's withTenant() transaction; tenant_id from the context.
 * Contract clauses and due-diligence results are recorded by a person. Nothing is inferred and
 * the platform does not judge whether a contract meets the Act.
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
  VENDOR_TRANSITIONS,
  type AssessmentCreate,
  type ContractCreate,
  type VendorCreate,
  type VendorStatus,
  type VendorUpdate,
} from './schemas.js';

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const REVIEW_SOURCE = 'vendor';
const OPEN: ('OPEN' | 'IN_PROGRESS' | 'BLOCKED')[] = ['OPEN', 'IN_PROGRESS', 'BLOCKED'];

const SELECT = {
  id: true,
  name: true,
  role: true,
  status: true,
  services: true,
  countryCode: true,
  processingCountryCodes: true,
  ownerUserId: true,
  dueDiligenceStatus: true,
  lastReviewedAt: true,
  nextReviewAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.VendorSelect;

type Row = Prisma.VendorGetPayload<{ select: typeof SELECT }>;

export interface VendorView {
  id: string;
  name: string;
  role: string;
  status: string;
  services: string | null;
  country_code: string | null;
  processing_country_codes: string[];
  owner_user_id: string | null;
  due_diligence_status: string;
  last_reviewed_at: string | null;
  next_review_at: string | null;
  /** True if a processing agreement is recorded and has not expired. A fact, not a legal opinion. */
  dpa_on_file: boolean;
  created_at: string;
  updated_at: string;
}

async function dpaVendors(db: TenantDb, vendorIds: string[], now: Date): Promise<Set<string>> {
  if (vendorIds.length === 0) return new Set();
  const rows = await db.vendorContract.findMany({
    where: {
      vendorId: { in: vendorIds },
      contractType: 'DATA_PROCESSING_AGREEMENT',
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    select: { vendorId: true },
  });
  return new Set(rows.map((r) => r.vendorId));
}

function view(r: Row, hasDpa: boolean): VendorView {
  return {
    id: r.id,
    name: r.name,
    role: r.role,
    status: r.status,
    services: r.services,
    country_code: r.countryCode,
    processing_country_codes: r.processingCountryCodes,
    owner_user_id: r.ownerUserId,
    due_diligence_status: r.dueDiligenceStatus,
    last_reviewed_at: iso(r.lastReviewedAt),
    next_review_at: iso(r.nextReviewAt),
    dpa_on_file: hasDpa,
    created_at: r.createdAt.toISOString(),
    updated_at: r.updatedAt.toISOString(),
  };
}

async function assertOwner(db: TenantDb, ownerUserId: string | null | undefined) {
  if (
    ownerUserId &&
    !(await db.membership.findFirst({
      where: { userId: ownerUserId, status: 'ACTIVE' },
      select: { id: true },
    }))
  ) {
    throw new GovernanceError('invalid_reference', 'Unknown owner', { field: 'owner_user_id' });
  }
}

function mapWriteError(error: unknown): never {
  const code = prismaCode(error);
  if (code === 'P2002') throw new GovernanceError('conflict', 'A vendor with that name exists');
  if (code === 'P2003')
    throw new GovernanceError('invalid_reference', 'A referenced record does not exist');
  throw error;
}

export async function createVendor(
  db: TenantDb,
  ctx: TenantContext,
  input: VendorCreate,
): Promise<VendorView> {
  await assertOwner(db, input.owner_user_id);
  try {
    const row = await db.vendor.create({
      data: {
        tenantId: ctx.tenantId,
        name: input.name,
        role: input.role,
        services: input.services ?? null,
        countryCode: input.country_code ?? null,
        processingCountryCodes: input.processing_country_codes,
        ownerUserId: input.owner_user_id ?? null,
        nextReviewAt: input.next_review_at ? new Date(input.next_review_at) : null,
      },
      select: SELECT,
    });
    await writeAuditEvent(db, ctx, {
      action: 'vendor.created',
      targetType: 'vendor',
      targetId: row.id,
      metadata: { role: input.role },
    });
    return view(row, false);
  } catch (error) {
    return mapWriteError(error);
  }
}

export async function getVendor(
  db: TenantDb,
  id: string,
  now: Date = new Date(),
): Promise<VendorView> {
  const row = await db.vendor.findFirst({ where: { id }, select: SELECT });
  if (!row) throw new GovernanceError('not_found', 'Not found');
  return view(row, (await dpaVendors(db, [id], now)).has(id));
}

export async function getVendorAccessFacts(db: TenantDb, id: string) {
  const row = await db.vendor.findFirst({ where: { id }, select: { ownerUserId: true } });
  if (!row) throw new GovernanceError('not_found', 'Not found');
  return { ownerUserId: row.ownerUserId, departmentId: null };
}

export async function listVendors(
  db: TenantDb,
  opts: { cursor: string | null; limit: number; status?: VendorStatus },
  now: Date = new Date(),
): Promise<{ data: VendorView[]; next_cursor: string | null }> {
  const rows = await db.vendor.findMany({
    where: {
      ...(opts.status ? { status: opts.status } : {}),
      ...(opts.cursor ? { id: { gt: opts.cursor } } : {}),
    },
    select: SELECT,
    orderBy: { id: 'asc' },
    take: opts.limit + 1,
  });
  const page = rows.slice(0, opts.limit);
  const dpa = await dpaVendors(
    db,
    page.map((r) => r.id),
    now,
  );
  return {
    data: page.map((r) => view(r, dpa.has(r.id))),
    next_cursor: rows.length > opts.limit && page.length ? page[page.length - 1]!.id : null,
  };
}

export async function updateVendor(
  db: TenantDb,
  ctx: TenantContext,
  id: string,
  patch: VendorUpdate,
): Promise<VendorView> {
  const current = await db.vendor.findFirst({ where: { id }, select: { status: true } });
  if (!current) throw new GovernanceError('not_found', 'Not found');
  if (current.status === 'OFFBOARDED') {
    throw new GovernanceError('invalid_state', 'An offboarded vendor cannot be edited');
  }
  await assertOwner(db, patch.owner_user_id);
  const data: Prisma.VendorUncheckedUpdateInput = {};
  if (patch.name !== undefined) data.name = patch.name;
  if (patch.role !== undefined) data.role = patch.role;
  if (patch.services !== undefined) data.services = patch.services;
  if (patch.country_code !== undefined) data.countryCode = patch.country_code;
  if (patch.processing_country_codes !== undefined)
    data.processingCountryCodes = patch.processing_country_codes;
  if (patch.owner_user_id !== undefined) data.ownerUserId = patch.owner_user_id;
  if (patch.next_review_at !== undefined) {
    data.nextReviewAt = patch.next_review_at ? new Date(patch.next_review_at) : null;
  }
  try {
    await db.vendor.update({ where: { tenantId_id: { tenantId: ctx.tenantId, id } }, data });
    await writeAuditEvent(db, ctx, {
      action: 'vendor.updated',
      targetType: 'vendor',
      targetId: id,
      metadata: { field_count: Object.keys(patch).length },
    });
    return await getVendor(db, id);
  } catch (error) {
    return mapWriteError(error);
  }
}

/** Guarded status move. The route requires `approve` to activate a vendor. */
export async function transitionVendor(
  db: TenantDb,
  ctx: TenantContext,
  id: string,
  to: VendorStatus,
): Promise<VendorView> {
  const current = await db.vendor.findFirst({ where: { id }, select: { status: true } });
  if (!current) throw new GovernanceError('not_found', 'Not found');
  if (!VENDOR_TRANSITIONS[current.status].includes(to)) {
    throw new GovernanceError('invalid_state', `A ${current.status} vendor cannot move to ${to}`);
  }
  await db.vendor.update({
    where: { tenantId_id: { tenantId: ctx.tenantId, id } },
    data: { status: to },
  });
  await writeAuditEvent(db, ctx, {
    action: 'vendor.status_changed',
    targetType: 'vendor',
    targetId: id,
    metadata: { from_status: current.status, to_status: to },
  });
  return getVendor(db, id);
}

// ---- Contracts --------------------------------------------------------------------------------

export interface ContractView {
  id: string;
  vendor_id: string;
  contract_type: string;
  title: string;
  evidence_id: string | null;
  signed_at: string | null;
  effective_at: string | null;
  expires_at: string | null;
  has_security_safeguards_clause: boolean | null;
  has_breach_notification_clause: boolean | null;
  has_deletion_return_clause: boolean | null;
  has_subprocessing_clause: boolean | null;
  reviewed_by_id: string | null;
  reviewed_at: string | null;
}

const CONTRACT_SELECT = {
  id: true,
  vendorId: true,
  contractType: true,
  title: true,
  evidenceId: true,
  signedAt: true,
  effectiveAt: true,
  expiresAt: true,
  hasSecuritySafeguardsClause: true,
  hasBreachNotificationClause: true,
  hasDeletionReturnClause: true,
  hasSubprocessingClause: true,
  reviewedById: true,
  reviewedAt: true,
} satisfies Prisma.VendorContractSelect;

function contractView(
  c: Prisma.VendorContractGetPayload<{ select: typeof CONTRACT_SELECT }>,
): ContractView {
  return {
    id: c.id,
    vendor_id: c.vendorId,
    contract_type: c.contractType,
    title: c.title,
    evidence_id: c.evidenceId,
    signed_at: iso(c.signedAt),
    effective_at: iso(c.effectiveAt),
    expires_at: iso(c.expiresAt),
    has_security_safeguards_clause: c.hasSecuritySafeguardsClause,
    has_breach_notification_clause: c.hasBreachNotificationClause,
    has_deletion_return_clause: c.hasDeletionReturnClause,
    has_subprocessing_clause: c.hasSubprocessingClause,
    reviewed_by_id: c.reviewedById,
    reviewed_at: iso(c.reviewedAt),
  };
}

export async function addContract(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  vendorId: string,
  input: ContractCreate,
  now: Date = new Date(),
): Promise<ContractView> {
  const vendor = await db.vendor.findFirst({ where: { id: vendorId }, select: { status: true } });
  if (!vendor) throw new GovernanceError('not_found', 'Not found');
  if (vendor.status === 'OFFBOARDED')
    throw new GovernanceError('invalid_state', 'The vendor is offboarded');
  if (
    input.evidence_id &&
    !(await db.evidence.findFirst({ where: { id: input.evidence_id }, select: { id: true } }))
  ) {
    throw new GovernanceError('invalid_reference', 'Unknown evidence', { field: 'evidence_id' });
  }
  const clauses = [
    input.has_security_safeguards_clause,
    input.has_breach_notification_clause,
    input.has_deletion_return_clause,
    input.has_subprocessing_clause,
  ];
  const reviewed = clauses.some((c) => c !== undefined && c !== null);
  const row = await db.vendorContract.create({
    data: {
      tenantId: ctx.tenantId,
      vendorId,
      contractType: input.contract_type,
      title: input.title,
      evidenceId: input.evidence_id ?? null,
      signedAt: input.signed_at ? new Date(input.signed_at) : null,
      effectiveAt: input.effective_at ? new Date(input.effective_at) : null,
      expiresAt: input.expires_at ? new Date(input.expires_at) : null,
      hasSecuritySafeguardsClause: input.has_security_safeguards_clause ?? null,
      hasBreachNotificationClause: input.has_breach_notification_clause ?? null,
      hasDeletionReturnClause: input.has_deletion_return_clause ?? null,
      hasSubprocessingClause: input.has_subprocessing_clause ?? null,
      reviewedById: reviewed ? actor.userId : null,
      reviewedAt: reviewed ? now : null,
    },
    select: CONTRACT_SELECT,
  });
  await writeAuditEvent(db, ctx, {
    action: 'vendor.contract_added',
    targetType: 'vendor',
    targetId: vendorId,
    metadata: { contract_type: input.contract_type, clauses_reviewed: reviewed },
  });
  return contractView(row);
}

export async function listContracts(db: TenantDb, vendorId: string): Promise<ContractView[]> {
  if (!(await db.vendor.findFirst({ where: { id: vendorId }, select: { id: true } }))) {
    throw new GovernanceError('not_found', 'Not found');
  }
  const rows = await db.vendorContract.findMany({
    where: { vendorId },
    select: CONTRACT_SELECT,
    orderBy: { id: 'asc' },
    take: 200,
  });
  return rows.map(contractView);
}

// ---- Due-diligence assessments ----------------------------------------------------------------

export interface AssessmentView {
  id: string;
  vendor_id: string;
  questionnaire: Record<string, boolean | string>;
  result: string;
  risk_rating: string | null;
  notes: string | null;
  assessed_by_id: string;
  assessed_at: string;
  next_review_at: string | null;
}

const ASSESSMENT_SELECT = {
  id: true,
  vendorId: true,
  questionnaire: true,
  result: true,
  riskRating: true,
  notes: true,
  assessedById: true,
  assessedAt: true,
  nextReviewAt: true,
} satisfies Prisma.VendorAssessmentSelect;

function assessmentView(
  a: Prisma.VendorAssessmentGetPayload<{ select: typeof ASSESSMENT_SELECT }>,
): AssessmentView {
  return {
    id: a.id,
    vendor_id: a.vendorId,
    questionnaire: a.questionnaire as Record<string, boolean | string>,
    result: a.result,
    risk_rating: a.riskRating,
    notes: a.notes,
    assessed_by_id: a.assessedById,
    assessed_at: a.assessedAt.toISOString(),
    next_review_at: iso(a.nextReviewAt),
  };
}

/** Records a review. The vendor's due-diligence status and review dates follow it. */
export async function addAssessment(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  vendorId: string,
  input: AssessmentCreate,
  now: Date = new Date(),
): Promise<AssessmentView> {
  const vendor = await db.vendor.findFirst({ where: { id: vendorId }, select: { status: true } });
  if (!vendor) throw new GovernanceError('not_found', 'Not found');
  if (vendor.status === 'OFFBOARDED')
    throw new GovernanceError('invalid_state', 'The vendor is offboarded');
  const next = input.next_review_at ? new Date(input.next_review_at) : null;
  const row = await db.vendorAssessment.create({
    data: {
      tenantId: ctx.tenantId,
      vendorId,
      questionnaire: input.questionnaire,
      result: input.result,
      riskRating: input.risk_rating ?? null,
      notes: input.notes ?? null,
      assessedById: actor.userId,
      assessedAt: now,
      nextReviewAt: next,
    },
    select: ASSESSMENT_SELECT,
  });
  await db.vendor.update({
    where: { tenantId_id: { tenantId: ctx.tenantId, id: vendorId } },
    data: { dueDiligenceStatus: input.result, lastReviewedAt: now, nextReviewAt: next },
  });
  // The review is done: close the open review task, if the scheduler made one.
  await db.task.updateMany({
    where: { sourceType: REVIEW_SOURCE, sourceId: vendorId, status: { in: OPEN } },
    data: { status: 'DONE', completedById: actor.userId, completedAt: now },
  });
  await writeAuditEvent(db, ctx, {
    action: 'vendor.assessed',
    targetType: 'vendor',
    targetId: vendorId,
    metadata: { result: input.result },
  });
  return assessmentView(row);
}

export async function listAssessments(db: TenantDb, vendorId: string): Promise<AssessmentView[]> {
  if (!(await db.vendor.findFirst({ where: { id: vendorId }, select: { id: true } }))) {
    throw new GovernanceError('not_found', 'Not found');
  }
  const rows = await db.vendorAssessment.findMany({
    where: { vendorId },
    select: ASSESSMENT_SELECT,
    orderBy: { assessedAt: 'desc' },
    take: 100,
  });
  return rows.map(assessmentView);
}

// ---- Scheduler: review tasks only -------------------------------------------------------------

/** One OPEN review task per ACTIVE or UNDER_REVIEW vendor whose review date has passed. */
export async function createDueVendorReviewTasks(
  db: TenantDb,
  ctx: TenantContext,
  now: Date = new Date(),
): Promise<{ tasks_created: number }> {
  const due = await db.vendor.findMany({
    where: { status: { in: ['ACTIVE', 'UNDER_REVIEW'] }, nextReviewAt: { lte: now } },
    select: { id: true, name: true, nextReviewAt: true, ownerUserId: true },
    orderBy: { id: 'asc' },
    take: 500,
  });
  const open = await db.task.findMany({
    where: {
      sourceType: REVIEW_SOURCE,
      sourceId: { in: due.map((v) => v.id) },
      status: { in: OPEN },
    },
    select: { sourceId: true },
  });
  const hasOpen = new Set(open.map((t) => t.sourceId));
  let created = 0;
  for (const v of due) {
    if (hasOpen.has(v.id)) continue;
    const task = await db.task.create({
      data: {
        tenantId: ctx.tenantId,
        title: `Review vendor: ${v.name}`,
        description:
          'Scheduled vendor review. Confirm the agreement, safeguards and due diligence.',
        status: 'OPEN',
        priority: 'MEDIUM',
        dueAt: v.nextReviewAt,
        sourceType: REVIEW_SOURCE,
        sourceId: v.id,
        assigneeUserId: v.ownerUserId,
      },
      select: { id: true },
    });
    await writeAuditEvent(db, ctx, {
      action: 'vendor.review_due',
      targetType: 'vendor',
      targetId: v.id,
      metadata: { task_id: task.id },
    });
    created += 1;
  }
  return { tasks_created: created };
}

/** Nightly job entry point for apps/worker (queue `reminders`, one job per tenant). */
export function runVendorReviewJob(payload: TenantJobPayload, now: Date = new Date()) {
  return withTenantJob(payload, (db, ctx) => createDueVendorReviewTasks(db, ctx, now));
}
