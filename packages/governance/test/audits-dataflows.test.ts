import { randomUUID } from 'node:crypto';
import { can } from '@dpdp/auth';
import { withTenant, type MembershipRole, type TenantContext } from '@dpdp/database';
import { seedMembership, seedUser, type OwnerClient } from '@dpdp/database/test-support';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DATA_FLOW_EXPORT_HEADER,
  auditCreateSchema,
  createAudit,
  createDataAsset,
  createDataFlow,
  createFinding,
  createRecipient,
  deleteDataFlow,
  exportDataFlowsCsv,
  flowViolations,
  getAudit,
  getDataFlow,
  getFinding,
  listAudits,
  listDataFlows,
  listFindings,
  recordRetest,
  transitionAudit,
  transitionFinding,
  updateAudit,
  updateDataFlow,
  updateFinding,
  type DataFlowCreate,
} from '../src/index.js';
import { createGovernanceRoutes } from '../src/routes.js';
import {
  createTestTenant,
  ownerClient,
  tenantContextFor,
  type TestTenant,
} from './support/fixtures.js';
import { createMemoryStorage } from './support/memory-storage.js';
import { billingWith } from './support/billing.js';

const T0 = new Date('2027-01-05T10:00:00.000Z');
const FUTURE = '2027-06-01T00:00:00.000Z';

let owner: OwnerClient;
let A: TestTenant;
let B: TestTenant;
let ctxA: TenantContext;
let ctxB: TenantContext;
let ownerMemberId: string;
const admin = () => ({ userId: A.adminUserId });
const adminB = () => ({ userId: B.adminUserId });
let n = 0;
const unique = (p: string) => `${p} ${++n} ${randomUUID().slice(0, 6)}`;

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toMatchObject({ name: 'GovernanceError', code });
}

const newAudit = () =>
  withTenant(ctxA, (db) =>
    createAudit(db, ctxA, admin(), { title: unique('Annual review'), audit_type: 'INTERNAL' }),
  );
const newFinding = (auditId: string | null, over: Record<string, unknown> = {}) =>
  withTenant(ctxA, (db) =>
    createFinding(db, ctxA, admin(), {
      title: unique('Finding'),
      description: 'Synthetic: access reviews are not performed',
      severity: 'MEDIUM',
      ...(auditId ? { audit_id: auditId } : {}),
      ...over,
    }),
  );
const asset = (ctx = ctxA, who = admin()) =>
  withTenant(ctx, (db) =>
    createDataAsset(db, ctx, who, { name: unique('System'), asset_type: 'DATABASE' }),
  );

beforeAll(async () => {
  owner = ownerClient();
  A = await createTestTenant(owner);
  B = await createTestTenant(owner);
  ctxA = await tenantContextFor(A.tenantId);
  ctxB = await tenantContextFor(B.tenantId);
  const m = await seedUser(owner);
  await seedMembership(owner, A.tenantId, m.id, 'DEPARTMENT_OWNER');
  ownerMemberId = m.id;
});

afterAll(async () => {
  await owner.$disconnect();
});

describe('M30 audits', () => {
  it('plans an audit; SDF audits and the lead auditor name are not settable', async () => {
    const a = await newAudit();
    expect(a).toMatchObject({ status: 'PLANNED', audit_type: 'INTERNAL', finding_counts: {} });
    expect(auditCreateSchema.safeParse({ title: 'x', audit_type: 'SDF_INDEPENDENT' }).success).toBe(
      false,
    );
    expect(
      auditCreateSchema.safeParse({
        title: 'x',
        audit_type: 'EXTERNAL',
        lead_auditor_name: 'Someone',
      }).success,
    ).toBe(false);
    expect(
      auditCreateSchema.safeParse({
        title: 'x',
        audit_type: 'INTERNAL',
        starts_at: '2027-02-01T00:00:00.000Z',
        ends_at: '2027-01-01T00:00:00.000Z',
      }).success,
    ).toBe(false);
    const audit = await withTenant(ctxA, (db) =>
      db.auditEvent.findFirstOrThrow({
        where: { targetId: a.id },
        select: { action: true, metadata: true },
      }),
    );
    expect(audit).toEqual({ action: 'audit.created', metadata: { audit_type: 'INTERNAL' } });
  });

  it('follows its status flow; closing is final and stops edits and new findings', async () => {
    const a = await newAudit();
    await expectCode(
      withTenant(ctxA, (db) => transitionAudit(db, ctxA, a.id, 'CLOSED')),
      'invalid_state',
    );
    for (const to of ['FIELDWORK', 'REPORTING', 'FIELDWORK', 'REPORTING', 'CLOSED'] as const) {
      expect((await withTenant(ctxA, (db) => transitionAudit(db, ctxA, a.id, to))).status).toBe(to);
    }
    await expectCode(
      withTenant(ctxA, (db) => transitionAudit(db, ctxA, a.id, 'FIELDWORK')),
      'invalid_state',
    );
    await expectCode(
      withTenant(ctxA, (db) => updateAudit(db, ctxA, a.id, { title: 'x' })),
      'invalid_state',
    );
    await expectCode(newFinding(a.id), 'invalid_state');
  });

  it('an edit cannot put the end before the start', async () => {
    const a = await withTenant(ctxA, (db) =>
      createAudit(db, ctxA, admin(), {
        title: unique('Dated'),
        audit_type: 'EXTERNAL',
        starts_at: '2027-03-01T00:00:00.000Z',
      }),
    );
    await expect(
      withTenant(ctxA, (db) =>
        updateAudit(db, ctxA, a.id, { ends_at: '2027-02-01T00:00:00.000Z' }),
      ),
    ).rejects.toMatchObject({
      code: 'validation_failed',
      details: { errors: [{ code: 'before_starts_at' }] },
    });
  });
});

