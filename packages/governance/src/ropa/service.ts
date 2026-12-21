/**
 * M20 RoPA service. Runs inside the caller's withTenant() transaction; tenant_id comes from the
 * minted context. Rules: a record needs a lawful ground, a purpose and at least one data asset;
 * an APPROVED record that is edited goes back to DRAFT (it needs approving again).
 */
import { writeAuditEvent, type Prisma, type TenantContext, type TenantDb } from '@dpdp/database';
import { toCsv } from '../csv-out.js';
import { GovernanceError, prismaCode } from '../errors.js';
import type { Actor } from '../inventory/service.js';
import {
  ROPA_TRANSITIONS,
  ropaViolations,
  type RecipientCreate,
  type RopaCreate,
  type RopaRuleState,
  type RopaStatus,
  type RopaUpdate,
} from './schemas.js';

const SELECT = {
  id: true,
  name: true,
  description: true,
  purposeId: true,
  lawfulGround: true,
  legitimateUseClause: true,
  groundRationale: true,
  dataPrincipalCategories: true,
  involvesChildrenData: true,
  involvesCrossBorder: true,
  crossBorderCountryCodes: true,
  departmentId: true,
  ownerUserId: true,
  retentionRuleId: true,
  status: true,
  approvedById: true,
  approvedAt: true,
  nextReviewAt: true,
  createdAt: true,
  updatedAt: true,
  assets: { select: { dataAssetId: true }, orderBy: { id: 'asc' } },
  elements: { select: { dataElementId: true }, orderBy: { id: 'asc' } },
  recipients: { select: { recipientId: true }, orderBy: { id: 'asc' } },
} satisfies Prisma.ProcessingActivitySelect;

type Row = Prisma.ProcessingActivityGetPayload<{ select: typeof SELECT }>;
const iso = (d: Date | null) => (d ? d.toISOString() : null);

export interface RopaView {
  id: string;
  name: string;
  description: string | null;
  purpose_id: string | null;
  lawful_ground: string;
  legitimate_use_clause: string | null;
  ground_rationale: string | null;
  data_principal_categories: string[];
  involves_children_data: boolean;
  involves_cross_border: boolean;
  cross_border_country_codes: string[];
  department_id: string | null;
  owner_user_id: string | null;
  retention_rule_id: string | null;
  status: string;
  approved_by_id: string | null;
  approved_at: string | null;
  next_review_at: string | null;
  data_asset_ids: string[];
  data_element_ids: string[];
  recipient_ids: string[];
  created_at: string;
  updated_at: string;
}

function view(r: Row): RopaView {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    purpose_id: r.purposeId,
    lawful_ground: r.lawfulGround,
    legitimate_use_clause: r.legitimateUseClause,
    ground_rationale: r.groundRationale,
    data_principal_categories: r.dataPrincipalCategories,
    involves_children_data: r.involvesChildrenData,
    involves_cross_border: r.involvesCrossBorder,
    cross_border_country_codes: r.crossBorderCountryCodes,
    department_id: r.departmentId,
    owner_user_id: r.ownerUserId,
    retention_rule_id: r.retentionRuleId,
    status: r.status,
    approved_by_id: r.approvedById,
    approved_at: iso(r.approvedAt),
    next_review_at: iso(r.nextReviewAt),
    data_asset_ids: r.assets.map((a) => a.dataAssetId),
    data_element_ids: r.elements.map((e) => e.dataElementId),
    recipient_ids: r.recipients.map((x) => x.recipientId),
    created_at: r.createdAt.toISOString(),
    updated_at: r.updatedAt.toISOString(),
  };
}

function invalid(field: string, message: string): never {
  throw new GovernanceError('invalid_reference', message, { field });
}

