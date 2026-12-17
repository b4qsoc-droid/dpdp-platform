/** M08: data elements and purposes (versioned; approved versions are immutable in the database). */
import { HttpError, defineRoute, forbidden, notFound, parsePage, toPage } from '@dpdp/auth';
import { withTenant, writeAuditEvent, type TenantDb } from '@dpdp/database';
import type { TenantRequestContext } from '@dpdp/auth';
import type { Schemas } from '@dpdp/shared-types';
import { z } from 'zod';
import { conflictOnUnique, iso, isoOrNull, requireId } from './util.js';

const CLAUSES = ['S7_A', 'S7_B', 'S7_C', 'S7_D', 'S7_E', 'S7_F', 'S7_G', 'S7_H', 'S7_I'] as const;

const fields = {
  name: z.string().trim().min(2).max(160),
  description: z.string().trim().min(2).max(2000),
  lawful_ground: z.enum(['CONSENT', 'LEGITIMATE_USE']),
  legitimate_use_clause: z.enum(CLAUSES),
  ground_rationale: z.string().trim().min(2).max(2000),
  data_element_ids: z.array(z.uuid()).min(1).max(200),
  retention_summary: z.string().trim().max(1000).nullable(),
};
const distinct = (ids: string[] | undefined) => !ids || new Set(ids).size === ids.length;

const createBody = z
  .object({
    key: z.string().regex(/^[a-z][a-z0-9_]{1,62}$/),
    name: fields.name,
    description: fields.description,
    lawful_ground: fields.lawful_ground,
    legitimate_use_clause: fields.legitimate_use_clause.optional(),
    ground_rationale: fields.ground_rationale.optional(),
    data_element_ids: fields.data_element_ids,
    retention_summary: fields.retention_summary.optional(),
    owner_user_id: z.uuid().optional(),
  })
  .strict()
  .refine((b) => distinct(b.data_element_ids), 'duplicate data elements');

const overridesBody = z
  .object({
    name: fields.name.optional(),
    description: fields.description.optional(),
    lawful_ground: fields.lawful_ground.optional(),
    legitimate_use_clause: fields.legitimate_use_clause.optional(),
    ground_rationale: fields.ground_rationale.optional(),
    data_element_ids: fields.data_element_ids.optional(),
    retention_summary: fields.retention_summary.optional(),
  })
  .strict()
  .refine((b) => distinct(b.data_element_ids), 'duplicate data elements');

interface VersionFields {
  name: string;
  description: string;
  lawfulGround: 'CONSENT' | 'LEGITIMATE_USE';
  legitimateUseClause: (typeof CLAUSES)[number] | null;
  groundRationale: string | null;
  retentionSummary: string | null;
  dataElementIds: string[];
}

/**
 * S4/S7: a legitimate use must name its clause and carry the approver's rationale. The platform
 * stores the clause the legal owner chose; it never decides applicability.
 */
function assertGround(f: VersionFields) {
  if (f.lawfulGround === 'LEGITIMATE_USE') {
    if (!f.legitimateUseClause || !f.groundRationale) {
      throw new HttpError(
        400,
        'invalid_ground',
        'LEGITIMATE_USE needs legitimate_use_clause and ground_rationale',
      );
    }
  } else if (f.legitimateUseClause || f.groundRationale) {
    throw new HttpError(
      400,
      'invalid_ground',
      'legitimate_use_clause and ground_rationale are only valid with LEGITIMATE_USE',
    );
  }
}