describe('M30 findings: remediation then retest', () => {
  it('needs a parent, and refuses an audit from another tenant', async () => {
    await expectCode(newFinding(null), 'validation_failed');
    const bAudit = await withTenant(ctxB, (db) =>
      createAudit(db, ctxB, adminB(), { title: unique('B audit'), audit_type: 'INTERNAL' }),
    );
    await expectCode(newFinding(bAudit.id), 'invalid_reference');
  });

  it('runs open, remediation, retest, closed with the gates in place, and counts per status', async () => {
    const a = await newAudit();
    const f = await newFinding(a.id);
    expect(f).toMatchObject({ status: 'OPEN', retest_result: null });
    await expect(
      withTenant(ctxA, (db) => transitionFinding(db, ctxA, admin(), f.id, 'REMEDIATION')),
    ).rejects.toMatchObject({
      details: {
        errors: [{ field: 'remediation_plan' }, { field: 'owner_user_id' }, { field: 'due_at' }],
      },
    });
    await expectCode(
      withTenant(ctxA, (db) => transitionFinding(db, ctxA, admin(), f.id, 'CLOSED')),
      'invalid_state',
    );
    await withTenant(ctxA, (db) =>
      updateFinding(db, ctxA, f.id, {
        remediation_plan: 'Run quarterly access reviews',
        owner_user_id: ownerMemberId,
        due_at: FUTURE,
      }),
    );
    await withTenant(ctxA, (db) => transitionFinding(db, ctxA, admin(), f.id, 'REMEDIATION'));
    expect((await withTenant(ctxA, (db) => getAudit(db, a.id))).finding_counts).toEqual({
      REMEDIATION: 1,
    });
    await expectCode(
      withTenant(ctxA, (db) => recordRetest(db, ctxA, f.id, 'PASSED', T0)),
      'invalid_state',
    ); // not in RETEST yet
    await withTenant(ctxA, (db) => transitionFinding(db, ctxA, admin(), f.id, 'RETEST'));
    await expect(
      withTenant(ctxA, (db) => transitionFinding(db, ctxA, admin(), f.id, 'CLOSED')),
    ).rejects.toMatchObject({ details: { errors: [{ code: 'passed_retest_required' }] } });
    const passed = await withTenant(ctxA, (db) => recordRetest(db, ctxA, f.id, 'PASSED', T0));
    expect(passed).toMatchObject({
      status: 'RETEST',
      retest_result: 'PASSED',
      retested_at: T0.toISOString(),
    });
    const closed = await withTenant(ctxA, (db) =>
      transitionFinding(db, ctxA, admin(), f.id, 'CLOSED', T0),
    );
    expect(closed).toMatchObject({
      status: 'CLOSED',
      closed_by_id: A.adminUserId,
      closed_at: T0.toISOString(),
    });
    await expectCode(
      withTenant(ctxA, (db) => updateFinding(db, ctxA, f.id, { title: 'x' })),
      'invalid_state',
    );
    await expectCode(
      withTenant(ctxA, (db) => transitionFinding(db, ctxA, admin(), f.id, 'REMEDIATION')),
      'invalid_state',
    );
    expect((await withTenant(ctxA, (db) => getAudit(db, a.id))).finding_counts).toEqual({
      CLOSED: 1,
    });
  });

  it('a failed retest sends it back to remediation, and an old pass cannot close a new retest', async () => {
    const f = await newFinding(null, {
      control_id: undefined,
      assessment_id: undefined,
      audit_id: (await newAudit()).id,
      remediation_plan: 'Fix it',
      owner_user_id: ownerMemberId,
      due_at: FUTURE,
    });
    await withTenant(ctxA, (db) => transitionFinding(db, ctxA, admin(), f.id, 'REMEDIATION'));
    await withTenant(ctxA, (db) => transitionFinding(db, ctxA, admin(), f.id, 'RETEST'));
    const failed = await withTenant(ctxA, (db) => recordRetest(db, ctxA, f.id, 'FAILED', T0));
    expect(failed).toMatchObject({ status: 'REMEDIATION', retest_result: 'FAILED' });
    await withTenant(ctxA, (db) => transitionFinding(db, ctxA, admin(), f.id, 'RETEST'));
    expect(await withTenant(ctxA, (db) => getFinding(db, f.id))).toMatchObject({
      retest_result: null,
      retested_at: null,
    }); // cleared on entering RETEST
    await withTenant(ctxA, (db) => recordRetest(db, ctxA, f.id, 'PASSED', T0));
    // Sent back by hand and retested again: the earlier pass is gone.
    await withTenant(ctxA, (db) => transitionFinding(db, ctxA, admin(), f.id, 'REMEDIATION'));
    await withTenant(ctxA, (db) => transitionFinding(db, ctxA, admin(), f.id, 'RETEST'));
    await expect(
      withTenant(ctxA, (db) => transitionFinding(db, ctxA, admin(), f.id, 'CLOSED')),
    ).rejects.toMatchObject({ details: { errors: [{ code: 'passed_retest_required' }] } });
  });

  it('accepting the risk needs a written plan, is final, and records who and when', async () => {
    const f = await newFinding(null, { audit_id: (await newAudit()).id });
    await expect(
      withTenant(ctxA, (db) => transitionFinding(db, ctxA, admin(), f.id, 'RISK_ACCEPTED')),
    ).rejects.toMatchObject({
      details: { errors: [{ field: 'remediation_plan', code: 'required' }] },
    });
    await withTenant(ctxA, (db) =>
      updateFinding(db, ctxA, f.id, {
        remediation_plan: 'Accepted: low exposure, reviewed yearly',
      }),
    );
    const accepted = await withTenant(ctxA, (db) =>
      transitionFinding(db, ctxA, admin(), f.id, 'RISK_ACCEPTED', T0),
    );
    expect(accepted).toMatchObject({
      status: 'RISK_ACCEPTED',
      closed_by_id: A.adminUserId,
      closed_at: T0.toISOString(),
    });
    await expectCode(
      withTenant(ctxA, (db) => transitionFinding(db, ctxA, admin(), f.id, 'REMEDIATION')),
      'invalid_state',
    );
    const audit = await withTenant(ctxA, (db) =>
      db.auditEvent.findMany({ where: { targetId: f.id }, select: { metadata: true } }),
    );
    expect(JSON.stringify(audit)).not.toMatch(/access reviews|Accepted: low exposure/);
  });

  it("another tenant cannot read, edit or move this tenant's audit and findings", async () => {
    const a = await newAudit();
    const f = await newFinding(a.id);
    await expectCode(
      withTenant(ctxB, (db) => getAudit(db, a.id)),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) => updateAudit(db, ctxB, a.id, { title: 'x' })),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) => transitionAudit(db, ctxB, a.id, 'FIELDWORK')),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) => getFinding(db, f.id)),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) => transitionFinding(db, ctxB, adminB(), f.id, 'REMEDIATION')),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) => recordRetest(db, ctxB, f.id, 'PASSED')),
      'not_found',
    );
    expect(
      (await withTenant(ctxB, (db) => listFindings(db, { cursor: null, limit: 100 }))).data.map(
        (x) => x.id,
      ),
    ).not.toContain(f.id);
    expect(
      (await withTenant(ctxB, (db) => listAudits(db, { cursor: null, limit: 100 }))).data.map(
        (x) => x.id,
      ),
    ).not.toContain(a.id);
  });

  it('a scoped list shows only the audits an auditor is assigned to', async () => {
    const a1 = await newAudit();
    const a2 = await newAudit();
    const f1 = await newFinding(a1.id);
    const f2 = await newFinding(a2.id);
    const audits = await withTenant(ctxA, (db) =>
      listAudits(db, { cursor: null, limit: 100, onlyIds: [a1.id] }),
    );
    expect(audits.data.map((x) => x.id)).toEqual([a1.id]);
    const findings = await withTenant(ctxA, (db) =>
      listFindings(db, { cursor: null, limit: 100, onlyAuditIds: [a1.id] }),
    );
    expect(findings.data.map((x) => x.id)).toEqual([f1.id]);
    expect(findings.data.map((x) => x.id)).not.toContain(f2.id);
    const narrowed = await withTenant(ctxA, (db) =>
      listFindings(db, { cursor: null, limit: 100, onlyAuditIds: [a1.id], auditId: a2.id }),
    );
    expect(narrowed.data).toEqual([]);
  });
});

