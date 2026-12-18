/** M19 classification categories. Categories are never deleted: assets and data elements point at them. */
import { writeAuditEvent, type TenantContext, type TenantDb } from '@dpdp/database';
import { GovernanceError, prismaCode } from '../errors.js';
import type { ClassificationCreate, ClassificationUpdate } from './schemas.js';

export interface ClassificationView {
  id: string;
  name: string;
  description: string | null;
  risk_level: string;
  created_at: string;
  updated_at: string;
}

const SELECT = {
  id: true,
  name: true,
  description: true,
  riskLevel: true,
  createdAt: true,
  updatedAt: true,
} as const;

function view(r: {
  id: string;
  name: string;
  description: string | null;
  riskLevel: string;
  createdAt: Date;
  updatedAt: Date;
}): ClassificationView {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    risk_level: r.riskLevel,
    created_at: r.createdAt.toISOString(),
    updated_at: r.updatedAt.toISOString(),
  };
}

function mapError(error: unknown): never {
  if (prismaCode(error) === 'P2002') {
    throw new GovernanceError('conflict', 'A category with that name exists');
  }
  throw error;
}

export async function createClassification(
  db: TenantDb,
  ctx: TenantContext,
  input: ClassificationCreate,
): Promise<ClassificationView> {
  try {
    const row = await db.classification.create({
      data: {
        tenantId: ctx.tenantId,
        name: input.name,
        description: input.description ?? null,
        riskLevel: input.risk_level,
      },
      select: SELECT,
    });
    await writeAuditEvent(db, ctx, {
      action: 'classification.created',
      targetType: 'classification',
      targetId: row.id,
      metadata: { risk_level: input.risk_level },
    });
    return view(row);
  } catch (error) {
    return mapError(error);
  }
}

export async function getClassification(db: TenantDb, id: string): Promise<ClassificationView> {
  const row = await db.classification.findFirst({ where: { id }, select: SELECT });
  if (!row) throw new GovernanceError('not_found', 'Not found');
  return view(row);
}

export async function listClassifications(
  db: TenantDb,
  opts: { cursor: string | null; limit: number },
): Promise<{ data: ClassificationView[]; next_cursor: string | null }> {
  const rows = await db.classification.findMany({
    where: opts.cursor ? { id: { gt: opts.cursor } } : {},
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

export async function updateClassification(
  db: TenantDb,
  ctx: TenantContext,
  id: string,
  patch: ClassificationUpdate,
): Promise<ClassificationView> {
  const existing = await db.classification.findFirst({ where: { id }, select: { id: true } });
  if (!existing) throw new GovernanceError('not_found', 'Not found');
  try {
    const row = await db.classification.update({
      where: { tenantId_id: { tenantId: ctx.tenantId, id } },
      data: {
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.risk_level !== undefined ? { riskLevel: patch.risk_level } : {}),
      },
      select: SELECT,
    });
    await writeAuditEvent(db, ctx, {
      action: 'classification.updated',
      targetType: 'classification',
      targetId: id,
      metadata: { field_count: Object.keys(patch).length },
    });
    return view(row);
  } catch (error) {
    return mapError(error);
  }
}
