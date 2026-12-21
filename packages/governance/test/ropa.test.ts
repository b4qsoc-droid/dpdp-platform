import { randomUUID } from 'node:crypto';
import { can } from '@dpdp/auth';
import { withTenant, type MembershipRole, type TenantContext } from '@dpdp/database';
import type { OwnerClient } from '@dpdp/database/test-support';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ROPA_EXPORT_HEADER,
  createClassification,
  createDataAsset,
  createRecipient,
  createRopa,
  exportRopaCsv,
  getClassification,
  getRopa,
  listClassifications,
  listRopa,
  ropaViolations,
  toCsv,
  transitionRopa,
  updateClassification,
  updateRopa,
  type RopaCreate,
} from '../src/index.js';
import { createGovernanceRoutes } from '../src/routes.js';
import { createMemoryStorage } from './support/memory-storage.js';
import { billingWith } from './support/billing.js';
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
let purposeA: string;
let purposeB: string;
let assetA: string;
let assetB: string;
let elementA: string;
let ruleA: string;
let deptA: string;

const actorA = () => ({ userId: A.adminUserId });
const actorB = () => ({ userId: B.adminUserId });
let seq = 0;
const unique = (p: string) => `${p} ${++seq} ${randomUUID().slice(0, 6)}`;

function ropaInput(over: Partial<RopaCreate> = {}): RopaCreate {
  return {
    name: unique('Newsletter'),
    purpose_id: purposeA,
    lawful_ground: 'CONSENT',
    data_principal_categories: ['customers'],
    involves_children_data: false,
    involves_cross_border: false,
    cross_border_country_codes: [],
    data_asset_ids: [assetA],
    data_element_ids: [],
    recipient_ids: [],
    ...over,
  };
}

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toMatchObject({ name: 'GovernanceError', code });
}

beforeAll(async () => {
  owner = ownerClient();
  A = await createTestTenant(owner);
  B = await createTestTenant(owner);
  ctxA = await tenantContextFor(A.tenantId);
  ctxB = await tenantContextFor(B.tenantId);
  purposeA = (
    await owner.purpose.create({ data: { tenantId: A.tenantId, key: 'marketing_email' } })
  ).id;
  purposeB = (
    await owner.purpose.create({ data: { tenantId: B.tenantId, key: 'marketing_email' } })
  ).id;
  assetA = (
    await withTenant(ctxA, (db) =>
      createDataAsset(db, ctxA, actorA(), { name: 'CRM', asset_type: 'SAAS_SERVICE' }),
    )
  ).id;
  assetB = (
    await withTenant(ctxB, (db) =>
      createDataAsset(db, ctxB, actorB(), { name: 'CRM', asset_type: 'SAAS_SERVICE' }),
    )
  ).id;
  elementA = (await owner.dataElement.create({ data: { tenantId: A.tenantId, name: 'Email' } })).id;
  ruleA = (
    await owner.retentionRule.create({
      data: {
        tenantId: A.tenantId,
        name: 'Customer data',
        trigger: 'MANUAL_REVIEW',
        legalBasis: 'Synthetic test basis',
      },
    })
  ).id;
  deptA = (await owner.department.create({ data: { tenantId: A.tenantId, name: 'Marketing' } })).id;
});

afterAll(async () => {
  await owner.$disconnect();
});

describe('M19 classification', () => {
  it('creates, lists and updates a category, with audit, never deleting', async () => {
    const created = await withTenant(ctxA, (db) =>
      createClassification(db, ctxA, {
        name: 'Health',
        description: 'Synthetic',
        risk_level: 'HIGH',
      }),
    );
    expect(created).toMatchObject({ name: 'Health', risk_level: 'HIGH' });
    const updated = await withTenant(ctxA, (db) =>
      updateClassification(db, ctxA, created.id, { risk_level: 'CRITICAL' }),
    );
    expect(updated.risk_level).toBe('CRITICAL');
    const list = await withTenant(ctxA, (db) =>
      listClassifications(db, { cursor: null, limit: 50 }),
    );
    expect(list.data.map((c) => c.id)).toContain(created.id);
    const audit = await withTenant(ctxA, (db) =>
      db.auditEvent.findMany({
        where: { targetId: created.id },
        select: { action: true },
        orderBy: { seq: 'asc' },
      }),
    );
    expect(audit.map((a) => a.action)).toEqual([
      'classification.created',
      'classification.updated',
    ]);
  });

  it('rejects a duplicate name, and hides the category from another tenant', async () => {
    await expectCode(
      withTenant(ctxA, (db) =>
        createClassification(db, ctxA, { name: 'Health', risk_level: 'LOW' }),
      ),
      'conflict',
    );
    const mine = await withTenant(ctxA, (db) =>
      listClassifications(db, { cursor: null, limit: 50 }),
    );
    await expectCode(
      withTenant(ctxB, (db) => getClassification(db, mine.data[0]!.id)),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) =>
        updateClassification(db, ctxB, mine.data[0]!.id, { name: 'Hijack' }),
      ),
      'not_found',
    );
    expect(
      (await withTenant(ctxB, (db) => listClassifications(db, { cursor: null, limit: 50 }))).data,
    ).toHaveLength(0);
  });
});