describe('M21 data mapping', () => {
  const flow = (over: Partial<DataFlowCreate>): DataFlowCreate => ({
    source_asset_id: randomUUID(),
    data_description: 'Order history',
    is_cross_border: false,
    ...over,
  });

  it('flowViolations names every broken rule', () => {
    const src = randomUUID();
    const ok = { source_asset_id: src, destination_asset_id: randomUUID(), is_cross_border: false };
    expect(flowViolations(ok)).toEqual([]);
    expect(flowViolations({ ...ok, destination_asset_id: null })).toEqual([
      { field: 'destination_asset_id', code: 'exactly_one_destination' },
    ]);
    expect(flowViolations({ ...ok, recipient_id: randomUUID() })).toEqual([
      { field: 'destination_asset_id', code: 'exactly_one_destination' },
    ]);
    expect(flowViolations({ ...ok, destination_asset_id: src })).toEqual([
      { field: 'destination_asset_id', code: 'same_as_source' },
    ]);
    expect(flowViolations({ ...ok, is_cross_border: true })).toEqual([
      { field: 'destination_country_code', code: 'required_for_cross_border' },
    ]);
    expect(flowViolations({ ...ok, destination_country_code: 'US' })).toEqual([
      { field: 'destination_country_code', code: 'not_allowed_without_cross_border' },
    ]);
  });

  it('maps system to system and system to recipient, filters, edits and deletes with audit', async () => {
    const [crm, warehouse] = [await asset(), await asset()];
    const recipient = await withTenant(ctxA, (db) =>
      createRecipient(db, ctxA, {
        name: unique('Mail processor'),
        recipient_type: 'DATA_PROCESSOR',
        country_code: 'US',
      }),
    );
    const f1 = await withTenant(ctxA, (db) =>
      createDataFlow(
        db,
        ctxA,
        flow({
          source_asset_id: crm.id,
          destination_asset_id: warehouse.id,
          transfer_method: 'API',
        }),
      ),
    );
    const f2 = await withTenant(ctxA, (db) =>
      createDataFlow(
        db,
        ctxA,
        flow({
          source_asset_id: crm.id,
          recipient_id: recipient.id,
          is_cross_border: true,
          destination_country_code: 'US',
          frequency: 'Daily',
        }),
      ),
    );
    expect(f1).toMatchObject({
      destination_asset_id: warehouse.id,
      recipient_id: null,
      is_cross_border: false,
    });
    expect(f2).toMatchObject({ recipient_id: recipient.id, destination_country_code: 'US' });

    const byAsset = await withTenant(ctxA, (db) =>
      listDataFlows(db, { cursor: null, limit: 50, assetId: warehouse.id }),
    );
    expect(byAsset.data.map((x) => x.id)).toEqual([f1.id]);
    expect(
      (
        await withTenant(ctxA, (db) =>
          listDataFlows(db, { cursor: null, limit: 50, recipientId: recipient.id }),
        )
      ).data.map((x) => x.id),
    ).toEqual([f2.id]);
    const cross = await withTenant(ctxA, (db) =>
      listDataFlows(db, { cursor: null, limit: 100, crossBorder: true }),
    );
    expect(cross.data.map((x) => x.id)).toContain(f2.id);
    expect(cross.data.map((x) => x.id)).not.toContain(f1.id);

    // An edit is checked against the stored flow: dropping the country of a cross-border flow fails.
    await expect(
      withTenant(ctxA, (db) => updateDataFlow(db, ctxA, f2.id, { destination_country_code: null })),
    ).rejects.toMatchObject({
      code: 'validation_failed',
      details: { errors: [{ code: 'required_for_cross_border' }] },
    });
    expect(
      (
        await withTenant(ctxA, (db) =>
          updateDataFlow(db, ctxA, f2.id, {
            is_cross_border: false,
            destination_country_code: null,
          }),
        )
      ).is_cross_border,
    ).toBe(false);

    await withTenant(ctxA, (db) => deleteDataFlow(db, ctxA, f1.id));
    await expectCode(
      withTenant(ctxA, (db) => getDataFlow(db, f1.id)),
      'not_found',
    );
    const audit = await withTenant(ctxA, (db) =>
      db.auditEvent.findMany({
        where: { targetId: f1.id },
        orderBy: { seq: 'asc' },
        select: { action: true },
      }),
    );
    expect(audit.map((x) => x.action)).toEqual(['data_flow.created', 'data_flow.deleted']);
  });

  it('refuses a flow with no or two destinations, a retired system, and records of another tenant', async () => {
    const [a, b] = [await asset(), await asset()];
    const recipient = await withTenant(ctxA, (db) =>
      createRecipient(db, ctxA, { name: unique('R'), recipient_type: 'OTHER' }),
    );
    await expectCode(
      withTenant(ctxA, (db) => createDataFlow(db, ctxA, flow({ source_asset_id: a.id }))),
      'validation_failed',
    );
    await expectCode(
      withTenant(ctxA, (db) =>
        createDataFlow(
          db,
          ctxA,
          flow({ source_asset_id: a.id, destination_asset_id: b.id, recipient_id: recipient.id }),
        ),
      ),
      'validation_failed',
    );
    await expectCode(
      withTenant(ctxA, (db) =>
        createDataFlow(db, ctxA, flow({ source_asset_id: a.id, destination_asset_id: a.id })),
      ),
      'validation_failed',
    );
    await withTenant(ctxA, (db) =>
      db.dataAsset.update({
        where: { tenantId_id: { tenantId: A.tenantId, id: b.id } },
        data: { status: 'RETIRED' },
      }),
    );
    await expectCode(
      withTenant(ctxA, (db) =>
        createDataFlow(db, ctxA, flow({ source_asset_id: a.id, destination_asset_id: b.id })),
      ),
      'invalid_reference',
    );
    const bAsset = await asset(ctxB, adminB());
    await expectCode(
      withTenant(ctxA, (db) =>
        createDataFlow(db, ctxA, flow({ source_asset_id: a.id, destination_asset_id: bAsset.id })),
      ),
      'invalid_reference',
    );
    await expectCode(
      withTenant(ctxB, (db) =>
        createDataFlow(db, ctxB, flow({ source_asset_id: bAsset.id, destination_asset_id: a.id })),
      ),
      'invalid_reference',
    );
  });

  it("another tenant cannot read, edit or delete this tenant's flow", async () => {
    const [a, b] = [await asset(), await asset()];
    const f = await withTenant(ctxA, (db) =>
      createDataFlow(db, ctxA, flow({ source_asset_id: a.id, destination_asset_id: b.id })),
    );
    await expectCode(
      withTenant(ctxB, (db) => getDataFlow(db, f.id)),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) => updateDataFlow(db, ctxB, f.id, { frequency: 'x' })),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) => deleteDataFlow(db, ctxB, f.id)),
      'not_found',
    );
    expect(
      (await withTenant(ctxB, (db) => listDataFlows(db, { cursor: null, limit: 100 }))).data.map(
        (x) => x.id,
      ),
    ).not.toContain(f.id);
  });

  it('exports names only, neutralises formulas, counts, audits and stays tenant-scoped', async () => {
    const t = await createTestTenant(owner);
    const ctx = await tenantContextFor(t.tenantId);
    const who = { userId: t.adminUserId };
    const [src, dst] = [
      await asset(ctx, who),
      await withTenant(ctx, (db) =>
        createDataAsset(db, ctx, who, {
          name: '=HYPERLINK("http://x.invalid")',
          asset_type: 'OTHER',
        }),
      ),
    ];
    await withTenant(ctx, (db) =>
      createDataFlow(db, ctx, {
        source_asset_id: src.id,
        destination_asset_id: dst.id,
        data_description: 'Order history, "monthly"',
        is_cross_border: false,
      }),
    );
    const out = await withTenant(ctx, (db) => exportDataFlowsCsv(db, ctx));
    expect(out).toMatchObject({ file_name: 'data-flows.csv', row_count: 1 });
    const lines = out.csv.trimEnd().split('\r\n');
    expect(lines[0]).toBe(DATA_FLOW_EXPORT_HEADER.join(','));
    expect(lines[1]).toContain("'=HYPERLINK"); // formula neutralised
    expect(lines[1]).toContain('"Order history, ""monthly"""');
    expect(out.csv).not.toContain(t.adminEmail);
    const audit = await withTenant(ctx, (db) =>
      db.auditEvent.findFirstOrThrow({
        where: { action: 'data_flow.exported' },
        select: { metadata: true },
      }),
    );
    expect(audit.metadata).toEqual({ row_count: 1 });
    expect((await withTenant(ctxB, (db) => exportDataFlowsCsv(db, ctxB))).csv).not.toContain(
      'HYPERLINK',
    );
  });

  it('refuses to export more than the limit (422 export_too_large) instead of cutting the file off', async () => {
    const t = await createTestTenant(owner);
    const ctx = await tenantContextFor(t.tenantId);
    const who = { userId: t.adminUserId };
    const src = await asset(ctx, who);
    const dst = await asset(ctx, who);
    for (const description of ['Limit flow one', 'Limit flow two']) {
      await withTenant(ctx, (db) =>
        createDataFlow(db, ctx, {
          source_asset_id: src.id,
          destination_asset_id: dst.id,
          data_description: description,
          is_cross_border: false,
        }),
      );
    }
    const refused = await withTenant(ctx, (db) => exportDataFlowsCsv(db, ctx, 1)).catch(
      (e: unknown) => e,
    );
    expect(refused).toMatchObject({
      code: 'validation_failed',
      details: { limit: 1, code: 'export_too_large' },
    });
    // Nothing is audited for the refused attempt, and at the limit the export still works.
    expect(
      await withTenant(ctx, (db) =>
        db.auditEvent.count({ where: { action: 'data_flow.exported' } }),
      ),
    ).toBe(0);
    expect((await withTenant(ctx, (db) => exportDataFlowsCsv(db, ctx, 2))).row_count).toBe(2);
  });
});

