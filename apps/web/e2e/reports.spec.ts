/**
 * The workspace home (M06) and reports (M34) in the browser, against the real worker, Postgres, Redis
 * and the local S3-compatible object store. The home page shows only counts that exist: with no
 * assessment it says so, then real figures once one exists. A report is requested in the UI, generated
 * by the background worker (CSV, and a PDF rendered in headless Chromium), and downloaded through a
 * signed link to the private bucket. Synthetic @example.test identities and TEST-* content only.
 */
import { readFileSync } from 'node:fs';
import { BASE_URL } from './env';
import {
  auditSafeSuffix,
  seedMembership,
  seedTenant,
  seedVerifiedControl,
} from '@dpdp/database/test-support';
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

test.describe.serial('dashboard and reports', () => {
  const adminEmail = uniqueEmail('reports-admin');
  const officerEmail = uniqueEmail('reports-officer');
  let tenantId = '';
  let adminId = '';
  let adminContext: BrowserContext;
  let officerContext: BrowserContext;
  let admin: Page;
  let officer: Page;

  async function joinWorkspace(context: BrowserContext) {
    const select = await context.request.put('/api/v1/session/tenant', {
      headers: { origin: BASE_URL },
      data: { tenant_id: tenantId },
    });
    expect(select.status()).toBe(200);
  }

  test.beforeAll(async ({ browser }) => {
    const owner = ownerDb();
    adminContext = await newContext(browser);
    adminId = await createVerifiedUser(adminContext, adminEmail, 'Rita Reports-Admin');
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
        trialEndsAt: new Date(Date.now() + 9 * DAY),
      },
    });
    await joinWorkspace(adminContext);
    admin = await adminContext.newPage();

    officerContext = await newContext(browser);
    const officerId = await createVerifiedUser(officerContext, officerEmail, 'Omar Officer');
    await signInViaApi(officerContext, officerEmail);
    await enrolMfaViaApi(officerContext);
    await seedMembership(owner, tenantId, officerId, 'PRIVACY_OFFICER');
    await joinWorkspace(officerContext);
    officer = await officerContext.newPage();
  });
  test.afterAll(async () => {
    await adminContext.close();
    await officerContext.close();
  });

  test('the home page with no assessment says so and invents nothing', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await admin.goto('/workspace');
    await expect(admin.getByTestId('workspace-heading')).toBeVisible();
    await expect(admin.getByText('Not built yet')).toHaveCount(0);
    await expect(admin.getByText('None of the privacy modules has a screen yet')).toHaveCount(0);
    // Real counts: this workspace has no tasks, one member and no invitations.
    await expect(admin.getByTestId('tasks-open')).toHaveText('0');
    await expect(admin.getByTestId('member-count')).toHaveText('2');
    await expect(admin.getByTestId('pending-invitations')).toHaveText('0');
    await expect(admin.getByTestId('trial-end')).toBeVisible();
    // No assessment: no score, no per-status counts.
    await expect(admin.getByTestId('readiness-score')).toHaveCount(0);
    await expect(admin.getByTestId('dashboard-readiness-empty')).toContainText('No assessment');
    await expect(admin.getByTestId('dashboard-controls-empty')).toContainText('No assessment');
    // An empty workspace gets a static "First steps" list of real screens (U06).
    await expect(admin.getByTestId('first-steps')).toBeVisible();
    await expect(admin.getByTestId('first-step-team').getByRole('link')).toHaveAttribute(
      'href',
      '/settings/team',
    );
    await expect(admin.getByTestId('first-step-assessment').getByRole('link')).toHaveAttribute(
      'href',
      '/compliance',
    );
    await shot('21-dashboard-empty');
  });

  test('with an assessment and tasks the home page shows the real counts', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    const owner = ownerDb();
    const s = auditSafeSuffix();
    const framework = await owner.regulatoryFramework.create({
      data: { code: `TEST-FW-${s}`, name: 'Synthetic framework' },
    });
    const version = await owner.catalogueVersion.create({
      data: {
        frameworkId: framework.id,
        version: `0.0.${s}`,
        legalSourceNote: 'Synthetic test data. Not a legal source.',
      },
    });
    const statuses = ['VERIFIED', 'GAP', 'GAP', 'PARTIAL', 'UNKNOWN'] as const;
    const defs: string[] = [];
    for (const [i] of statuses.entries()) {
      const d = await owner.controlDefinition.create({
        data: {
          catalogueVersionId: version.id,
          code: `TEST-CTL-${i + 1}`,
          title: `Synthetic control ${i + 1}`,
          description: 'Synthetic.',
          category: 'TEST_CATEGORY',
          evidenceCriteria: [],
          isMandatory: true,
          sortOrder: i,
        },
      });
      defs.push(d.id);
    }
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
    for (const [i, status] of statuses.entries()) {
      // A control is verified only through review (the database records who verified it).
      const control = await owner.control.create({
        data: {
          tenantId,
          assessmentId: assessment.id,
          controlDefinitionId: defs[i]!,
          applicability: 'APPLICABLE',
          status: status === 'VERIFIED' ? 'IN_REVIEW' : status,
        },
      });
      if (status === 'VERIFIED') await seedVerifiedControl(owner, control.id, adminId);
    }
    const task = (title: string, dueAt: Date | null) =>
      owner.task.create({ data: { tenantId, title, dueAt, createdById: adminId } });
    await task('TEST overdue task', new Date(Date.now() - 3 * DAY));
    await task('TEST task due soon', new Date(Date.now() + 2 * DAY));
    await task('TEST later task', new Date(Date.now() + 40 * DAY));

    await admin.goto('/workspace');
    await expect(admin.getByTestId('tasks-open')).toHaveText('3');
    await expect(admin.getByTestId('tasks-overdue')).toHaveText('1');
    await expect(admin.getByTestId('tasks-due-week')).toHaveText('1');
    await expect(admin.getByTestId('controls-GAP')).toHaveText('2');
    await expect(admin.getByTestId('controls-PARTIAL')).toHaveText('1');
    await expect(admin.getByTestId('controls-UNKNOWN')).toHaveText('1');
    await expect(admin.getByTestId('readiness-score')).toBeVisible();
    await expect(admin.getByTestId('dashboard-readiness')).toContainText(
      'Readiness score, not a legal opinion',
    );
    await expect(admin.getByTestId('readiness-state')).toContainText('blocker');
    await expect(admin.getByTestId('readiness-blockers')).toContainText('TEST-CTL-2');
    await expect(admin.getByTestId('dashboard-readiness-empty')).toHaveCount(0);
    // Once an assessment exists the first-steps card goes away.
    await expect(admin.getByTestId('first-steps')).toHaveCount(0);
    // A blocker is described in words, not as a raw status code (U16).
    await expect(admin.getByTestId('readiness-blockers')).not.toContainText('UNKNOWN');
    await shot('22-dashboard');
  });

  test('a client admin requests a CSV, the worker makes it, and it downloads', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await admin.goto('/reports');
    await expect(admin.getByTestId('no-reports')).toBeVisible();
    await admin.getByLabel('Report').selectOption('TASKS');
    await admin.getByRole('button', { name: 'Request report' }).click();
    await expect(admin.getByTestId('request-report-notice')).toBeVisible();
    const row = admin.getByTestId('report-row').first();
    await expect(row.getByTestId('report-status')).toHaveText('Ready', { timeout: 60_000 });
    await expect(row).toContainText('3 rows');
    await expect(row).toContainText('SHA-256');

    const [download] = await Promise.all([
      admin.waitForEvent('download'),
      row.getByTestId('report-download').click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/\.csv$/);
    const text = readFileSync((await download.path())!, 'utf8');
    expect(text).toContain('TEST overdue task');
    expect(text).toContain('TEST later task');
    // The file says what it is (workspace, time, catalogue version), then the header and 3 tasks.
    const lines = text.split('\r\n').filter(Boolean);
    expect(lines[0]).toContain('Report,Tasks');
    expect(text).toContain('Generated at (UTC),');
    expect(text).toContain('Catalogue version,');
    const header = lines.findIndex((l) => l.startsWith('task_id,'));
    expect(header).toBeGreaterThan(0);
    expect(lines.slice(header + 1)).toHaveLength(3);
    await shot('23-reports');
  });

  test('the readiness report is a PDF with the label, and the controls register a CSV', async () => {
    await admin.goto('/reports');
    await admin.getByLabel('Report').selectOption('READINESS');
    await admin.getByRole('button', { name: 'Request report' }).click();
    const row = admin.getByTestId('report-row').first();
    await expect(row).toContainText('Readiness report (PDF)');
    await expect(row.getByTestId('report-status')).toHaveText('Ready', { timeout: 90_000 });
    const [pdf] = await Promise.all([
      admin.waitForEvent('download'),
      row.getByTestId('report-download').click(),
    ]);
    expect(pdf.suggestedFilename()).toMatch(/\.pdf$/);
    const bytes = readFileSync((await pdf.path())!);
    expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');

    await admin.getByLabel('Report').selectOption('CONTROLS_REGISTER');
    await admin.getByRole('button', { name: 'Request report' }).click();
    const register = admin.getByTestId('report-row').first();
    await expect(register).toContainText('Controls register (CSV)');
    await expect(register.getByTestId('report-status')).toHaveText('Ready', { timeout: 60_000 });
    await expect(register).toContainText('5 rows');
    await expect(admin.getByTestId('report-row')).toHaveCount(3);
  });

  test('the audit trail export needs a date range and is offered to admins and auditors only', async () => {
    await admin.goto('/reports');
    await admin.getByLabel('Report').selectOption('AUDIT_TRAIL');
    const today = new Date().toISOString().slice(0, 10);
    await admin.getByLabel('From (UTC, inclusive)').fill(today);
    await admin.getByLabel('To (UTC, inclusive)').fill(today);
    await admin.getByRole('button', { name: 'Request report' }).click();
    const row = admin.getByTestId('report-row').first();
    await expect(row).toContainText('Audit trail export (CSV)');
    await expect(row.getByTestId('report-status')).toHaveText('Ready', { timeout: 60_000 });

    // A privacy officer may request reports but is not offered, and cannot see, the audit trail.
    await officer.goto('/reports');
    await expect(officer.getByLabel('Report')).toBeVisible();
    await expect(officer.getByRole('option', { name: /Audit trail/ })).toHaveCount(0);
    await expect(officer.getByRole('option', { name: /Tasks/ })).toHaveCount(1);
    await expect(officer.getByTestId('report-row')).toHaveCount(3);
    const refused = await officerContext.request.post('/api/v1/reports', {
      headers: { origin: BASE_URL },
      data: {
        type: 'AUDIT_TRAIL',
        from: new Date(Date.now() - DAY).toISOString(),
        to: new Date().toISOString(),
      },
    });
    expect(refused.status()).toBe(403);
  });
});