async function insertVersion(
  db: TenantDb,
  ctx: TenantRequestContext,
  purposeId: string,
  version: number,
  f: VersionFields,
) {
  assertGround(f);
  const found = await db.dataElement.count({
    where: { tenantId: ctx.tenantId, id: { in: f.dataElementIds }, isActive: true },
  });
  if (found !== f.dataElementIds.length) {
    throw new HttpError(
      400,
      'unknown_data_element',
      'A data element does not exist or is inactive',
    );
  }
  const row = await conflictOnUnique('version_conflict', 'Version already exists, retry', () =>
    db.purposeVersion.create({
      data: {
        tenantId: ctx.tenantId,
        purposeId,
        version,
        name: f.name,
        description: f.description,
        lawfulGround: f.lawfulGround,
        legitimateUseClause: f.legitimateUseClause,
        groundRationale: f.groundRationale,
        retentionSummary: f.retentionSummary,
        createdById: ctx.userId,
      },
    }),
  );
  await db.purposeVersionDataElement.createMany({
    data: f.dataElementIds.map((dataElementId) => ({
      tenantId: ctx.tenantId,
      purposeVersionId: row.id,
      dataElementId,
    })),
  });
  await writeAuditEvent(db, ctx.db, {
    action: 'purpose_version.created',
    targetType: 'purpose_version',
    targetId: row.id,
    metadata: { purposeId, version, lawfulGround: f.lawfulGround, status: 'DRAFT' },
  });
  return row;
}

