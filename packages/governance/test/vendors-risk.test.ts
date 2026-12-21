import { randomUUID } from 'node:crypto';
import { can } from '@dpdp/auth';
import { withTenant, type MembershipRole, type TenantContext } from '@dpdp/database';
import { seedMembership, seedUser, type OwnerClient } from '@dpdp/database/test-support';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addAssessment,
  addContract,
  createDataAsset,
  createDpia,
  createRisk,
  createVendor,
  dpiaUpdateSchema,
  getDpia,
  getRisk,
  getVendor,
  listAssessments,
  listContracts,
  riskCreateSchema,
  runVendorReviewJob,
  scoreOf,
  transitionDpia,
  transitionRisk,
  transitionVendor,
  updateDpia,
  updateRisk,
  updateVendor,
  type RiskCreate,
  type VendorCreate,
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

const DAY = 86_400_000;
const T0 = new Date('2027-01-05T10:00:00.000Z');
const at = (days: number) => new Date(T0.getTime() + days * DAY);

let owner: OwnerClient;
let A: TestTenant;
let B: TestTenant;
let ctxA: TenantContext;
let ctxB: TenantContext;
let officerId: string;
let deptOwnerId: string;
const admin = () => ({ userId: A.adminUserId });
const officer = () => ({ userId: officerId });
let n = 0;
const unique = (p: string) => `${p} ${++n} ${randomUUID().slice(0, 6)}`;

const vendorInput = (over: Partial<VendorCreate> = {}): VendorCreate => ({
  name: unique('Mail processor'),
  role: 'DATA_PROCESSOR',
  processing_country_codes: [],
  ...over,
});
const riskInput = (over: Partial<RiskCreate> = {}): RiskCreate => ({
  title: unique('Risk'),
  likelihood: 4,
  impact: 3,
  ...over,
});

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toMatchObject({ name: 'GovernanceError', code });
}

beforeAll(async () => {
  owner = ownerClient();
  A = await createTestTenant(owner);
  B = await createTestTenant(owner);
  ctxA = await tenantContextFor(A.tenantId);
  ctxB = await tenantContextFor(B.tenantId);
  const o = await seedUser(owner);
  await seedMembership(owner, A.tenantId, o.id, 'PRIVACY_OFFICER');
  officerId = o.id;
  const d = await seedUser(owner);
  await seedMembership(owner, A.tenantId, d.id, 'DEPARTMENT_OWNER');
  deptOwnerId = d.id;
});

afterAll(async () => {
  await owner.$disconnect();
});