async function assertReferences(
  db: TenantDb,
  refs: Partial<{
    purpose_id: string | null;
    department_id: string | null;
    owner_user_id: string | null;
    retention_rule_id: string | null;
    data_asset_ids: string[];
    data_element_ids: string[];
    recipient_ids: string[];
  }>,
): Promise<void> {
  if (refs.purpose_id) {
    const purpose = await db.purpose.findFirst({
      where: { id: refs.purpose_id, status: 'ACTIVE' },
      select: { id: true },
    });
    if (!purpose) invalid('purpose_id', 'Unknown or retired purpose');
  }
  if (
    refs.department_id &&
    !(await db.department.findFirst({ where: { id: refs.department_id }, select: { id: true } }))
  ) {
    invalid('department_id', 'Unknown department');
  }
  if (
    refs.owner_user_id &&
    !(await db.membership.findFirst({
      where: { userId: refs.owner_user_id, status: 'ACTIVE' },
      select: { id: true },
    }))
  ) {
    invalid('owner_user_id', 'Unknown owner');
  }
  if (
    refs.retention_rule_id &&
    !(await db.retentionRule.findFirst({
      where: { id: refs.retention_rule_id, isActive: true },
      select: { id: true },
    }))
  ) {
    invalid('retention_rule_id', 'Unknown retention rule');
  }
  const many = async (
    field: string,
    ids: string[] | undefined,
    count: (ids: string[]) => Promise<number>,
  ) => {
    if (!ids?.length) return;
    const unique = [...new Set(ids)];
    if ((await count(unique)) !== unique.length) invalid(field, `Unknown ${field}`);
  };
  await many('data_asset_ids', refs.data_asset_ids, (ids) =>
    db.dataAsset.count({ where: { id: { in: ids }, status: 'ACTIVE' } }),
  );
  await many('data_element_ids', refs.data_element_ids, (ids) =>
    db.dataElement.count({ where: { id: { in: ids } } }),
  );
  await many('recipient_ids', refs.recipient_ids, (ids) =>
    db.recipient.count({ where: { id: { in: ids } } }),
  );
}

function assertRules(state: RopaRuleState): void {
  const violations = ropaViolations(state);
  if (violations.length > 0) {
    throw new GovernanceError('validation_failed', 'The record breaks a RoPA rule', {
      errors: violations,
    });
  }
}

function mapWriteError(error: unknown): never {
  const code = prismaCode(error);
  if (code === 'P2002') throw new GovernanceError('conflict', 'A record with that name exists');
  if (code === 'P2003')
    throw new GovernanceError('invalid_reference', 'A referenced record does not exist');
  throw error;
}

const uniq = (ids: readonly string[]) => [...new Set(ids)];

async function writeLinks(
  db: TenantDb,
  tenantId: string,
  id: string,
  links: { assets?: string[]; elements?: string[]; recipients?: string[] },
  replace: boolean,
) {
  if (links.assets) {
    if (replace)
      await db.processingActivityAsset.deleteMany({ where: { processingActivityId: id } });
    await db.processingActivityAsset.createMany({
      data: uniq(links.assets).map((dataAssetId) => ({
        tenantId,
        processingActivityId: id,
        dataAssetId,
      })),
    });
  }
  if (links.elements) {
    if (replace)
      await db.processingActivityElement.deleteMany({ where: { processingActivityId: id } });
    await db.processingActivityElement.createMany({
      data: uniq(links.elements).map((dataElementId) => ({
        tenantId,
        processingActivityId: id,
        dataElementId,
      })),
    });
  }
  if (links.recipients) {
    if (replace)
      await db.processingActivityRecipient.deleteMany({ where: { processingActivityId: id } });
    await db.processingActivityRecipient.createMany({
      data: uniq(links.recipients).map((recipientId) => ({
        tenantId,
        processingActivityId: id,
        recipientId,
      })),
    });
  }
}