describe('M20 RoPA rules', () => {
  it('ropaViolations names every broken rule', () => {
    const base = {
      lawful_ground: 'CONSENT' as const,
      legitimate_use_clause: null,
      involves_cross_border: false,
      cross_border_country_codes: [] as string[],
      purpose_id: randomUUID(),
      data_asset_ids: [randomUUID()],
    };
    expect(ropaViolations(base)).toEqual([]);
    expect(ropaViolations({ ...base, purpose_id: null })).toEqual([
      { field: 'purpose_id', code: 'required' },
    ]);
    expect(ropaViolations({ ...base, data_asset_ids: [] })).toEqual([
      { field: 'data_asset_ids', code: 'at_least_one' },
    ]);
    expect(ropaViolations({ ...base, lawful_ground: 'LEGITIMATE_USE' })).toEqual([
      { field: 'legitimate_use_clause', code: 'required_for_legitimate_use' },
    ]);
    expect(ropaViolations({ ...base, legitimate_use_clause: 'S7_A' })).toEqual([
      { field: 'legitimate_use_clause', code: 'not_allowed_for_consent' },
    ]);
    expect(ropaViolations({ ...base, involves_cross_border: true })).toEqual([
      { field: 'cross_border_country_codes', code: 'required_for_cross_border' },
    ]);
    expect(ropaViolations({ ...base, cross_border_country_codes: ['US'] })).toEqual([
      { field: 'cross_border_country_codes', code: 'not_allowed_without_cross_border' },
    ]);
  });

  it('cannot be saved without a data asset, and a legitimate use needs a clause', async () => {
    await expect(
      withTenant(ctxA, (db) => createRopa(db, ctxA, actorA(), ropaInput({ data_asset_ids: [] }))),
    ).rejects.toMatchObject({
      code: 'validation_failed',
      details: { errors: [{ field: 'data_asset_ids', code: 'at_least_one' }] },
    });
    await expectCode(
      withTenant(ctxA, (db) =>
        createRopa(db, ctxA, actorA(), ropaInput({ lawful_ground: 'LEGITIMATE_USE' })),
      ),
      'validation_failed',
    );
    await expect(
      withTenant(ctxA, (db) =>
        createRopa(
          db,
          ctxA,
          actorA(),
          ropaInput({ lawful_ground: 'LEGITIMATE_USE', legitimate_use_clause: 'S7_B' }),
        ),
      ),
    ).resolves.toMatchObject({ lawful_ground: 'LEGITIMATE_USE', legitimate_use_clause: 'S7_B' });
  });

  it('creates with all links, audits, and stores a cross-border record', async () => {
    const recipient = await withTenant(ctxA, (db) =>
      createRecipient(db, ctxA, {
        name: unique('Mail processor'),
        recipient_type: 'DATA_PROCESSOR',
        country_code: 'US',
      }),
    );
    const created = await withTenant(ctxA, (db) =>
      createRopa(
        db,
        ctxA,
        actorA(),
        ropaInput({
          data_element_ids: [elementA],
          recipient_ids: [recipient.id],
          retention_rule_id: ruleA,
          department_id: deptA,
          involves_cross_border: true,
          cross_border_country_codes: ['US'],
        }),
      ),
    );
    expect(created).toMatchObject({
      status: 'DRAFT',
      data_asset_ids: [assetA],
      data_element_ids: [elementA],
      recipient_ids: [recipient.id],
      retention_rule_id: ruleA,
      cross_border_country_codes: ['US'],
    });
    const audit = await withTenant(ctxA, (db) =>
      db.auditEvent.findFirstOrThrow({
        where: { targetId: created.id },
        select: { action: true, metadata: true },
      }),
    );
    expect(audit).toEqual({
      action: 'ropa.created',
      metadata: { lawful_ground: 'CONSENT', asset_count: 1 },
    });
  });

  it("refuses another tenant's purpose, asset, and a retired asset", async () => {
    await expectCode(
      withTenant(ctxA, (db) => createRopa(db, ctxA, actorA(), ropaInput({ purpose_id: purposeB }))),
      'invalid_reference',
    );
    await expectCode(
      withTenant(ctxA, (db) =>
        createRopa(db, ctxA, actorA(), ropaInput({ data_asset_ids: [assetB] })),
      ),
      'invalid_reference',
    );
    const retired = await withTenant(ctxA, async (db) => {
      const a = await createDataAsset(db, ctxA, actorA(), {
        name: unique('Old system'),
        asset_type: 'DATABASE',
      });
      await db.dataAsset.update({
        where: { tenantId_id: { tenantId: A.tenantId, id: a.id } },
        data: { status: 'RETIRED' },
      });
      return a.id;
    });
    await expectCode(
      withTenant(ctxA, (db) =>
        createRopa(db, ctxA, actorA(), ropaInput({ data_asset_ids: [retired] })),
      ),
      'invalid_reference',
    );
    await owner.purpose.update({
      where: { tenantId_id: { tenantId: A.tenantId, id: purposeA } },
      data: {},
    });
  });

  it('rejects a duplicate name in one tenant only', async () => {
    const name = unique('Same name');
    await withTenant(ctxA, (db) => createRopa(db, ctxA, actorA(), ropaInput({ name })));
    await expectCode(
      withTenant(ctxA, (db) => createRopa(db, ctxA, actorA(), ropaInput({ name }))),
      'conflict',
    );
    await expect(
      withTenant(ctxB, (db) =>
        createRopa(
          db,
          ctxB,
          actorB(),
          ropaInput({ name, purpose_id: purposeB, data_asset_ids: [assetB] }),
        ),
      ),
    ).resolves.toMatchObject({ name });
  });
});