describe('M24 vendors', () => {
  it('creates a vendor, audits it, and never stores or returns a contact e-mail', async () => {
    const v = await withTenant(ctxA, (db) =>
      createVendor(
        db,
        ctxA,
        vendorInput({ owner_user_id: deptOwnerId, processing_country_codes: ['IN'] }),
      ),
    );
    expect(v).toMatchObject({
      status: 'PROPOSED',
      due_diligence_status: 'NOT_STARTED',
      dpa_on_file: false,
      owner_user_id: deptOwnerId,
    });
    expect(Object.keys(v)).not.toContain('contact_email');
    const audit = await withTenant(ctxA, (db) =>
      db.auditEvent.findFirstOrThrow({
        where: { targetId: v.id },
        select: { action: true, metadata: true },
      }),
    );
    expect(audit).toEqual({ action: 'vendor.created', metadata: { role: 'DATA_PROCESSOR' } });
  });

  it('rejects a duplicate name and an owner from another tenant', async () => {
    const name = unique('Dup vendor');
    await withTenant(ctxA, (db) => createVendor(db, ctxA, vendorInput({ name })));
    await expectCode(
      withTenant(ctxA, (db) => createVendor(db, ctxA, vendorInput({ name }))),
      'conflict',
    );
    await expectCode(
      withTenant(ctxB, (db) => createVendor(db, ctxB, vendorInput({ owner_user_id: deptOwnerId }))),
      'invalid_reference',
    );
  });

  it('records a contract with a reviewer-ticked checklist; dpa_on_file follows an unexpired DPA', async () => {
    const v = await withTenant(ctxA, (db) => createVendor(db, ctxA, vendorInput()));
    const plain = await withTenant(ctxA, (db) =>
      addContract(
        db,
        ctxA,
        officer(),
        v.id,
        { contract_type: 'MASTER_SERVICES_AGREEMENT', title: 'MSA' },
        T0,
      ),
    );
    expect(plain).toMatchObject({ reviewed_by_id: null, has_breach_notification_clause: null });
    const expired = await withTenant(ctxA, (db) =>
      addContract(
        db,
        ctxA,
        officer(),
        v.id,
        {
          contract_type: 'DATA_PROCESSING_AGREEMENT',
          title: 'Old DPA',
          effective_at: '2025-01-01T00:00:00.000Z',
          expires_at: '2026-01-01T00:00:00.000Z',
        },
        T0,
      ),
    );
    expect(expired.expires_at).toBe('2026-01-01T00:00:00.000Z');
    expect((await withTenant(ctxA, (db) => getVendor(db, v.id, T0))).dpa_on_file).toBe(false);
    const dpa = await withTenant(ctxA, (db) =>
      addContract(
        db,
        ctxA,
        officer(),
        v.id,
        {
          contract_type: 'DATA_PROCESSING_AGREEMENT',
          title: 'DPA',
          has_security_safeguards_clause: true,
          has_breach_notification_clause: false,
        },
        T0,
      ),
    );
    expect(dpa).toMatchObject({
      reviewed_by_id: officerId,
      reviewed_at: T0.toISOString(),
      has_security_safeguards_clause: true,
      has_breach_notification_clause: false,
    });
    expect((await withTenant(ctxA, (db) => getVendor(db, v.id, T0))).dpa_on_file).toBe(true);
    expect(await withTenant(ctxA, (db) => listContracts(db, v.id))).toHaveLength(3);
  });

  it('refuses evidence from another tenant on a contract', async () => {
    const v = await withTenant(ctxA, (db) => createVendor(db, ctxA, vendorInput()));
    await expectCode(
      withTenant(ctxA, (db) =>
        addContract(db, ctxA, officer(), v.id, {
          contract_type: 'OTHER',
          title: 't',
          evidence_id: randomUUID(),
        }),
      ),
      'invalid_reference',
    );
  });

  it('a due-diligence assessment updates the vendor and its review dates', async () => {
    const v = await withTenant(ctxA, (db) => createVendor(db, ctxA, vendorInput()));
    const a = await withTenant(ctxA, (db) =>
      addAssessment(
        db,
        ctxA,
        officer(),
        v.id,
        {
          questionnaire: { has_iso_certificate: true, hosting_region: 'India' },
          result: 'CONCERNS',
          risk_rating: 'MEDIUM',
          next_review_at: at(90).toISOString(),
        },
        T0,
      ),
    );
    expect(a).toMatchObject({
      result: 'CONCERNS',
      questionnaire: { has_iso_certificate: true, hosting_region: 'India' },
    });
    expect(await withTenant(ctxA, (db) => getVendor(db, v.id))).toMatchObject({
      due_diligence_status: 'CONCERNS',
      last_reviewed_at: T0.toISOString(),
      next_review_at: at(90).toISOString(),
    });
    expect(await withTenant(ctxA, (db) => listAssessments(db, v.id))).toHaveLength(1);
  });

  it('follows its status workflow; an offboarded vendor is final', async () => {
    const v = await withTenant(ctxA, (db) => createVendor(db, ctxA, vendorInput()));
    await expectCode(
      withTenant(ctxA, (db) => transitionVendor(db, ctxA, v.id, 'UNDER_REVIEW')),
      'invalid_state',
    );
    await withTenant(ctxA, (db) => transitionVendor(db, ctxA, v.id, 'ACTIVE'));
    await withTenant(ctxA, (db) => transitionVendor(db, ctxA, v.id, 'UNDER_REVIEW'));
    await withTenant(ctxA, (db) => transitionVendor(db, ctxA, v.id, 'ACTIVE'));
    await expectCode(
      withTenant(ctxA, (db) => transitionVendor(db, ctxA, v.id, 'PROPOSED')),
      'invalid_state',
    );
    await withTenant(ctxA, (db) => transitionVendor(db, ctxA, v.id, 'OFFBOARDED'));
    await expectCode(
      withTenant(ctxA, (db) => transitionVendor(db, ctxA, v.id, 'ACTIVE')),
      'invalid_state',
    );
    await expectCode(
      withTenant(ctxA, (db) => updateVendor(db, ctxA, v.id, { services: 'x' })),
      'invalid_state',
    );
    await expectCode(
      withTenant(ctxA, (db) =>
        addContract(db, ctxA, officer(), v.id, { contract_type: 'OTHER', title: 't' }),
      ),
      'invalid_state',
    );
    await expectCode(
      withTenant(ctxA, (db) =>
        addAssessment(db, ctxA, officer(), v.id, { questionnaire: {}, result: 'SATISFACTORY' }),
      ),
      'invalid_state',
    );
  });

  it("another tenant cannot read, edit, move or add to this tenant's vendor", async () => {
    const v = await withTenant(ctxA, (db) => createVendor(db, ctxA, vendorInput()));
    await expectCode(
      withTenant(ctxB, (db) => getVendor(db, v.id)),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) => updateVendor(db, ctxB, v.id, { services: 'x' })),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) => transitionVendor(db, ctxB, v.id, 'ACTIVE')),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) => listContracts(db, v.id)),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) =>
        addAssessment(db, ctxB, { userId: B.adminUserId }, v.id, {
          questionnaire: {},
          result: 'SATISFACTORY',
        }),
      ),
      'not_found',
    );
  });
});