describe('route permissions and scopes (M39: the consultant workspace reuses D1 scopes)', () => {
  const routes = createGovernanceRoutes({ storage: () => createMemoryStorage() });
  const find = (method: string, path: string) =>
    routes.find((r) => r.method === method && r.path === path)!;

  function ctxFor(
    role: MembershipRole,
    over: {
      userId?: string;
      scopes?: { type: 'AUDIT' | 'MODULE' | 'DEPARTMENT'; value: string }[];
      entitlements?: string[];
    } = {},
  ) {
    const userId = over.userId ?? randomUUID();
    return {
      kind: 'tenant' as const,
      requestId: randomUUID(),
      session: {
        userId,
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
      userId,
      membershipId: randomUUID(),
      role,
      scopes: over.scopes ?? [],
      tenantStatus: 'ACTIVE' as const,
      billing: billingWith(
        over.entitlements ?? ['module.audits', 'module.ropa', 'module.evidence'],
      ),
      support: null,
      mfa: true,
    };
  }
  type Handler = (a: unknown) => Promise<{ status?: number; body: unknown }>;
  const call = (
    r: { handler: unknown },
    ctx: unknown,
    params: Record<string, string> = {},
    body?: unknown,
    query = '',
  ) =>
    (r.handler as Handler)({
      ctx,
      params,
      body,
      query: new URLSearchParams(query),
      request: new Request('http://localhost/x', { headers: { 'idempotency-key': randomUUID() } }),
    });

  it('declares tenant auth on every audit, finding and flow route', () => {
    const mine = routes.filter((r) => /^\/api\/v1\/(audits|findings|data-flows)/.test(r.path));
    expect(mine).toHaveLength(5 + 6 + 6);
    for (const r of mine) expect(r.auth).toBe('tenant');
  });

  it('a scoped auditor reads their audit and its findings, never another audit, and cannot change anything', async () => {
    const a1 = await newAudit();
    const a2 = await newAudit();
    const f1 = await newFinding(a1.id);
    const f2 = await newFinding(a2.id);
    const auditor = ctxFor('AUDITOR', { scopes: [{ type: 'AUDIT', value: a1.id }] });
    await expect(
      call(find('GET', '/api/v1/audits/:id'), auditor, { id: a1.id }),
    ).resolves.toMatchObject({ body: { id: a1.id } });
    await expect(
      call(find('GET', '/api/v1/audits/:id'), auditor, { id: a2.id }),
    ).rejects.toMatchObject({ status: 404, code: 'not_found' });
    await expect(
      call(find('GET', '/api/v1/findings/:id'), auditor, { id: f1.id }),
    ).resolves.toMatchObject({ body: { id: f1.id } });
    await expect(
      call(find('GET', '/api/v1/findings/:id'), auditor, { id: f2.id }),
    ).rejects.toMatchObject({ status: 404, code: 'not_found' });
    const list = await call(find('GET', '/api/v1/findings'), auditor);
    expect((list.body as { data: { id: string }[] }).data.map((x) => x.id)).toEqual([f1.id]);
    const audits = await call(find('GET', '/api/v1/audits'), auditor);
    expect((audits.body as { data: { id: string }[] }).data.map((x) => x.id)).toEqual([a1.id]);
    await expect(
      call(find('PATCH', '/api/v1/findings/:id'), auditor, { id: f1.id }, { title: 'x' }),
    ).rejects.toMatchObject({ status: 403, code: 'role_not_permitted' });
    await expect(
      call(
        find('POST', '/api/v1/findings/:id/retest'),
        auditor,
        { id: f1.id },
        { result: 'PASSED' },
      ),
    ).rejects.toMatchObject({ status: 403 });
    // An auditor with no audit scope has no engagement to work on.
    await expect(
      call(find('GET', '/api/v1/audits/:id'), ctxFor('AUDITOR'), { id: a1.id }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('audit and finding read routes declare auditScoped, finding writes objectScoped, so the router lets a scoped auditor and an owning department owner reach the handler', () => {
    // The router's module-level check has no audit id or owner of its own. These flags make it pass the
    // auditor's first scoped audit / the caller as owner (packages/auth/src/http.ts); the handlers then
    // check the exact object. The real router is exercised in apps/web/e2e/governance-audits.spec.ts.
    const flags = (m: string, p: string) => {
      const r = find(m, p) as { auditScoped?: boolean; objectScoped?: boolean };
      return { audit: r.auditScoped === true, object: r.objectScoped === true };
    };
    for (const p of [
      '/api/v1/audits',
      '/api/v1/audits/:id',
      '/api/v1/findings',
      '/api/v1/findings/:id',
    ])
      expect(flags('GET', p), p).toEqual({ audit: true, object: false });
    for (const [m, p] of [
      ['PATCH', '/api/v1/findings/:id'],
      ['POST', '/api/v1/findings/:id/transitions'],
      ['POST', '/api/v1/findings/:id/retest'],
    ] as const)
      expect(flags(m, p), p).toEqual({ audit: false, object: true });
    // What the router then asks of an auditor: the first scoped audit, which a role grant allows.
    const scoped = ctxFor('AUDITOR', { scopes: [{ type: 'AUDIT', value: randomUUID() }] });
    expect(
      can(scoped, 'read', { module: 'audits', auditId: scoped.scopes[0]!.value }).allowed,
    ).toBe(true);
    // An auditor with no AUDIT scope has no auditId to pass, so the route-level check still refuses.
    expect(can(ctxFor('AUDITOR'), 'read', { module: 'audits' }).allowed).toBe(false);
  });

  it("a department owner updates findings they own, and is refused another owner's finding, an unowned one, and every audit read", async () => {
    const a = await newAudit();
    const mine = await newFinding(a.id, { owner_user_id: ownerMemberId });
    const theirs = await newFinding(a.id, { owner_user_id: A.adminUserId });
    const unowned = await newFinding(a.id);
    const dept = ctxFor('DEPARTMENT_OWNER', { userId: ownerMemberId });
    await expect(
      call(find('PATCH', '/api/v1/findings/:id'), dept, { id: mine.id }, { title: 'Owner edit' }),
    ).resolves.toMatchObject({ body: { id: mine.id } });
    for (const f of [theirs, unowned]) {
      await expect(
        call(find('PATCH', '/api/v1/findings/:id'), dept, { id: f.id }, { title: 'x' }),
      ).rejects.toMatchObject({ status: 403, code: 'out_of_scope' });
    }
    // Closing the loop on their own finding is allowed; accepting risk needs approve and is not.
    await expect(
      call(
        find('POST', '/api/v1/findings/:id/transitions'),
        dept,
        { id: mine.id },
        { to_status: 'RISK_ACCEPTED' },
      ),
    ).rejects.toMatchObject({ status: 403, code: 'role_not_permitted' });
    // No read grant on audits at all: reading or listing audits and findings is refused.
    await expect(call(find('GET', '/api/v1/audits/:id'), dept, { id: a.id })).rejects.toMatchObject(
      { status: 403 },
    );
    expect(can(dept, 'read', { module: 'audits', ownerUserId: ownerMemberId }).allowed).toBe(false);
    expect(can(dept, 'read', { module: 'audits' }).allowed).toBe(false);
    expect(can(dept, 'create', { module: 'audits', ownerUserId: ownerMemberId }).allowed).toBe(
      false,
    );
  });

  it('closing an audit and accepting a finding need approve; consultants and auditors cannot', async () => {
    const a = await newAudit();
    const f = await newFinding(a.id, { remediation_plan: 'Accepted for now' });
    for (const to of ['FIELDWORK', 'REPORTING'] as const)
      await withTenant(ctxA, (db) => transitionAudit(db, ctxA, a.id, to));
    const officer = ctxFor('PRIVACY_OFFICER');
    await expect(
      call(
        find('POST', '/api/v1/audits/:id/transitions'),
        officer,
        { id: a.id },
        { to_status: 'CLOSED' },
      ),
    ).resolves.toMatchObject({ body: { status: 'CLOSED' } });
    // CONSULTANT holds no `audits` grant at all, so it is refused on the module.
    expect(can(ctxFor('CONSULTANT'), 'update', { module: 'audits' }).allowed).toBe(false);
    expect(
      can(ctxFor('AUDITOR', { scopes: [{ type: 'AUDIT', value: a.id }] }), 'approve', {
        module: 'audits',
        auditId: a.id,
      }).allowed,
    ).toBe(false);
    await expect(
      call(
        find('POST', '/api/v1/findings/:id/transitions'),
        officer,
        { id: f.id },
        { to_status: 'RISK_ACCEPTED' },
      ),
    ).resolves.toMatchObject({ body: { status: 'RISK_ACCEPTED' } });
  });

  it('M39: a consultant limited by a MODULE scope reaches that module only', () => {
    const scoped = ctxFor('CONSULTANT', { scopes: [{ type: 'MODULE', value: 'evidence' }] });
    expect(can(scoped, 'create', { module: 'evidence' }).allowed).toBe(true);
    expect(can(scoped, 'read', { module: 'ropa' })).toMatchObject({
      allowed: false,
      reason: 'out_of_scope',
    });
    expect(can(scoped, 'read', { module: 'vendors' }).allowed).toBe(false);
    // Without a scope the consultant keeps the role's default modules, and still cannot approve.
    const open = ctxFor('CONSULTANT');
    expect(can(open, 'read', { module: 'ropa' }).allowed).toBe(true);
    expect(can(open, 'approve', { module: 'evidence' }).allowed).toBe(false);
    // A tenant plan without the module entitlement blocks even an allowed role.
    expect(
      can(ctxFor('CONSULTANT', { entitlements: [] }), 'read', { module: 'ropa' }),
    ).toMatchObject({ allowed: false, reason: 'module_not_entitled' });
  });

  it('data flows: a department owner works flows of systems they own but cannot delete or export', async () => {
    const mine = await withTenant(ctxA, (db) =>
      createDataAsset(db, ctxA, admin(), {
        name: unique('Owned system'),
        asset_type: 'DATABASE',
        owner_user_id: ownerMemberId,
      }),
    );
    const other = await asset();
    const dest = await asset();
    const ownFlow = await withTenant(ctxA, (db) =>
      createDataFlow(db, ctxA, {
        source_asset_id: mine.id,
        destination_asset_id: dest.id,
        data_description: 'Own flow',
        is_cross_border: false,
      }),
    );
    const otherFlow = await withTenant(ctxA, (db) =>
      createDataFlow(db, ctxA, {
        source_asset_id: other.id,
        destination_asset_id: dest.id,
        data_description: 'Other flow',
        is_cross_border: false,
      }),
    );
    const dept = ctxFor('DEPARTMENT_OWNER', { userId: ownerMemberId });
    await expect(
      call(
        find('PATCH', '/api/v1/data-flows/:id'),
        dept,
        { id: ownFlow.id },
        { frequency: 'Weekly' },
      ),
    ).resolves.toMatchObject({ body: { frequency: 'Weekly' } });
    await expect(
      call(find('PATCH', '/api/v1/data-flows/:id'), dept, { id: otherFlow.id }, { frequency: 'x' }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      call(find('DELETE', '/api/v1/data-flows/:id'), dept, { id: ownFlow.id }),
    ).rejects.toMatchObject({ status: 403 });
    expect(can(dept, 'export', { module: 'ropa' }).allowed).toBe(false);
    await expect(
      call(find('DELETE', '/api/v1/data-flows/:id'), ctxFor('PRIVACY_OFFICER'), { id: ownFlow.id }),
    ).resolves.toMatchObject({ body: { deleted: true } });
  });
});
