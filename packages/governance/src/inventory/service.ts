/**
 * M17 data inventory service. Every function runs inside the caller's withTenant() transaction
 * (RLS sets the tenant) and writes its audit event in the same transaction. tenant_id always
 * comes from the minted context, never from the input.
 *
 * Inventory entries are retired, never deleted (docs/DATABASE_SCHEMA.md, Deletion).
 */
import { writeAuditEvent, type Prisma, type TenantContext, type TenantDb } from '@dpdp/database';
import { GovernanceError, prismaCode } from '../errors.js';
import { parseInventoryCsv, type ImportError, type ImportRow } from './csv.js';
import type { DataAssetCreate, DataAssetUpdate } from './schemas.js';

export interface Actor {
  userId: string;
}

export interface DataAssetView {
  id: string;
  name: string;
  asset_type: string;
  description: string | null;
  source: string | null;
  department_id: string | null;
  owner_user_id: string | null;
  classification_id: string | null;
  hosting_vendor_id: string | null;
  storage_location: string | null;
  hosting_country_code: string | null;
  safeguards: string | null;
  status: string;
  data_element_ids: string[];
  created_at: string;
  updated_at: string;
}

const SELECT = {
  id: true,
  name: true,
  assetType: true,
  description: true,
  source: true,
  departmentId: true,
  ownerUserId: true,
  classificationId: true,
  hostingVendorId: true,
  storageLocation: true,
  hostingCountryCode: true,
  safeguards: true,
  status: true,
  createdAt: true,
  updatedAt: true,
  elements: { select: { dataElementId: true }, orderBy: { id: 'asc' } },
} satisfies Prisma.DataAssetSelect;

type Row = Prisma.DataAssetGetPayload<{ select: typeof SELECT }>;

function view(r: Row): DataAssetView {
  return {
    id: r.id,
    name: r.name,
    asset_type: r.assetType,
    description: r.description,
    source: r.source,
    department_id: r.departmentId,
    owner_user_id: r.ownerUserId,
    classification_id: r.classificationId,
    hosting_vendor_id: r.hostingVendorId,
    storage_location: r.storageLocation,
    hosting_country_code: r.hostingCountryCode,
    safeguards: r.safeguards,
    status: r.status,
    data_element_ids: r.elements.map((e) => e.dataElementId),
    created_at: r.createdAt.toISOString(),
    updated_at: r.updatedAt.toISOString(),
  };
}

/** Raw ownership facts for object-level authorisation (can(ctx, action, resource)). */
export interface DataAssetAccessFacts {
  ownerUserId: string | null;
  departmentId: string | null;
}

/**
 * Checks that every referenced row exists in THIS tenant (RLS hides other tenants' rows, and the
 * composite foreign keys would reject them anyway). Returns 422 with the field name only.
 */
async function assertReferences(
  db: TenantDb,
  refs: {
    department_id?: string | null;
    owner_user_id?: string | null;
    classification_id?: string | null;
    hosting_vendor_id?: string | null;
    data_element_ids?: string[];
  },
): Promise<void> {
  const bad = (field: string): never => {
    throw new GovernanceError('invalid_reference', `Unknown ${field}`, { field });
  };
  if (
    refs.department_id &&
    !(await db.department.findFirst({ where: { id: refs.department_id }, select: { id: true } }))
  ) {
    bad('department_id');
  }
  if (
    refs.owner_user_id &&
    !(await db.membership.findFirst({
      where: { userId: refs.owner_user_id, status: 'ACTIVE' },
      select: { id: true },
    }))
  ) {
    bad('owner_user_id');
  }
  if (
    refs.classification_id &&
    !(await db.classification.findFirst({
      where: { id: refs.classification_id },
      select: { id: true },
    }))
  ) {
    bad('classification_id');
  }
  if (
    refs.hosting_vendor_id &&
    !(await db.vendor.findFirst({ where: { id: refs.hosting_vendor_id }, select: { id: true } }))
  ) {
    bad('hosting_vendor_id');
  }
  if (refs.data_element_ids?.length) {
    const ids = [...new Set(refs.data_element_ids)];
    const found = await db.dataElement.count({ where: { id: { in: ids } } });
    if (found !== ids.length) bad('data_element_ids');
  }
}

function mapWriteError(error: unknown): never {
  const code = prismaCode(error);
  if (code === 'P2002')
    throw new GovernanceError('conflict', 'An inventory entry with that name exists');
  if (code === 'P2003')
    throw new GovernanceError('invalid_reference', 'A referenced record does not exist');
  throw error;
}