describe('M24 vendor review scheduler', () => {
  it('creates one task for an active vendor past its review date, assigned to the owner', async () => {
    const t = await createTestTenant(owner);
    const ctx = await tenantContextFor(t.tenantId);
    const o = await seedUser(owner);
    await seedMembership(owner, t.tenantId, o.id, 'PRIVACY_OFFICER');
    const payload = { tenantId: t.tenantId, requestId: null, triggeredBy: null };
    const due = await withTenant(ctx, (db) =>
      createVendor(
        db,
        ctx,
        vendorInput({ owner_user_id: o.id, next_review_at: at(10).toISOString() }),
      ),
    );
    const notYet = await withTenant(ctx, (db) =>
      createVendor(db, ctx, vendorInput({ next_review_at: at(100).toISOString() })),
    );
    const proposed = await withTenant(ctx, (db) =>
      createVendor(db, ctx, vendorInput({ next_review_at: at(1).toISOString() })),
    );
    for (const id of [due.id, notYet.id])
      await withTenant(ctx, (db) => transitionVendor(db, ctx, id, 'ACTIVE'));

    expect(await runVendorReviewJob(payload, at(9))).toEqual({ tasks_created: 0 });
    expect(await runVendorReviewJob(payload, at(11))).toEqual({ tasks_created: 1 });
    expect(await runVendorReviewJob(payload, at(12))).toEqual({ tasks_created: 0 });
    const tasks = await withTenant(ctx, (db) =>
      db.task.findMany({
        where: { sourceType: 'vendor' },
        select: { sourceId: true, status: true, assigneeUserId: true, dueAt: true },
      }),
    );
    expect(tasks).toEqual([
      { sourceId: due.id, status: 'OPEN', assigneeUserId: o.id, dueAt: at(10) },
    ]);
    expect(tasks.some((x) => x.sourceId === proposed.id)).toBe(false);

    // Recording the assessment closes the task and pushes the date out.
    await withTenant(ctx, (db) =>
      addAssessment(
        db,
        ctx,
        { userId: o.id },
        due.id,
        { questionnaire: {}, result: 'SATISFACTORY', next_review_at: at(200).toISOString() },
        at(12),
      ),
    );
    expect(
      await withTenant(ctx, (db) => db.task.count({ where: { sourceId: due.id, status: 'DONE' } })),
    ).toBe(1);
    expect(await runVendorReviewJob(payload, at(50))).toEqual({ tasks_created: 0 });
  });

  it('does not create tasks in another tenant, and never deletes anything', async () => {
    expect(
      await runVendorReviewJob(
        { tenantId: B.tenantId, requestId: null, triggeredBy: null },
        at(1000),
      ),
    ).toEqual({ tasks_created: 0 });
    expect(await withTenant(ctxA, (db) => db.deletionTask.count())).toBe(0);
  });
});

