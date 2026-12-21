/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are dynamic JSON checked field by field */
/**
 * Compliance engine over HTTP (M27 assessment, M36 controls, M37 tasks, M40 readiness) and the
 * catalogue import console. Real Better Auth, Postgres (RLS and triggers), Redis. The evidence module
 * (D3) is replaced by the in-memory fake. All catalogue content is synthetic ("TEST-REQ-1" ...).
 */
import { randomBytes } from 'node:crypto';
import { InMemoryEvidencePort } from '@dpdp/compliance';
import {
  seedMembership,
  seedPlatformStaff,
  seedTenant,
  type OwnerClient,
} from '@dpdp/database/test-support';
import type { Schemas } from '@dpdp/shared-types';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { loadAuthEnv } from '../src/env.js';
import { MODULES } from '../src/rbac.js';
import { createAuthServer, type AuthServer } from '../src/server.js';
import { syntheticCatalogue } from './support/catalogue.js';
import {
  Browser,
  enrollMfa,
  ownerClient,
  selectTenant,
  signUpVerifiedAndSignIn,
  uniqueEmail,
} from './support/helpers.js';

type Role = 'CLIENT_ADMIN' | 'PRIVACY_OFFICER' | 'CONSULTANT' | 'DEPARTMENT_OWNER' | 'AUDITOR';
const DAY = 24 * 60 * 60 * 1000;
const suffix = () => randomBytes(4).toString('hex');

let server: AuthServer;
let owner: OwnerClient;
let now = () => new Date();
const evidence = new InMemoryEvidencePort();

interface Actor {
  browser: Browser;
  userId: string;
}
interface Res<T = any> {
  status: number;
  body: T;
}
const call = async <T = any>(
  a: Actor,
  method: string,
  path: string,
  body?: unknown,
): Promise<Res<T>> => {
  const res = await a.browser.fetch(path, { method, ...(body === undefined ? {} : { body }) });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
};
const code = (r: Res) => r.body?.error?.code;

async function person(label: string, mfa: boolean): Promise<Actor> {
  const browser = new Browser(server);
  const userId = await signUpVerifiedAndSignIn(browser, uniqueEmail(label));
  if (mfa) await enrollMfa(browser);
  return { browser, userId };
}

let fullPlanId: string;
let noCompliancePlanId: string;

async function plan(keys: string[]) {
  return owner.plan.create({
    data: {
      code: `PLAN-${suffix()}`,
      name: 'Plan (test)',
      entitlements: {
        create: [
          ...keys.map((featureKey) => ({ featureKey, enabled: true })),
          { featureKey: 'limit.users', enabled: true, limitValue: 20 },
        ],
      },
    },
  });
}

interface Workspace {
  tenantId: string;
  admin: Actor;
  as(role: Role): Promise<Actor>;
}

async function workspace(opts: { planId?: string } = {}): Promise<Workspace> {
  const admin = await person('ws-admin', true);
  const tenant = await seedTenant(owner, admin.userId, 'ACTIVE');
  await seedMembership(owner, tenant.id, admin.userId, 'CLIENT_ADMIN');
  await owner.subscription.create({
    data: {
      tenantId: tenant.id,
      planId: opts.planId ?? fullPlanId,
      status: 'ACTIVE',
      startsAt: new Date(Date.now() - 60_000),
    },
  });
  expect((await selectTenant(admin.browser, tenant.id)).status).toBe(200);
  return {
    tenantId: tenant.id,
    admin,
    async as(role) {
      const p = await person(role.toLowerCase(), role !== 'DEPARTMENT_OWNER');
      await seedMembership(owner, tenant.id, p.userId, role);
      expect((await selectTenant(p.browser, tenant.id)).status).toBe(200);
      return p;
    },
  };
}

let superAdmin: Actor;
let operator: Actor;

const importDraft = (overrides: Record<string, unknown> = {}) =>
  call<Schemas['CatalogueVersionSummary']>(superAdmin, 'POST', '/api/v1/admin/catalogue/versions', {
    format: 'json',
    content: JSON.stringify(syntheticCatalogue(overrides)),
  });

async function publishedCatalogue(overrides: Record<string, unknown> = {}) {
  const imported = await importDraft(overrides);
  expect(imported.status, JSON.stringify(imported.body)).toBe(201);
  const published = await call<Schemas['CatalogueVersionSummary']>(
    superAdmin,
    'POST',
    `/api/v1/admin/catalogue/versions/${imported.body.id}/publish`,
    { confirm_grc_approval: true },
  );
  expect(published.status, JSON.stringify(published.body)).toBe(200);
  return published.body;
}