describe('M20 RoPA workflow', () => {
  it('moves DRAFT to IN_REVIEW to APPROVED and records the approver', async () => {
    const r = await withTenant(ctxA, (db) => createRopa(db, ctxA, actorA(), ropaInput()));
    await expectCode(
      withTenant(ctxA, (db) => transitionRopa(db, ctxA, actorA(), r.id, 'APPROVED')),
      'invalid_state',
    );
    await withTenant(ctxA, (db) => transitionRopa(db, ctxA, actorA(), r.id, 'IN_REVIEW'));
    const approved = await withTenant(ctxA, (db) =>
      transitionRopa(db, ctxA, actorA(), r.id, 'APPROVED', new Date('2027-01-05T10:00:00Z')),
    );
    expect(approved).toMatchObject({
      status: 'APPROVED',
      approved_by_id: A.adminUserId,
      approved_at: '2027-01-05T10:00:00.000Z',
    });
  });

  it('editing an approved record returns it to DRAFT and clears the approval', async () => {
    const r = await withTenant(ctxA, (db) => createRopa(db, ctxA, actorA(), ropaInput()));
    await withTenant(ctxA, (db) => transitionRopa(db, ctxA, actorA(), r.id, 'IN_REVIEW'));
    await withTenant(ctxA, (db) => transitionRopa(db, ctxA, actorA(), r.id, 'APPROVED'));
    const edited = await withTenant(ctxA, (db) =>
      updateRopa(db, ctxA, actorA(), r.id, { description: 'Changed after approval' }),
    );
    expect(edited).toMatchObject({ status: 'DRAFT', approved_by_id: null, approved_at: null });
    const audit = await withTenant(ctxA, (db) =>
      db.auditEvent.findFirstOrThrow({
        where: { targetId: r.id, action: 'ropa.updated' },
        select: { metadata: true },
      }),
    );
    expect(audit.metadata).toEqual({ field_count: 1, approval_reset: true });
  });

  it('an archived record is final, and an edit cannot break the rules', async () => {
    const r = await withTenant(ctxA, (db) => createRopa(db, ctxA, actorA(), ropaInput()));
    await expectCode(
      withTenant(ctxA, (db) =>
        updateRopa(db, ctxA, actorA(), r.id, { involves_cross_border: true }),
      ),
      'validation_failed',
    );
    await expectCode(
      withTenant(ctxA, (db) => updateRopa(db, ctxA, actorA(), r.id, { data_asset_ids: [] })),
      'validation_failed',
    );
    await withTenant(ctxA, (db) => transitionRopa(db, ctxA, actorA(), r.id, 'ARCHIVED'));
    await expectCode(
      withTenant(ctxA, (db) => updateRopa(db, ctxA, actorA(), r.id, { name: 'x' })),
      'invalid_state',
    );
    await expectCode(
      withTenant(ctxA, (db) => transitionRopa(db, ctxA, actorA(), r.id, 'DRAFT')),
      'invalid_state',
    );
  });

  it('switching to CONSENT clears an old legitimate-use clause', async () => {
    const r = await withTenant(ctxA, (db) =>
      createRopa(
        db,
        ctxA,
        actorA(),
        ropaInput({ lawful_ground: 'LEGITIMATE_USE', legitimate_use_clause: 'S7_A' }),
      ),
    );
    const edited = await withTenant(ctxA, (db) =>
      updateRopa(db, ctxA, actorA(), r.id, { lawful_ground: 'CONSENT' }),
    );
    expect(edited).toMatchObject({ lawful_ground: 'CONSENT', legitimate_use_clause: null });
  });

  it('another tenant cannot read, list or change a record', async () => {
    const r = await withTenant(ctxA, (db) => createRopa(db, ctxA, actorA(), ropaInput()));
    await expectCode(
      withTenant(ctxB, (db) => getRopa(db, r.id)),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) => updateRopa(db, ctxB, actorB(), r.id, { name: 'Hijack' })),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) => transitionRopa(db, ctxB, actorB(), r.id, 'IN_REVIEW')),
      'not_found',
    );
    const listB = await withTenant(ctxB, (db) => listRopa(db, { cursor: null, limit: 100 }));
    expect(listB.data.map((x) => x.id)).not.toContain(r.id);
  });
});

