/**
 * T12 preparation: the complete client journey on a FRESH workspace, as one continuous test, from the
 * catalogue import to an evidence-backed readiness report and the audit trail. Every step checks what
 * was persisted (database as the owner role, or the REST API), not only the page text, and saves one
 * screenshot to docs/screenshots/uat/NN-name.png (full page, device scale factor 1).
 *
 *   pnpm --filter @dpdp/web e2e uat-journey
 *
 * Synthetic data only: @example.test identities, the TEST-FW catalogue (e2e/synthetic-catalogue.ts) and a
 * TEST-TEMPLATE document template. Nothing here is policy, legal or statutory text.
 *
 * KNOWN GAP, NOT HIDDEN: the evidence module (D3: M29 submission, M38 review, `/evidence` is
 * `x-status: planned`) is not built, so no screen or API can upload, scan, submit or accept evidence.
 * Step 15 therefore SEEDS one accepted evidence row in the database, exactly as compliance.spec.ts does,
 * and says so. Everything around it is real: the control is submitted for review in the UI, the
 * verification is refused while there is no evidence, and a different person (the privacy officer)
 * verifies it in the UI. docs/UAT_GUIDE.md lists the gap for the product owner.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { seedPlatformStaff } from '@dpdp/database/test-support';
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
  type APIResponse,
} from '@playwright/test';
import { BASE_URL } from './env';
import {
  confirmEmailFromMailpit,
  createVerifiedUser,
  enrolMfaInUi,
  enrolMfaViaApi,
  firstUrl,
  ownerDb,
  signInInUi,
  signInViaApi,
  signUpInUi,
  uniqueEmail,
  waitForEmail,
} from './helpers';
import { syntheticCatalogue } from './synthetic-catalogue';

const DAY = 24 * 60 * 60 * 1000;
const isoDay = (days: number) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);

const shotsDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../docs/screenshots/uat',
);

/** One screenshot per step: the whole page at device scale factor 1, so the files stay small. */
async function snap(page: Page, name: string) {
  mkdirSync(shotsDir, { recursive: true });
  // The top bar is sticky: capture from the top so it is drawn once, where it belongs.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: path.join(shotsDir, `${name}.png`),
    fullPage: true,
    animations: 'disabled',
    caret: 'hide',
  });
}

/** Like helpers.newContext, with the scale factor stated so the screenshots stay small everywhere. */
async function journeyContext(browser: Browser): Promise<BrowserContext> {
  const n = () => Math.floor(Math.random() * 254) + 1;
  return browser.newContext({
    baseURL: BASE_URL,
    extraHTTPHeaders: { 'x-forwarded-for': `10.${n()}.${n()}.${n()}` },
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
  });
}

async function json<T>(response: APIResponse, status = 200): Promise<T> {
  expect(response.status(), `${response.url()} answered ${response.status()}`).toBe(status);
  return (await response.json()) as T;
}

interface Readiness {
  label: string;
  assessment_id: string;
  catalogue: { id: string };
  applicable_count: number;
  verified_count: number;
  excluded_na_count: number;
  score_percent: number;
  ready_for_final_assessment: boolean;
}