export async function createRopa(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  input: RopaCreate,
): Promise<RopaView> {
  assertRules({ ...input, legitimate_use_clause: input.legitimate_use_clause });
  await assertReferences(db, input);
  try {
    const created = await db.processingActivity.create({
      data: {
        tenantId: ctx.tenantId,
        name: input.name,
        description: input.description ?? null,
        purposeId: input.purpose_id,
        lawfulGround: input.lawful_ground,
        legitimateUseClause: input.legitimate_use_clause ?? null,
        groundRationale: input.ground_rationale ?? null,
        dataPrincipalCategories: input.data_principal_categories,
        involvesChildrenData: input.involves_children_data,
        involvesCrossBorder: input.involves_cross_border,
        crossBorderCountryCodes: input.cross_border_country_codes,
        departmentId: input.department_id ?? null,
        ownerUserId: input.owner_user_id ?? null,
        retentionRuleId: input.retention_rule_id ?? null,
        nextReviewAt: input.next_review_at ? new Date(input.next_review_at) : null,
        createdById: actor.userId,
      },
      select: { id: true },
    });
    await writeLinks(
      db,
      ctx.tenantId,
      created.id,
      {
        assets: input.data_asset_ids,
        elements: input.data_element_ids,
        recipients: input.recipient_ids,
      },
      false,
    );
    await writeAuditEvent(db, ctx, {
      action: 'ropa.created',
      targetType: 'processing_activity',
      targetId: created.id,
      metadata: {
        lawful_ground: input.lawful_ground,
        asset_count: uniq(input.data_asset_ids).length,
      },
    });
    return await getRopa(db, created.id);
  } catch (error) {
    return mapWriteError(error);
  }
}

export async function getRopa(db: TenantDb, id: string): Promise<RopaView> {
  const row = await db.processingActivity.findFirst({ where: { id }, select: SELECT });
  if (!row) throw new GovernanceError('not_found', 'Not found');
  return view(row);
}

/** Ownership facts for object-level authorisation. */
export async function getRopaAccessFacts(db: TenantDb, id: string) {
  const row = await db.processingActivity.findFirst({
    where: { id },
    select: { ownerUserId: true, departmentId: true },
  });
  if (!row) throw new GovernanceError('not_found', 'Not found');
  return row;
}