describe('M25 risk register', () => {
  it('computes the score on the server and never accepts one from the client', async () => {
    expect(scoreOf(4, 3)).toBe(12);
    expect(
      riskCreateSchema.safeParse({ title: 'x', likelihood: 4, impact: 3, inherent_score: 1 })
        .success,
    ).toBe(false);
    expect(riskCreateSchema.safeParse({ title: 'x', likelihood: 6, impact: 3 }).success).toBe(
      false,
    );
    const r = await withTenant(ctxA, (db) => createRisk(db, ctxA, riskInput()));
    expect(r).toMatchObject({
      likelihood: 4,
      impact: 3,
      inherent_score: 12,
      status: 'IDENTIFIED',
      residual_score: null,
    });
    const audit = await withTenant(ctxA, (db) =>
      db.auditEvent.findFirstOrThrow({ where: { targetId: r.id }, select: { metadata: true } }),
    );
    expect(audit.metadata).toEqual({ inherent_score: 12 });
  });

  it('residual likelihood and impact come as a pair and cannot exceed the inherent score', async () => {
    await expect(
      withTenant(ctxA, (db) => createRisk(db, ctxA, riskInput({ residual_likelihood: 2 }))),
    ).rejects.toMatchObject({
      code: 'validation_failed',
      details: { errors: [{ code: 'residual_needs_both' }] },
    });
    await expect(
      withTenant(ctxA, (db) =>
        createRisk(db, ctxA, riskInput({ residual_likelihood: 5, residual_impact: 5 })),
      ),
    ).rejects.toMatchObject({ details: { errors: [{ code: 'residual_exceeds_inherent' }] } });
    const ok = await withTenant(ctxA, (db) =>
      createRisk(db, ctxA, riskInput({ residual_likelihood: 2, residual_impact: 2 })),
    );
    expect(ok.residual_score).toBe(4);
  });

  it('walks assessed, treating, accepted with a recorded approver', async () => {
    const r = await withTenant(ctxA, (db) => createRisk(db, ctxA, riskInput()));
    await expectCode(
      withTenant(ctxA, (db) => transitionRisk(db, ctxA, officer(), r.id, 'ACCEPTED')),
      'invalid_state',
    );
    await withTenant(ctxA, (db) => transitionRisk(db, ctxA, officer(), r.id, 'ASSESSED'));
    await expect(
      withTenant(ctxA, (db) => transitionRisk(db, ctxA, officer(), r.id, 'TREATING')),
    ).rejects.toMatchObject({
      code: 'validation_failed',
      details: { errors: [{ code: 'treatment_required' }, { code: 'plan_required' }] },
    });
    await withTenant(ctxA, (db) =>
      updateRisk(db, ctxA, r.id, { treatment: 'MITIGATE', treatment_plan: 'Add access reviews' }),
    );
    await withTenant(ctxA, (db) => transitionRisk(db, ctxA, officer(), r.id, 'TREATING'));
    await expect(
      withTenant(ctxA, (db) => transitionRisk(db, ctxA, officer(), r.id, 'ACCEPTED')),
    ).rejects.toMatchObject({ details: { errors: [{ code: 'residual_required' }] } });
    await withTenant(ctxA, (db) =>
      updateRisk(db, ctxA, r.id, { residual_likelihood: 2, residual_impact: 3 }),
    );
    const accepted = await withTenant(ctxA, (db) =>
      transitionRisk(db, ctxA, officer(), r.id, 'ACCEPTED', T0),
    );
    expect(accepted).toMatchObject({
      status: 'ACCEPTED',
      approved_by_id: officerId,
      approved_at: T0.toISOString(),
      residual_score: 6,
    });
  });

  it('editing the assessment of an accepted risk returns it to ASSESSED and recomputes the score', async () => {
    const r = await withTenant(ctxA, (db) =>
      createRisk(
        db,
        ctxA,
        riskInput({ treatment: 'ACCEPT', treatment_plan: 'Within appetite, reviewed yearly' }),
      ),
    );
    await withTenant(ctxA, (db) => transitionRisk(db, ctxA, officer(), r.id, 'ASSESSED'));
    await withTenant(ctxA, (db) => transitionRisk(db, ctxA, officer(), r.id, 'ACCEPTED'));
    const edited = await withTenant(ctxA, (db) => updateRisk(db, ctxA, r.id, { impact: 5 }));
    expect(edited).toMatchObject({
      status: 'ASSESSED',
      approved_by_id: null,
      approved_at: null,
      impact: 5,
      inherent_score: 20,
    });
    // A note that is not part of the assessment keeps the acceptance.
    await withTenant(ctxA, (db) => transitionRisk(db, ctxA, officer(), r.id, 'ACCEPTED'));
    expect(
      (await withTenant(ctxA, (db) => updateRisk(db, ctxA, r.id, { description: 'Context only' })))
        .status,
    ).toBe('ACCEPTED');
  });

  it('a closed risk is final, and lowering inherent below the residual is refused', async () => {
    const r = await withTenant(ctxA, (db) =>
      createRisk(db, ctxA, riskInput({ residual_likelihood: 3, residual_impact: 4 })),
    );
    await expect(
      withTenant(ctxA, (db) => updateRisk(db, ctxA, r.id, { likelihood: 1, impact: 1 })),
    ).rejects.toMatchObject({ details: { errors: [{ code: 'residual_exceeds_inherent' }] } });
    await withTenant(ctxA, (db) => transitionRisk(db, ctxA, officer(), r.id, 'ASSESSED'));
    await withTenant(ctxA, (db) =>
      updateRisk(db, ctxA, r.id, { treatment: 'AVOID', treatment_plan: 'Stop the activity' }),
    );
    await withTenant(ctxA, (db) => transitionRisk(db, ctxA, officer(), r.id, 'TREATING'));
    await withTenant(ctxA, (db) => transitionRisk(db, ctxA, officer(), r.id, 'CLOSED'));
    await expectCode(
      withTenant(ctxA, (db) => updateRisk(db, ctxA, r.id, { title: 'x' })),
      'invalid_state',
    );
    await expectCode(
      withTenant(ctxA, (db) => transitionRisk(db, ctxA, officer(), r.id, 'ASSESSED')),
      'invalid_state',
    );
  });

  it("links to the tenant's own records only, and another tenant cannot see the risk", async () => {
    const vendor = await withTenant(ctxA, (db) => createVendor(db, ctxA, vendorInput()));
    const asset = await withTenant(ctxA, (db) =>
      createDataAsset(db, ctxA, admin(), { name: unique('Asset'), asset_type: 'DATABASE' }),
    );
    const linked = await withTenant(ctxA, (db) =>
      createRisk(db, ctxA, riskInput({ vendor_id: vendor.id, data_asset_id: asset.id })),
    );
    expect(linked).toMatchObject({ vendor_id: vendor.id, data_asset_id: asset.id });
    await expectCode(
      withTenant(ctxB, (db) => createRisk(db, ctxB, riskInput({ vendor_id: vendor.id }))),
      'invalid_reference',
    );
    await expectCode(
      withTenant(ctxB, (db) => getRisk(db, linked.id)),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) =>
        transitionRisk(db, ctxB, { userId: B.adminUserId }, linked.id, 'ASSESSED'),
      ),
      'not_found',
    );
  });
});

