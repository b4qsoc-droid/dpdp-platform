import { randomUUID } from 'node:crypto';
import { seedMembership, seedUser, type OwnerClient } from '@dpdp/database/test-support';
import { withTenant, type TenantContext } from '@dpdp/database';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  GovernanceError,
  createDataAsset,
  getDataAsset,
  importDataAssets,
  listDataAssets,
  updateDataAsset,
} from '../src/index.js';
import {
  createTestTenant,
  ownerClient,
  tenantContextFor,
  type TestTenant,
} from './support/fixtures.js';

let owner: OwnerClient;
let A: TestTenant;
let B: TestTenant;
let ctxA: TenantContext;
let ctxB: TenantContext;
let deptA: string;
let classA: string;
let vendorA: string;
let elementA: string;
let elementA2: string;
let deptB: string;
let memberA: { id: string; email: string };

const actorA = () => ({ userId: A.adminUserId });
const actorB = () => ({ userId: B.adminUserId });

async function expectCode(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toMatchObject({ name: 'GovernanceError', code });
}

beforeAll(async () => {
  owner = ownerClient();
  A = await createTestTenant(owner);
  B = await createTestTenant(owner);
  ctxA = await tenantContextFor(A.tenantId);
  ctxB = await tenantContextFor(B.tenantId);
  deptA = (await owner.department.create({ data: { tenantId: A.tenantId, name: 'Finance' } })).id;
  deptB = (await owner.department.create({ data: { tenantId: B.tenantId, name: 'Finance' } })).id;
  classA = (
    await owner.classification.create({
      data: { tenantId: A.tenantId, name: 'Financial', riskLevel: 'HIGH' },
    })
  ).id;
  vendorA = (
    await owner.vendor.create({
      data: { tenantId: A.tenantId, name: 'Hosting Co', role: 'DATA_PROCESSOR' },
    })
  ).id;
  elementA = (await owner.dataElement.create({ data: { tenantId: A.tenantId, name: 'Email' } })).id;
  elementA2 = (await owner.dataElement.create({ data: { tenantId: A.tenantId, name: 'Phone' } }))
    .id;
  const member = await seedUser(owner, { email: `owner-${randomUUID().slice(0, 8)}@example.test` });
  await seedMembership(owner, A.tenantId, member.id, 'DEPARTMENT_OWNER');
  memberA = { id: member.id, email: member.email };
});

afterAll(async () => {
  await owner.$disconnect();
});

describe('data asset CRUD', () => {
  it('creates, reads, updates and retires an entry, with an audit event for each change', async () => {
    const created = await withTenant(ctxA, (db) =>
      createDataAsset(db, ctxA, actorA(), {
        name: 'Customer CRM',
        asset_type: 'SAAS_SERVICE',
        source: 'Website signup form',
        department_id: deptA,
        owner_user_id: memberA.id,
        classification_id: classA,
        hosting_vendor_id: vendorA,
        storage_location: 'ap-south-1',
        hosting_country_code: 'IN',
        safeguards: 'Encryption at rest; role-based access',
        data_element_ids: [elementA, elementA2],
      }),
    );
    expect(created).toMatchObject({
      name: 'Customer CRM',
      asset_type: 'SAAS_SERVICE',
      status: 'ACTIVE',
      owner_user_id: memberA.id,
      classification_id: classA,
    });
    expect(created.data_element_ids.sort()).toEqual([elementA, elementA2].sort());

    const read = await withTenant(ctxA, (db) => getDataAsset(db, created.id));
    expect(read.id).toBe(created.id);

    const updated = await withTenant(ctxA, (db) =>
      updateDataAsset(db, ctxA, actorA(), created.id, {
        safeguards: null,
        data_element_ids: [elementA],
      }),
    );
    expect(updated.safeguards).toBeNull();
    expect(updated.data_element_ids).toEqual([elementA]);

    const retired = await withTenant(ctxA, (db) =>
      updateDataAsset(db, ctxA, actorA(), created.id, { status: 'RETIRED' }),
    );
    expect(retired.status).toBe('RETIRED');

    const events = await withTenant(ctxA, (db) =>
      db.auditEvent.findMany({
        where: { targetId: created.id },
        orderBy: { seq: 'asc' },
        select: { action: true, metadata: true },
      }),
    );
    expect(events.map((e) => e.action)).toEqual([
      'data_asset.created',
      'data_asset.updated',
      'data_asset.retired',
    ]);
    // Audit rows hold enum values and counts only: never the name, source or safeguards text.
    expect(JSON.stringify(events)).not.toMatch(/Customer CRM|signup|Encryption/);
  });

  it('rejects a duplicate name in the same tenant, but allows it in another', async () => {
    await withTenant(ctxA, (db) =>
      createDataAsset(db, ctxA, actorA(), { name: 'Shared name', asset_type: 'DATABASE' }),
    );
    await expectCode(
      withTenant(ctxA, (db) =>
        createDataAsset(db, ctxA, actorA(), { name: 'Shared name', asset_type: 'DATABASE' }),
      ),
      'conflict',
    );
    await expect(
      withTenant(ctxB, (db) =>
        createDataAsset(db, ctxB, actorB(), { name: 'Shared name', asset_type: 'DATABASE' }),
      ),
    ).resolves.toMatchObject({ name: 'Shared name' });
  });

  it('pages with a cursor and filters by status', async () => {
    const t = await createTestTenant(owner);
    const ctx = await tenantContextFor(t.tenantId);
    for (const n of ['p1', 'p2', 'p3']) {
      await withTenant(ctx, (db) =>
        createDataAsset(db, ctx, { userId: t.adminUserId }, { name: n, asset_type: 'OTHER' }),
      );
    }
    const first = await withTenant(ctx, (db) => listDataAssets(db, { cursor: null, limit: 2 }));
    expect(first.data).toHaveLength(2);
    expect(first.next_cursor).toBe(first.data[1]!.id);
    const second = await withTenant(ctx, (db) =>
      listDataAssets(db, { cursor: first.next_cursor, limit: 2 }),
    );
    expect(second.data).toHaveLength(1);
    expect(second.next_cursor).toBeNull();
    const retired = await withTenant(ctx, (db) =>
      listDataAssets(db, { cursor: null, limit: 10, status: 'RETIRED' }),
    );
    expect(retired.data).toHaveLength(0);
  });
});