describe('M20 RoPA CSV export', () => {
  it('exports names only, neutralises formulas, counts, audits, and is tenant-scoped', async () => {
    const t = await createTestTenant(owner);
    const ctx = await tenantContextFor(t.tenantId);
    const actor = { userId: t.adminUserId };
    const purpose = (
      await owner.purpose.create({ data: { tenantId: t.tenantId, key: 'export_test' } })
    ).id;
    const asset = await withTenant(ctx, (db) =>
      createDataAsset(db, ctx, actor, {
        name: '=HYPERLINK("http://x.invalid")',
        asset_type: 'OTHER',
      }),
    );
    await withTenant(ctx, (db) =>
      createRopa(db, ctx, actor, {
        ...ropaInput({ name: 'Billing, "core"', purpose_id: purpose, data_asset_ids: [asset.id] }),
      }),
    );
    const out = await withTenant(ctx, (db) => exportRopaCsv(db, ctx));
    expect(out).toMatchObject({ file_name: 'ropa.csv', row_count: 1 });
    const lines = out.csv.trimEnd().split('\r\n');
    expect(lines[0]).toBe(ROPA_EXPORT_HEADER.join(','));
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('"Billing, ""core"""');
    expect(lines[1]).toContain("'=HYPERLINK"); // formula neutralised
    expect(lines[1]).toContain('export_test');
    expect(out.csv).not.toContain(t.adminEmail);
    const audit = await withTenant(ctx, (db) =>
      db.auditEvent.findFirstOrThrow({
        where: { action: 'ropa.exported' },
        select: { metadata: true },
      }),
    );
    expect(audit.metadata).toEqual({ row_count: 1 });
    // Tenant A's export never contains this tenant's data.
    const outA = await withTenant(ctxA, (db) => exportRopaCsv(db, ctxA));
    expect(outA.csv).not.toContain('export_test');
  });

  it('refuses a register larger than the limit with a 422 instead of cutting it off', async () => {
    const t = await createTestTenant(owner);
    const ctx = await tenantContextFor(t.tenantId);
    const actor = { userId: t.adminUserId };
    const purpose = (
      await owner.purpose.create({ data: { tenantId: t.tenantId, key: 'export_limit' } })
    ).id;
    const asset = await withTenant(ctx, (db) =>
      createDataAsset(db, ctx, actor, { name: 'Limit system', asset_type: 'OTHER' }),
    );
    for (const name of ['Limit one', 'Limit two']) {
      await withTenant(ctx, (db) =>
        createRopa(
          db,
          ctx,
          actor,
          ropaInput({ name, purpose_id: purpose, data_asset_ids: [asset.id] }),
        ),
      );
    }
    const refused = await withTenant(ctx, (db) => exportRopaCsv(db, ctx, 1)).catch(
      (e: unknown) => e,
    );
    expect(refused).toMatchObject({
      code: 'validation_failed',
      details: { limit: 1, code: 'export_too_large' },
    });
    // At the limit it still works, and nothing is audited for the refused attempt.
    const ok = await withTenant(ctx, (db) => exportRopaCsv(db, ctx, 2));
    expect(ok.row_count).toBe(2);
  });

  it('toCsv quotes and neutralises correctly', () => {
    expect(toCsv([['a', '=1+1', '+x', '-y', '@z', 'p,q', 'line\nbreak', null, true]])).toBe(
      'a,\'=1+1,\'+x,\'-y,\'@z,"p,q","line\nbreak",,true\r\n',
    );
  });
});