export function purposeRoutes() {
  const listElements = defineRoute({
    method: 'GET',
    path: '/api/v1/data-elements',
    auth: 'tenant',
    permission: { action: 'read', module: 'consent' },
    handler: async ({ ctx, query }) => {
      const page = parsePage(query);
      const rows = await withTenant(ctx.db, (db) =>
        db.dataElement.findMany({
          where: { tenantId: ctx.tenantId, ...(page.cursor ? { id: { gt: page.cursor } } : {}) },
          orderBy: { id: 'asc' },
          take: page.limit + 1,
        }),
      );
      const { data, next_cursor } = toPage(rows, page.limit, (r) => r.id);
      const body: Schemas['DataElementPage'] = {
        data: data.map((e) => ({
          id: e.id,
          name: e.name,
          description: e.description,
          is_active: e.isActive,
          created_at: iso(e.createdAt),
        })),
        next_cursor,
      };
      return { body };
    },
  });

  const createElement = defineRoute({
    method: 'POST',
    path: '/api/v1/data-elements',
    auth: 'tenant',
    permission: { action: 'create', module: 'consent' },
    body: z
      .object({
        name: z.string().trim().min(2).max(120),
        description: z.string().trim().max(500).nullish(),
      })
      .strict(),
    handler: async ({ ctx, body }) => {
      const row = await withTenant(ctx.db, async (db) => {
        const created = await conflictOnUnique(
          'data_element_exists',
          'A data element with this name exists',
          () =>
            db.dataElement.create({
              data: {
                tenantId: ctx.tenantId,
                name: body.name,
                description: body.description ?? null,
              },
            }),
        );
        await writeAuditEvent(db, ctx.db, {
          action: 'data_element.created',
          targetType: 'data_element',
          targetId: created.id,
        });
        return created;
      });
      const response: Schemas['DataElement'] = {
        id: row.id,
        name: row.name,
        description: row.description,
        is_active: row.isActive,
        created_at: iso(row.createdAt),
      };
      return { status: 201, body: response };
    },
  });

  const list = defineRoute({
    method: 'GET',
    path: '/api/v1/purposes',
    auth: 'tenant',
    permission: { action: 'read', module: 'consent' },
    handler: async ({ ctx, query }) => {
      const page = parsePage(query);
      const rows = await withTenant(ctx.db, (db) =>
        db.purpose.findMany({
          where: { tenantId: ctx.tenantId, ...(page.cursor ? { id: { gt: page.cursor } } : {}) },
          include: {
            versions: {
              orderBy: { version: 'asc' },
              include: { dataElements: { select: { dataElementId: true } } },
            },
          },
          orderBy: { id: 'asc' },
          take: page.limit + 1,
        }),
      );
      const { data, next_cursor } = toPage(rows, page.limit, (r) => r.id);
      const body: Schemas['PurposePage'] = {
        data: data.map((p) => ({
          id: p.id,
          key: p.key,
          status: p.status,
          owner_user_id: p.ownerUserId,
          created_at: iso(p.createdAt),
          versions: p.versions.map((v) => ({
            id: v.id,
            version: v.version,
            name: v.name,
            description: v.description,
            lawful_ground: v.lawfulGround,
            legitimate_use_clause: v.legitimateUseClause,
            ground_rationale: v.groundRationale,
            retention_summary: v.retentionSummary,
            status: v.status,
            data_element_ids: v.dataElements.map((d) => d.dataElementId),
            created_by_id: v.createdById,
            approved_by_id: v.approvedById,
            approved_at: isoOrNull(v.approvedAt),
          })),
        })),
        next_cursor,
      };
      return { body };
    },
  });

  const create = defineRoute({
    method: 'POST',
    path: '/api/v1/purposes',
    auth: 'tenant',
    permission: { action: 'create', module: 'consent' },
    body: createBody,
    handler: async ({ ctx, body }) => {
      const result = await withTenant(ctx.db, async (db) => {
        const ownerUserId = body.owner_user_id ?? ctx.userId;
        const owner = await db.membership.findFirst({
          where: { tenantId: ctx.tenantId, userId: ownerUserId, status: 'ACTIVE' },
          select: { id: true },
        });
        if (!owner) throw new HttpError(400, 'invalid_owner', 'The owner is not an active member');
        const purpose = await conflictOnUnique(
          'purpose_key_exists',
          'A purpose with this key exists',
          () => db.purpose.create({ data: { tenantId: ctx.tenantId, key: body.key, ownerUserId } }),
        );
        await writeAuditEvent(db, ctx.db, {
          action: 'purpose.created',
          targetType: 'purpose',
          targetId: purpose.id,
        });
        const version = await insertVersion(db, ctx, purpose.id, 1, {
          name: body.name,
          description: body.description,
          lawfulGround: body.lawful_ground,
          legitimateUseClause: body.legitimate_use_clause ?? null,
          groundRationale: body.ground_rationale ?? null,
          retentionSummary: body.retention_summary ?? null,
          dataElementIds: body.data_element_ids,
        });
        return { purpose, version };
      });
      const response: Schemas['PurposeCreated'] = {
        id: result.purpose.id,
        key: result.purpose.key,
        version_id: result.version.id,
        version: result.version.version,
        status: result.version.status,
      };
      return { status: 201, body: response };
    },
  });

  const newVersion = defineRoute({
    method: 'POST',
    path: '/api/v1/purposes/:id/versions',
    auth: 'tenant',
    permission: { action: 'create', module: 'consent' },
    body: overridesBody,
    handler: async ({ ctx, params, body }) => {
      const purposeId = requireId(params.id);
      const row = await withTenant(ctx.db, async (db) => {
        const purpose = await db.purpose.findFirst({
          where: { id: purposeId, tenantId: ctx.tenantId },
          select: { id: true, status: true },
        });
        if (!purpose) throw notFound();
        if (purpose.status !== 'ACTIVE') {
          throw new HttpError(409, 'purpose_retired', 'A retired purpose cannot get new versions');
        }
        const latest = await db.purposeVersion.findFirst({
          where: { purposeId, tenantId: ctx.tenantId },
          orderBy: { version: 'desc' },
          include: { dataElements: { select: { dataElementId: true } } },
        });
        if (!latest) throw notFound();
        return insertVersion(db, ctx, purposeId, latest.version + 1, {
          name: body.name ?? latest.name,
          description: body.description ?? latest.description,
          lawfulGround: body.lawful_ground ?? latest.lawfulGround,
          legitimateUseClause:
            body.legitimate_use_clause ??
            (body.lawful_ground === 'CONSENT' ? null : latest.legitimateUseClause),
          groundRationale:
            body.ground_rationale ??
            (body.lawful_ground === 'CONSENT' ? null : latest.groundRationale),
          retentionSummary:
            body.retention_summary !== undefined ? body.retention_summary : latest.retentionSummary,
          dataElementIds: body.data_element_ids ?? latest.dataElements.map((d) => d.dataElementId),
        });
      });
      const response: Schemas['PurposeVersionCreated'] = {
        id: row.id,
        purpose_id: purposeId,
        version: row.version,
        status: row.status,
      };
      return { status: 201, body: response };
    },
  });

  /** Guarded state change: the WHERE clause carries the expected status, so races lose with 409. */
  async function transition(
    ctx: TenantRequestContext,
    id: string,
    from: 'DRAFT' | 'PENDING_APPROVAL',
    to: 'PENDING_APPROVAL' | 'APPROVED',
    action: string,
  ) {
    return withTenant(ctx.db, async (db) => {
      const v = await db.purposeVersion.findFirst({
        where: { id, tenantId: ctx.tenantId },
        select: { id: true, purposeId: true, version: true, status: true, createdById: true },
      });
      if (!v) throw notFound();
      if (v.status !== from) {
        throw new HttpError(409, 'invalid_transition', `Version is ${v.status}, expected ${from}`);
      }
      const purpose = await db.purpose.findFirst({
        where: { id: v.purposeId, tenantId: ctx.tenantId },
        select: { status: true },
      });
      if (purpose?.status !== 'ACTIVE') {
        throw new HttpError(409, 'purpose_retired', 'The purpose is retired');
      }
      if (to === 'APPROVED' && v.createdById === ctx.userId) {
        throw forbidden('self_approval', 'The approver must differ from the creator');
      }
      const updated = await db.purposeVersion.updateMany({
        where: { id, tenantId: ctx.tenantId, status: from },
        data:
          to === 'APPROVED'
            ? { status: to, approvedById: ctx.userId, approvedAt: new Date() }
            : { status: to },
      });
      if (updated.count !== 1) {
        throw new HttpError(409, 'invalid_transition', 'Version changed, reload and retry');
      }
      await writeAuditEvent(db, ctx.db, {
        action,
        targetType: 'purpose_version',
        targetId: id,
        metadata: { purposeId: v.purposeId, version: v.version, from, to },
      });
      const response: Schemas['PurposeVersionTransition'] = {
        id,
        purpose_id: v.purposeId,
        version: v.version,
        status: to,
      };
      return response;
    });
  }

  const submit = defineRoute({
    method: 'POST',
    path: '/api/v1/purpose-versions/:id/submit',
    auth: 'tenant',
    permission: { action: 'update', module: 'consent' },
    handler: async ({ ctx, params }) => ({
      body: await transition(
        ctx,
        requireId(params.id),
        'DRAFT',
        'PENDING_APPROVAL',
        'purpose_version.submitted',
      ),
    }),
  });

  const approve = defineRoute({
    method: 'POST',
    path: '/api/v1/purpose-versions/:id/approve',
    auth: 'tenant',
    permission: { action: 'approve', module: 'consent' },
    handler: async ({ ctx, params }) => ({
      body: await transition(
        ctx,
        requireId(params.id),
        'PENDING_APPROVAL',
        'APPROVED',
        'purpose_version.approved',
      ),
    }),
  });

  const retire = defineRoute({
    method: 'POST',
    path: '/api/v1/purposes/:id/retire',
    auth: 'tenant',
    permission: { action: 'approve', module: 'consent' },
    handler: async ({ ctx, params }) => {
      const id = requireId(params.id);
      await withTenant(ctx.db, async (db) => {
        const purpose = await db.purpose.findFirst({
          where: { id, tenantId: ctx.tenantId },
          select: { id: true, status: true },
        });
        if (!purpose) throw notFound();
        if (purpose.status === 'RETIRED') {
          throw new HttpError(409, 'already_retired', 'Purpose is already retired');
        }
        const inPublished = await db.noticeVersionPurpose.count({
          where: {
            tenantId: ctx.tenantId,
            noticeVersion: { status: 'PUBLISHED' },
            purposeVersion: { purposeId: id },
          },
        });
        if (inPublished > 0) {
          throw new HttpError(
            409,
            'purpose_in_published_notice',
            'A published notice still lists this purpose. Publish a notice version without it first.',
          );
        }
        const versions = await db.purposeVersion.updateMany({
          where: { tenantId: ctx.tenantId, purposeId: id, status: { not: 'RETIRED' } },
          data: { status: 'RETIRED' },
        });
        await db.purpose.update({
          where: { tenantId_id: { tenantId: ctx.tenantId, id } },
          data: { status: 'RETIRED' },
        });
        await writeAuditEvent(db, ctx.db, {
          action: 'purpose.retired',
          targetType: 'purpose',
          targetId: id,
          metadata: { versionsRetired: versions.count },
        });
      });
      const body: Schemas['PurposeRetired'] = { id, status: 'RETIRED' };
      return { body };
    },
  });

  return [listElements, createElement, list, create, newVersion, submit, approve, retire];
}
