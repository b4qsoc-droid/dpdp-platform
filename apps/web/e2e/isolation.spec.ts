/**
 * T02 in the browser: the production build, real API, Postgres, Redis and object store. Two workspaces,
 * each with a CLIENT_ADMIN. Workspace B's admin opens the pages of workspace A's document and control by
 * their real ids: the server renders "not found" (404) and none of A's content, while A's own admin sees
 * the same pages. The REST sweep over every route is packages/auth/test/release-gate-t02-isolation.test.ts;
 * this proves the server-rendered pages, which call the router in-process, behave the same way.
 */
import { randomBytes } from 'node:crypto';
import { seedMembership, seedTenant } from '@dpdp/database/test-support';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { BASE_URL } from './env';
import {
  createVerifiedUser,
  enrolMfaViaApi,
  newContext,
  ownerDb,
  signInViaApi,
  uniqueEmail,
} from './helpers';

const DAY = 24 * 60 * 60 * 1000;
const s = randomBytes(3).toString('hex');
const DOC_TITLE = `TEST isolation document ${s}`;
const CONTROL_TITLE = `Synthetic isolation control ${s}`;

interface Side {
  context: BrowserContext;
  page: Page;
  tenantId: string;
  adminId: string;
}

async function workspaceAdmin(browser: Browser, label: string): Promise<Side> {
  const owner = ownerDb();
  const context = await newContext(browser);
  const email = uniqueEmail(label);
  const adminId = await createVerifiedUser(context, email, 'Iso Admin');
  await signInViaApi(context, email);
  await enrolMfaViaApi(context);
  const tenant = await seedTenant(owner, adminId, 'ACTIVE');
  await seedMembership(owner, tenant.id, adminId, 'CLIENT_ADMIN');
  const trial = await owner.plan.findUniqueOrThrow({ where: { code: 'TRIAL' } });
  await owner.subscription.create({
    data: {
      tenantId: tenant.id,
      planId: trial.id,
      status: 'TRIALING',
      startsAt: new Date(),
      trialEndsAt: new Date(Date.now() + 9 * DAY),
    },
  });
  const select = await context.request.put('/api/v1/session/tenant', {
    headers: { origin: BASE_URL },
    data: { tenant_id: tenant.id },
  });
  expect(select.status()).toBe(200);
  return { context, page: await context.newPage(), tenantId: tenant.id, adminId };
}

test.describe.serial('T02: another workspace’s pages are not found', () => {
  let a: Side;
  let b: Side;
  let documentId = '';
  let controlId = '';

  test.beforeAll(async ({ browser }) => {
    const owner = ownerDb();
    a = await workspaceAdmin(browser, 'iso-a');
    b = await workspaceAdmin(browser, 'iso-b');

    // A's control: a synthetic approved catalogue, an assessment and one control (owner role).
    const framework = await owner.regulatoryFramework.create({
      data: { code: `TEST-FW-ISO-${s}`, name: 'Synthetic framework' },
    });
    const version = await owner.catalogueVersion.create({
      data: {
        frameworkId: framework.id,
        version: `0.9.${s}`,
        legalSourceNote: 'Synthetic test data. Not a legal source.',
      },
    });
    const definition = await owner.controlDefinition.create({
      data: {
        catalogueVersionId: version.id,
        code: `TEST-CTL-ISO-${s}`,
        title: CONTROL_TITLE,
        description: 'Synthetic.',
        category: 'TEST_CATEGORY',
        evidenceCriteria: [],
        isMandatory: true,
        sortOrder: 0,
      },
    });
    await owner.catalogueVersion.update({
      where: { id: version.id },
      data: { status: 'APPROVED', approvedById: a.adminId, approvedAt: new Date() },
    });
    const assessment = await owner.assessment.create({
      data: {
        tenantId: a.tenantId,
        catalogueVersionId: version.id,
        type: 'DPDP_READINESS',
        status: 'IN_PROGRESS',
        title: 'Synthetic assessment',
        startedById: a.adminId,
      },
    });
    controlId = (
      await owner.control.create({
        data: {
          tenantId: a.tenantId,
          assessmentId: assessment.id,
          controlDefinitionId: definition.id,
          applicability: 'APPLICABLE',
          status: 'GAP',
        },
      })
    ).id;

    // A's document, made through the API as A's admin (an upload awaiting its file).
    const created = await a.context.request.post('/api/v1/documents/uploads', {
      headers: { origin: BASE_URL },
      data: {
        title: DOC_TITLE,
        document_type: 'TEST_TYPE',
        file: { file_name: 'iso.pdf', content_type: 'application/pdf', size_bytes: 100 },
      },
    });
    expect(created.status()).toBe(201);
    documentId = ((await created.json()) as { document: { id: string } }).document.id;
  });

  test.afterAll(async () => {
    await a.context.close();
    await b.context.close();
  });

  test("A's admin sees A's document and control pages (the ids are real)", async () => {
    const doc = await a.page.goto(`/documents/${documentId}`);
    expect(doc?.status()).toBe(200);
    await expect(a.page.getByText(DOC_TITLE).first()).toBeVisible();
    const control = await a.page.goto(`/compliance/controls/${controlId}`);
    expect(control?.status()).toBe(200);
    await expect(a.page.getByText(CONTROL_TITLE).first()).toBeVisible();
  });

  test("B's admin gets 404 pages with none of A's content, and the API agrees", async () => {
    for (const path of [`/documents/${documentId}`, `/compliance/controls/${controlId}`]) {
      const res = await b.page.goto(path);
      expect(res?.status(), path).toBe(404);
      const html = await b.page.content();
      for (const secret of [DOC_TITLE, CONTROL_TITLE, a.tenantId]) {
        expect(html, `${path} shows ${secret}`).not.toContain(secret);
      }
    }
    for (const path of [
      `/api/v1/documents/${documentId}`,
      `/api/v1/documents/${documentId}/versions/1/file`,
      `/api/v1/controls/${controlId}`,
    ]) {
      const res = await b.context.request.get(path);
      expect(res.status(), path).toBe(404);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('not_found');
    }
    // B's own document list does not carry A's document.
    const list = await b.context.request.get('/api/v1/documents');
    expect(list.status()).toBe(200);
    expect(await list.text()).not.toContain(documentId);
  });
});
