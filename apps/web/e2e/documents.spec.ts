/**
 * Policies and documents (M28) and language settings (M35) in the browser, against the real API,
 * worker, Postgres, Redis and object store. A super admin imports a synthetic template
 * (TEST-TEMPLATE-1-*) and approves it with the GRC confirmation; a client admin generates a draft,
 * edits and submits it; a privacy officer approves it (the submitter may not, in a workspace with two
 * approvers); the admin publishes it, links a control (whose status does not change) and downloads
 * the Markdown and PDF the worker makes. No policy text: the template is synthetic and says so.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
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

const DAY = 24 * 60 * 60 * 1000;
const isoDay = (days: number) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);

const s = randomBytes(3).toString('hex');
const CODE = `TEST-TEMPLATE-1-${s}`;
const TEMPLATE_TITLE = `Synthetic template ${s}`;
const BODY = [
  '# {{organisation_name}}: TEST-TEMPLATE-1',
  '',
  'Synthetic test template. Not a policy and not legal text.',
  '',
  '- Responsible: {{responsible_owner}}',
  '- Scope: {{scope}}',
  '- References: {{references}}',
  '',
  'Version {{version}}, approved {{approval_date}}, effective {{effective_date}}, review {{review_date}}.',
].join('\n');

test.describe.serial('documents and languages', () => {
  let tenantId = '';
  let tenantName = '';
  let controlId = '';
  let staffContext: BrowserContext;
  let adminContext: BrowserContext;
  let officerContext: BrowserContext;
  let staff: Page;
  let admin: Page;
  let officer: Page;
  let documentUrl = '';

  async function joinWorkspace(context: BrowserContext) {
    const select = await context.request.put('/api/v1/session/tenant', {
      headers: { origin: BASE_URL },
      data: { tenant_id: tenantId },
    });
    expect(select.status()).toBe(200);
  }

  test.beforeAll(async ({ browser }) => {
    const owner = ownerDb();

    staffContext = await newContext(browser);
    const staffEmail = uniqueEmail('docs-super');
    const staffId = await createVerifiedUser(staffContext, staffEmail, 'Sue Super');
    await seedPlatformStaff(owner, staffId, 'SUPER_ADMIN');
    await signInViaApi(staffContext, staffEmail);
    await enrolMfaViaApi(staffContext);
    staff = await staffContext.newPage();

    adminContext = await newContext(browser);
    const adminEmail = uniqueEmail('docs-admin');
    const adminId = await createVerifiedUser(adminContext, adminEmail, 'Ada Docs-Admin');
    await signInViaApi(adminContext, adminEmail);
    await enrolMfaViaApi(adminContext);
    const tenant = await seedTenant(owner, adminId, 'ACTIVE');
    tenantId = tenant.id;
    tenantName = tenant.name;
    await seedMembership(owner, tenantId, adminId, 'CLIENT_ADMIN');
    const trial = await owner.plan.findUniqueOrThrow({ where: { code: 'TRIAL' } });
    await owner.subscription.create({
      data: {
        tenantId,
        planId: trial.id,
        status: 'TRIALING',
        startsAt: new Date(),
        trialEndsAt: new Date(Date.now() + 9 * DAY),
      },
    });
    await joinWorkspace(adminContext);
    admin = await adminContext.newPage();

    officerContext = await newContext(browser);
    const officerEmail = uniqueEmail('docs-officer');
    const officerId = await createVerifiedUser(officerContext, officerEmail, 'Oli Officer');
    await signInViaApi(officerContext, officerEmail);
    await enrolMfaViaApi(officerContext);
    await seedMembership(owner, tenantId, officerId, 'PRIVACY_OFFICER');
    await joinWorkspace(officerContext);
    officer = await officerContext.newPage();

    // A synthetic catalogue and an open assessment, so the template's control mapping has a control
    // to suggest. Its status must survive a document link unchanged.
    const framework = await owner.regulatoryFramework.create({
      data: { code: `TEST-FW-D-${s}`, name: 'Synthetic framework' },
    });
    const version = await owner.catalogueVersion.create({
      data: {
        frameworkId: framework.id,
        version: `0.1.${s}`,
        legalSourceNote: 'Synthetic test data. Not a legal source.',
      },
    });
    const def = await owner.controlDefinition.create({
      data: {
        catalogueVersionId: version.id,
        code: `TEST-CTL-D-${s}`,
        title: 'Synthetic document control',
        description: 'Synthetic.',
        category: 'TEST_CATEGORY',
        evidenceCriteria: [],
        isMandatory: true,
        sortOrder: 0,
      },
    });
    await owner.catalogueVersion.update({
      where: { id: version.id },
      data: { status: 'APPROVED', approvedById: adminId, approvedAt: new Date() },
    });
    const assessment = await owner.assessment.create({
      data: {
        tenantId,
        catalogueVersionId: version.id,
        type: 'DPDP_READINESS',
        status: 'IN_PROGRESS',
        title: 'Synthetic assessment',
        startedById: adminId,
      },
    });
    const control = await owner.control.create({
      data: {
        tenantId,
        assessmentId: assessment.id,
        controlDefinitionId: def.id,
        applicability: 'APPLICABLE',
        status: 'GAP',
      },
    });
    controlId = control.id;
  });
  test.afterAll(async () => {
    await staffContext.close();
    await adminContext.close();
    await officerContext.close();
  });

  test('a super admin imports a synthetic template and approves it with the GRC confirmation', async ({}, testInfo) => {
    const shot = screenshotter(staff, testInfo);
    await staff.goto('/admin/templates');
    await expect(staff.getByRole('heading', { name: 'Document templates' })).toBeVisible();

    // An unknown placeholder is refused with the reason, and nothing is stored.
    await staff.getByLabel('Code', { exact: true }).fill(CODE);
    await staff.getByLabel('Title', { exact: true }).fill(TEMPLATE_TITLE);
    await staff.getByLabel('Category').fill('TEST_CATEGORY');
    await staff.getByLabel('Template text (Markdown)').fill('# {{not_a_placeholder}}');
    await staff.getByRole('button', { name: 'Import' }).click();
    await expect(staff.getByTestId('import-error')).toContainText('The template was refused');
    await expect(staff.getByTestId('import-issues')).toContainText('not_a_placeholder');

    await staff.getByLabel('Template text (Markdown)').fill(BODY);
    await staff.getByLabel('Control codes', { exact: true }).first().fill(`TEST-CTL-D-${s}`);
    await staff.getByRole('button', { name: 'Import' }).click();
    await expect(staff.getByTestId('import-notice')).toContainText(`Imported ${CODE} version 1`);

    const card = staff.getByTestId(`template-${CODE}`);
    await expect(card.getByTestId('template-version-status')).toHaveText('Draft');
    await expect(card).toContainText('{{organisation_name}}');
    const approve = card.getByTestId('approve-template');
    await expect(approve).toBeDisabled();
    await card.getByTestId('confirm-grc-approval').check();
    await approve.click();
    await expect(card.getByTestId('template-version-status')).toHaveText('Approved');
    await shot('40-templates');
  });

  test('a client admin generates a draft, edits it and submits it; they may not approve it', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await admin.goto('/documents');
    await expect(admin.getByTestId('no-documents')).toBeVisible();
    await admin.getByTestId('new-document').click();

    await admin
      .getByLabel('Template', { exact: true })
      .selectOption({ label: `${CODE} · ${TEMPLATE_TITLE} (v1)` });
    await expect(admin.getByTestId('template-controls')).toContainText(`TEST-CTL-D-${s}`);
    await admin.getByLabel('Title', { exact: true }).fill(`TEST document ${s}`);
    await admin.getByLabel('Responsible owner').fill('TEST responsible role');
    await admin.getByLabel('Scope', { exact: true }).fill('TEST scope');
    // References are left empty: the draft keeps the placeholder and cannot be submitted yet.
    await admin.getByLabel('Effective date').fill(isoDay(1));
    await admin.getByLabel('Review date').fill(isoDay(180));
    await admin.getByTestId('create-document').click();

    await expect(admin.getByTestId('document-heading')).toHaveText(`TEST document ${s}`);
    documentUrl = admin.url();
    await expect(admin.getByTestId('document-status')).toHaveText('Draft');
    await expect(admin.getByTestId('link-disclaimer')).toContainText('does not change the control');
    await expect(admin.getByTestId('unfilled-placeholders')).toContainText('{{references}}');

    await admin.getByTestId('submit-document').click();
    await expect(admin.getByTestId('workflow-error')).toContainText(
      'placeholders are still unfilled',
    );

    const body = admin.getByLabel('Text (Markdown)');
    const text = await body.inputValue();
    expect(text).toContain(tenantName);
    expect(text).toContain('TEST responsible role');
    await body.fill(
      text.replace('{{references}}', 'TEST references') + '\n\nTEST edit by the admin.',
    );
    await admin.getByLabel('Change note').fill('TEST first draft');
    await admin.getByTestId('save-draft').click();
    await expect(admin.getByTestId('draft-saved')).toBeVisible();
    await expect(admin.getByTestId('unfilled-placeholders')).toHaveCount(0);
    await expect(admin.getByTestId('document-preview')).toContainText('TEST edit by the admin.');

    await admin.getByTestId('submit-document').click();
    await expect(admin.getByTestId('document-status')).toHaveText('In review');
    // Two approvers in this workspace: the submitter is told someone else must approve.
    await expect(admin.getByTestId('approver-must-differ')).toBeVisible();
    await expect(admin.getByTestId('approve-document')).toBeDisabled();
    const refused = await adminContext.request.post(
      `/api/v1/documents/${documentUrl.split('/').pop()}/approve`,
      { headers: { origin: BASE_URL }, data: {} },
    );
    expect(refused.status()).toBe(409);
    expect((await refused.json()).error.code).toBe('approver_must_differ');
    await shot('41-document-in-review');
  });

  test('a privacy officer approves; the admin publishes; the history keeps both steps', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await officer.goto(documentUrl);
    await expect(officer.getByTestId('approver-must-differ')).toHaveCount(0);
    await officer.getByTestId('approve-document').click();
    await expect(officer.getByTestId('document-status')).toHaveText('Approved');

    await admin.goto(documentUrl);
    await admin.getByTestId('publish-document').click();
    await expect(admin.getByTestId('document-status')).toHaveText('Published');
    const history = admin.getByTestId('version-history');
    await expect(history).toContainText('Published');
    await expect(history).toContainText('Oli Officer');
    await expect(history).toContainText('SHA-256');
    await expect(history.getByTestId('self-approved')).toHaveCount(0);
    // The record placeholders are filled in the approved text.
    const preview = admin.getByTestId('document-preview');
    await expect(preview).toContainText('Version 1, approved');
    await expect(preview).not.toContainText('{{');
    await shot('42-document-published');
  });

  test('linking a suggested control leaves its status unchanged', async () => {
    await admin.goto(documentUrl);
    await admin.getByTestId(`link-TEST-CTL-D-${s}`).click();
    const linked = admin.getByTestId('linked-controls');
    await expect(linked).toContainText(`TEST-CTL-D-${s}`);
    await expect(linked.getByTestId('control-status')).toHaveText('Gap');
    await expect(admin.getByTestId('no-verification-note')).toContainText('not a claim');
    const control = await ownerDb().control.findUniqueOrThrow({ where: { id: controlId } });
    expect(control.status).toBe('GAP');
    expect(control.verifiedAt).toBeNull();
  });

  test('the worker makes the Markdown and PDF of the approved version', async () => {
    await admin.goto(documentUrl);
    await admin.getByTestId('export-MARKDOWN').click();
    const row = admin.getByTestId('export-list').getByRole('row').nth(1);
    await expect(row.getByTestId('export-status')).toHaveText('Ready', { timeout: 60_000 });
    const [md] = await Promise.all([
      admin.waitForEvent('download'),
      row.getByTestId('download-export').click(),
    ]);
    expect(md.suggestedFilename()).toMatch(/\.md$/);
    const text = readFileSync((await md.path())!, 'utf8');
    expect(text).toContain('TEST edit by the admin.');
    expect(text).toContain('TEST references');
    expect(text).not.toContain('{{');

    await admin.goto(documentUrl);
    await admin.getByTestId('export-PDF').click();
    const pdfRow = admin.getByTestId('export-list').getByRole('row').nth(1);
    await expect(pdfRow).toContainText('PDF');
    await expect(pdfRow.getByTestId('export-status')).toHaveText('Ready', { timeout: 90_000 });
    const [pdf] = await Promise.all([
      admin.waitForEvent('download'),
      pdfRow.getByTestId('download-export').click(),
    ]);
    expect(pdf.suggestedFilename()).toMatch(/\.pdf$/);
    expect(
      readFileSync((await pdf.path())!)
        .subarray(0, 5)
        .toString('latin1'),
    ).toBe('%PDF-');

    await admin.goto('/documents');
    await expect(admin.getByTestId('document-list')).toContainText(`TEST document ${s}`);
    await expect(admin.getByTestId('document-list')).toContainText('Published');
  });

  test('language settings: English is the default; other languages are not yet available', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await admin.goto('/settings/languages');
    const approved = admin.getByTestId('approved-languages');
    await expect(approved.getByRole('row')).toHaveCount(2); // header + English
    await expect(admin.getByTestId('language-en-IN')).toContainText('Default');
    const others = admin.getByTestId('unavailable-languages');
    await expect(others).toContainText('Hindi');
    await expect(others).toContainText('Tamil');
    await expect(others.getByText('Not yet available')).toHaveCount(22);
    const refused = await adminContext.request.put('/api/v1/tenant/languages/hi-IN', {
      headers: { origin: BASE_URL },
    });
    expect(refused.status()).toBe(409);
    expect((await refused.json()).error.code).toBe('language_not_available');
    await expect(admin.locator('html')).toHaveAttribute('lang', 'en-IN');
    await shot('43-languages');
  });
});