export async function createDataAsset(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  input: DataAssetCreate,
): Promise<DataAssetView> {
  await assertReferences(db, input);
  try {
    const created = await db.dataAsset.create({
      data: {
        tenantId: ctx.tenantId,
        name: input.name,
        assetType: input.asset_type,
        description: input.description ?? null,
        source: input.source ?? null,
        departmentId: input.department_id ?? null,
        ownerUserId: input.owner_user_id ?? null,
        classificationId: input.classification_id ?? null,
        hostingVendorId: input.hosting_vendor_id ?? null,
        storageLocation: input.storage_location ?? null,
        hostingCountryCode: input.hosting_country_code ?? null,
        safeguards: input.safeguards ?? null,
        createdById: actor.userId,
      },
      select: { id: true },
    });
    const elementIds = [...new Set(input.data_element_ids ?? [])];
    if (elementIds.length) {
      await db.dataAssetElement.createMany({
        data: elementIds.map((dataElementId) => ({
          tenantId: ctx.tenantId,
          dataAssetId: created.id,
          dataElementId,
        })),
      });
    }
    await writeAuditEvent(db, ctx, {
      action: 'data_asset.created',
      targetType: 'data_asset',
      targetId: created.id,
      metadata: { asset_type: input.asset_type, element_count: elementIds.length },
    });
    return await readDataAsset(db, created.id);
  } catch (error) {
    return mapWriteError(error);
  }
}

async function readDataAsset(db: TenantDb, id: string): Promise<DataAssetView> {
  const row = await db.dataAsset.findFirst({ where: { id }, select: SELECT });
  if (!row) throw new GovernanceError('not_found', 'Not found');
  return view(row);
}

/** 404 (never 403) for another tenant's id: RLS makes it simply invisible. */
export async function getDataAsset(db: TenantDb, id: string): Promise<DataAssetView> {
  return readDataAsset(db, id);
}

export async function getDataAssetAccessFacts(
  db: TenantDb,
  id: string,
): Promise<DataAssetAccessFacts> {
  const row = await db.dataAsset.findFirst({
    where: { id },
    select: { ownerUserId: true, departmentId: true },
  });
  if (!row) throw new GovernanceError('not_found', 'Not found');
  return row;
}

export interface ListOptions {
  cursor: string | null;
  limit: number;
  status?: 'ACTIVE' | 'RETIRED';
}