describe('M25 DPIA', () => {
  it('walks scheduled to approved, needing a summary and an outcome, and then is final', async () => {
    const d = await withTenant(ctxA, (db) =>
      createDpia(db, ctxA, {
        title: unique('Analytics DPIA'),
        scheduled_for: at(30).toISOString(),
        is_independent_assessor: false,
      }),
    );
    expect(d).toMatchObject({ status: 'SCHEDULED', is_sdf_periodic: false, conducted_at: null });
    await expectCode(
      withTenant(ctxA, (db) => transitionDpia(db, ctxA, officer(), d.id, 'APPROVED')),
      'invalid_state',
    );
    const started = await withTenant(ctxA, (db) =>
      transitionDpia(db, ctxA, officer(), d.id, 'IN_PROGRESS', T0),
    );
    expect(started.conducted_at).toBe(T0.toISOString());
    await expect(
      withTenant(ctxA, (db) => transitionDpia(db, ctxA, officer(), d.id, 'IN_REVIEW')),
    ).rejects.toMatchObject({
      code: 'validation_failed',
      details: { errors: [{ field: 'summary', code: 'required' }] },
    });
    await withTenant(ctxA, (db) =>
      updateDpia(db, ctxA, d.id, { summary: 'Risks identified and mitigations listed.' }),
    );
    await withTenant(ctxA, (db) => transitionDpia(db, ctxA, officer(), d.id, 'IN_REVIEW'));
    await expect(
      withTenant(ctxA, (db) => transitionDpia(db, ctxA, officer(), d.id, 'APPROVED')),
    ).rejects.toMatchObject({ details: { errors: [{ field: 'outcome', code: 'required' }] } });
    await withTenant(ctxA, (db) =>
      updateDpia(db, ctxA, d.id, { outcome: 'Proceed with the listed mitigations.' }),
    );
    const approved = await withTenant(ctxA, (db) =>
      transitionDpia(db, ctxA, officer(), d.id, 'APPROVED', T0),
    );
    expect(approved).toMatchObject({
      status: 'APPROVED',
      approved_by_id: officerId,
      approved_at: T0.toISOString(),
    });
    await expectCode(
      withTenant(ctxA, (db) => updateDpia(db, ctxA, d.id, { title: 'x' })),
      'invalid_state',
    );
    await expectCode(
      withTenant(ctxA, (db) => transitionDpia(db, ctxA, officer(), d.id, 'IN_PROGRESS')),
      'invalid_state',
    );
  });

  it('a rejected DPIA goes back to work', async () => {
    const d = await withTenant(ctxA, (db) =>
      createDpia(db, ctxA, { title: unique('Rejected'), is_independent_assessor: true }),
    );
    await withTenant(ctxA, (db) => transitionDpia(db, ctxA, officer(), d.id, 'IN_PROGRESS'));
    await withTenant(ctxA, (db) => updateDpia(db, ctxA, d.id, { summary: 'Draft summary' }));
    await withTenant(ctxA, (db) => transitionDpia(db, ctxA, officer(), d.id, 'IN_REVIEW'));
    await withTenant(ctxA, (db) => transitionDpia(db, ctxA, officer(), d.id, 'REJECTED'));
    expect(
      (await withTenant(ctxA, (db) => transitionDpia(db, ctxA, officer(), d.id, 'IN_PROGRESS')))
        .status,
    ).toBe('IN_PROGRESS');
  });

  it('the SDF flag and the assessor name cannot be set through the API', () => {
    expect(dpiaUpdateSchema.safeParse({ is_sdf_periodic: true }).success).toBe(false);
    expect(dpiaUpdateSchema.safeParse({ assessor_name: 'Someone' }).success).toBe(false);
  });

  it("links to the tenant's own activity and evidence only; another tenant cannot see it", async () => {
    await expectCode(
      withTenant(ctxA, (db) =>
        createDpia(db, ctxA, {
          title: 'x',
          processing_activity_id: randomUUID(),
          is_independent_assessor: false,
        }),
      ),
      'invalid_reference',
    );
    const d = await withTenant(ctxA, (db) =>
      createDpia(db, ctxA, { title: unique('Private'), is_independent_assessor: false }),
    );
    await expectCode(
      withTenant(ctxB, (db) => getDpia(db, d.id)),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) => updateDpia(db, ctxB, d.id, { title: 'x' })),
      'not_found',
    );
    await expectCode(
      withTenant(ctxB, (db) =>
        transitionDpia(db, ctxB, { userId: B.adminUserId }, d.id, 'IN_PROGRESS'),
      ),
      'not_found',
    );
  });
});