describe('tenant isolation', () => {
  it("another tenant cannot read, list or update this tenant's entry (404, not 403)", async () => {
    const asset = await withTenant(ctxA, (db) =>
      createDataAsset(db, ctxA, actorA(), { name: 'Isolated asset', asset_type: 'DATABASE' }),
    );
    await expectCode(
      withTenant(ctxB, (db) => getDataAsset(db, asset.id)),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) => updateDataAsset(db, ctxB, actorB(), asset.id, { name: 'Hijacked' })),
      'not_found',
    );
    const listB = await withTenant(ctxB, (db) => listDataAssets(db, { cursor: null, limit: 100 }));
    expect(listB.data.map((a) => a.id)).not.toContain(asset.id);
    const untouched = await withTenant(ctxA, (db) => getDataAsset(db, asset.id));
    expect(untouched.name).toBe('Isolated asset');
  });

  it("refuses references to another tenant's department, category, vendor, element or member", async () => {
    const base = { name: 'Cross ref', asset_type: 'OTHER' as const };
    await expectCode(
      withTenant(ctxB, (db) =>
        createDataAsset(db, ctxB, actorB(), { ...base, department_id: deptA }),
      ),
      'invalid_reference',
    );
    await expectCode(
      withTenant(ctxB, (db) =>
        createDataAsset(db, ctxB, actorB(), { ...base, classification_id: classA }),
      ),
      'invalid_reference',
    );
    await expectCode(
      withTenant(ctxB, (db) =>
        createDataAsset(db, ctxB, actorB(), { ...base, hosting_vendor_id: vendorA }),
      ),
      'invalid_reference',
    );
    await expectCode(
      withTenant(ctxB, (db) =>
        createDataAsset(db, ctxB, actorB(), { ...base, data_element_ids: [elementA] }),
      ),
      'invalid_reference',
    );
    await expectCode(
      withTenant(ctxB, (db) =>
        createDataAsset(db, ctxB, actorB(), { ...base, owner_user_id: memberA.id }),
      ),
      'invalid_reference',
    );
    // Sanity: B's own department works.
    await expect(
      withTenant(ctxB, (db) =>
        createDataAsset(db, ctxB, actorB(), {
          name: 'B own dept',
          asset_type: 'OTHER',
          department_id: deptB,
        }),
      ),
    ).resolves.toMatchObject({ department_id: deptB });
  });

  it('a revoked member cannot be set as owner', async () => {
    const revoked = await seedUser(owner);
    await seedMembership(owner, A.tenantId, revoked.id, 'DEPARTMENT_OWNER', 'REVOKED');
    await expectCode(
      withTenant(ctxA, (db) =>
        createDataAsset(db, ctxA, actorA(), {
          name: 'Revoked owner',
          asset_type: 'OTHER',
          owner_user_id: revoked.id,
        }),
      ),
      'invalid_reference',
    );
  });
});