export async function listDataAssets(
  db: TenantDb,
  opts: ListOptions,
): Promise<{ data: DataAssetView[]; next_cursor: string | null }> {
  const rows = await db.dataAsset.findMany({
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

export async function updateDataAsset(
  db: TenantDb,
  ctx: TenantContext,
  _actor: Actor,
  id: string,
  patch: DataAssetUpdate,
): Promise<DataAssetView> {
  const existing = await db.dataAsset.findFirst({
    where: { id },
    select: { id: true, status: true },
  });
  if (!existing) throw new GovernanceError('not_found', 'Not found');
  await assertReferences(db, patch);

  const data: Prisma.DataAssetUncheckedUpdateInput = {};
  if (patch.name !== undefined) data.name = patch.name;
  if (patch.asset_type !== undefined) data.assetType = patch.asset_type;
  if (patch.description !== undefined) data.description = patch.description;
  if (patch.source !== undefined) data.source = patch.source;
  if (patch.department_id !== undefined) data.departmentId = patch.department_id;
  if (patch.owner_user_id !== undefined) data.ownerUserId = patch.owner_user_id;
  if (patch.classification_id !== undefined) data.classificationId = patch.classification_id;
  if (patch.hosting_vendor_id !== undefined) data.hostingVendorId = patch.hosting_vendor_id;
  if (patch.storage_location !== undefined) data.storageLocation = patch.storage_location;
  if (patch.hosting_country_code !== undefined)
    data.hostingCountryCode = patch.hosting_country_code;
  if (patch.safeguards !== undefined) data.safeguards = patch.safeguards;
  if (patch.status !== undefined) data.status = patch.status;

  try {
    if (Object.keys(data).length > 0) {
      await db.dataAsset.update({ where: { tenantId_id: { tenantId: ctx.tenantId, id } }, data });
    }
    if (patch.data_element_ids) {
      const wanted = [...new Set(patch.data_element_ids)];
      await db.dataAssetElement.deleteMany({ where: { dataAssetId: id } });
      if (wanted.length) {
        await db.dataAssetElement.createMany({
          data: wanted.map((dataElementId) => ({
            tenantId: ctx.tenantId,
            dataAssetId: id,
            dataElementId,
          })),
        });
      }
    }
    const retired = patch.status === 'RETIRED' && existing.status !== 'RETIRED';
    await writeAuditEvent(db, ctx, {
      action: retired ? 'data_asset.retired' : 'data_asset.updated',
      targetType: 'data_asset',
      targetId: id,
      metadata: { field_count: Object.keys(patch).length },
    });
    return await readDataAsset(db, id);
  } catch (error) {
    return mapWriteError(error);
  }
}

// ---- CSV import ---------------------------------------------------------------------------

export interface ImportResult {
  imported: number;
}

/**
 * All-or-nothing: every row is parsed and every reference resolved BEFORE the first write. Any
 * problem rejects the whole file with a row-level report (row, column, code; no cell values).
 * The caller's transaction also rolls back if a write fails, so a partial import cannot persist.
 */
export async function importDataAssets(
  db: TenantDb,
  ctx: TenantContext,
  actor: Actor,
  csv: string,
): Promise<ImportResult> {
  const parsed = parseInventoryCsv(csv);
  if (!parsed.ok) {
    throw new GovernanceError('import_rejected', 'The file was rejected', {
      errors: parsed.errors,
    });
  }
  const rows = parsed.rows;
  const errors: ImportError[] = [];

  const lookup = async <T extends { name: string }>(
    values: (string | null)[],
    fetch: (names: string[]) => Promise<T[]>,
  ) => {
    const wanted = [...new Set(values.filter((v): v is string => !!v))];
    const found = wanted.length ? await fetch(wanted) : [];
    return new Map(found.map((f) => [f.name.toLowerCase(), f]));
  };
  // Name matching is case-insensitive here; Postgres unique indexes are case-sensitive, so the
  // exact-name check below uses the stored value.
  const departments = await lookup(
    rows.map((r) => r.department),
    (n) =>
      db.department.findMany({
        where: { name: { in: n, mode: 'insensitive' } },
        select: { id: true, name: true },
      }),
  );
  const classifications = await lookup(
    rows.map((r) => r.category),
    (n) =>
      db.classification.findMany({
        where: { name: { in: n, mode: 'insensitive' } },
        select: { id: true, name: true },
      }),
  );
  const vendors = await lookup(
    rows.map((r) => r.hostingVendor),
    (n) =>
      db.vendor.findMany({
        where: { name: { in: n, mode: 'insensitive' } },
        select: { id: true, name: true },
      }),
  );
  const elements = await lookup(
    rows.flatMap((r) => r.dataElements),
    (n) =>
      db.dataElement.findMany({
        where: { name: { in: n, mode: 'insensitive' }, isActive: true },
        select: { id: true, name: true },
      }),
  );
  const emails = [...new Set(rows.map((r) => r.ownerEmail).filter((e): e is string => !!e))];
  const members = emails.length
    ? await db.membership.findMany({
        where: { status: 'ACTIVE', user: { email: { in: emails, mode: 'insensitive' } } },
        select: { userId: true, user: { select: { email: true } } },
      })
    : [];
  const ownerByEmail = new Map(members.map((m) => [m.user.email.toLowerCase(), m.userId]));

  const existingNames = new Set(
    (
      await db.dataAsset.findMany({
        where: { name: { in: rows.map((r) => r.name), mode: 'insensitive' } },
        select: { name: true },
      })
    ).map((a) => a.name.toLowerCase()),
  );

  const resolved = rows.map((r: ImportRow) => {
    const unknown = (column: string, code: string) => errors.push({ row: r.row, column, code });
    if (existingNames.has(r.name.toLowerCase())) unknown('name', 'name_exists');
    const dep = r.department ? departments.get(r.department.toLowerCase()) : undefined;
    if (r.department && !dep) unknown('department', 'unknown_department');
    const cls = r.category ? classifications.get(r.category.toLowerCase()) : undefined;
    if (r.category && !cls) unknown('category', 'unknown_category');
    const ven = r.hostingVendor ? vendors.get(r.hostingVendor.toLowerCase()) : undefined;
    if (r.hostingVendor && !ven) unknown('hosting_vendor', 'unknown_vendor');
    const owner = r.ownerEmail ? ownerByEmail.get(r.ownerEmail) : undefined;
    if (r.ownerEmail && !owner) unknown('owner_email', 'unknown_owner');
    const elementIds = r.dataElements.map((e) => elements.get(e.toLowerCase())?.id);
    if (elementIds.some((id) => !id)) unknown('data_elements', 'unknown_data_element');
    return {
      r,
      departmentId: dep?.id ?? null,
      classificationId: cls?.id ?? null,
      vendorId: ven?.id ?? null,
      ownerUserId: owner ?? null,
      elementIds: elementIds.filter((i): i is string => !!i),
    };
  });

  if (errors.length > 0) {
    errors.sort((a, b) => a.row - b.row);
    throw new GovernanceError('import_rejected', 'The file was rejected', { errors });
  }

  try {
    const created = await db.dataAsset.createManyAndReturn({
      data: resolved.map(({ r, departmentId, classificationId, vendorId, ownerUserId }) => ({
        tenantId: ctx.tenantId,
        name: r.name,
        assetType: r.assetType,
        description: r.description,
        source: r.source,
        departmentId,
        ownerUserId,
        classificationId,
        hostingVendorId: vendorId,
        storageLocation: r.storageLocation,
        hostingCountryCode: r.hostingCountryCode,
        safeguards: r.safeguards,
        createdById: actor.userId,
      })),
      select: { id: true, name: true },
    });
    const idByName = new Map(created.map((c) => [c.name, c.id]));
    const links = resolved.flatMap(({ r, elementIds }) =>
      [...new Set(elementIds)].map((dataElementId) => ({
        tenantId: ctx.tenantId,
        dataAssetId: idByName.get(r.name)!,
        dataElementId,
      })),
    );
    if (links.length) await db.dataAssetElement.createMany({ data: links });
    await writeAuditEvent(db, ctx, {
      action: 'data_asset.imported',
      targetType: 'data_asset',
      metadata: { row_count: created.length, element_link_count: links.length },
    });
    return { imported: created.length };
  } catch (error) {
    return mapWriteError(error);
  }
}