describe('route permissions', () => {
  const all = createGovernanceRoutes({ storage: () => createMemoryStorage() });
  const routes = all.filter((r) => /^\/api\/v1\/(vendors|risks|dpias)/.test(r.path));
  const find = (method: string, path: string) =>
    routes.find((r) => r.method === method && r.path === path)!;

  function ctxFor(role: MembershipRole, userId: string = randomUUID()) {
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
      scopes: role === 'AUDITOR' ? [{ type: 'AUDIT' as const, value: randomUUID() }] : [],
      tenantStatus: 'ACTIVE' as const,
      billing: billingWith(['module.vendors', 'module.risk', 'module.dpia']),
      support: null,
      mfa: true,
    };
  }
  type Handler = (a: unknown) => Promise<{ status?: number; body: unknown }>;
  const call = (
    r: { handler: unknown },
    ctx: unknown,
    params: Record<string, string>,
    body: unknown,
  ) =>
    (r.handler as Handler)({
      ctx,
      params,
      body,
      query: new URLSearchParams(),
      request: new Request('http://localhost/x'),
    });

  it('declares tenant auth and the right module on all 24 routes', () => {
    expect(routes).toHaveLength(9 + 5 + 5);
    for (const r of routes) {
      expect(r.auth).toBe('tenant');
      const expected = r.path.includes('/vendors')
        ? 'vendors'
        : r.path.includes('/risks')
          ? 'risk'
          : 'dpia';
      expect('permission' in r && r.permission.module).toBe(expected);
    }
  });

  it('consultants prepare but cannot approve; auditors only read; department owners have no DPIA access', () => {
    for (const mod of ['vendors', 'risk', 'dpia'] as const) {
      expect(can(ctxFor('CONSULTANT'), 'approve', { module: mod }).allowed).toBe(false);
      expect(can(ctxFor('PRIVACY_OFFICER'), 'approve', { module: mod }).allowed).toBe(true);
      expect(can(ctxFor('AUDITOR'), 'read', { module: mod }).allowed).toBe(true);
      expect(can(ctxFor('AUDITOR'), 'update', { module: mod }).allowed).toBe(false);
    }
    expect(can(ctxFor('DEPARTMENT_OWNER'), 'read', { module: 'dpia' }).allowed).toBe(false);
    expect(can(ctxFor('DEPARTMENT_OWNER'), 'create', { module: 'dpia' }).allowed).toBe(false);
  });

  it('activating a vendor, accepting a risk and approving a DPIA are refused for a consultant', async () => {
    const v = await withTenant(ctxA, (db) => createVendor(db, ctxA, vendorInput()));
    await expect(
      call(
        find('POST', '/api/v1/vendors/:id/transitions'),
        ctxFor('CONSULTANT'),
        { id: v.id },
        { to_status: 'ACTIVE' },
      ),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      call(
        find('POST', '/api/v1/vendors/:id/transitions'),
        ctxFor('PRIVACY_OFFICER'),
        { id: v.id },
        { to_status: 'ACTIVE' },
      ),
    ).resolves.toMatchObject({ body: { status: 'ACTIVE' } });

    const r = await withTenant(ctxA, (db) =>
      createRisk(db, ctxA, riskInput({ treatment: 'ACCEPT', treatment_plan: 'Accepted' })),
    );
    await withTenant(ctxA, (db) => transitionRisk(db, ctxA, officer(), r.id, 'ASSESSED'));
    await expect(
      call(
        find('POST', '/api/v1/risks/:id/transitions'),
        ctxFor('CONSULTANT'),
        { id: r.id },
        { to_status: 'ACCEPTED' },
      ),
    ).rejects.toMatchObject({ status: 403 });

    const d = await withTenant(ctxA, (db) =>
      createDpia(db, ctxA, { title: unique('D'), is_independent_assessor: false }),
    );
    await expect(
      call(
        find('POST', '/api/v1/dpias/:id/transitions'),
        ctxFor('CONSULTANT'),
        { id: d.id },
        { to_status: 'APPROVED' },
      ),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('a department owner can edit only their own vendor and risk', async () => {
    const mineV = await withTenant(ctxA, (db) =>
      createVendor(db, ctxA, vendorInput({ owner_user_id: deptOwnerId })),
    );
    const otherV = await withTenant(ctxA, (db) => createVendor(db, ctxA, vendorInput()));
    const patchV = find('PATCH', '/api/v1/vendors/:id');
    await expect(
      call(
        patchV,
        ctxFor('DEPARTMENT_OWNER', deptOwnerId),
        { id: mineV.id },
        { services: 'Email delivery' },
      ),
    ).resolves.toMatchObject({ body: { services: 'Email delivery' } });
    await expect(
      call(patchV, ctxFor('DEPARTMENT_OWNER', deptOwnerId), { id: otherV.id }, { services: 'x' }),
    ).rejects.toMatchObject({ status: 403 });
    const mineR = await withTenant(ctxA, (db) =>
      createRisk(db, ctxA, riskInput({ owner_user_id: deptOwnerId })),
    );
    const otherR = await withTenant(ctxA, (db) => createRisk(db, ctxA, riskInput()));
    const patchR = find('PATCH', '/api/v1/risks/:id');
    await expect(
      call(
        patchR,
        ctxFor('DEPARTMENT_OWNER', deptOwnerId),
        { id: mineR.id },
        { description: 'Context' },
      ),
    ).resolves.toMatchObject({ body: { description: 'Context' } });
    await expect(
      call(
        patchR,
        ctxFor('DEPARTMENT_OWNER', deptOwnerId),
        { id: otherR.id },
        { description: 'x' },
      ),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('a rule violation returns 422 with field and code only', async () => {
    const r = await withTenant(ctxA, (db) => createRisk(db, ctxA, riskInput()));
    const res = await call(
      find('POST', '/api/v1/risks/:id/transitions'),
      ctxFor('PRIVACY_OFFICER'),
      { id: r.id },
      { to_status: 'ASSESSED' },
    );
    expect(res).toMatchObject({ body: { status: 'ASSESSED' } });
    const bad = await call(
      find('POST', '/api/v1/risks/:id/transitions'),
      ctxFor('PRIVACY_OFFICER'),
      { id: r.id },
      { to_status: 'TREATING' },
    );
    expect(bad.status).toBe(422);
    expect(bad.body).toMatchObject({
      error: {
        code: 'validation_failed',
        details: {
          errors: [
            { field: 'treatment', code: 'treatment_required' },
            { field: 'treatment_plan', code: 'plan_required' },
          ],
        },
      },
    });
  });
});