describe('CSV import', () => {
  it('imports every row, links elements and resolves names, in one audited step', async () => {
    const csv = [
      'name,asset_type,owner_email,department,category,hosting_vendor,data_elements,hosting_country_code',
      `Billing DB,database,${memberA.email.toUpperCase()},finance,financial,hosting co,Email;Phone,IN`,
      'Paper archive,PAPER_RECORDS,,,,,,',
    ].join('\n');
    const result = await withTenant(ctxA, (db) => importDataAssets(db, ctxA, actorA(), csv));
    expect(result.imported).toBe(2);
    const billing = await withTenant(ctxA, (db) =>
      db.dataAsset.findFirstOrThrow({
        where: { name: 'Billing DB' },
        select: {
          departmentId: true,
          ownerUserId: true,
          classificationId: true,
          hostingVendorId: true,
          elements: { select: { dataElementId: true } },
        },
      }),
    );
    expect(billing).toMatchObject({
      departmentId: deptA,
      ownerUserId: memberA.id,
      classificationId: classA,
      hostingVendorId: vendorA,
    });
    expect(billing.elements.map((e) => e.dataElementId).sort()).toEqual(
      [elementA, elementA2].sort(),
    );
    const audit = await withTenant(ctxA, (db) =>
      db.auditEvent.findFirstOrThrow({
        where: { action: 'data_asset.imported' },
        select: { metadata: true },
      }),
    );
    expect(audit.metadata).toEqual({ row_count: 2, element_link_count: 2 });
  });

  it('is all-or-nothing: one bad row writes nothing and the report carries no cell values', async () => {
    const before = await withTenant(ctxA, (db) => db.dataAsset.count());
    const csv = [
      'name,asset_type,owner_email,department',
      'Good one,DATABASE,,',
      'Bad owner,DATABASE,nobody@example.invalid,',
      'Bad department,DATABASE,,Atlantis',
    ].join('\n');
    const error = await withTenant(ctxA, (db) => importDataAssets(db, ctxA, actorA(), csv)).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(GovernanceError);
    const { code, details } = error as GovernanceError;
    expect(code).toBe('import_rejected');
    expect(details).toEqual({
      errors: [
        { row: 3, column: 'owner_email', code: 'unknown_owner' },
        { row: 4, column: 'department', code: 'unknown_department' },
      ],
    });
    expect(JSON.stringify(details)).not.toMatch(/nobody|Atlantis/);
    expect(await withTenant(ctxA, (db) => db.dataAsset.count())).toBe(before);
  });

  it('rejects names that already exist, case-insensitively, without writing anything', async () => {
    const before = await withTenant(ctxA, (db) => db.dataAsset.count());
    const csv = 'name,asset_type\nnew asset,OTHER\ncustomer crm,OTHER';
    await expect(
      withTenant(ctxA, (db) => importDataAssets(db, ctxA, actorA(), csv)),
    ).rejects.toMatchObject({
      code: 'import_rejected',
      details: { errors: [{ row: 3, column: 'name', code: 'name_exists' }] },
    });
    expect(await withTenant(ctxA, (db) => db.dataAsset.count())).toBe(before);
  });

  it("cannot resolve another tenant's names, so tenant B cannot link to tenant A's records", async () => {
    const csv = 'name,asset_type,department,category\nB import,OTHER,Finance,Financial';
    await expect(
      withTenant(ctxB, (db) => importDataAssets(db, ctxB, actorB(), csv)),
    ).rejects.toMatchObject({
      code: 'import_rejected',
      // "Finance" exists in B (own department); "Financial" exists only in A.
      details: { errors: [{ row: 2, column: 'category', code: 'unknown_category' }] },
    });
  });

  it('a malformed file is rejected as a whole', async () => {
    await expect(
      withTenant(ctxA, (db) => importDataAssets(db, ctxA, actorA(), 'name,asset_type\n"A,OTHER')),
    ).rejects.toMatchObject({
      code: 'import_rejected',
      details: { errors: [{ row: 0, column: null, code: 'malformed_csv' }] },
    });
  });
});
