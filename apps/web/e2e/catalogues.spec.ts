/**
 * The Super Admin catalogue console in the browser: an invalid document is refused with every problem
 * and its path (nothing stored); a super admin uploads the synthetic TEST-FW catalogue, reviews the
 * draft (questions, requirements, controls, rules, counts), publishes it with the GRC-approval
 * confirmation, and a workspace can then start an assessment on it. Other staff can review but not
 * change anything (and the API refuses them too). A draft can be discarded; an approved version is
 * immutable and can only be retired, after a confirmation.
 *
 * Synthetic content only (TEST-* placeholders, @example.test identities). The test retires what it
 * publishes, so later files (compliance.spec.ts) still start with no approved catalogue.
 */
import { seedMembership, seedPlatformStaff, seedTenant } from '@dpdp/database/test-support';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { BASE_URL } from './env';
import {
  createVerifiedUser,
  enrolMfaViaApi,
  newContext,
  ownerDb,
  signInViaApi,
  uniqueEmail,
} from './helpers';
import { syntheticCatalogue } from './synthetic-catalogue';

test.describe.serial('catalogue console', () => {
  const superEmail = uniqueEmail('catalogue-super');
  const operatorEmail = uniqueEmail('catalogue-operator');
  const adminEmail = uniqueEmail('catalogue-ws-admin');
  const doc = syntheticCatalogue();
  const frameworkCode = doc.framework.code;
  let versionId = '';
  let superContext: BrowserContext;
  let superPage: Page;
  let operatorContext: BrowserContext;
  let operator: Page;
  let adminContext: BrowserContext;
  let admin: Page;

  const versionsOfFramework = () =>
    ownerDb().catalogueVersion.count({ where: { framework: { code: frameworkCode } } });

  test.beforeAll(async ({ browser }) => {
    const owner = ownerDb();
    superContext = await newContext(browser);
    const superId = await createVerifiedUser(superContext, superEmail, 'Sia Super-Admin');
    await seedPlatformStaff(owner, superId, 'SUPER_ADMIN');
    await signInViaApi(superContext, superEmail);
    await enrolMfaViaApi(superContext);
    superPage = await superContext.newPage();

    operatorContext = await newContext(browser);
    const operatorId = await createVerifiedUser(operatorContext, operatorEmail, 'Ola Operator');
    await seedPlatformStaff(owner, operatorId, 'OPERATOR');
    await signInViaApi(operatorContext, operatorEmail);
    await enrolMfaViaApi(operatorContext);
    operator = await operatorContext.newPage();

    // A workspace with a client admin who passed MFA, on the trial plan (compliance included).
    adminContext = await newContext(browser);
    const adminId = await createVerifiedUser(adminContext, adminEmail, 'Wren Workspace-Admin');
    await signInViaApi(adminContext, adminEmail);
    await enrolMfaViaApi(adminContext);
    const tenant = await seedTenant(owner, adminId, 'ACTIVE');
    await seedMembership(owner, tenant.id, adminId, 'CLIENT_ADMIN');
    const trial = await owner.plan.findUniqueOrThrow({ where: { code: 'TRIAL' } });
    await owner.subscription.create({
      data: {
        tenantId: tenant.id,
        planId: trial.id,
        status: 'TRIALING',
        startsAt: new Date(),
        trialEndsAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000),
      },
    });
    const select = await adminContext.request.put('/api/v1/session/tenant', {
      headers: { origin: BASE_URL },
      data: { tenant_id: tenant.id },
    });
    expect(select.status()).toBe(200);
    admin = await adminContext.newPage();
  });

  test.afterAll(async () => {
    // Whatever happened above, leave no approved synthetic version behind for the files after this one.
    await ownerDb().catalogueVersion.updateMany({
      where: { status: 'APPROVED', framework: { code: frameworkCode } },
      data: { status: 'RETIRED' },
    });
    await superContext.close();
    await operatorContext.close();
    await adminContext.close();
  });

  test('an invalid document is refused with every problem and its path; nothing is stored', async () => {
    const bad = syntheticCatalogue({ framework: doc.framework });
    (bad.controls[1] as { requirements: string[] }).requirements = ['TEST-REQ-9'];
    (bad.controls[3] as { applies_when: unknown }).applies_when = {
      any_of: [{ question: 'TEST-Q-3', in: ['TEST-NOT-AN-OPTION'] }],
    };

    await superPage.goto('/admin/catalogues');
    await expect(superPage.getByRole('heading', { name: 'Regulatory catalogues' })).toBeVisible();
    await superPage.getByLabel('Catalogue document').fill(JSON.stringify(bad, null, 2));
    await expect(superPage.getByLabel('Format')).toHaveValue('json');
    await superPage.getByTestId('import-catalogue').click();

    const error = superPage.getByTestId('import-error');
    await expect(error).toContainText('The catalogue was refused with 2 problem(s)');
    await expect(error).toContainText('Nothing was stored');
    const issues = superPage.getByTestId('import-issue');
    await expect(issues).toHaveCount(2);
    await expect(issues.nth(0)).toContainText('controls[1].requirements[0]');
    await expect(issues.nth(0)).toContainText('unknown requirement "TEST-REQ-9"');
    await expect(issues.nth(1)).toContainText('controls[3].applies_when');
    await expect(issues.nth(1)).toContainText('"TEST-NOT-AN-OPTION" is not an option');
    await expect(superPage).toHaveURL(/\/admin\/catalogues$/);
    expect(await versionsOfFramework()).toBe(0);

    // A document that does not even parse is refused the same way.
    await superPage.getByLabel('Format').selectOption('yaml');
    await superPage.getByLabel('Catalogue document').fill('format: [unclosed');
    await superPage.getByTestId('import-catalogue').click();
    await expect(superPage.getByTestId('import-error')).toContainText('The catalogue was refused');
    await expect(superPage.getByTestId('import-issue').first()).toBeVisible();
    expect(await versionsOfFramework()).toBe(0);
  });

  test('a super admin uploads the synthetic catalogue and reviews the draft', async () => {
    await superPage.goto('/admin/catalogues');
    await superPage.getByLabel('Catalogue file').setInputFiles({
      name: 'test-fw.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(doc, null, 2)),
    });
    await expect(superPage.getByLabel('Format')).toHaveValue('json');
    await expect(superPage.getByLabel('Catalogue document')).toHaveValue(/TEST-CTL-4/);
    await superPage.getByTestId('import-catalogue').click();

    await expect(superPage).toHaveURL(/\/admin\/catalogues\/[0-9a-f-]{36}$/);
    versionId = superPage.url().split('/').pop()!;
    await expect(superPage.getByTestId('catalogue-heading')).toContainText(frameworkCode);
    await expect(superPage.getByTestId('catalogue-heading')).toContainText('0.0.1-test');
    await expect(superPage.getByTestId('catalogue-status')).toHaveText('Draft');
    await expect(superPage.getByTestId('catalogue-state-note')).toContainText(
      'not offered to workspaces',
    );
    await expect(superPage.getByText('Synthetic test data. Not a legal source.')).toBeVisible();

    await expect(superPage.getByTestId('count-questions')).toHaveText('3');
    await expect(superPage.getByTestId('count-requirements')).toHaveText('2');
    await expect(superPage.getByTestId('count-controls')).toHaveText('4');
    await expect(superPage.getByTestId('count-rules')).toHaveText('3');
    await expect(superPage.getByTestId('count-mandatory')).toHaveText('3');

    const questions = superPage.getByTestId('question-rows').getByRole('row');
    await expect(questions).toHaveCount(3);
    await expect(questions.nth(2)).toContainText('Synthetic choice question?');
    await expect(questions.nth(2)).toContainText('One choice');
    await expect(questions.nth(2)).toContainText('large: Synthetic large');
    const requirements = superPage.getByTestId('requirement-rows').getByRole('row');
    await expect(requirements).toHaveCount(2);
    await expect(requirements.nth(1)).toContainText('TEST-REQ-2');
    await expect(requirements.nth(1)).toContainText('TEST-CITE-2');

    const control = (code: string) => superPage.getByTestId(`catalogue-control-${code}`);
    await expect(superPage.getByTestId('control-list').getByRole('listitem')).not.toHaveCount(0);
    await expect(control('TEST-CTL-1')).toContainText('Rule 6 (a)');
    await expect(control('TEST-CTL-1').getByTestId('control-rule')).toHaveText('Always applies');
    await expect(control('TEST-CTL-2').getByTestId('control-rule')).toContainText('All of:');
    await expect(control('TEST-CTL-2').getByTestId('control-rule')).toContainText(
      'TEST-Q-1 = true',
    );
    await expect(control('TEST-CTL-3')).toContainText('Optional');
    await expect(control('TEST-CTL-3')).toContainText('30 days');
    await expect(control('TEST-CTL-4')).toContainText('TEST-REQ-1, TEST-REQ-2');
    await expect(control('TEST-CTL-4')).toContainText('Synthetic criterion (System record)');
    await expect(control('TEST-CTL-4').getByTestId('control-rule')).toContainText('Any of:');
    await expect(control('TEST-CTL-4').getByTestId('control-rule')).toContainText(
      'TEST-Q-3 is one of: large',
    );

    // A draft is not offered to workspaces.
    await admin.goto('/compliance');
    await expect(admin.getByText('No approved catalogue loaded yet')).toBeVisible();
  });

  test('publishing needs the GRC-approval tick; the approved version is immutable', async () => {
    await superPage.goto(`/admin/catalogues/${versionId}`);
    const publish = superPage.getByTestId('publish-catalogue');
    await expect(publish).toBeDisabled();
    await superPage.getByLabel('The GRC owner has approved this catalogue content').check();
    await expect(publish).toBeEnabled();
    await publish.click();

    await expect(superPage.getByTestId('catalogue-status')).toHaveText('Approved');
    const note = superPage.getByTestId('catalogue-state-note');
    await expect(note).toContainText('It is immutable');
    await expect(note).toContainText('import a new version');
    await expect(superPage.getByTestId('catalogue-approval')).toContainText(superEmail);
    await expect(superPage.getByTestId('publish-catalogue')).toHaveCount(0);
    await expect(superPage.getByTestId('discard-catalogue')).toHaveCount(0);
    await expect(superPage.getByTestId('retire-catalogue')).toBeVisible();

    // The list shows the status, the approver and the dates per framework.
    await superPage.goto('/admin/catalogues');
    const row = superPage
      .getByTestId(`framework-${frameworkCode}`)
      .getByTestId('catalogue-version-0.0.1-test');
    await expect(row.getByTestId('catalogue-status')).toHaveText('Approved');
    await expect(row.getByTestId('catalogue-approval')).toContainText(superEmail);
    await expect(row).toContainText('3 questions · 2 requirements · 4 controls');
  });

  test('a workspace can start an assessment on the published version', async () => {
    await admin.goto('/compliance');
    await expect(admin.getByRole('heading', { name: 'Start an assessment' })).toBeVisible();
    await admin.getByRole('button', { name: 'Start assessment' }).click();
    await expect(admin).toHaveURL(/\/compliance\/assessment$/);
    await expect(admin.getByRole('heading', { name: 'Questionnaire' })).toBeVisible();
    await expect(admin.getByText('0 of 3 answered')).toBeVisible();
    await expect(admin.getByLabel('Synthetic yes/no question one?')).toBeVisible();
  });

  test('other staff can review but not import, publish, retire or discard', async () => {
    // A second draft of the same framework, imported by the super admin.
    const second = await superContext.request.post('/api/v1/admin/catalogue/versions', {
      headers: { origin: BASE_URL },
      data: {
        format: 'json',
        content: JSON.stringify(
          syntheticCatalogue({ framework: doc.framework, version: '0.0.2-test' }),
        ),
      },
    });
    expect(second.status()).toBe(201);
    const draftId = ((await second.json()) as { id: string }).id;

    await operator.goto('/admin/catalogues');
    await expect(operator.getByRole('heading', { name: 'Regulatory catalogues' })).toBeVisible();
    await expect(operator.getByTestId('catalogues-read-only')).toBeVisible();
    await expect(operator.getByTestId('import-catalogue-form')).toHaveCount(0);
    const card = operator.getByTestId(`framework-${frameworkCode}`);
    await expect(card.getByTestId('catalogue-version-0.0.2-test')).toContainText('Draft');
    await expect(card.getByTestId('catalogue-version-0.0.1-test')).toContainText('Approved');

    // The draft: the content is visible, the actions are not.
    await operator.goto(`/admin/catalogues/${draftId}`);
    await expect(operator.getByTestId('catalogue-status')).toHaveText('Draft');
    await expect(operator.getByTestId('count-controls')).toHaveText('4');
    await expect(operator.getByTestId('catalogues-read-only')).toBeVisible();
    await expect(operator.getByTestId('confirm-grc-approval')).toHaveCount(0);
    await expect(operator.getByTestId('publish-catalogue')).toHaveCount(0);
    await expect(operator.getByTestId('discard-catalogue')).toHaveCount(0);
    await operator.goto(`/admin/catalogues/${versionId}`);
    await expect(operator.getByTestId('catalogue-status')).toHaveText('Approved');
    await expect(operator.getByTestId('retire-catalogue')).toHaveCount(0);

    // Hiding the buttons is not the control: the API refuses the same actions.
    const headers = { origin: BASE_URL };
    const base = '/api/v1/admin/catalogue/versions';
    const attempts = [
      operatorContext.request.post(`${base}/${draftId}/publish`, {
        headers,
        data: { confirm_grc_approval: true },
      }),
      operatorContext.request.delete(`${base}/${draftId}`, { headers }),
      operatorContext.request.post(`${base}/${versionId}/retire`, { headers }),
      operatorContext.request.post(base, {
        headers,
        data: { format: 'json', content: JSON.stringify(syntheticCatalogue()) },
      }),
    ];
    for (const response of await Promise.all(attempts)) expect(response.status()).toBe(403);
    const draft = await ownerDb().catalogueVersion.findUniqueOrThrow({ where: { id: draftId } });
    expect(draft.status).toBe('DRAFT');

    // The super admin discards the draft, after a confirmation.
    await superPage.goto(`/admin/catalogues/${draftId}`);
    await superPage.getByTestId('discard-catalogue').click();
    await expect(superPage.getByText('Discard this draft and all of its content?')).toBeVisible();
    await superPage.getByTestId('discard-confirm').click();
    await expect(superPage).toHaveURL(/\/admin\/catalogues$/);
    await expect(
      superPage
        .getByTestId(`framework-${frameworkCode}`)
        .getByTestId('catalogue-version-0.0.2-test'),
    ).toHaveCount(0);
    expect(await ownerDb().catalogueVersion.count({ where: { id: draftId } })).toBe(0);
  });

  test('retiring asks for confirmation; existing assessments keep working', async () => {
    await superPage.goto(`/admin/catalogues/${versionId}`);
    await superPage.getByTestId('retire-catalogue').click();
    await expect(superPage.getByText('Retire this version?')).toBeVisible();
    // Cancelling changes nothing.
    await superPage.getByRole('button', { name: 'Cancel' }).click();
    await expect(superPage.getByTestId('catalogue-status')).toHaveText('Approved');

    await superPage.getByTestId('retire-catalogue').click();
    await superPage.getByTestId('retire-confirm').click();
    await expect(superPage.getByTestId('catalogue-status')).toHaveText('Retired');
    await expect(superPage.getByTestId('catalogue-state-note')).toContainText(
      'Retirement is final',
    );
    await expect(superPage.getByTestId('catalogue-actions')).toHaveCount(0);

    // The workspace's assessment pinned to it still opens.
    await admin.goto('/compliance/assessment');
    await expect(admin.getByRole('heading', { name: 'Questionnaire' })).toBeVisible();
  });
});