export async function listRopa(
  db: TenantDb,
  opts: { cursor: string | null; limit: number; status?: RopaStatus },
): Promise<{ data: RopaView[]; next_cursor: string | null }> {
  const rows = await db.processingActivity.findMany({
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

export async function updateRopa(
  db: TenantDb,
  ctx: TenantContext,
  _actor: Actor,
  id: string,
  patch: RopaUpdate,
): Promise<RopaView> {
  const current = await getRopa(db, id);
  if (current.status === 'ARCHIVED') {
    throw new GovernanceError('invalid_state', 'An archived record cannot be edited');
  }
  const merged: RopaRuleState = {
    lawful_ground: (patch.lawful_ground ?? current.lawful_ground) as RopaRuleState['lawful_ground'],
    // Moving to CONSENT drops a clause left over from a legitimate use (unless one is sent).
    legitimate_use_clause:
      (patch.lawful_ground ?? current.lawful_ground) === 'CONSENT' &&
      patch.legitimate_use_clause === undefined
        ? null
        : patch.legitimate_use_clause !== undefined
          ? patch.legitimate_use_clause
          : current.legitimate_use_clause,
    involves_cross_border: patch.involves_cross_border ?? current.involves_cross_border,
    cross_border_country_codes:
      patch.cross_border_country_codes ?? current.cross_border_country_codes,
    purpose_id: patch.purpose_id ?? current.purpose_id,
    data_asset_ids: patch.data_asset_ids ?? current.data_asset_ids,
  };
  assertRules(merged);
  await assertReferences(db, patch);

  const data: Prisma.ProcessingActivityUncheckedUpdateInput = {};
  if (patch.name !== undefined) data.name = patch.name;
  if (patch.description !== undefined) data.description = patch.description;
  if (patch.purpose_id !== undefined) data.purposeId = patch.purpose_id;
  if (patch.lawful_ground !== undefined) data.lawfulGround = patch.lawful_ground;
  if (patch.legitimate_use_clause !== undefined)
    data.legitimateUseClause = patch.legitimate_use_clause;
  // Moving to CONSENT clears a clause left over from a legitimate use.
  if (merged.lawful_ground === 'CONSENT') data.legitimateUseClause = null;
  if (patch.ground_rationale !== undefined) data.groundRationale = patch.ground_rationale;
  if (patch.data_principal_categories !== undefined)
    data.dataPrincipalCategories = patch.data_principal_categories;
  if (patch.involves_children_data !== undefined)
    data.involvesChildrenData = patch.involves_children_data;
  if (patch.involves_cross_border !== undefined)
    data.involvesCrossBorder = patch.involves_cross_border;
  if (patch.cross_border_country_codes !== undefined)
    data.crossBorderCountryCodes = patch.cross_border_country_codes;
  if (patch.department_id !== undefined) data.departmentId = patch.department_id;
  if (patch.owner_user_id !== undefined) data.ownerUserId = patch.owner_user_id;
  if (patch.retention_rule_id !== undefined) data.retentionRuleId = patch.retention_rule_id;
  if (patch.next_review_at !== undefined) {
    data.nextReviewAt = patch.next_review_at ? new Date(patch.next_review_at) : null;
  }
  const resetApproval = current.status === 'APPROVED';
  if (resetApproval) Object.assign(data, { status: 'DRAFT', approvedById: null, approvedAt: null });

  try {
    await db.processingActivity.update({
      where: { tenantId_id: { tenantId: ctx.tenantId, id } },
      data,
    });
    await writeLinks(
      db,
      ctx.tenantId,
      id,
      {
        assets: patch.data_asset_ids,
        elements: patch.data_element_ids,
        recipients: patch.recipient_ids,
      },
      true,
    );
    await writeAuditEvent(db, ctx, {
      action: 'ropa.updated',
      targetType: 'processing_activity',
      targetId: id,
      metadata: { field_count: Object.keys(patch).length, approval_reset: resetApproval },
    });
    return await getRopa(db, id);
  } catch (error) {
    return mapWriteError(error);
  }
}

/** Guarded status move. The caller (route) checks the `approve` permission for APPROVED. */
export async function transitionRopa(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  id: string,
  to: RopaStatus,
  now: Date = new Date(),
): Promise<RopaView> {
  const current = await getRopa(db, id);
  const from = current.status as RopaStatus;
  if (!ROPA_TRANSITIONS[from].includes(to)) {
    throw new GovernanceError('invalid_state', `A ${from} record cannot move to ${to}`);
  }
  if (to === 'APPROVED') {
    // Re-check the save rules: an approved record must be complete.
    assertRules({
      lawful_ground: current.lawful_ground as RopaRuleState['lawful_ground'],
      legitimate_use_clause: current.legitimate_use_clause,
      involves_cross_border: current.involves_cross_border,
      cross_border_country_codes: current.cross_border_country_codes,
      purpose_id: current.purpose_id,
      data_asset_ids: current.data_asset_ids,
    });
  }
  await db.processingActivity.update({
    where: { tenantId_id: { tenantId: ctx.tenantId, id } },
    data: {
      status: to,
      ...(to === 'APPROVED' ? { approvedById: actor.userId, approvedAt: now } : {}),
      ...(to === 'DRAFT' ? { approvedById: null, approvedAt: null } : {}),
    },
  });
  await writeAuditEvent(db, ctx, {
    action: 'ropa.status_changed',
    targetType: 'processing_activity',
    targetId: id,
    metadata: { from_status: from, to_status: to },
  });
  return getRopa(db, id);
}

// ---- Recipients (processors and other parties named in a RoPA) -------------------------------

export interface RecipientView {
  id: string;
  name: string;
  recipient_type: string;
  vendor_id: string | null;
  country_code: string | null;
  description: string | null;
}

export async function createRecipient(
  db: TenantDb,
  ctx: TenantContext,
  input: RecipientCreate,
): Promise<RecipientView> {
  if (
    input.vendor_id &&
    !(await db.vendor.findFirst({ where: { id: input.vendor_id }, select: { id: true } }))
  ) {
    invalid('vendor_id', 'Unknown vendor');
  }
  try {
    const row = await db.recipient.create({
      data: {
        tenantId: ctx.tenantId,
        name: input.name,
        recipientType: input.recipient_type,
        vendorId: input.vendor_id ?? null,
        countryCode: input.country_code ?? null,
        description: input.description ?? null,
      },
      select: {
        id: true,
        name: true,
        recipientType: true,
        vendorId: true,
        countryCode: true,
        description: true,
      },
    });
    await writeAuditEvent(db, ctx, {
      action: 'recipient.created',
      targetType: 'recipient',
      targetId: row.id,
      metadata: { recipient_type: input.recipient_type },
    });
    return {
      id: row.id,
      name: row.name,
      recipient_type: row.recipientType,
      vendor_id: row.vendorId,
      country_code: row.countryCode,
      description: row.description,
    };
  } catch (error) {
    return mapWriteError(error);
  }
}

export async function listRecipients(
  db: TenantDb,
  opts: { cursor: string | null; limit: number },
): Promise<{ data: RecipientView[]; next_cursor: string | null }> {
  const rows = await db.recipient.findMany({
    where: opts.cursor ? { id: { gt: opts.cursor } } : {},
    select: {
      id: true,
      name: true,
      recipientType: true,
      vendorId: true,
      countryCode: true,
      description: true,
    },
    orderBy: { id: 'asc' },
    take: opts.limit + 1,
  });
  const page = rows.slice(0, opts.limit);
  return {
    data: page.map((r) => ({
      id: r.id,
      name: r.name,
      recipient_type: r.recipientType,
      vendor_id: r.vendorId,
      country_code: r.countryCode,
      description: r.description,
    })),
    next_cursor: rows.length > opts.limit && page.length ? page[page.length - 1]!.id : null,
  };
}

// ---- CSV export ----------------------------------------------------------------------------

export const ROPA_EXPORT_HEADER = [
  'name',
  'status',
  'lawful_ground',
  'legitimate_use_clause',
  'purpose_key',
  'data_principal_categories',
  'involves_children_data',
  'involves_cross_border',
  'cross_border_country_codes',
  'department',
  'retention_rule',
  'data_assets',
  'data_elements',
  'recipients',
  'next_review_at',
  'approved_at',
] as const;

export const ROPA_EXPORT_MAX_ROWS = 5000;

/**
 * Exports the register as CSV text. Names only: no owner emails, no personal data. Cells that
 * could run as a spreadsheet formula are neutralised (csv-out.ts). One audit event with a count.
 * A register larger than `maxRows` is refused (422) instead of being cut off: a silently partial
 * register export would look complete.
 */
export async function exportRopaCsv(
  db: TenantDb,
  ctx: TenantContext,
  maxRows: number = ROPA_EXPORT_MAX_ROWS,
): Promise<{ file_name: string; content_type: string; csv: string; row_count: number }> {
  const rows = await db.processingActivity.findMany({
    select: {
      name: true,
      status: true,
      lawfulGround: true,
      legitimateUseClause: true,
      purpose: { select: { key: true } },
      dataPrincipalCategories: true,
      involvesChildrenData: true,
      involvesCrossBorder: true,
      crossBorderCountryCodes: true,
      department: { select: { name: true } },
      retentionRule: { select: { name: true } },
      assets: { select: { dataAsset: { select: { name: true } } } },
      elements: { select: { dataElement: { select: { name: true } } } },
      recipients: { select: { recipient: { select: { name: true } } } },
      nextReviewAt: true,
      approvedAt: true,
    },
    orderBy: { id: 'asc' },
    take: maxRows + 1,
  });
  if (rows.length > maxRows) {
    throw new GovernanceError(
      'validation_failed',
      `The register has more than ${maxRows} records and is too large to export in one file.`,
      { limit: maxRows, code: 'export_too_large' },
    );
  }
  const csv = toCsv([
    [...ROPA_EXPORT_HEADER],
    ...rows.map((r) => [
      r.name,
      r.status,
      r.lawfulGround,
      r.legitimateUseClause,
      r.purpose?.key ?? '',
      r.dataPrincipalCategories.join('; '),
      r.involvesChildrenData,
      r.involvesCrossBorder,
      r.crossBorderCountryCodes.join('; '),
      r.department?.name ?? '',
      r.retentionRule?.name ?? '',
      r.assets.map((a) => a.dataAsset.name).join('; '),
      r.elements.map((e) => e.dataElement.name).join('; '),
      r.recipients.map((x) => x.recipient.name).join('; '),
      iso(r.nextReviewAt),
      iso(r.approvedAt),
    ]),
  ]);
  await writeAuditEvent(db, ctx, {
    action: 'ropa.exported',
    targetType: 'processing_activity',
    metadata: { row_count: rows.length },
  });
  return {
    file_name: 'ropa.csv',
    content_type: 'text/csv; charset=utf-8',
    csv,
    row_count: rows.length,
  };
}
