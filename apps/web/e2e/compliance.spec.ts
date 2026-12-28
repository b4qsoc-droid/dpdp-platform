/**
 * Compliance in the browser: with no approved catalogue the module says so and shows nothing else;
 * once platform staff import and publish a (synthetic) catalogue a client admin starts an assessment,
 * answers the questionnaire, approves a not-applicable control, moves controls through their states,
 * creates tasks, and reads the readiness score with its label, blockers and limitations.
 * Completing a task never verifies a control; VERIFIED needs accepted evidence (seeded here as the
 * evidence module, D3, does not exist yet). Synthetic @example.test identities and TEST-* content only.
 */
import { BASE_URL } from './env';
import { seedMembership, seedPlatformStaff, seedTenant } from '@dpdp/database/test-support';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import {
  createVerifiedUser,
  enrolMfaViaApi,
  newContext,
  ownerDb,
  screenshotter,
  signInViaApi,
  uniqueEmail,
} from './helpers';
import { syntheticCatalogue } from './synthetic-catalogue';

test.describe.serial('compliance', () => {
  const adminEmail = uniqueEmail('compliance-admin');
  const staffEmail = uniqueEmail('compliance-staff');
  let tenantId = '';
  let adminId = '';
  let adminContext: BrowserContext;
  let admin: Page;
  let staffContext: BrowserContext;

  test.beforeAll(async ({ browser }) => {
    const owner = ownerDb();
    adminContext = await newContext(browser);
    adminId = await createVerifiedUser(adminContext, adminEmail, 'Cora Compliance-Admin');
    await signInViaApi(adminContext, adminEmail);
    await enrolMfaViaApi(adminContext);
    const tenant = await seedTenant(owner, adminId, 'ACTIVE');
    tenantId = tenant.id;
    await seedMembership(owner, tenantId, adminId, 'CLIENT_ADMIN');
    const trial = await owner.plan.findUniqueOrThrow({ where: { code: 'TRIAL' } });
    await owner.subscription.create({
      data: {
        tenantId,
        planId: trial.id,
        status: 'TRIALING',
        startsAt: new Date(),
        trialEndsAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000),
      },
    });
    const select = await adminContext.request.put('/api/v1/session/tenant', {
      headers: { origin: BASE_URL },
      data: { tenant_id: tenantId },
    });
    expect(select.status()).toBe(200);
    admin = await adminContext.newPage();

    staffContext = await newContext(browser);
    const staffId = await createVerifiedUser(staffContext, staffEmail, 'Sam Super-Admin');
    await seedPlatformStaff(owner, staffId, 'SUPER_ADMIN');
    await signInViaApi(staffContext, staffEmail);
    await enrolMfaViaApi(staffContext);
  });
  test.afterAll(async () => {
    await adminContext.close();
    await staffContext.close();
  });

  const row = (code: string) => admin.getByTestId(`control-${code}`);

  test('with no approved catalogue the module says so and shows nothing else', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await admin.goto('/compliance');
    await expect(admin.getByText('No approved catalogue loaded yet')).toBeVisible();
    await expect(admin.getByTestId('no-catalogue')).toBeVisible();
    await expect(admin.getByRole('link', { name: 'Controls' })).toHaveCount(0);
    await expect(admin.getByRole('button', { name: 'Start assessment' })).toHaveCount(0);
    for (const path of ['/compliance/controls', '/compliance/tasks', '/compliance/readiness']) {
      await admin.goto(path);
      await expect(admin.getByText('No approved catalogue loaded yet')).toBeVisible();
    }
    await shot('14-compliance-no-catalogue');
  });

  test('platform staff import a synthetic catalogue as DRAFT and publish it', async () => {
    const headers = { origin: BASE_URL };
    const imported = await staffContext.request.post('/api/v1/admin/catalogue/versions', {
      headers,
      data: { format: 'json', content: JSON.stringify(syntheticCatalogue()) },
    });
    expect(imported.status()).toBe(201);
    const version = (await imported.json()) as { id: string; status: string };
    expect(version.status).toBe('DRAFT');

    // A draft is not offered to workspaces.
    await admin.goto('/compliance');
    await expect(admin.getByText('No approved catalogue loaded yet')).toBeVisible();

    const published = await staffContext.request.post(
      `/api/v1/admin/catalogue/versions/${version.id}/publish`,
      { headers, data: { confirm_grc_approval: true } },
    );
    expect(published.status()).toBe(200);
    expect(((await published.json()) as { status: string }).status).toBe('APPROVED');
  });

  test('the client admin starts an assessment and answers the questionnaire', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await admin.goto('/compliance');
    await expect(admin.getByRole('heading', { name: 'Start an assessment' })).toBeVisible();
    // The picker names the catalogue in words, not only by its code (U04).
    await expect(admin.getByLabel('Catalogue version')).toContainText(
      'Synthetic framework, version',
    );
    await shot('15-compliance-start');
    await admin.getByRole('button', { name: 'Start assessment' }).click();
    await expect(admin).toHaveURL(/\/compliance\/assessment$/);
    await expect(admin.getByRole('heading', { name: 'Questionnaire' })).toBeVisible();
    await expect(admin.getByText('0 of 3 answered')).toBeVisible();

    // Answer two of three: the third keeps its dependent control undetermined.
    await admin.getByLabel('Synthetic yes/no question one?').selectOption('true');
    await admin.getByLabel('Synthetic yes/no question two?').selectOption('false');
    await admin.getByRole('button', { name: 'Save answers' }).click();
    const saved = admin.getByTestId('answers-saved');
    await expect(saved).toContainText('1 are not yet determined');
    await expect(saved).toContainText('1 are proposed as not applicable');

    await admin.getByLabel('Synthetic choice question?').selectOption('large');
    await admin.getByRole('button', { name: 'Save answers' }).click();
    await expect(admin.getByTestId('answers-saved')).toContainText('0 are not yet determined');
    await expect(admin.getByText('3 of 3 answered')).toBeVisible();
    await shot('16-compliance-questionnaire');
  });

  test('controls are listed with applicability, status and owner; not-applicable needs approval', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await admin.goto('/compliance/controls');
    await expect(admin.getByTestId('control-rows').getByRole('row')).toHaveCount(4);
    await expect(row('TEST-CTL-1')).toContainText('Applicable');
    await expect(row('TEST-CTL-1')).toContainText('Unknown');
    await expect(row('TEST-CTL-1')).toContainText('Unassigned');
    await expect(row('TEST-CTL-3')).toContainText('Not applicable (proposed)');
    await shot('17-compliance-controls');

    await row('TEST-CTL-3').getByRole('link', { name: 'TEST-CTL-3' }).click();
    await expect(admin.getByTestId('control-heading')).toContainText('TEST-CTL-3');
    // The control says where evidence is added, with a link (U14).
    await expect(admin.getByTestId('control-evidence-link').getByRole('link')).toHaveAttribute(
      'href',
      '/governance/evidence',
    );
    // A proposal has no status workflow of its own: it waits for an approver's rationale.
    await admin.getByLabel('Rationale').fill('Synthetic rationale: question two was answered no.');
    await admin.getByRole('button', { name: 'Approve not applicable' }).click();
    await expect(admin.getByText('Marked not applicable.')).toBeVisible();
    await expect(admin.getByText('Not applicable (approved)').first()).toBeVisible();
    await expect(admin.getByTestId('control-history')).toContainText('approved');
  });

  test('a control moves through its states; Verified needs accepted evidence', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await admin.goto('/compliance/controls');
    await row('TEST-CTL-1').getByRole('link', { name: 'TEST-CTL-1' }).click();
    const status = admin.locator('p', { has: admin.getByTestId('control-status') }).first();

    await admin.getByLabel('New status').selectOption('GAP');
    await admin.getByLabel('Reason').fill('Synthetic reason: nothing in place yet.');
    await admin.getByRole('button', { name: 'Update status' }).click();
    await expect(admin.getByText('Status updated.')).toBeVisible();
    await expect(status).toContainText('Gap');

    await admin.getByLabel('New status').selectOption('IN_REVIEW');
    await admin.getByLabel('Reason').fill('Synthetic reason: ready for review.');
    await admin.getByRole('button', { name: 'Update status' }).click();
    await expect(status).toContainText('In review');

    // No accepted evidence yet: the API refuses and the page says so. The admin is the only approver
    // and submitted the control, so verifying it needs the explicit self-verification confirmation.
    await admin.getByLabel('New status').selectOption('VERIFIED');
    await admin.getByLabel('Reason').fill('Synthetic reason: reviewed.');
    await expect(admin.getByTestId('separation-rule')).toBeVisible();
    await expect(admin.getByTestId('update-status')).toBeDisabled();
    await admin.getByTestId('confirm-self-verification').check();
    await admin.getByRole('button', { name: 'Update status' }).click();
    await expect(admin.getByTestId('control-error')).toBeVisible();
    await expect(status).toContainText('In review');

    // The evidence module is not built; seed what it would hold: accepted, unexpired evidence.
    const owner = ownerDb();
    const control = await owner.control.findFirstOrThrow({
      where: { tenantId, controlDefinition: { code: 'TEST-CTL-1' } },
    });
    const evidence = await owner.evidence.create({
      data: {
        tenantId,
        title: 'Synthetic evidence',
        evidenceType: 'ATTESTATION',
        source: 'Synthetic source',
        collectedAt: new Date(),
        sha256: '0'.repeat(64),
        status: 'ACCEPTED',
        submittedById: adminId,
      },
    });
    await owner.evidenceLink.create({
      data: { tenantId, evidenceId: evidence.id, controlId: control.id, createdById: adminId },
    });

    await admin.reload();
    await expect(admin.getByTestId('evidence-count')).toHaveText('1');
    await admin.getByLabel('New status').selectOption('VERIFIED');
    await admin.getByLabel('Reason').fill('Synthetic reason: evidence reviewed.');
    await admin.getByTestId('confirm-self-verification').check();
    await admin.getByRole('button', { name: 'Update status' }).click();
    await expect(admin.getByText('Status updated.')).toBeVisible();
    await expect(
      admin.locator('p', { has: admin.getByTestId('control-status') }).first(),
    ).toContainText('Verified');
    await expect(admin.getByTestId('self-verified')).toBeVisible();
    const verified = await owner.control.findUniqueOrThrow({ where: { id: control.id } });
    expect(verified).toMatchObject({
      status: 'VERIFIED',
      reviewSubmittedById: adminId,
      verifiedById: adminId,
      selfVerified: true,
    });
    await expect(admin.getByTestId('control-history')).toContainText('Gap');
    await shot('18-compliance-control');
  });

  test('tasks are created once per control, and finishing one does not verify its control', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await admin.goto('/compliance/tasks');
    await expect(admin.getByText('No tasks yet')).toBeVisible();
    await admin.getByRole('button', { name: 'Create tasks' }).click();
    // TEST-CTL-1 is verified and TEST-CTL-3 is approved not applicable: two controls remain.
    await expect(admin.getByTestId('tasks-generated')).toContainText('2 tasks created');
    await expect(admin.getByTestId('task-rows').getByRole('row')).toHaveCount(2);

    await admin.getByRole('button', { name: 'Create tasks' }).click();
    await expect(admin.getByTestId('tasks-generated')).toContainText(
      '0 tasks created, 2 already existed',
    );
    await expect(admin.getByTestId('task-rows').getByRole('row')).toHaveCount(2);

    const first = admin.getByTestId('task-rows').getByRole('row').first();
    await first.getByLabel('Task status').selectOption('DONE');
    await expect(first.getByLabel('Task status')).toHaveValue('DONE');
    await admin.reload();
    await expect(admin.getByTestId('task-rows').getByLabel('Task status').first()).toHaveValue(
      'DONE',
    );
    await shot('19-compliance-tasks');

    // Its control is still not verified.
    await admin.goto('/compliance/controls');
    await expect(row('TEST-CTL-2')).toContainText('Unknown');
    await expect(row('TEST-CTL-4')).toContainText('Unknown');
  });

  test('readiness shows the score with its label, the blockers and the limitations', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await admin.goto('/compliance/readiness');
    await expect(admin.getByTestId('readiness-label')).toHaveText(
      'Readiness score, not a legal opinion',
    );
    // One verified of three applicable (the approved not-applicable control is left out).
    await expect(admin.getByTestId('readiness-score')).toHaveText('33.33%');
    await expect(admin.getByTestId('readiness-counts')).toContainText('1 verified of 3 applicable');
    await expect(admin.getByTestId('readiness-ready')).toContainText('Not ready');
    const blockers = admin.getByTestId('readiness-blockers');
    await expect(blockers).toContainText('TEST-CTL-2');
    await expect(blockers).toContainText('TEST-CTL-4');
    await expect(blockers).not.toContainText('TEST-CTL-1');
    await expect(admin.getByTestId('readiness-limitations')).toContainText(/not a legal opinion/i);

    await admin.getByRole('button', { name: 'Store a snapshot' }).click();
    await expect(admin.getByTestId('snapshot-rows').getByRole('row')).toHaveCount(1);
    await expect(admin.getByTestId('snapshot-rows')).toContainText('33.33%');
    await shot('20-compliance-readiness');

    // The snapshot is stored with the catalogue version it was computed against.
    const stored = await ownerDb().readinessResult.findMany({ where: { tenantId } });
    expect(stored).toHaveLength(1);
    expect(stored[0]!.catalogueVersionId).toBeTruthy();
  });
});