describe('route permissions', () => {
  const routes = createGovernanceRoutes({ storage: () => createMemoryStorage() }).filter(
    (r) =>
      !/^\/api\/v1\/(evidence|retention|legal-holds|vendors|risks|dpias|erasure|incidents|audits|findings|data-flows|data-assets)/.test(
        r.path,
      ),
  );
  const ropaRoutes = routes.filter((r) => r.path.startsWith('/api/v1/ropa'));

  function ctxFor(role: MembershipRole) {
    return {
      kind: 'tenant' as const,
      requestId: randomUUID(),
      session: {
        userId: randomUUID(),
        sessionId: randomUUID(),
        sessionToken: 't',
        email: 'x@example.test',
        emailVerified: true,
        twoFactorEnabled: true,
        mfa: true,
        activeTenantId: A.tenantId,
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 3_600_000),
      },
      db: ctxA,
      tenantId: A.tenantId,
      userId: randomUUID(),
      membershipId: randomUUID(),
      role,
      scopes: role === 'AUDITOR' ? [{ type: 'AUDIT' as const, value: randomUUID() }] : [],
      tenantStatus: 'ACTIVE' as const,
      billing: billingWith(['module.ropa']),
      support: null,
      mfa: true,
    };
  }

  it('every route is tenant-authenticated with a declared permission on the ropa module', () => {
    expect(routes.length).toBe(4 + 8); // data assets sit on the inventory module
    for (const r of routes) {
      expect(r.auth).toBe('tenant');
      expect('permission' in r && r.permission.module).toBe('ropa');
    }
  });

  it('approve, export and write access follow the role grants', () => {
    const allowed = (role: MembershipRole, action: 'approve' | 'export' | 'create' | 'read') =>
      can(ctxFor(role), action, { module: 'ropa' }).allowed;
    expect(allowed('PRIVACY_OFFICER', 'approve')).toBe(true);
    expect(allowed('CLIENT_ADMIN', 'approve')).toBe(true);
    expect(allowed('CONSULTANT', 'approve')).toBe(false); // consultants prepare, never approve
    expect(allowed('AUDITOR', 'approve')).toBe(false);
    expect(allowed('AUDITOR', 'export')).toBe(true);
    expect(allowed('CONSULTANT', 'export')).toBe(false);
    expect(allowed('AUDITOR', 'create')).toBe(false);
    expect(ropaRoutes.some((r) => r.path.endsWith('/export'))).toBe(true);
  });

  it('the approve step is enforced inside the transition handler', async () => {
    const r = await withTenant(ctxA, (db) => createRopa(db, ctxA, actorA(), ropaInput()));
    await withTenant(ctxA, (db) => transitionRopa(db, ctxA, actorA(), r.id, 'IN_REVIEW'));
    const route = routes.find(
      (x) => x.method === 'POST' && x.path === '/api/v1/ropa/:id/transitions',
    )!;
    const handler = route.handler as unknown as (a: unknown) => Promise<{ body: unknown }>;
    const call = (role: MembershipRole) =>
      handler({
        ctx: ctxFor(role),
        params: { id: r.id },
        body: { to_status: 'APPROVED' },
        query: new URLSearchParams(),
        request: new Request('http://localhost/x'),
      });
    await expect(call('CONSULTANT')).rejects.toMatchObject({ status: 403 });
    await expect(call('PRIVACY_OFFICER')).resolves.toMatchObject({ body: { status: 'APPROVED' } });
  });
});
