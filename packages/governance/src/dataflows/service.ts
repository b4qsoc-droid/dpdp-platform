/** M21 data mapping service. Inside the caller's withTenant() transaction. */
import { writeAuditEvent, type Prisma, type TenantContext, type TenantDb } from '@dpdp/database';
import { toCsv } from '../csv-out.js';
import { GovernanceError, prismaCode } from '../errors.js';
import {
  flowViolations,
  type DataFlowCreate,
  type DataFlowUpdate,
  type FlowRuleState,
} from './schemas.js';

const SELECT = {
  id: true,
  sourceAssetId: true,
  destinationAssetId: true,
  recipientId: true,
  processingActivityId: true,
  dataDescription: true,
  transferMethod: true,
  frequency: true,
  isCrossBorder: true,
  destinationCountryCode: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.DataFlowSelect;

export interface DataFlowView {
  id: string;
  source_asset_id: string;
  destination_asset_id: string | null;
  recipient_id: string | null;
  processing_activity_id: string | null;
  data_description: string;
  transfer_method: string | null;
  frequency: string | null;
  is_cross_border: boolean;
  destination_country_code: string | null;
  created_at: string;
  updated_at: string;
}

const view = (r: Prisma.DataFlowGetPayload<{ select: typeof SELECT }>): DataFlowView => ({
  id: r.id,
  source_asset_id: r.sourceAssetId,
  destination_asset_id: r.destinationAssetId,
  recipient_id: r.recipientId,
  processing_activity_id: r.processingActivityId,
  data_description: r.dataDescription,
  transfer_method: r.transferMethod,
  frequency: r.frequency,
  is_cross_border: r.isCrossBorder,
  destination_country_code: r.destinationCountryCode,
  created_at: r.createdAt.toISOString(),
  updated_at: r.updatedAt.toISOString(),
});

function assertRules(state: FlowRuleState): void {
  const bad = flowViolations(state);
  if (bad.length)
    throw new GovernanceError('validation_failed', 'The flow breaks a mapping rule', {
      errors: bad,
    });
}

async function assertReferences(
  db: TenantDb,
  r: {
    source_asset_id?: string;
    destination_asset_id?: string | null;
    recipient_id?: string | null;
    processing_activity_id?: string | null;
  },
) {
  const bad = (field: string): never => {
    throw new GovernanceError('invalid_reference', `Unknown ${field}`, { field });
  };
  // A retired system cannot start or receive a new flow.
  if (
    r.source_asset_id &&
    !(await db.dataAsset.findFirst({
      where: { id: r.source_asset_id, status: 'ACTIVE' },
      select: { id: true },
    }))
  )
    bad('source_asset_id');
  if (
    r.destination_asset_id &&
    !(await db.dataAsset.findFirst({
      where: { id: r.destination_asset_id, status: 'ACTIVE' },
      select: { id: true },
    }))
  )
    bad('destination_asset_id');
  if (
    r.recipient_id &&
    !(await db.recipient.findFirst({ where: { id: r.recipient_id }, select: { id: true } }))
  )
    bad('recipient_id');
  if (
    r.processing_activity_id &&
    !(await db.processingActivity.findFirst({
      where: { id: r.processing_activity_id },
      select: { id: true },
    }))
  )
    bad('processing_activity_id');
}

function mapWriteError(error: unknown): never {
  if (prismaCode(error) === 'P2003')
    throw new GovernanceError('invalid_reference', 'A referenced record does not exist');
  throw error;
}

export async function createDataFlow(
  db: TenantDb,
  ctx: TenantContext,
  input: DataFlowCreate,
): Promise<DataFlowView> {
  assertRules(input);
  await assertReferences(db, input);
  try {
    const row = await db.dataFlow.create({
      data: {
        tenantId: ctx.tenantId,
        sourceAssetId: input.source_asset_id,
        destinationAssetId: input.destination_asset_id ?? null,
        recipientId: input.recipient_id ?? null,
        processingActivityId: input.processing_activity_id ?? null,
        dataDescription: input.data_description,
        transferMethod: input.transfer_method ?? null,
        frequency: input.frequency ?? null,
        isCrossBorder: input.is_cross_border,
        destinationCountryCode: input.destination_country_code ?? null,
      },
      select: SELECT,
    });
    await writeAuditEvent(db, ctx, {
      action: 'data_flow.created',
      targetType: 'data_flow',
      targetId: row.id,
      metadata: { cross_border: input.is_cross_border },
    });
    return view(row);
  } catch (error) {
    return mapWriteError(error);
  }
}

export async function getDataFlow(db: TenantDb, id: string): Promise<DataFlowView> {
  const row = await db.dataFlow.findFirst({ where: { id }, select: SELECT });
  if (!row) throw new GovernanceError('not_found', 'Not found');
  return view(row);
}

export async function listDataFlows(
  db: TenantDb,
  opts: {
    cursor: string | null;
    limit: number;
    assetId?: string;
    recipientId?: string;
    crossBorder?: boolean;
  },
): Promise<{ data: DataFlowView[]; next_cursor: string | null }> {
  const rows = await db.dataFlow.findMany({
    where: {
      ...(opts.assetId
        ? { OR: [{ sourceAssetId: opts.assetId }, { destinationAssetId: opts.assetId }] }
        : {}),
      ...(opts.recipientId ? { recipientId: opts.recipientId } : {}),
      ...(opts.crossBorder === undefined ? {} : { isCrossBorder: opts.crossBorder }),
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

export async function updateDataFlow(
  db: TenantDb,
  ctx: TenantContext,
  id: string,
  patch: DataFlowUpdate,
): Promise<DataFlowView> {
  const cur = await getDataFlow(db, id);
  const pick = <T>(p: T | undefined, c: T) => (p !== undefined ? p : c);
  const merged: FlowRuleState = {
    source_asset_id: patch.source_asset_id ?? cur.source_asset_id,
    destination_asset_id: pick(patch.destination_asset_id, cur.destination_asset_id),
    recipient_id: pick(patch.recipient_id, cur.recipient_id),
    is_cross_border: patch.is_cross_border ?? cur.is_cross_border,
    destination_country_code: pick(patch.destination_country_code, cur.destination_country_code),
  };
  assertRules(merged);
  await assertReferences(db, patch);
  const data: Prisma.DataFlowUncheckedUpdateInput = {};
  if (patch.source_asset_id !== undefined) data.sourceAssetId = patch.source_asset_id;
  if (patch.destination_asset_id !== undefined)
    data.destinationAssetId = patch.destination_asset_id;
  if (patch.recipient_id !== undefined) data.recipientId = patch.recipient_id;
  if (patch.processing_activity_id !== undefined)
    data.processingActivityId = patch.processing_activity_id;
  if (patch.data_description !== undefined) data.dataDescription = patch.data_description;
  if (patch.transfer_method !== undefined) data.transferMethod = patch.transfer_method;
  if (patch.frequency !== undefined) data.frequency = patch.frequency;
  if (patch.is_cross_border !== undefined) data.isCrossBorder = patch.is_cross_border;
  if (patch.destination_country_code !== undefined)
    data.destinationCountryCode = patch.destination_country_code;
  try {
    const row = await db.dataFlow.update({
      where: { tenantId_id: { tenantId: ctx.tenantId, id } },
      data,
      select: SELECT,
    });
    await writeAuditEvent(db, ctx, {
      action: 'data_flow.updated',
      targetType: 'data_flow',
      targetId: id,
      metadata: { field_count: Object.keys(patch).length },
    });
    return view(row);
  } catch (error) {
    return mapWriteError(error);
  }
}

/** A mapping line is configuration, not a legal record, so it can be removed (audited). */
export async function deleteDataFlow(db: TenantDb, ctx: TenantContext, id: string): Promise<void> {
  await getDataFlow(db, id);
  await db.dataFlow.delete({ where: { tenantId_id: { tenantId: ctx.tenantId, id } } });
  await writeAuditEvent(db, ctx, {
    action: 'data_flow.deleted',
    targetType: 'data_flow',
    targetId: id,
  });
}

export const DATA_FLOW_EXPORT_HEADER = [
  'source_system',
  'destination_type',
  'destination',
  'processing_activity',
  'data_description',
  'transfer_method',
  'frequency',
  'cross_border',
  'destination_country',
] as const;

export const DATA_FLOW_EXPORT_MAX_ROWS = 5000;

/**
 * CSV of the mapping, names only and formula-safe. One audit event with the row count. A mapping larger
 * than `maxRows` is refused (422 export_too_large) instead of being cut off: a silently partial export
 * would look complete.
 */
export async function exportDataFlowsCsv(
  db: TenantDb,
  ctx: TenantContext,
  maxRows: number = DATA_FLOW_EXPORT_MAX_ROWS,
): Promise<{ file_name: string; content_type: string; csv: string; row_count: number }> {
  const fetched = await db.dataFlow.findMany({
    select: {
      sourceAsset: { select: { name: true } },
      destinationAsset: { select: { name: true } },
      recipient: { select: { name: true } },
      processingActivity: { select: { name: true } },
      dataDescription: true,
      transferMethod: true,
      frequency: true,
      isCrossBorder: true,
      destinationCountryCode: true,
    },
    orderBy: { id: 'asc' },
    take: maxRows + 1,
  });
  if (fetched.length > maxRows) {
    throw new GovernanceError(
      'validation_failed',
      `The mapping has more than ${maxRows} data flows and is too large to export in one file.`,
      { limit: maxRows, code: 'export_too_large' },
    );
  }
  const rows = fetched;
  const csv = toCsv([
    [...DATA_FLOW_EXPORT_HEADER],
    ...rows.map((r) => [
      r.sourceAsset.name,
      r.destinationAsset ? 'SYSTEM' : 'RECIPIENT',
      r.destinationAsset?.name ?? r.recipient?.name ?? '',
      r.processingActivity?.name ?? '',
      r.dataDescription,
      r.transferMethod,
      r.frequency,
      r.isCrossBorder,
      r.destinationCountryCode,
    ]),
  ]);
  await writeAuditEvent(db, ctx, {
    action: 'data_flow.exported',
    targetType: 'data_flow',
    metadata: { row_count: rows.length },
  });
  return {
    file_name: 'data-flows.csv',
    content_type: 'text/csv; charset=utf-8',
    csv,
    row_count: rows.length,
  };
}

/** Object-level facts: a flow is owned like its source system. */
export async function getDataFlowAccessFacts(db: TenantDb, id: string) {
  const row = await db.dataFlow.findFirst({
    where: { id },
    select: { sourceAsset: { select: { ownerUserId: true, departmentId: true } } },
  });
  if (!row) throw new GovernanceError('not_found', 'Not found');
  return { ownerUserId: row.sourceAsset.ownerUserId, departmentId: row.sourceAsset.departmentId };
}