test('UAT journey: catalogue to evidence-backed readiness report and audit trail', async ({
  browser,
}) => {
  test.setTimeout(15 * 60_000);
  const owner = ownerDb();
  const s = randomBytes(3).toString('hex');

  const superEmail = uniqueEmail('uat-super');
  const adminEmail = uniqueEmail('uat-admin');
  const officerEmail = uniqueEmail('uat-officer');
  const workspaceName = `UAT Synthetic ${s} Ltd`;
  const catalogue = syntheticCatalogue();
  const frameworkCode = catalogue.framework.code;
  const templateCode = `TEST-TEMPLATE-UAT-${s}`;
  const templateTitle = `Synthetic UAT template ${s}`;
  const documentTitle = `TEST UAT document ${s}`;

  const superContext = await journeyContext(browser);
  const adminContext = await journeyContext(browser);
  const officerContext = await journeyContext(browser);
  const admin = await adminContext.newPage();
  const officer = await officerContext.newPage();
  let superPage: Page;

  let superId = '';
  let adminId = '';
  let officerId = '';
  let tenantId = '';
  let versionId = '';
  let assessmentId = '';
  let documentId = '';
  const controlIds: Record<string, string> = {};
  let readinessBefore: Readiness;

  const controlRow = (page: Page, code: string) => page.getByTestId(`control-${code}`);
  const controlOf = (code: string) =>
    owner.control.findFirstOrThrow({
      where: { tenantId, assessmentId, controlDefinition: { code } },
    });
  const readiness = async () =>
    json<Readiness>(
      await adminContext.request.get(`/api/v1/readiness?assessment_id=${assessmentId}`),
    );

  try {
    // ---- Super Admin: the synthetic catalogue ------------------------------------------------------

    await test.step('01 a super admin imports the synthetic TEST-FW catalogue as a draft', async () => {
      // Platform staff have no sign-up screen: an operator grants the role (pnpm db:grant-staff).
      superId = await createVerifiedUser(superContext, superEmail, 'Uma UAT-Super');
      await seedPlatformStaff(owner, superId, 'SUPER_ADMIN');
      await signInViaApi(superContext, superEmail);
      await enrolMfaViaApi(superContext);
      superPage = await superContext.newPage();

      await superPage.goto('/admin/catalogues');
      await superPage.getByLabel('Catalogue file').setInputFiles({
        name: 'test-fw.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(catalogue, null, 2)),
      });
      await superPage.getByTestId('import-catalogue').click();
      await expect(superPage).toHaveURL(/\/admin\/catalogues\/[0-9a-f-]{36}$/);
      versionId = superPage.url().split('/').pop()!;
      await expect(superPage.getByTestId('catalogue-status')).toHaveText('Draft');
      await expect(superPage.getByTestId('count-controls')).toHaveText('4');
      await snap(superPage, '01-catalogue-draft');

      const version = await owner.catalogueVersion.findUniqueOrThrow({
        where: { id: versionId },
        include: { framework: true, _count: { select: { controlDefinitions: true } } },
      });
      expect(version.status).toBe('DRAFT');
      expect(version.framework.code).toBe(frameworkCode);
      expect(version._count.controlDefinitions).toBe(4);
      expect(
        await owner.platformAuditEvent.count({
          where: { action: 'catalogue.imported', actorId: superId, targetId: versionId },
        }),
      ).toBe(1);
    });

    await test.step('02 the super admin publishes it with the GRC-approval confirmation', async () => {
      await superPage.getByLabel('The GRC owner has approved this catalogue content').check();
      await superPage.getByTestId('publish-catalogue').click();
      await expect(superPage.getByTestId('catalogue-status')).toHaveText('Approved');
      await snap(superPage, '02-catalogue-published');

      const version = await owner.catalogueVersion.findUniqueOrThrow({ where: { id: versionId } });
      expect(version.status).toBe('APPROVED');
      expect(version.approvedById).toBe(superId);
      expect(version.approvedAt).not.toBeNull();
      expect(
        await owner.platformAuditEvent.count({
          where: { action: 'catalogue.published', actorId: superId, targetId: versionId },
        }),
      ).toBe(1);
    });

    // ---- A new client signs up -------------------------------------------------------------------

    await test.step('03 a new client signs up', async () => {
      await signUpInUi(admin, 'Asha UAT-Admin', adminEmail);
      await snap(admin, '03-sign-up-check-email');
      const user = await owner.user.findUniqueOrThrow({ where: { email: adminEmail } });
      adminId = user.id;
      expect(user.emailVerified).toBe(false);
    });

    await test.step('04 they confirm the email from Mailpit', async () => {
      await confirmEmailFromMailpit(admin, adminEmail);
      await snap(admin, '04-email-confirmed');
      const user = await owner.user.findUniqueOrThrow({ where: { id: adminId } });
      expect(user.emailVerified).toBe(true);
    });

    await test.step('05 they sign in and set up the second factor', async () => {
      await signInInUi(admin, adminEmail);
      await enrolMfaInUi(admin, () => snap(admin, '05-mfa-setup'));
      await expect(admin).toHaveURL(/\/terms$/);
      const user = await owner.user.findUniqueOrThrow({ where: { id: adminId } });
      expect(user.twoFactorEnabled).toBe(true);
      expect(await owner.twoFactor.count({ where: { userId: adminId } })).toBe(1);
    });

    await test.step('06 they accept the terms of service and the platform privacy notice', async () => {
      for (const box of await admin.getByRole('checkbox').all()) await box.check();
      await snap(admin, '06-terms');
      await admin.getByRole('button', { name: 'Accept and continue' }).click();
      await expect(admin).toHaveURL(/\/workspace\/new$/);
      const accepted = await owner.termsAcceptance.findMany({
        where: { userId: adminId },
        include: { agreementDocument: true },
      });
      expect(accepted.map((a) => a.agreementDocument.type).sort()).toEqual([
        'PLATFORM_PRIVACY_NOTICE',
        'TERMS_OF_SERVICE',
      ]);
    });

    await test.step('07 they create the workspace and accept the DPA', async () => {
      await admin.getByLabel('Organisation name').fill(workspaceName);
      await admin.getByLabel(/I have read and accept the Data Processing Agreement/).check();
      await admin.getByRole('button', { name: 'Create workspace' }).click();
      await expect(admin).toHaveURL(/\/workspace$/);
      await expect(admin.getByTestId('workspace-heading')).toHaveText(workspaceName);
      await expect(admin.getByTestId('member-count')).toHaveText('1');
      await snap(admin, '07-workspace-home');

      const tenant = await owner.tenant.findFirstOrThrow({ where: { name: workspaceName } });
      tenantId = tenant.id;
      expect(tenant.createdById).toBe(adminId);
      const membership = await owner.membership.findFirstOrThrow({
        where: { tenantId, userId: adminId },
      });
      expect(membership).toMatchObject({ role: 'CLIENT_ADMIN', status: 'ACTIVE' });
      const dpa = await owner.tenantAgreement.findMany({
        where: { tenantId },
        include: { agreementDocument: true },
      });
      expect(dpa.map((a) => a.agreementDocument.type)).toEqual(['DATA_PROCESSING_AGREEMENT']);
      expect(dpa[0]!.acceptedById).toBe(adminId);
      const subscription = await owner.subscription.findFirstOrThrow({
        where: { tenantId },
        include: { plan: true },
      });
      expect(subscription.plan.code).toBe('TRIAL');
      expect(subscription.status).toBe('TRIALING');
    });

    // ---- The team: a privacy officer -------------------------------------------------------------

    let inviteLink = '';
    await test.step('08 the client admin invites a privacy officer', async () => {
      await admin.goto('/settings/team');
      await admin.getByLabel('Email address').fill(officerEmail);
      await admin.getByLabel('Role').selectOption({ label: 'Privacy officer' });
      await admin.getByRole('button', { name: 'Send invitation' }).click();
      await expect(admin.getByText(`Invitation sent to ${officerEmail}.`)).toBeVisible();
      await snap(admin, '08-team-invitation');

      const invitation = await owner.invitation.findFirstOrThrow({
        where: { tenantId, email: officerEmail },
      });
      expect(invitation).toMatchObject({
        role: 'PRIVACY_OFFICER',
        status: 'PENDING',
        invitedById: adminId,
      });
      inviteLink = firstUrl(await waitForEmail(officerEmail, 'invited'));
      expect(inviteLink).toContain(`${BASE_URL}/accept-invitation?token=`);
    });

    await test.step('09 the privacy officer signs up from the link and accepts', async () => {
      const next = new URL(inviteLink).pathname + new URL(inviteLink).search;
      await officer.goto(inviteLink);
      await expect(officer).toHaveURL(/\/sign-in\?next=/);
      await officer.getByRole('link', { name: 'Create an account' }).click();
      await signUpInUi(officer, 'Priya UAT-Officer', officerEmail, next);
      await confirmEmailFromMailpit(officer, officerEmail);
      await signInInUi(officer, officerEmail);
      await expect(officer.getByTestId('invitee-email')).toHaveText(officerEmail);
      await snap(officer, '09-officer-accept-invitation');
      await officer.getByRole('button', { name: 'Accept invitation' }).click();
      // A privacy officer must use a second factor: set up before entering the workspace.
      await expect(officer).toHaveURL(/\/mfa\/setup$/);

      officerId = (await owner.user.findUniqueOrThrow({ where: { email: officerEmail } })).id;
      const invitation = await owner.invitation.findFirstOrThrow({
        where: { tenantId, email: officerEmail },
      });
      expect(invitation.status).toBe('ACCEPTED');
      expect(invitation.acceptedUserId).toBe(officerId);
      const membership = await owner.membership.findFirstOrThrow({
        where: { tenantId, userId: officerId },
      });
      expect(membership).toMatchObject({ role: 'PRIVACY_OFFICER', status: 'ACTIVE' });
    });

    await test.step('10 the privacy officer sets up the second factor and enters the workspace', async () => {
      await enrolMfaInUi(officer);
      await expect(officer).toHaveURL(/\/workspace$/);
      await expect(officer.getByTestId('workspace-heading')).toHaveText(workspaceName);
      await snap(officer, '10-officer-workspace');
      expect(
        (await owner.user.findUniqueOrThrow({ where: { id: officerId } })).twoFactorEnabled,
      ).toBe(true);
      await admin.goto('/workspace');
      await expect(admin.getByTestId('member-count')).toHaveText('2');
    });

    // ---- Assessment ------------------------------------------------------------------------------

    await test.step('11 the client admin starts an assessment on the published catalogue', async () => {
      await admin.goto('/compliance');
      await admin.getByLabel('Catalogue version').selectOption(versionId);
      await snap(admin, '11-assessment-start');
      await admin.getByRole('button', { name: 'Start assessment' }).click();
      await expect(admin).toHaveURL(/\/compliance\/assessment$/);
      await expect(admin.getByText('0 of 3 answered')).toBeVisible();

      const assessment = await owner.assessment.findFirstOrThrow({ where: { tenantId } });
      assessmentId = assessment.id;
      expect(assessment).toMatchObject({
        catalogueVersionId: versionId,
        // DRAFT until the first answers are saved (step 12).
        status: 'DRAFT',
        startedById: adminId,
      });
      expect(await owner.control.count({ where: { tenantId, assessmentId } })).toBe(4);
    });

    await test.step('12 the privacy officer answers the questionnaire', async () => {
      await officer.goto('/compliance/assessment');
      await officer.getByLabel('Synthetic yes/no question one?').selectOption('true');
      await officer.getByLabel('Synthetic yes/no question two?').selectOption('false');
      await officer.getByLabel('Synthetic choice question?').selectOption('large');
      await officer.getByRole('button', { name: 'Save answers' }).click();
      await expect(officer.getByTestId('answers-saved')).toContainText('0 are not yet determined');
      await expect(officer.getByText('3 of 3 answered')).toBeVisible();
      await snap(officer, '12-assessment-answered');

      const answers = await owner.applicabilityAnswer.findMany({
        where: { tenantId, assessmentId },
      });
      expect(answers).toHaveLength(3);
      expect(
        (await owner.assessment.findUniqueOrThrow({ where: { id: assessmentId } })).status,
      ).toBe('IN_PROGRESS');
      expect(answers.every((a) => a.answeredById === officerId)).toBe(true);
      for (const code of ['TEST-CTL-1', 'TEST-CTL-2', 'TEST-CTL-3', 'TEST-CTL-4']) {
        controlIds[code] = (await controlOf(code)).id;
      }
      expect((await controlOf('TEST-CTL-1')).applicability).toBe('APPLICABLE');
      expect((await controlOf('TEST-CTL-2')).applicability).toBe('APPLICABLE');
      expect((await controlOf('TEST-CTL-3')).applicability).toBe('NOT_APPLICABLE_PROPOSED');
      expect((await controlOf('TEST-CTL-4')).applicability).toBe('APPLICABLE');
      readinessBefore = await readiness();
      expect(readinessBefore.verified_count).toBe(0);
      expect(readinessBefore.score_percent).toBe(0);
    });

    // ---- One control: evidence, submit, verification by a different person ------------------------

    await test.step('13 the client admin submits TEST-CTL-1 for review', async () => {
      await admin.goto(`/compliance/controls/${controlIds['TEST-CTL-1']}`);
      await admin.getByLabel('New status').selectOption('IN_REVIEW');
      await admin.getByLabel('Reason').fill('Synthetic reason: submitted for review.');
      await admin.getByRole('button', { name: 'Update status' }).click();
      await expect(admin.getByText('Status updated.')).toBeVisible();
      // The evidence criterion shows a readable type label, not the raw code (FILE).
      await expect(admin.getByTestId('evidence-type').first()).toHaveText('(File)');
      await expect(admin.getByTestId('review-submitted-by')).toBeVisible();
      await snap(admin, '13-control-in-review');

      const control = await controlOf('TEST-CTL-1');
      expect(control.status).toBe('IN_REVIEW');
      expect(control.reviewSubmittedById).toBe(adminId);
      const event = await owner.controlStatusEvent.findFirstOrThrow({
        where: { tenantId, controlId: control.id, toStatus: 'IN_REVIEW' },
      });
      expect(event.actorId).toBe(adminId);
    });

    await test.step('14 the client admin, who submitted it, cannot verify it (separation of duties)', async () => {
      // Two approvers (client admin and privacy officer): the submitter may not verify, with or without
      // the self-verification confirmation. The page shows the rule and disables the button; the API
      // refuses a direct request; the database would refuse a direct update (db:verify-security D7).
      await admin.getByLabel('New status').selectOption('VERIFIED');
      await admin.getByLabel('Reason').fill('Synthetic reason: verifying my own submission.');
      await expect(admin.getByTestId('separation-rule')).toBeVisible();
      await expect(admin.getByTestId('verifier-must-differ')).toBeVisible();
      await expect(admin.getByTestId('confirm-self-verification')).toHaveCount(0);
      await expect(admin.getByTestId('update-status')).toBeDisabled();
      await snap(admin, '14-control-submitter-cannot-verify');

      for (const confirm of [false, true]) {
        const refused = await json<{ error: { code: string } }>(
          await adminContext.request.patch(`/api/v1/controls/${controlIds['TEST-CTL-1']}`, {
            headers: { origin: BASE_URL },
            data: {
              status: 'VERIFIED',
              reason: 'Synthetic reason: verifying my own submission.',
              ...(confirm ? { confirm_self_verification: true } : {}),
            },
          }),
          409,
        );
        expect(refused.error.code).toBe('verifier_must_differ');
      }
      const control = await controlOf('TEST-CTL-1');
      expect(control).toMatchObject({
        status: 'IN_REVIEW',
        reviewSubmittedById: adminId,
        verifiedById: null,
        selfVerified: false,
      });
      expect(
        await owner.controlStatusEvent.count({
          where: { tenantId, controlId: control.id, toStatus: 'VERIFIED' },
        }),
      ).toBe(0);
    });

    await test.step('15 verification is refused without evidence; one accepted evidence item is SEEDED', async () => {
      await officer.goto(`/compliance/controls/${controlIds['TEST-CTL-1']}`);
      await officer.getByLabel('New status').selectOption('VERIFIED');
      await officer.getByLabel('Reason').fill('Synthetic reason: reviewed.');
      await officer.getByRole('button', { name: 'Update status' }).click();
      await expect(officer.getByTestId('control-error')).toBeVisible();
      await snap(officer, '15-control-verify-refused');
      expect((await controlOf('TEST-CTL-1')).status).toBe('IN_REVIEW');

      // SEEDED, NOT A PRODUCT STEP: the evidence module (D3: M29/M38) is not built, so there is no
      // upload, malware scan, submission or acceptance to click through. This is the one row it would
      // leave behind. It writes no audit event, because no product code ran.
      const evidence = await owner.evidence.create({
        data: {
          tenantId,
          title: 'Synthetic evidence (seeded by the test: evidence module not built)',
          evidenceType: 'ATTESTATION',
          source: 'Synthetic source',
          collectedAt: new Date(),
          sha256: createHash('sha256').update(`uat-${s}`).digest('hex'),
          status: 'ACCEPTED',
          submittedById: adminId,
        },
      });
      await owner.evidenceLink.create({
        data: {
          tenantId,
          evidenceId: evidence.id,
          controlId: controlIds['TEST-CTL-1']!,
          createdById: adminId,
        },
      });
      await officer.reload();
      await expect(officer.getByTestId('evidence-count')).toHaveText('1');
    });

    await test.step('16 the privacy officer (not the submitter) verifies the control', async () => {
      await officer.getByLabel('New status').selectOption('VERIFIED');
      await officer.getByLabel('Reason').fill('Synthetic reason: evidence reviewed.');
      await officer.getByRole('button', { name: 'Update status' }).click();
      await expect(officer.getByText('Status updated.')).toBeVisible();
      await expect(
        officer.locator('p', { has: officer.getByTestId('control-status') }).first(),
      ).toContainText('Verified');
      await expect(officer.getByTestId('verified-by')).toBeVisible();
      await expect(officer.getByTestId('self-verified')).toHaveCount(0);
      await snap(officer, '16-control-verified');

      const control = await controlOf('TEST-CTL-1');
      expect(control).toMatchObject({
        status: 'VERIFIED',
        reviewSubmittedById: adminId,
        verifiedById: officerId,
        selfVerified: false,
      });
      expect(control.verifiedAt).not.toBeNull();
      const verified = await owner.controlStatusEvent.findFirstOrThrow({
        where: { tenantId, controlId: control.id, toStatus: 'VERIFIED' },
      });
      const submitted = await owner.controlStatusEvent.findFirstOrThrow({
        where: { tenantId, controlId: control.id, toStatus: 'IN_REVIEW' },
      });
      expect(verified.actorId).toBe(officerId);
      expect(verified.actorId).not.toBe(submitted.actorId);
    });

    // ---- One control not applicable --------------------------------------------------------------

    await test.step('17 the client admin approves TEST-CTL-3 as not applicable, with a rationale', async () => {
      await admin.goto('/compliance/controls');
      await expect(controlRow(admin, 'TEST-CTL-3')).toContainText('Not applicable (proposed)');
      await admin.goto(`/compliance/controls/${controlIds['TEST-CTL-3']}`);
      await admin
        .getByLabel('Rationale')
        .fill('Synthetic rationale: question two was answered no.');
      await admin.getByRole('button', { name: 'Approve not applicable' }).click();
      await expect(admin.getByText('Marked not applicable.')).toBeVisible();
      await expect(admin.getByText('Not applicable (approved)').first()).toBeVisible();
      await snap(admin, '17-control-not-applicable');

      const control = await controlOf('TEST-CTL-3');
      expect(control.applicability).toBe('NOT_APPLICABLE_APPROVED');
      expect(control.naRationale).toBe('Synthetic rationale: question two was answered no.');
      expect(control.naApprovedById).toBe(adminId);
      expect(control.naApprovedAt).not.toBeNull();
    });

    // ---- Tasks and readiness ---------------------------------------------------------------------

    await test.step('18 tasks are created for the controls still open', async () => {
      await admin.goto('/compliance/tasks');
      await admin.getByRole('button', { name: 'Create tasks' }).click();
      await expect(admin.getByTestId('tasks-generated')).toContainText('2 tasks created');
      await expect(admin.getByTestId('task-rows').getByRole('row')).toHaveCount(2);
      await snap(admin, '18-tasks');

      const tasks = await owner.task.findMany({ where: { tenantId } });
      expect(tasks.map((t) => t.controlId).sort()).toEqual(
        [controlIds['TEST-CTL-2'], controlIds['TEST-CTL-4']].sort(),
      );
      expect(tasks.every((t) => t.status === 'OPEN')).toBe(true);
    });

    await test.step('19 readiness reflects the verified and the not-applicable control', async () => {
      const now = await readiness();
      expect(now.label).toBe('Readiness score, not a legal opinion');
      expect(now.catalogue.id).toBe(versionId);
      expect(now.verified_count).toBe(1);
      expect(now.applicable_count).toBe(3);
      expect(now.excluded_na_count).toBe(1);
      expect(now.score_percent).toBeCloseTo(33.33, 2);
      expect(now.score_percent).toBeGreaterThan(readinessBefore.score_percent);
      expect(now.ready_for_final_assessment).toBe(false);

      await admin.goto('/compliance/readiness');
      await expect(admin.getByTestId('readiness-score')).toHaveText('33.33%');
      await expect(admin.getByTestId('readiness-counts')).toContainText(
        '1 verified of 3 applicable',
      );
      await admin.getByRole('button', { name: 'Store a snapshot' }).click();
      await expect(admin.getByTestId('snapshot-rows').getByRole('row')).toHaveCount(1);
      await snap(admin, '19-readiness');

      const stored = await owner.readinessResult.findMany({ where: { tenantId, assessmentId } });
      expect(stored).toHaveLength(1);
      expect(Number(stored[0]!.scorePercent)).toBeCloseTo(33.33, 2);
      expect(stored[0]!.catalogueVersionId).toBe(versionId);
      expect(stored[0]!.verifiedCount).toBe(1);
      expect(stored[0]!.computedById).toBe(adminId);
    });

    // ---- A document from a synthetic template ------------------------------------------------------

    await test.step('20 the super admin imports and approves a synthetic template', async () => {
      await superPage.goto('/admin/templates');
      await superPage.getByLabel('Code', { exact: true }).fill(templateCode);
      await superPage.getByLabel('Title', { exact: true }).fill(templateTitle);
      await superPage.getByLabel('Category').fill('TEST_CATEGORY');
      await superPage
        .getByLabel('Template text (Markdown)')
        .fill(
          [
            '# {{organisation_name}}: TEST-TEMPLATE-UAT',
            '',
            'Synthetic test template. Not a policy and not legal text.',
            '',
            '- Responsible: {{responsible_owner}}',
            '- Scope: {{scope}}',
            '- References: {{references}}',
            '',
            'Version {{version}}, approved {{approval_date}}, effective {{effective_date}}.',
          ].join('\n'),
        );
      await superPage.getByLabel('Control codes', { exact: true }).first().fill('TEST-CTL-4');
      await superPage.getByRole('button', { name: 'Import' }).click();
      await expect(superPage.getByTestId('import-notice')).toContainText(
        `Imported ${templateCode} version 1`,
      );
      const card = superPage.getByTestId(`template-${templateCode}`);
      await card.getByTestId('confirm-grc-approval').check();
      await card.getByTestId('approve-template').click();
      await expect(card.getByTestId('template-version-status')).toHaveText('Approved');
      await snap(superPage, '20-template-approved');

      const template = await owner.template.findFirstOrThrow({
        where: { code: templateCode },
        include: { versions: true },
      });
      expect(template.controlCodes).toEqual(['TEST-CTL-4']);
      expect(template.versions).toHaveLength(1);
      expect(template.versions[0]!).toMatchObject({ status: 'APPROVED', approvedById: superId });
    });

    await test.step('21 the client admin drafts a document from it and submits it', async () => {
      await admin.goto('/documents');
      await admin.getByTestId('new-document').click();
      await admin
        .getByLabel('Template', { exact: true })
        .selectOption({ label: `${templateCode} · ${templateTitle} (v1)` });
      await admin.getByLabel('Title', { exact: true }).fill(documentTitle);
      await admin.getByLabel('Responsible owner').fill('TEST responsible role');
      await admin.getByLabel('Scope', { exact: true }).fill('TEST scope');
      await admin.getByLabel('References').fill('TEST references');
      await admin.getByLabel('Effective date').fill(isoDay(1));
      await admin.getByLabel('Review date').fill(isoDay(180));
      await admin.getByTestId('create-document').click();
      await expect(admin.getByTestId('document-heading')).toHaveText(documentTitle);
      await expect(admin.getByTestId('document-status')).toHaveText('Draft');
      documentId = admin.url().split('/').pop()!;

      await admin.getByTestId('submit-document').click();
      await expect(admin.getByTestId('document-status')).toHaveText('In review');
      // Two approvers in this workspace: the submitter may not approve their own document.
      await expect(admin.getByTestId('approve-document')).toBeDisabled();
      const refused = await adminContext.request.post(`/api/v1/documents/${documentId}/approve`, {
        headers: { origin: BASE_URL },
        data: {},
      });
      expect(refused.status()).toBe(409);
      await snap(admin, '21-document-in-review');

      const doc = await owner.document.findFirstOrThrow({
        where: { id: documentId, tenantId },
        include: { versions: true },
      });
      expect(doc.status).toBe('IN_REVIEW');
      expect(doc.versions).toHaveLength(1);
      expect(doc.versions[0]!.submittedById).toBe(adminId);
      // Generated drafts are stored as structured content: { format: 'markdown', draft_body }.
      const content = doc.versions[0]!.content as { format: string; draft_body: string };
      expect(content.format).toBe('markdown');
      expect(content.draft_body).toContain(workspaceName);
      expect(content.draft_body).toContain('TEST references');
      expect(content.draft_body).not.toContain('{{references}}');
    });

    await test.step('22 the privacy officer approves; the client admin publishes', async () => {
      await officer.goto(`/documents/${documentId}`);
      await officer.getByTestId('approve-document').click();
      await expect(officer.getByTestId('document-status')).toHaveText('Approved');
      await admin.goto(`/documents/${documentId}`);
      await admin.getByTestId('publish-document').click();
      await expect(admin.getByTestId('document-status')).toHaveText('Published');
      await expect(admin.getByTestId('document-preview')).not.toContainText('{{');
      await snap(admin, '22-document-published');

      const doc = await owner.document.findFirstOrThrow({
        where: { id: documentId, tenantId },
        include: { versions: true },
      });
      expect(doc.status).toBe('PUBLISHED');
      expect(doc.versions[0]!).toMatchObject({
        approvedById: officerId,
        publishedById: adminId,
        selfApproved: false,
      });
      expect(doc.versions[0]!.contentHash).toMatch(/^[0-9a-f]{64}$/);
    });

    await test.step('23 the document is linked to TEST-CTL-4; the control status does not change', async () => {
      const before = await controlOf('TEST-CTL-4');
      const eventsBefore = await owner.controlStatusEvent.count({
        where: { controlId: before.id },
      });
      await admin.getByTestId('link-TEST-CTL-4').click();
      const linked = admin.getByTestId('linked-controls');
      await expect(linked).toContainText('TEST-CTL-4');
      await expect(admin.getByTestId('no-verification-note')).toContainText('not a claim');
      await snap(admin, '23-document-linked-control');

      expect(
        await owner.documentControl.count({
          where: { tenantId, documentId, controlId: before.id },
        }),
      ).toBe(1);
      const after = await controlOf('TEST-CTL-4');
      expect(after.status).toBe(before.status);
      expect(after.verifiedAt).toEqual(before.verifiedAt);
      expect(await owner.controlStatusEvent.count({ where: { controlId: before.id } })).toBe(
        eventsBefore,
      );
    });

    // ---- Report and audit trail --------------------------------------------------------------------

    await test.step('24 the client admin generates and downloads the PDF readiness report', async () => {
      await admin.goto('/reports');
      await admin.getByLabel('Report').selectOption('READINESS');
      await admin.getByRole('button', { name: 'Request report' }).click();
      const row = admin.getByTestId('report-row').first();
      await expect(row).toContainText('Readiness report (PDF)');
      await expect(row.getByTestId('report-status')).toHaveText('Ready', { timeout: 90_000 });
      await snap(admin, '24-readiness-report');
      const [pdf] = await Promise.all([
        admin.waitForEvent('download'),
        row.getByTestId('report-download').click(),
      ]);
      expect(pdf.suggestedFilename()).toMatch(/\.pdf$/);
      const bytes = readFileSync((await pdf.path())!);
      expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');

      // The downloaded file is the stored snapshot, byte for byte.
      const report = await owner.reportSnapshot.findFirstOrThrow({
        where: { tenantId, reportType: 'READINESS' },
      });
      expect(report).toMatchObject({
        status: 'SUCCEEDED',
        format: 'PDF',
        requestedById: adminId,
      });
      expect(report.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
      // The request names no assessment; the latest one is resolved at request time and stored on the
      // report. The figures in the PDF are a stored readiness result tagged with the report id.
      expect(report.assessmentId).toBe(assessmentId);
      const results = await owner.readinessResult.findMany({ where: { tenantId } });
      const behindPdf = results.filter(
        (r) => (r.details as { trigger_event_id?: string }).trigger_event_id === report.id,
      );
      expect(behindPdf).toHaveLength(1);
      expect(behindPdf[0]!.assessmentId).toBe(assessmentId);
      expect(behindPdf[0]!.catalogueVersionId).toBe(versionId);
      expect(behindPdf[0]!.verifiedCount).toBe(1);
      expect(Number(behindPdf[0]!.scorePercent)).toBeCloseTo(33.33, 2);
    });

    await test.step('25 the audit trail export shows the key events of the journey', async () => {
      await admin.goto('/reports');
      await admin.getByLabel('Report').selectOption('AUDIT_TRAIL');
      await admin.getByLabel('From (UTC, inclusive)').fill(isoDay(-1));
      await admin.getByLabel('To (UTC, inclusive)').fill(isoDay(0));
      await admin.getByRole('button', { name: 'Request report' }).click();
      const row = admin.getByTestId('report-row').first();
      await expect(row).toContainText('Audit trail export (CSV)');
      await expect(row.getByTestId('report-status')).toHaveText('Ready', { timeout: 60_000 });
      await snap(admin, '25-audit-trail-export');
      const [csv] = await Promise.all([
        admin.waitForEvent('download'),
        row.getByTestId('report-download').click(),
      ]);
      const lines = readFileSync((await csv.path())!, 'utf8').split('\r\n');
      const header = lines.findIndex((l) => l.startsWith('seq,'));
      expect(header).toBeGreaterThan(0);
      const rows = lines.slice(header + 1).filter(Boolean);
      // Columns: seq, occurred_at, actor_type, actor_id, action, ... (actor and action are adjacent).
      const has = (action: string, actorId?: string) =>
        rows.some((l) => l.includes(actorId ? `,${actorId},${action},` : `,${action},`));

      const expected: Array<[string, string]> = [
        ['tenant.created', adminId],
        ['agreement.accepted_by_workspace', adminId],
        ['invitation.created', adminId],
        ['invitation.accepted', officerId],
        ['assessment.started', adminId],
        ['assessment.answers_saved', officerId],
        ['control.status_changed', adminId],
        ['control.status_changed', officerId],
        ['control.not_applicable_approved', adminId],
        ['task.generated', adminId],
        ['readiness.snapshot_created', adminId],
        ['document.created', adminId],
        ['document.submitted', adminId],
        ['document.approved', officerId],
        ['document.published', adminId],
        ['document.controls_linked', adminId],
        ['report.generated', ''],
      ];
      const missing = expected.filter(([action, actor]) => !has(action, actor || undefined));
      expect(missing, 'audit actions missing from the export').toEqual([]);

      // The same events are in the tenant's hash-chained ledger in the database.
      const ledger = await owner.auditEvent.findMany({
        where: { tenantId },
        orderBy: { seq: 'asc' },
        select: { action: true, actorId: true, prevHash: true, hash: true },
      });
      for (const [action] of expected) {
        expect(
          ledger.some((e) => e.action === action),
          action,
        ).toBe(true);
      }
      for (let i = 1; i < ledger.length; i += 1) {
        expect(ledger[i]!.prevHash).toBe(ledger[i - 1]!.hash);
      }
      // The verification by the privacy officer is attributed to them.
      const verifiedRow = rows.find(
        (l) => l.includes(',control.status_changed,') && l.includes('VERIFIED'),
      );
      expect(verifiedRow).toContain(officerId);
      const verifiedEvent = await owner.auditEvent.findFirstOrThrow({
        where: {
          tenantId,
          action: 'control.status_changed',
          targetId: controlIds['TEST-CTL-1']!,
          metadata: { path: ['toStatus'], equals: 'VERIFIED' },
        },
      });
      expect(verifiedEvent.actorId).toBe(officerId);
      expect(verifiedEvent.metadata).toMatchObject({ toStatus: 'VERIFIED', selfVerified: false });
    });
  } finally {
    await superContext.close();
    await adminContext.close();
    await officerContext.close();
  }
});