const start = async (a: Actor, catalogueId: string) => {
  const r = await call<Schemas['AssessmentDetail']>(a, 'POST', '/api/v1/assessments', {
    catalogue_version_id: catalogueId,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
};
const answer = (a: Actor, id: string, answers: Record<string, unknown>) =>
  call<Schemas['SaveAnswersResponse']>(a, 'PUT', `/api/v1/assessments/${id}/answers`, {
    answers: Object.entries(answers).map(([question_key, value]) => ({
      question_key,
      answer: value,
    })),
  });
const controls = async (a: Actor, query = '') => {
  const r = await call<Schemas['ComplianceControlPage']>(
    a,
    'GET',
    `/api/v1/controls?limit=100${query}`,
  );
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.data;
};
const byCode = (list: Schemas['ComplianceControl'][], c: string) => list.find((x) => x.code === c)!;
const patch = (a: Actor, id: string, body: unknown) =>
  call<Schemas['ComplianceControlDetail']>(a, 'PATCH', `/api/v1/controls/${id}`, body);
const move = async (a: Actor, id: string, status: string, reason = 'synthetic reason') => {
  const r = await patch(a, id, { status, reason });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
/** The submitter verifies in a one-approver workspace: allowed only with the explicit confirmation. */
const selfVerify = async (a: Actor, id: string, reason = 'evidence reviewed') => {
  const r = await patch(a, id, { status: 'VERIFIED', reason, confirm_self_verification: true });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect(r.body.self_verified).toBe(true);
  return r.body as Schemas['ComplianceControlDetail'];
};
/** Drives a control to VERIFIED with evidence from the in-memory fake (one-approver workspace). */
async function verify(
  a: Actor,
  tenantId: string,
  c: Schemas['ComplianceControl'],
  expiresAt: Date | null = null,
) {
  evidence.link(tenantId, c.id, { evidenceId: crypto.randomUUID(), expiresAt });
  if (c.status === 'UNKNOWN') await move(a, c.id, 'GAP');
  await move(a, c.id, 'IN_REVIEW');
  return selfVerify(a, c.id);
}
const readiness = async (a: Actor) => {
  const r = await call<Schemas['Readiness']>(a, 'GET', '/api/v1/readiness');
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};

beforeAll(async () => {
  owner = ownerClient();
  const env = loadAuthEnv({ ...process.env, NODE_ENV: 'test', REDIS_URL: inject('redisUrl') });
  server = createAuthServer({ env, evidencePort: evidence, now: () => now() });
  fullPlanId = (await plan(MODULES.map((m) => `module.${m}`))).id;
  noCompliancePlanId = (
    await plan(MODULES.filter((m) => m !== 'compliance').map((m) => `module.${m}`))
  ).id;
  superAdmin = await person('super', true);
  await seedPlatformStaff(owner, superAdmin.userId, 'SUPER_ADMIN');
  operator = await person('operator', true);
  await seedPlatformStaff(owner, operator.userId, 'OPERATOR');
});
afterAll(async () => {
  await server.close();
  await owner.$disconnect();
});

// ---- "No approved catalogue" (must run before any catalogue is published) ---------------------

describe('before any catalogue is approved', () => {
  // Test files share one database and run one at a time in an order Vitest chooses (by cached duration
  // and size). Files that ran earlier may have approved synthetic catalogues (seedAssessment,
  // `TEST-FW-*`); retire those so this file starts from the empty state it is about, whatever the order.
  beforeAll(async () => {
    await owner.catalogueVersion.updateMany({
      where: { status: 'APPROVED', framework: { code: { startsWith: 'TEST-FW-' } } },
      data: { status: 'RETIRED' },
    });
  });

  it('lists nothing and refuses to start an assessment', async () => {
    const ws = await workspace();
    const list = await call(ws.admin, 'GET', '/api/v1/compliance/catalogue');
    expect(list.status).toBe(200);
    expect(list.body.data).toEqual([]);
    const started = await call(ws.admin, 'POST', '/api/v1/assessments', {});
    expect(started.status).toBe(409);
    expect(code(started)).toBe('no_approved_catalogue');
    expect((await call(ws.admin, 'GET', '/api/v1/controls')).body).toMatchObject({
      assessment_id: null,
      data: [],
    });
    expect((await call(ws.admin, 'GET', '/api/v1/readiness')).status).toBe(409);
  });
});

// ---- Catalogue import ---------------------------------------------------------------------

describe('catalogue import console', () => {
  it('imports JSON and YAML as DRAFT, rejects a bad document whole, and refuses duplicates', async () => {
    const doc = syntheticCatalogue();
    const json = await call<Schemas['CatalogueVersionSummary']>(
      superAdmin,
      'POST',
      '/api/v1/admin/catalogue/versions',
      { format: 'json', content: JSON.stringify(doc) },
    );
    expect(json.status).toBe(201);
    expect(json.body).toMatchObject({
      status: 'DRAFT',
      counts: { questions: 3, requirements: 2, controls: 4 },
      approved_at: null,
    });
    const ctl = await owner.controlDefinition.findMany({
      where: { catalogueVersionId: json.body.id },
    });
    expect(ctl.find((c) => c.code === 'TEST-CTL-3')).toMatchObject({
      rule6Clause: 'b',
      conditionKeys: ['TEST-Q-2'],
    });

    const dup = await call(superAdmin, 'POST', '/api/v1/admin/catalogue/versions', {
      format: 'json',
      content: JSON.stringify(doc),
    });
    expect(dup.status).toBe(409);
    expect(code(dup)).toBe('version_exists');

    const yaml = [
      'format: dpdp-catalogue/1',
      `framework: { code: ${doc.framework.code}, name: Synthetic framework }`,
      'version: "2"',
      'legal_source_note: Synthetic.',
      'requirements:',
      '  - { reference: TEST-REQ-1, title: T, summary: S, source_citation: C }',
      'controls:',
      '  - code: TEST-CTL-1',
      '    title: T',
      '    description: D',
      '    category: X',
      '    requirements: [TEST-REQ-1]',
      '    evidence_criteria: [{ criterion: C, evidence_type: FILE }]',
    ].join('\n');
    const y = await call(superAdmin, 'POST', '/api/v1/admin/catalogue/versions', {
      format: 'yaml',
      content: yaml,
    });
    expect(y.status, JSON.stringify(y.body)).toBe(201);

    const before = await owner.catalogueVersion.count();
    const bad = syntheticCatalogue();
    (bad.controls[1] as { requirements: string[] }).requirements = ['TEST-REQ-9'];
    const rejected = await call(superAdmin, 'POST', '/api/v1/admin/catalogue/versions', {
      format: 'json',
      content: JSON.stringify(bad),
    });
    expect(rejected.status).toBe(422);
    expect(code(rejected)).toBe('invalid_catalogue');
    expect(JSON.stringify(rejected.body.issues)).toContain('TEST-REQ-9');
    expect(await owner.catalogueVersion.count()).toBe(before);
    expect(
      (
        await call(superAdmin, 'POST', '/api/v1/admin/catalogue/versions', {
          format: 'json',
          content: '{nope',
        })
      ).status,
    ).toBe(422);
  });

  it('is for SUPER_ADMIN only to change; any staff can read; tenants cannot reach it', async () => {
    const body = { format: 'json', content: JSON.stringify(syntheticCatalogue()) };
    expect((await call(operator, 'POST', '/api/v1/admin/catalogue/versions', body)).status).toBe(
      403,
    );
    expect((await call(operator, 'GET', '/api/v1/admin/catalogue/versions')).status).toBe(200);
    const ws = await workspace();
    expect((await call(ws.admin, 'GET', '/api/v1/admin/catalogue/versions')).status).toBe(403);
    expect((await call(ws.admin, 'POST', '/api/v1/admin/catalogue/versions', body)).status).toBe(
      403,
    );
  });

  it('publishing needs the GRC-approval confirmation, then the version is immutable', async () => {
    const imported = await importDraft();
    const id = imported.body.id;
    const url = `/api/v1/admin/catalogue/versions/${id}/publish`;
    expect((await call(superAdmin, 'POST', url, {})).status).toBe(400);
    expect((await call(superAdmin, 'POST', url, { confirm_grc_approval: false })).status).toBe(400);
    expect((await call(operator, 'POST', url, { confirm_grc_approval: true })).status).toBe(403);
    const ok = await call(superAdmin, 'POST', url, { confirm_grc_approval: true });
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('APPROVED');
    expect(ok.body.approved_at).not.toBeNull();
    expect(code(await call(superAdmin, 'POST', url, { confirm_grc_approval: true }))).toBe(
      'not_draft',
    );
    expect(
      (await call(superAdmin, 'DELETE', `/api/v1/admin/catalogue/versions/${id}`)).status,
    ).toBe(409);

    // The database refuses every change, even from the owner role (triggers).
    const req = await owner.requirement.findFirstOrThrow({ where: { catalogueVersionId: id } });
    await expect(
      owner.requirement.update({ where: { id: req.id }, data: { title: 'changed' } }),
    ).rejects.toThrow();
    await expect(owner.requirement.delete({ where: { id: req.id } })).rejects.toThrow();
    await expect(
      owner.applicabilityQuestion.create({
        data: { catalogueVersionId: id, key: 'TEST-Q-X', text: 'x', answerType: 'BOOLEAN' },
      }),
    ).rejects.toThrow();
    const def = await owner.controlDefinition.findFirstOrThrow({
      where: { catalogueVersionId: id },
    });
    await expect(
      owner.controlDefinition.update({ where: { id: def.id }, data: { isMandatory: false } }),
    ).rejects.toThrow();
    await expect(
      owner.catalogueVersion.update({ where: { id }, data: { status: 'DRAFT' } }),
    ).rejects.toThrow();
    await expect(
      owner.catalogueVersion.update({ where: { id }, data: { legalSourceNote: 'edited' } }),
    ).rejects.toThrow();
    await expect(owner.catalogueVersion.delete({ where: { id } })).rejects.toThrow();

    // Retiring is the only move, and then it is frozen for good.
    const retired = await call(superAdmin, 'POST', `/api/v1/admin/catalogue/versions/${id}/retire`);
    expect(retired.body.status).toBe('RETIRED');
    await expect(
      owner.catalogueVersion.update({ where: { id }, data: { status: 'APPROVED' } }),
    ).rejects.toThrow();
  });

  it('a DRAFT can be deleted with its content', async () => {
    const imported = await importDraft();
    expect(
      (await call(superAdmin, 'DELETE', `/api/v1/admin/catalogue/versions/${imported.body.id}`))
        .status,
    ).toBe(204);
    expect(
      (await call(superAdmin, 'GET', `/api/v1/admin/catalogue/versions/${imported.body.id}`))
        .status,
    ).toBe(404);
    expect(
      await owner.controlDefinition.count({ where: { catalogueVersionId: imported.body.id } }),
    ).toBe(0);
  });

  it('any staff can review the content of a version as imported, and see who published it', async () => {
    const imported = await importDraft();
    const id = imported.body.id;
    const url = `/api/v1/admin/catalogue/versions/${id}/content`;
    const draft = await call<Schemas['CatalogueVersionContent']>(operator, 'GET', url);
    expect(draft.status, JSON.stringify(draft.body)).toBe(200);
    expect(draft.body.version).toMatchObject({ id, status: 'DRAFT', approved_by: null });
    expect(draft.body.questions.map((q) => q.key)).toEqual(['TEST-Q-1', 'TEST-Q-2', 'TEST-Q-3']);
    expect(draft.body.questions[0]).toMatchObject({ answer_type: 'BOOLEAN', options: null });
    expect(draft.body.questions[2]!.options).toEqual([
      { value: 'small', label: 'Synthetic small' },
      { value: 'large', label: 'Synthetic large' },
    ]);
    expect(draft.body.requirements[1]).toMatchObject({
      reference: 'TEST-REQ-2',
      source_citation: 'TEST-CITE-2',
      effective_at: '2099-01-01T00:00:00.000Z',
      is_mandatory: true,
    });
    const ctl = (c: string) => draft.body.controls.find((x) => x.code === c)!;
    expect(draft.body.controls.map((c) => c.code)).toEqual([
      'TEST-CTL-1',
      'TEST-CTL-2',
      'TEST-CTL-3',
      'TEST-CTL-4',
    ]);
    expect(ctl('TEST-CTL-1')).toMatchObject({ rule6_clause: 'a', applies_when: null });
    expect(ctl('TEST-CTL-3')).toMatchObject({
      is_mandatory: false,
      review_interval_days: 30,
      applies_when: { all_of: [{ question: 'TEST-Q-2', equals: true }] },
    });
    expect(ctl('TEST-CTL-4')).toMatchObject({
      requirements: ['TEST-REQ-1', 'TEST-REQ-2'],
      evidence_criteria: [{ criterion: 'Synthetic criterion', evidence_type: 'SYSTEM_RECORD' }],
      rule6_clause: null,
      applies_when: { any_of: [{ question: 'TEST-Q-3', in: ['large'] }] },
    });

    // Staff only, and an unknown id is a 404.
    const ws = await workspace();
    expect((await call(ws.admin, 'GET', url)).status).toBe(403);
    expect(
      (
        await call(
          operator,
          'GET',
          `/api/v1/admin/catalogue/versions/${crypto.randomUUID()}/content`,
        )
      ).status,
    ).toBe(404);

    // Once published, the list, the version and its content name the approver.
    const published = await call(
      superAdmin,
      'POST',
      `/api/v1/admin/catalogue/versions/${id}/publish`,
      {
        confirm_grc_approval: true,
      },
    );
    expect(published.status).toBe(200);
    const list = await call<Schemas['AdminCatalogueVersionList']>(
      operator,
      'GET',
      '/api/v1/admin/catalogue/versions',
    );
    const row = list.body.data.find((v) => v.id === id)!;
    expect(row.approved_by?.id).toBe(superAdmin.userId);
    expect(row.approved_by?.email).toMatch(/^super-.*@example\.test$/);
    const one = await call(operator, 'GET', `/api/v1/admin/catalogue/versions/${id}`);
    expect(one.body.approved_by).toEqual(row.approved_by);
    const after = await call(operator, 'GET', url);
    expect(after.body.version.approved_by).toEqual(row.approved_by);
    // Workspaces never see who on the platform published a version.
    const offered = await call(ws.admin, 'GET', '/api/v1/compliance/catalogue');
    expect(JSON.stringify(offered.body)).not.toContain('approved_by');

    await call(superAdmin, 'POST', `/api/v1/admin/catalogue/versions/${id}/retire`);
    const audit = await owner.platformAuditEvent.findFirst({
      where: { action: 'catalogue.content_viewed', targetId: id },
    });
    expect(audit?.metadata).toMatchObject({ status: 'DRAFT', controlCount: 4 });
  });

  it('writes a platform audit row for each action, with counts and ids only', async () => {
    const rows = await owner.platformAuditEvent.findMany({
      where: { action: { startsWith: 'catalogue.' } },
    });
    expect(rows.map((r) => r.action)).toEqual(
      expect.arrayContaining(['catalogue.imported', 'catalogue.published', 'catalogue.retired']),
    );
    for (const r of rows)
      expect(JSON.stringify(r.metadata)).not.toMatch(/Synthetic (requirement|control)/);
  });
});

// ---- Assessment -----------------------------------------------------------------------------

describe('assessment (M27)', () => {
  it('pins an approved version, creates controls, and keeps unanswered dependents UNDETERMINED', async () => {
    const cat = await publishedCatalogue();
    const ws = await workspace();
    const draft = await importDraft();
    expect(
      code(
        await call(ws.admin, 'POST', '/api/v1/assessments', {
          catalogue_version_id: draft.body.id,
        }),
      ),
    ).toBe('catalogue_not_approved');
    expect(
      (
        await call(ws.admin, 'POST', '/api/v1/assessments', {
          catalogue_version_id: crypto.randomUUID(),
        })
      ).status,
    ).toBe(404);

    const a = await start(ws.admin, cat.id);
    expect(a).toMatchObject({
      status: 'DRAFT',
      version: 1,
      catalogue: { id: cat.id },
      counts: { questions: 3, answered: 0, controls: 4, undetermined_controls: 3 },
    });
    expect(
      code(await call(ws.admin, 'POST', '/api/v1/assessments', { catalogue_version_id: cat.id })),
    ).toBe('assessment_in_progress');

    const list = await controls(ws.admin);
    expect(byCode(list, 'TEST-CTL-1')).toMatchObject({
      applicability: 'APPLICABLE',
      status: 'UNKNOWN',
      rule6_clause: 'a',
    });
    for (const c of ['TEST-CTL-2', 'TEST-CTL-3', 'TEST-CTL-4']) {
      expect(byCode(list, c)).toMatchObject({ applicability: 'UNDETERMINED', status: 'UNKNOWN' });
    }
    // Initial events, an audit row and an outbox event without any catalogue text.
    expect(await owner.controlStatusEvent.count({ where: { tenantId: ws.tenantId } })).toBe(4);
    const audit = await owner.auditEvent.findFirstOrThrow({
      where: { tenantId: ws.tenantId, action: 'assessment.started' },
    });
    expect(audit.metadata).toMatchObject({ version: 1, controlCount: 4 });
    const out = await owner.outboxEvent.findFirstOrThrow({
      where: { tenantId: ws.tenantId, eventType: 'assessment.started' },
    });
    expect(JSON.stringify(out.payload)).not.toMatch(/Synthetic/);
  });

  it('answers derive applicability: yes applies, no only PROPOSES not-applicable, missing stays undetermined', async () => {
    const cat = await publishedCatalogue();
    const ws = await workspace();
    const a = await start(ws.admin, cat.id);

    expect((await answer(ws.admin, a.id, { 'TEST-Q-1': 'yes' })).status).toBe(422);
    expect((await answer(ws.admin, a.id, { 'TEST-Q-3': 'medium' })).status).toBe(422);
    expect((await answer(ws.admin, a.id, { 'TEST-Q-9': true })).status).toBe(400);

    const r = await answer(ws.admin, a.id, { 'TEST-Q-1': false, 'TEST-Q-3': 'large' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({
      changed: 2,
      controls: {
        applicable: 2,
        undetermined: 1,
        not_applicable_proposed: 1,
        not_applicable_approved: 0,
      },
    });
    expect(r.body.assessment.status).toBe('IN_PROGRESS');
    const list = await controls(ws.admin);
    expect(byCode(list, 'TEST-CTL-2')).toMatchObject({
      applicability: 'NOT_APPLICABLE_PROPOSED',
      na_approved_at: null,
    });
    expect(byCode(list, 'TEST-CTL-3')).toMatchObject({
      applicability: 'UNDETERMINED',
      status: 'UNKNOWN',
    }); // Q2 unanswered
    expect(byCode(list, 'TEST-CTL-4')).toMatchObject({ applicability: 'APPLICABLE' });
    // The same answers again change nothing.
    expect((await answer(ws.admin, a.id, { 'TEST-Q-1': false })).body.changed).toBe(0);
    const detail = await call<Schemas['AssessmentDetail']>(
      ws.admin,
      'GET',
      `/api/v1/assessments/${a.id}`,
    );
    expect(detail.body.questions.find((q) => q.key === 'TEST-Q-3')!.answer).toMatchObject({
      value: 'large',
    });
  });

  it('not-applicable needs an approver and a rationale; it is refused otherwise', async () => {
    const cat = await publishedCatalogue();
    const ws = await workspace();
    const consultant = await ws.as('CONSULTANT');
    const a = await start(ws.admin, cat.id);
    await answer(ws.admin, a.id, { 'TEST-Q-1': false, 'TEST-Q-2': true, 'TEST-Q-3': 'large' });
    const list = await controls(ws.admin);
    const proposed = byCode(list, 'TEST-CTL-2');
    const url = (id: string) => `/api/v1/controls/${id}/not-applicable`;

    expect(
      (await call(consultant, 'PUT', url(proposed.id), { rationale: 'synthetic' })).status,
    ).toBe(403);
    expect((await call(ws.admin, 'PUT', url(proposed.id), {})).status).toBe(400);
    expect((await call(ws.admin, 'PUT', url(proposed.id), { rationale: '   ' })).status).toBe(400);
    // Only a PROPOSED not-applicable can be approved: not an applicable control.
    expect(
      code(
        await call(ws.admin, 'PUT', url(byCode(list, 'TEST-CTL-1').id), {
          rationale: 'synthetic',
        }),
      ),
    ).toBe('not_proposed');
    // And the database refuses an approval without approver and rationale, whoever writes it.
    await expect(
      owner.control.update({
        where: { id: proposed.id },
        data: { applicability: 'NOT_APPLICABLE_APPROVED' },
      }),
    ).rejects.toThrow(/ck_control_na_approval/);

    const ok = await call<Schemas['ComplianceControlDetail']>(ws.admin, 'PUT', url(proposed.id), {
      rationale: 'synthetic rationale',
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({
      applicability: 'NOT_APPLICABLE_APPROVED',
      na_rationale: 'synthetic rationale',
      allowed_status_changes: [],
    });
    const row = await owner.control.findUniqueOrThrow({ where: { id: proposed.id } });
    expect(row.naApprovedById).toBe(ws.admin.userId);
    expect(code(await patch(ws.admin, proposed.id, { status: 'GAP', reason: 'x' }))).toBe(
      'control_not_applicable',
    );

    // Changing the answer withdraws the approval that depended on it.
    const back = await answer(ws.admin, a.id, { 'TEST-Q-1': true });
    expect(back.body.controls.not_applicable_approved).toBe(0);
    const after = byCode(await controls(ws.admin), 'TEST-CTL-2');
    expect(after.applicability).toBe('APPLICABLE');
    expect(after.na_rationale).toBeNull();
    const events = await owner.controlStatusEvent.findMany({
      where: { controlId: proposed.id },
      orderBy: { occurredAt: 'asc' },
    });
    expect(events.map((e) => e.toApplicability)).toEqual([
      'UNDETERMINED',
      'NOT_APPLICABLE_PROPOSED',
      'NOT_APPLICABLE_APPROVED',
      'APPLICABLE',
    ]);

    // An approver can also withdraw an approval directly.
    await answer(ws.admin, a.id, { 'TEST-Q-1': false });
    await call(ws.admin, 'PUT', url(proposed.id), { rationale: 'again' });
    const w = await call(ws.admin, 'DELETE', url(proposed.id));
    expect(w.body.applicability).toBe('NOT_APPLICABLE_PROPOSED');
    expect(code(await call(ws.admin, 'DELETE', url(proposed.id)))).toBe('not_approved_na');
  });

  it('archiving keeps it unchanged, refuses writes, and allows version + 1', async () => {
    const cat = await publishedCatalogue();
    const ws = await workspace();
    const consultant = await ws.as('CONSULTANT');
    const a = await start(ws.admin, cat.id);
    expect((await call(consultant, 'POST', `/api/v1/assessments/${a.id}/archive`)).status).toBe(
      403,
    );
    expect((await call(ws.admin, 'POST', `/api/v1/assessments/${a.id}/archive`)).body.status).toBe(
      'ARCHIVED',
    );
    expect(code(await answer(ws.admin, a.id, { 'TEST-Q-1': true }))).toBe('assessment_archived');
    const c = byCode(await controls(ws.admin, `&assessment_id=${a.id}`), 'TEST-CTL-1');
    expect(code(await patch(ws.admin, c.id, { status: 'GAP', reason: 'x' }))).toBe(
      'assessment_archived',
    );
    const b = await start(ws.admin, cat.id);
    expect(b.version).toBe(2);
    expect(
      (await call(ws.admin, 'GET', '/api/v1/assessments')).body.data.map(
        (x: { version: number }) => x.version,
      ),
    ).toEqual([2, 1]);
  });
});

// ---- Control state machine ------------------------------------------------------------------

describe('control state machine (M36)', () => {
  it('follows the allowed moves, records actor and reason, and needs a reason', async () => {
    const cat = await publishedCatalogue();
    const ws = await workspace();
    await start(ws.admin, cat.id);
    const c1 = byCode(await controls(ws.admin), 'TEST-CTL-1');
    expect(code(await patch(ws.admin, c1.id, { status: 'GAP' }))).toBe('reason_required');
    expect(code(await patch(ws.admin, c1.id, { status: 'VERIFIED', reason: 'x' }))).toBe(
      'invalid_transition',
    );
    expect(code(await patch(ws.admin, c1.id, { status: 'UNKNOWN', reason: 'x' }))).toBe(
      'no_change',
    );
    await move(ws.admin, c1.id, 'GAP', 'synthetic gap reason');
    await move(ws.admin, c1.id, 'PARTIAL');
    const detail = await move(ws.admin, c1.id, 'IN_REVIEW');
    expect(detail.allowed_status_changes).toEqual(['VERIFIED', 'FAILED', 'GAP', 'PARTIAL']);
    expect(detail.status_events.map((e) => e.to_status)).toEqual([
      'IN_REVIEW',
      'PARTIAL',
      'GAP',
      'UNKNOWN',
    ]);
    expect(detail.status_events[2]).toMatchObject({
      actor_type: 'USER',
      actor_id: ws.admin.userId,
      from_status: 'UNKNOWN',
    });
    expect(detail.requirements[0]).toMatchObject({ reference: 'TEST-REQ-1' });
  });

  it('VERIFIED needs accepted, unexpired evidence and an approver; undetermined controls cannot be verified', async () => {
    const cat = await publishedCatalogue();
    const ws = await workspace();
    const consultant = await ws.as('CONSULTANT');
    await start(ws.admin, cat.id);
    const list = await controls(ws.admin);
    const c1 = byCode(list, 'TEST-CTL-1');
    await move(ws.admin, c1.id, 'IN_REVIEW');
    expect(code(await patch(ws.admin, c1.id, { status: 'VERIFIED', reason: 'x' }))).toBe(
      'evidence_required',
    );
    // Expired evidence does not count.
    evidence.link(ws.tenantId, c1.id, {
      evidenceId: crypto.randomUUID(),
      expiresAt: new Date(Date.now() - DAY),
    });
    expect(code(await patch(ws.admin, c1.id, { status: 'VERIFIED', reason: 'x' }))).toBe(
      'evidence_required',
    );
    evidence.link(ws.tenantId, c1.id, {
      evidenceId: crypto.randomUUID(),
      expiresAt: new Date(Date.now() + 10 * DAY),
    });
    // A contributor can submit for review but not verify.
    expect(code(await patch(consultant, c1.id, { status: 'VERIFIED', reason: 'x' }))).toBe(
      'approval_required',
    );
    // The admin submitted it and is the only approver: everything else passes, so the
    // confirmation is asked last.
    expect(code(await patch(ws.admin, c1.id, { status: 'VERIFIED', reason: 'x' }))).toBe(
      'self_verification_unconfirmed',
    );
    const ok = await selfVerify(ws.admin, c1.id);
    expect(ok.status).toBe('VERIFIED');
    expect(ok.verified_at).not.toBeNull();
    expect(Math.abs(new Date(ok.expires_at!).getTime() - (Date.now() + 10 * DAY))).toBeLessThan(
      60_000,
    );
    expect(ok.evidence).toHaveLength(1);
    // An undetermined control cannot be verified.
    const c2 = byCode(list, 'TEST-CTL-2');
    expect(c2.applicability).toBe('UNDETERMINED');
    await move(ws.admin, c2.id, 'IN_REVIEW');
    evidence.link(ws.tenantId, c2.id, { evidenceId: crypto.randomUUID(), expiresAt: null });
    expect(code(await patch(ws.admin, c2.id, { status: 'VERIFIED', reason: 'x' }))).toBe(
      'applicability_undetermined',
    );
  });

  it('expired evidence moves the control to EXPIRED', async () => {
    const cat = await publishedCatalogue();
    const ws = await workspace();
    await start(ws.admin, cat.id);
    const c1 = byCode(await controls(ws.admin), 'TEST-CTL-1');
    const exp = new Date(Date.now() + 5 * DAY);
    const v = await verify(ws.admin, ws.tenantId, c1, exp);
    expect(new Date(v.expires_at!).getTime()).toBe(exp.getTime());

    // Past the evidence expiry: reads say EXPIRED at once; a write that derives state records it.
    now = () => new Date(Date.now() + 6 * DAY);
    try {
      expect(byCode(await controls(ws.admin), 'TEST-CTL-1').status).toBe('EXPIRED');
      expect((await controls(ws.admin, '&status=EXPIRED')).map((c) => c.code)).toEqual([
        'TEST-CTL-1',
      ]);
      expect((await controls(ws.admin, '&status=VERIFIED')).length).toBe(0);
      expect((await readiness(ws.admin)).verified_count).toBe(0);
      expect((await owner.control.findUniqueOrThrow({ where: { id: c1.id } })).status).toBe(
        'VERIFIED',
      ); // not yet recorded
      expect((await call(ws.admin, 'POST', '/api/v1/readiness/snapshot')).status).toBe(201);
      expect((await owner.control.findUniqueOrThrow({ where: { id: c1.id } })).status).toBe(
        'EXPIRED',
      );
      const ev = await owner.controlStatusEvent.findFirstOrThrow({
        where: { controlId: c1.id, toStatus: 'EXPIRED' },
      });
      expect(ev).toMatchObject({ actorType: 'SYSTEM', actorId: null });
    } finally {
      now = () => new Date();
    }
  });

  it('evidence that stops being valid expires the control too', async () => {
    const cat = await publishedCatalogue();
    const ws = await workspace();
    await start(ws.admin, cat.id);
    const c1 = byCode(await controls(ws.admin), 'TEST-CTL-1');
    await verify(ws.admin, ws.tenantId, c1);
    evidence.unlinkAll(ws.tenantId, c1.id); // e.g. rejected or superseded in the evidence module
    expect(byCode(await controls(ws.admin), 'TEST-CTL-1').status).toBe('EXPIRED');
    await call(ws.admin, 'POST', '/api/v1/readiness/snapshot');
    await owner.controlStatusEvent.findFirstOrThrow({
      where: { controlId: c1.id, toStatus: 'EXPIRED' },
    });
    // From EXPIRED it goes back through review.
    expect(code(await patch(ws.admin, c1.id, { status: 'VERIFIED', reason: 'x' }))).toBe(
      'invalid_transition',
    );
    await move(ws.admin, c1.id, 'IN_REVIEW');
  });

  it('owner, due date and gap description are editable; the owner must be an active member', async () => {
    const cat = await publishedCatalogue();
    const ws = await workspace();
    const consultant = await ws.as('CONSULTANT');
    await start(ws.admin, cat.id);
    const c1 = byCode(await controls(ws.admin), 'TEST-CTL-1');
    const due = new Date(Date.now() + 7 * DAY).toISOString();
    const r = await patch(ws.admin, c1.id, {
      owner_user_id: consultant.userId,
      due_at: due,
      gap_description: 'synthetic gap text',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({
      owner_user_id: consultant.userId,
      gap_description: 'synthetic gap text',
    });
    expect(new Date(r.body.due_at!).getTime()).toBe(new Date(due).getTime());
    const stranger = await person('stranger', false);
    expect(code(await patch(ws.admin, c1.id, { owner_user_id: stranger.userId }))).toBe(
      'owner_not_member',
    );
    expect((await patch(ws.admin, c1.id, {})).status).toBe(400);
    const audit = await owner.auditEvent.findMany({
      where: { tenantId: ws.tenantId, action: 'control.updated' },
    });
    expect(JSON.stringify(audit.map((a) => a.metadata))).not.toContain('synthetic gap text');
  });

  it('outbox events and audit rows carry ids and enums, never the reason', async () => {
    const cat = await publishedCatalogue();
    const ws = await workspace();
    await start(ws.admin, cat.id);
    const c1 = byCode(await controls(ws.admin), 'TEST-CTL-1');
    await move(ws.admin, c1.id, 'GAP', 'a distinctive synthetic reason');
    const out = await owner.outboxEvent.findFirstOrThrow({
      where: { tenantId: ws.tenantId, eventType: 'control.status_changed' },
    });
    expect(JSON.stringify(out.payload)).toContain(c1.id);
    expect(JSON.stringify(out.payload)).not.toContain('distinctive');
    const audit = await owner.auditEvent.findMany({ where: { tenantId: ws.tenantId } });
    expect(JSON.stringify(audit.map((a) => a.metadata))).not.toContain('distinctive');
  });
});

// ---- Tasks ---------------------------------------------------------------------------------

describe('tasks (M37)', () => {
  it('generates one task per applicable, unverified control, idempotently (also concurrently)', async () => {
    const cat = await publishedCatalogue();
    const ws = await workspace();
    const a = await start(ws.admin, cat.id);
    await answer(ws.admin, a.id, { 'TEST-Q-1': true, 'TEST-Q-2': false, 'TEST-Q-3': 'large' });
    // TEST-CTL-3 is proposed not applicable: no task. The others are applicable.
    const gen = `/api/v1/assessments/${a.id}/tasks/generate`;
    const runs = await Promise.all([
      call(ws.admin, 'POST', gen),
      call(ws.admin, 'POST', gen),
      call(ws.admin, 'POST', gen),
    ]);
    for (const r of runs) expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(runs.reduce((n, r) => n + r.body.created, 0)).toBe(3);
    expect((await call(ws.admin, 'POST', gen)).body).toEqual({ created: 0, existing: 3 });
    const tasks = (await call(ws.admin, 'GET', '/api/v1/tasks?limit=100')).body
      .data as Schemas['ComplianceTask'][];
    expect(tasks).toHaveLength(3);
    expect(new Set(tasks.map((t) => t.control_id)).size).toBe(3);
    expect(
      tasks.every(
        (t) => t.priority === 'HIGH' && t.status === 'OPEN' && t.source_type === 'control',
      ),
    ).toBe(true);

    // A verified control gets none, and verifying later leaves the old task alone.
    const c1 = byCode(await controls(ws.admin), 'TEST-CTL-1');
    await verify(ws.admin, ws.tenantId, c1);
    expect((await call(ws.admin, 'POST', gen)).body.created).toBe(0);
    expect((await call(ws.admin, 'GET', '/api/v1/tasks?limit=100')).body.data).toHaveLength(3);
  });

  it('an undetermined control gets no task until the questionnaire decides it', async () => {
    const cat = await publishedCatalogue();
    const ws = await workspace();
    const a = await start(ws.admin, cat.id);
    expect(
      (await call(ws.admin, 'POST', `/api/v1/assessments/${a.id}/tasks/generate`)).body,
    ).toEqual({ created: 1, existing: 0 });
  });

  it('completing a task does NOT verify the control; reopen counts; assign and due date work', async () => {
    const cat = await publishedCatalogue();
    const ws = await workspace();
    const consultant = await ws.as('CONSULTANT');
    const a = await start(ws.admin, cat.id);
    await call(ws.admin, 'POST', `/api/v1/assessments/${a.id}/tasks/generate`);
    const [task] = (await call(ws.admin, 'GET', '/api/v1/tasks')).body
      .data as Schemas['ComplianceTask'][];
    const url = `/api/v1/tasks/${task!.id}`;
    const due = new Date(Date.now() + 3 * DAY).toISOString();
    const assigned = await call(ws.admin, 'PATCH', url, {
      assignee_user_id: consultant.userId,
      due_at: due,
    });
    expect(assigned.body).toMatchObject({ assignee_user_id: consultant.userId });
    expect(
      code(
        await call(ws.admin, 'PATCH', url, {
          assignee_user_id: (await person('x', false)).userId,
        }),
      ),
    ).toBe('assignee_not_member');

    expect((await call(consultant, 'PATCH', url, { status: 'IN_PROGRESS' })).body.status).toBe(
      'IN_PROGRESS',
    );
    const done = await call(consultant, 'PATCH', url, { status: 'DONE' });
    expect(done.body).toMatchObject({ status: 'DONE', reopen_count: 0 });
    expect(done.body.completed_at).not.toBeNull();
    const control = await owner.control.findUniqueOrThrow({ where: { id: task!.control_id! } });
    expect(control.status).toBe('UNKNOWN'); // completing a task changes nothing about the control
    expect((await readiness(ws.admin)).verified_count).toBe(0);

    expect(code(await call(ws.admin, 'PATCH', url, { status: 'BLOCKED' }))).toBe(
      'invalid_transition',
    );
    const reopened = await call(ws.admin, 'PATCH', url, { status: 'OPEN' });
    expect(reopened.body).toMatchObject({ status: 'OPEN', reopen_count: 1, completed_at: null });
    // Re-generating does not make a second task for the control that already has one.
    expect(
      (await call(ws.admin, 'POST', `/api/v1/assessments/${a.id}/tasks/generate`)).body.created,
    ).toBe(0);
  });

  it('manual tasks: create, list filters, delete only OPEN manual ones', async () => {
    const cat = await publishedCatalogue();
    const ws = await workspace();
    const a = await start(ws.admin, cat.id);
    await call(ws.admin, 'POST', `/api/v1/assessments/${a.id}/tasks/generate`);
    const created = await call<Schemas['ComplianceTask']>(ws.admin, 'POST', '/api/v1/tasks', {
      title: 'Synthetic manual task',
      priority: 'LOW',
      due_at: new Date(Date.now() - DAY).toISOString(),
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body).toMatchObject({ source_type: null, priority: 'LOW' });
    expect(
      (await call(ws.admin, 'GET', '/api/v1/tasks?overdue=true')).body.data.map(
        (t: { id: string }) => t.id,
      ),
    ).toEqual([created.body.id]);
    expect(
      (
        await call(ws.admin, 'POST', '/api/v1/tasks', {
          title: 'x',
          control_id: crypto.randomUUID(),
        })
      ).status,
    ).toBe(422);
    const generated = (await call(ws.admin, 'GET', '/api/v1/tasks?limit=100')).body.data.find(
      (t: { source_type: string | null }) => t.source_type === 'control',
    );
    expect(code(await call(ws.admin, 'DELETE', `/api/v1/tasks/${generated.id}`))).toBe(
      'task_not_deletable',
    );
    expect((await call(ws.admin, 'DELETE', `/api/v1/tasks/${created.body.id}`)).status).toBe(204);
    expect((await call(ws.admin, 'GET', `/api/v1/tasks/${created.body.id}`)).status).toBe(404);
    expect((await call(ws.admin, 'PATCH', `/api/v1/tasks/${generated.id}`, {})).status).toBe(400);
  });
});

// ---- Readiness (T10) -------------------------------------------------------------------------

describe('readiness (M40, T10)', () => {
  it('is zero and not ready before anything is verified, and says what it is not', async () => {
    const cat = await publishedCatalogue();
    const ws = await workspace();
    await start(ws.admin, cat.id);
    const r = await readiness(ws.admin);
    expect(r.label).toBe('Readiness score, not a legal opinion');
    expect(r).toMatchObject({
      score_percent: 0,
      ready_for_final_assessment: false,
      snapshot_id: null,
      catalogue: { id: cat.id },
    });
    expect(r.limitations.map((l) => l.code)).toEqual(
      expect.arrayContaining(['NOT_A_LEGAL_OPINION', 'MANUAL_STATUS', 'UNANSWERED_QUESTIONS']),
    );
  });

  it('score = verified / all applicable; an approved N/A leaves the score; failed, unknown and expired mandatory controls block', async () => {
    const cat = await publishedCatalogue();
    const ws = await workspace();
    const a = await start(ws.admin, cat.id);
    await answer(ws.admin, a.id, { 'TEST-Q-1': true, 'TEST-Q-2': false, 'TEST-Q-3': 'large' });
    const list = await controls(ws.admin);
    const [c1, c2, c3, c4] = ['TEST-CTL-1', 'TEST-CTL-2', 'TEST-CTL-3', 'TEST-CTL-4'].map((c) =>
      byCode(list, c),
    );
    expect(c3!.applicability).toBe('NOT_APPLICABLE_PROPOSED');

    await verify(ws.admin, ws.tenantId, c1!);
    let r = await readiness(ws.admin);
    // Denominator: 3 applicable + 1 proposed N/A (not yet approved, so still counted) = 4.
    expect(r).toMatchObject({
      verified_count: 1,
      score_percent: 25,
      ready_for_final_assessment: false,
    });
    expect(
      r.blockers
        .filter((b) => b.kind === 'MANDATORY_CONTROL_OPEN')
        .map((b) => (b as any).control_code)
        .sort(),
    ).toEqual(['TEST-CTL-2', 'TEST-CTL-4']);

    await verify(ws.admin, ws.tenantId, c2!);
    await verify(ws.admin, ws.tenantId, c4!);
    r = await readiness(ws.admin);
    expect(r).toMatchObject({ verified_count: 3, score_percent: 75 });
    expect(r.limitations.map((l) => l.code)).toContain('NOT_APPLICABLE_PENDING_APPROVAL');

    expect(
      (
        await call(ws.admin, 'PUT', `/api/v1/controls/${c3!.id}/not-applicable`, {
          rationale: 'synthetic',
        })
      ).status,
    ).toBe(200);
    r = await readiness(ws.admin);
    expect(r).toMatchObject({
      verified_count: 3,
      score_percent: 100,
      ready_for_final_assessment: true,
    });

    // A failed mandatory control blocks, whatever the score.
    await move(ws.admin, c2!.id, 'IN_REVIEW');
    await move(ws.admin, c2!.id, 'FAILED', 'synthetic failure');
    r = await readiness(ws.admin);
    expect(r.ready_for_final_assessment).toBe(false);
    expect(r.blockers).toContainEqual(
      expect.objectContaining({ kind: 'MANDATORY_CONTROL_OPEN', control_code: 'TEST-CTL-2' }),
    );
    expect(r.score_percent).toBe(66.67);
    // It stays blocked in review... and unblocks only by re-verification.
    await move(ws.admin, c2!.id, 'IN_REVIEW');
    expect((await readiness(ws.admin)).ready_for_final_assessment).toBe(false);
    await selfVerify(ws.admin, c2!.id);
    expect((await readiness(ws.admin)).ready_for_final_assessment).toBe(true);

    // An expired mandatory control blocks too.
    now = () => new Date(Date.now() + 400 * DAY);
    try {
      evidence.clear();
      r = await readiness(ws.admin);
      expect(r.ready_for_final_assessment).toBe(false);
      expect(r.verified_count).toBe(0);
    } finally {
      now = () => new Date();
    }
  });

  it('snapshots are stored with the catalogue version, counts and limitations; the score follows the pinned version', async () => {
    const catA = await publishedCatalogue();
    const small = syntheticCatalogue();
    const catB = await publishedCatalogue({
      controls: small.controls.slice(0, 1),
      questions: [],
    });
    const ws = await workspace();
    const a = await start(ws.admin, catA.id);
    await answer(ws.admin, a.id, { 'TEST-Q-1': true, 'TEST-Q-2': true, 'TEST-Q-3': 'large' });
    await verify(ws.admin, ws.tenantId, byCode(await controls(ws.admin), 'TEST-CTL-1'));
    const s1 = await call<Schemas['Readiness']>(ws.admin, 'POST', '/api/v1/readiness/snapshot');
    expect(s1.status, JSON.stringify(s1.body)).toBe(201);
    expect(s1.body).toMatchObject({
      score_percent: 25,
      snapshot_id: expect.any(String),
      catalogue: { id: catA.id },
    });
    const row = await owner.readinessResult.findUniqueOrThrow({
      where: { id: s1.body.snapshot_id! },
    });
    expect(row).toMatchObject({
      catalogueVersionId: catA.id,
      assessmentId: a.id,
      readyForFinalAssessment: false,
    });
    expect(Number(row.scorePercent)).toBe(25);
    expect(JSON.stringify(row.limitations)).toContain('not a legal opinion');

    await call(ws.admin, 'POST', `/api/v1/assessments/${a.id}/archive`);
    const b = await start(ws.admin, catB.id);
    await verify(ws.admin, ws.tenantId, byCode(await controls(ws.admin), 'TEST-CTL-1'));
    const s2 = await call<Schemas['Readiness']>(
      ws.admin,
      'POST',
      `/api/v1/readiness/snapshot?assessment_id=${b.id}`,
    );
    expect(s2.body).toMatchObject({
      score_percent: 100,
      ready_for_final_assessment: true,
      catalogue: { id: catB.id },
    });

    // Snapshots are history: the old one is unchanged and listed under its own assessment.
    const old = await call(ws.admin, 'GET', `/api/v1/readiness/snapshots?assessment_id=${a.id}`);
    expect(old.body.data).toHaveLength(1);
    expect(old.body.data[0]).toMatchObject({
      snapshot_id: s1.body.snapshot_id,
      score_percent: 25,
      catalogue: { id: catA.id },
    });
    const out = await owner.outboxEvent.findFirstOrThrow({
      where: { tenantId: ws.tenantId, eventType: 'readiness.snapshot_created' },
    });
    expect(JSON.stringify(out.payload)).not.toMatch(/Synthetic|limitation/i);
  });

  it('filters controls by Rule 6 clause and mandatory flag', async () => {
    const cat = await publishedCatalogue();
    const ws = await workspace();
    const a = await start(ws.admin, cat.id);
    await answer(ws.admin, a.id, { 'TEST-Q-1': true, 'TEST-Q-2': true, 'TEST-Q-3': 'large' });
    expect((await controls(ws.admin, '&rule6_clause=b')).map((c) => c.code)).toEqual([
      'TEST-CTL-3',
    ]);
    expect((await controls(ws.admin, '&mandatory=false')).map((c) => c.code)).toEqual([
      'TEST-CTL-3',
    ]);
    expect((await call(ws.admin, 'GET', '/api/v1/controls?rule6_clause=z')).status).toBe(400);
  });
});

// ---- Tenant isolation and roles ---------------------------------------------------------------

describe('tenant isolation (404) and roles', () => {
  it("another workspace cannot see or change a workspace's assessment, controls, tasks or snapshots", async () => {
    const cat = await publishedCatalogue();
    const a = await workspace();
    const b = await workspace();
    const assessment = await start(a.admin, cat.id);
    await answer(a.admin, assessment.id, { 'TEST-Q-1': false });
    const c1 = byCode(await controls(a.admin), 'TEST-CTL-1');
    const c2 = byCode(await controls(a.admin), 'TEST-CTL-2');
    await call(a.admin, 'POST', `/api/v1/assessments/${assessment.id}/tasks/generate`);
    const task = (await call(a.admin, 'GET', '/api/v1/tasks')).body.data[0];
    const snap = await call(a.admin, 'POST', '/api/v1/readiness/snapshot');

    for (const [method, path, body] of [
      ['GET', `/api/v1/assessments/${assessment.id}`],
      [
        'PUT',
        `/api/v1/assessments/${assessment.id}/answers`,
        { answers: [{ question_key: 'TEST-Q-1', answer: true }] },
      ],
      ['POST', `/api/v1/assessments/${assessment.id}/archive`],
      ['POST', `/api/v1/assessments/${assessment.id}/tasks/generate`],
      ['GET', `/api/v1/controls/${c1.id}`],
      ['PATCH', `/api/v1/controls/${c1.id}`, { status: 'GAP', reason: 'x' }],
      ['PUT', `/api/v1/controls/${c2.id}/not-applicable`, { rationale: 'x' }],
      ['DELETE', `/api/v1/controls/${c2.id}/not-applicable`],
      ['GET', `/api/v1/tasks/${task.id}`],
      ['PATCH', `/api/v1/tasks/${task.id}`, { status: 'DONE' }],
      ['DELETE', `/api/v1/tasks/${task.id}`],
      ['GET', `/api/v1/controls?assessment_id=${assessment.id}`],
      ['GET', `/api/v1/readiness?assessment_id=${assessment.id}`],
      ['POST', `/api/v1/readiness/snapshot?assessment_id=${assessment.id}`],
      ['GET', `/api/v1/readiness/snapshots?assessment_id=${assessment.id}`],
    ] as Array<[string, string, unknown?]>) {
      const r = await call(b.admin, method, path, body);
      expect(r.status, `${method} ${path}`).toBe(404);
    }
    // B's own views are empty, and its own start is independent of A's open assessment.
    expect(await controls(b.admin)).toEqual([]);
    expect((await call(b.admin, 'GET', '/api/v1/tasks')).body.data).toEqual([]);
    expect((await call(b.admin, 'GET', '/api/v1/assessments')).body.data).toEqual([]);
    expect(await start(b.admin, cat.id)).toMatchObject({ version: 1, counts: { answered: 0 } });
    // A's data is untouched.
    expect(byCode(await controls(a.admin), 'TEST-CTL-1').status).toBe('UNKNOWN');
    expect(snap.status).toBe(201);
  });

  it('entitlement, status and subscription gates apply', async () => {
    const cat = await publishedCatalogue();
    const noModule = await workspace({ planId: noCompliancePlanId });
    for (const [method, path] of [
      ['GET', '/api/v1/controls'],
      ['GET', '/api/v1/tasks'],
      ['GET', '/api/v1/readiness'],
      ['POST', '/api/v1/assessments'],
    ] as const) {
      const r = await call(noModule.admin, method, path, method === 'POST' ? {} : undefined);
      expect(r.status, path).toBe(403);
      expect(code(r)).toBe('entitlement_required');
    }
    const ws = await workspace();
    const a = await start(ws.admin, cat.id);
    const c1 = byCode(await controls(ws.admin), 'TEST-CTL-1');
    await owner.tenant.update({ where: { id: ws.tenantId }, data: { status: 'SUSPENDED' } });
    expect((await call(ws.admin, 'GET', '/api/v1/controls')).status).toBe(200);
    expect((await patch(ws.admin, c1.id, { status: 'GAP', reason: 'x' })).status).toBe(403);
    expect((await answer(ws.admin, a.id, { 'TEST-Q-1': true })).status).toBe(403);
    await owner.tenant.update({ where: { id: ws.tenantId }, data: { status: 'ACTIVE' } });
    await owner.subscription.updateMany({
      where: { tenantId: ws.tenantId },
      data: { status: 'EXPIRED' },
    });
    expect((await call(ws.admin, 'GET', '/api/v1/readiness')).status).toBe(200);
    expect((await patch(ws.admin, c1.id, { status: 'GAP', reason: 'x' })).status).toBe(402);
  });

  it('roles: consultants contribute but cannot approve; auditors read only; department owners see only their own', async () => {
    const cat = await publishedCatalogue();
    const ws = await workspace();
    const po = await ws.as('PRIVACY_OFFICER');
    const consultant = await ws.as('CONSULTANT');
    const deptOwner = await ws.as('DEPARTMENT_OWNER');
    const auditor = await ws.as('AUDITOR');
    const a = await start(po, cat.id); // a privacy officer may start
    const list = await controls(ws.admin);
    const c1 = byCode(list, 'TEST-CTL-1');
    const c2 = byCode(list, 'TEST-CTL-2');
    expect((await patch(ws.admin, c1.id, { owner_user_id: deptOwner.userId })).status).toBe(200);

    // Department owner: only their own controls, no assessment-wide actions.
    expect((await controls(deptOwner)).map((c) => c.code)).toEqual(['TEST-CTL-1']);
    expect((await call(deptOwner, 'GET', `/api/v1/controls/${c2.id}`)).status).toBe(404);
    expect((await call(deptOwner, 'GET', `/api/v1/controls/${c1.id}`)).status).toBe(200);
    expect((await patch(deptOwner, c2.id, { status: 'GAP', reason: 'x' })).status).toBe(404);
    expect((await patch(deptOwner, c1.id, { status: 'GAP', reason: 'x' })).status).toBe(200);
    await move(deptOwner, c1.id, 'IN_REVIEW');
    evidence.link(ws.tenantId, c1.id, { evidenceId: crypto.randomUUID(), expiresAt: null });
    expect(code(await patch(deptOwner, c1.id, { status: 'VERIFIED', reason: 'x' }))).toBe(
      'approval_required',
    );
    for (const [method, path, body] of [
      ['POST', '/api/v1/assessments', {}],
      ['GET', '/api/v1/readiness'],
      ['POST', '/api/v1/readiness/snapshot'],
      [
        'PUT',
        `/api/v1/assessments/${a.id}/answers`,
        { answers: [{ question_key: 'TEST-Q-1', answer: true }] },
      ],
      ['POST', `/api/v1/assessments/${a.id}/tasks/generate`],
      ['PUT', `/api/v1/controls/${c1.id}/not-applicable`, { rationale: 'x' }],
    ] as Array<[string, string, unknown?]>) {
      expect((await call(deptOwner, method, path, body)).status, `${method} ${path}`).toBe(403);
    }
    // A department owner's tasks: only their own controls'.
    await call(ws.admin, 'POST', `/api/v1/assessments/${a.id}/tasks/generate`);
    const mine = (await call(deptOwner, 'GET', '/api/v1/tasks')).body.data;
    expect(mine.map((t: { control_id: string }) => t.control_id)).toEqual([c1.id]);

    // Consultant: contributes, cannot approve anything.
    expect((await patch(consultant, c2.id, { status: 'GAP', reason: 'x' })).status).toBe(200);
    expect(
      (
        await call(consultant, 'PUT', `/api/v1/controls/${c2.id}/not-applicable`, {
          rationale: 'x',
        })
      ).status,
    ).toBe(403);
    // Auditor without an audit engagement is refused everywhere; none can write.
    expect((await call(auditor, 'GET', '/api/v1/controls')).status).toBe(403);
    expect((await patch(auditor, c1.id, { status: 'GAP', reason: 'x' })).status).toBe(403);
  });

  it("staff cannot reach a workspace's compliance data without a support grant", async () => {
    const ws = await workspace();
    const sel = await selectTenant(operator.browser, ws.tenantId);
    expect(sel.status).toBeGreaterThanOrEqual(400);
    expect((await call(operator, 'GET', '/api/v1/controls')).status).toBeGreaterThanOrEqual(400);
  });
});

// ---- Separation of duties on verification ---------------------------------------------------

describe('control separation of duties (product owner decision, 21 Dec 2026)', () => {
  /** A started assessment with TEST-CTL-1 in review (evidence on file), submitted by `submitter`. */
  async function inReview(ws: Workspace, submitter: Actor) {
    const cat = await publishedCatalogue();
    const a = await start(ws.admin, cat.id);
    const c1 = byCode(await controls(ws.admin), 'TEST-CTL-1');
    evidence.link(ws.tenantId, c1.id, { evidenceId: crypto.randomUUID(), expiresAt: null });
    const detail = await move(submitter, c1.id, 'IN_REVIEW', 'synthetic: submitted for review');
    return { a, c1, detail: detail as Schemas['ComplianceControlDetail'] };
  }
  const lastStatusAudit = (tenantId: string, controlId: string) =>
    owner.auditEvent.findFirstOrThrow({
      where: { tenantId, targetId: controlId, action: 'control.status_changed' },
      orderBy: { seq: 'desc' },
    });

  it('with two approvers the submitter is refused, even when confirming; another approver verifies', async () => {
    const ws = await workspace();
    const po = await ws.as('PRIVACY_OFFICER');
    const { c1, detail } = await inReview(ws, ws.admin);
    expect(detail.review_submitted_by_id).toBe(ws.admin.userId);
    expect(detail.approver_count).toBe(2);

    for (const body of [
      { status: 'VERIFIED', reason: 'x' },
      { status: 'VERIFIED', reason: 'x', confirm_self_verification: true },
    ]) {
      const refused = await patch(ws.admin, c1.id, body);
      expect(refused.status).toBe(409);
      expect(code(refused)).toBe('verifier_must_differ');
    }
    expect((await owner.control.findUniqueOrThrow({ where: { id: c1.id } })).status).toBe(
      'IN_REVIEW',
    );

    const ok = await move(po, c1.id, 'VERIFIED', 'evidence reviewed');
    expect(ok).toMatchObject({
      status: 'VERIFIED',
      review_submitted_by_id: ws.admin.userId,
      verified_by_id: po.userId,
      self_verified: false,
    });
    expect(await owner.control.findUniqueOrThrow({ where: { id: c1.id } })).toMatchObject({
      reviewSubmittedById: ws.admin.userId,
      verifiedById: po.userId,
      selfVerified: false,
    });
    const audit = await lastStatusAudit(ws.tenantId, c1.id);
    expect(audit.actorId).toBe(po.userId);
    expect(audit.metadata).toMatchObject({ toStatus: 'VERIFIED', selfVerified: false });
  });

  it('a second client admin counts as an approver as well', async () => {
    const ws = await workspace();
    const admin2 = await ws.as('CLIENT_ADMIN');
    const { c1 } = await inReview(ws, ws.admin);
    expect(code(await patch(ws.admin, c1.id, { status: 'VERIFIED', reason: 'x' }))).toBe(
      'verifier_must_differ',
    );
    expect((await move(admin2, c1.id, 'VERIFIED')).verified_by_id).toBe(admin2.userId);
  });

  it('in a one-approver workspace the submitter verifies only with the confirmation, recorded as self-verification', async () => {
    const ws = await workspace();
    await ws.as('CONSULTANT'); // contributes, never approves: still one approver
    const { c1, detail } = await inReview(ws, ws.admin);
    expect(detail.approver_count).toBe(1);

    expect(code(await patch(ws.admin, c1.id, { status: 'VERIFIED', reason: 'x' }))).toBe(
      'self_verification_unconfirmed',
    );
    expect((await owner.control.findUniqueOrThrow({ where: { id: c1.id } })).status).toBe(
      'IN_REVIEW',
    );
    const ok = await selfVerify(ws.admin, c1.id);
    expect(ok).toMatchObject({
      review_submitted_by_id: ws.admin.userId,
      verified_by_id: ws.admin.userId,
      self_verified: true,
    });
    expect((await owner.control.findUniqueOrThrow({ where: { id: c1.id } })).selfVerified).toBe(
      true,
    );
    expect((await lastStatusAudit(ws.tenantId, c1.id)).metadata).toMatchObject({
      toStatus: 'VERIFIED',
      selfVerified: true,
    });
  });

  it("someone else's submission needs no confirmation and is not self-verification", async () => {
    const ws = await workspace();
    const consultant = await ws.as('CONSULTANT');
    const { a } = await inReview(ws, ws.admin);
    await answer(ws.admin, a.id, { 'TEST-Q-1': true });
    const c2 = byCode(await controls(ws.admin), 'TEST-CTL-2');
    evidence.link(ws.tenantId, c2.id, { evidenceId: crypto.randomUUID(), expiresAt: null });
    expect((await move(consultant, c2.id, 'IN_REVIEW')).review_submitted_by_id).toBe(
      consultant.userId,
    );
    // A confirmation sent anyway is ignored: the admin did not submit it.
    const ok = await patch(ws.admin, c2.id, {
      status: 'VERIFIED',
      reason: 'x',
      confirm_self_verification: true,
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ verified_by_id: ws.admin.userId, self_verified: false });
  });

  it('the confirmation goes only with VERIFIED; back in review the verifier is cleared and the new submitter recorded', async () => {
    const ws = await workspace();
    const po = await ws.as('PRIVACY_OFFICER');
    const { c1 } = await inReview(ws, ws.admin);
    for (const body of [
      { confirm_self_verification: true },
      { status: 'FAILED', reason: 'x', confirm_self_verification: true },
    ]) {
      expect((await patch(po, c1.id, body)).status).toBe(400);
    }
    await move(po, c1.id, 'VERIFIED');
    // Re-review by the privacy officer: they are now the submitter and may not verify it themselves.
    const back = await move(po, c1.id, 'IN_REVIEW', 'synthetic: review again');
    expect(back).toMatchObject({
      review_submitted_by_id: po.userId,
      verified_by_id: null,
      self_verified: false,
    });
    expect(code(await patch(po, c1.id, { status: 'VERIFIED', reason: 'x' }))).toBe(
      'verifier_must_differ',
    );
    expect((await move(ws.admin, c1.id, 'VERIFIED')).verified_by_id).toBe(ws.admin.userId);
  });
});
