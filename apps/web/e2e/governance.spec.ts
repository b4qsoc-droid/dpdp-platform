/**
 * Governance in the browser (M17 data inventory, M20 RoPA, M29 evidence, M38 evidence review):
 * a client admin adds an asset, imports a CSV file that has one bad row (refused, nothing stored),
 * then a good one; builds a RoPA record and exports it; uploads evidence straight to storage, where
 * it sits "pending scan" (the e2e stack runs no scanner, so it cannot be approved or downloaded); the test
 * marks the scan clean through the service call the scanner will make; a second person approves it;
 * and D1's readiness page counts the control as verified. Synthetic @example.test identities and
 * TEST-* content only.
 */
import { BASE_URL } from './env';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { addMember, markScanClean, seedPurpose, type Member } from './governance-helpers';
import {
  alertBox,
  createVerifiedUser,
  enrolMfaViaApi,
  newContext,
  ownerDb,
  screenshotter,
  signInViaApi,
  uniqueEmail,
} from './helpers';
import { syntheticCatalogue } from './synthetic-catalogue';
import { seedPlatformStaff } from '@dpdp/database/test-support';

const reviewItem = (page: Page, title: string) =>
  page.getByTestId('review-queue').locator('[data-testid^="review-"]', { hasText: title });

test.describe.serial('governance', () => {
  let tenantId = '';
  let admin: Page;
  let adminMember: Member;
  let reviewerMember: Member;
  let reviewer: Page;
  let staffContext: BrowserContext;
  let purpose = { id: '', key: '' };
  const tag = Math.random().toString(16).slice(2, 8).toUpperCase();
  const FILE_NAME = `TEST-evidence-${tag}.txt`;

  test.beforeAll(async ({ browser }) => {
    const owner = await addMember(browser, null, 'gov-admin', 'CLIENT_ADMIN', true);
    adminMember = owner;
    tenantId = owner.tenantId;
    admin = await owner.context.newPage();
    reviewerMember = await addMember(browser, tenantId, 'gov-reviewer', 'PRIVACY_OFFICER');
    reviewer = await reviewerMember.context.newPage();
    purpose = await seedPurpose(tenantId);

    // A synthetic, approved catalogue and a started assessment, so evidence has a control to support.
    staffContext = await newContext(browser);
    const staffEmail = uniqueEmail('gov-staff');
    const staffId = await createVerifiedUser(staffContext, staffEmail, 'Sam Super-Admin');
    await seedPlatformStaff(ownerDb(), staffId, 'SUPER_ADMIN');
    await signInViaApi(staffContext, staffEmail);
    await enrolMfaViaApi(staffContext);
    const headers = { origin: BASE_URL };
    const imported = await staffContext.request.post('/api/v1/admin/catalogue/versions', {
      headers,
      data: { format: 'json', content: JSON.stringify(syntheticCatalogue()) },
    });
    expect(imported.status()).toBe(201);
    const version = (await imported.json()) as { id: string };
    const published = await staffContext.request.post(
      `/api/v1/admin/catalogue/versions/${version.id}/publish`,
      { headers, data: { confirm_grc_approval: true } },
    );
    expect(published.status()).toBe(200);
  });
  test.afterAll(async () => {
    await adminMember.context.close();
    await reviewerMember.context.close();
    await staffContext.close();
  });

  test('the Governance menu item is shown to a role that may read it', async () => {
    await admin.goto('/workspace');
    await expect(
      admin
        .getByRole('navigation', { name: 'Workspace' })
        .getByRole('link', { name: 'Governance' }),
    ).toBeVisible();
    await admin.goto('/governance');
    await expect(admin).toHaveURL(/\/governance\/inventory$/);
    await expect(admin.getByText('No assets recorded yet')).toBeVisible();
  });

  test('add an asset, edit it, then a CSV with one bad row is refused and a good one imported', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await admin.goto('/governance/inventory');
    const form = admin.getByTestId('asset-form');
    await form.getByLabel('Name', { exact: true }).fill(`TEST-Asset-${tag}-CRM`);
    await form.getByLabel('Type').selectOption('SAAS_SERVICE');
    await form.getByLabel('Where the data comes from').fill('Synthetic website form');
    await form.getByLabel('Hosting country (2-letter code)').fill('in');
    await form.getByRole('button', { name: 'Add asset' }).click();
    await expect(admin.getByTestId('asset-saved')).toContainText('Asset added');
    const rows = admin.getByTestId('asset-rows');
    await expect(rows.getByRole('row')).toHaveCount(1);
    await expect(rows).toContainText(`TEST-Asset-${tag}-CRM`);
    await expect(rows).toContainText('IN');

    // Edit it.
    await rows.getByRole('link', { name: `TEST-Asset-${tag}-CRM` }).click();
    await expect(admin.getByTestId('asset-heading')).toHaveText(`TEST-Asset-${tag}-CRM`);
    await admin.getByLabel('Storage location').fill('Synthetic region');
    await admin.getByRole('button', { name: 'Save changes' }).click();
    await expect(admin.getByTestId('asset-saved')).toHaveText('Saved.');
    await admin.reload();
    await expect(admin.getByLabel('Storage location')).toHaveValue('Synthetic region');

    // A file with one bad row (row 3: not an allowed type) is refused as a whole.
    await admin.goto('/governance/inventory');
    const bad = [
      'name,asset_type,source',
      `TEST-Asset-${tag}-GoodRow,DATABASE,Synthetic import`,
      `TEST-Asset-${tag}-BadRow,NOT_A_TYPE,Synthetic import`,
    ].join('\n');
    await admin.getByLabel('CSV file').setInputFiles({
      name: 'bad.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(bad),
    });
    await admin.getByRole('button', { name: 'Import file' }).click();
    const refused = admin.getByTestId('import-refused');
    await expect(refused).toContainText('nothing was imported');
    await expect(admin.getByTestId('import-errors').getByRole('row')).toHaveCount(1);
    await expect(admin.getByTestId('import-errors')).toContainText('3');
    await expect(admin.getByTestId('import-errors')).toContainText('asset_type');
    await expect(admin.getByTestId('import-errors')).toContainText('The value is not allowed');
    await shot('21-governance-inventory-import-refused');
    // The good row of the refused file was NOT stored.
    await admin.reload();
    await expect(admin.getByTestId('asset-rows').getByRole('row')).toHaveCount(1);
    await expect(admin.getByTestId('asset-rows')).not.toContainText('GoodRow');

    // A good file imports every row.
    const good = [
      'name,asset_type,source,hosting_country_code',
      `TEST-Asset-${tag}-Billing,DATABASE,Synthetic import,IN`,
      `TEST-Asset-${tag}-Files,FILE_STORE,Synthetic import,IN`,
    ].join('\n');
    await admin.getByLabel('CSV file').setInputFiles({
      name: 'good.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(good),
    });
    await admin.getByRole('button', { name: 'Import file' }).click();
    await expect(admin.getByTestId('import-done')).toHaveText('2 assets imported.');
    await expect(admin.getByTestId('asset-rows').getByRole('row')).toHaveCount(3);
  });

  test('build a RoPA record and export the register', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await admin.goto('/governance/ropa');
    await expect(admin.getByText('No records yet')).toBeVisible();
    await admin.getByRole('link', { name: 'New record' }).click();
    await expect(admin.getByRole('heading', { name: 'New RoPA record' })).toBeVisible();

    // A processor first, so it can be chosen in the same form.
    const recipient = admin.getByTestId('recipient-form');
    await recipient.getByLabel('Name').fill(`TEST-Processor-${tag}`);
    await recipient.getByLabel('Country').fill('in');
    await recipient.getByRole('button', { name: 'Add recipient' }).click();
    await expect(admin.getByText('Recipient added')).toBeVisible();

    const form = admin.getByTestId('ropa-form');
    await form.getByLabel('Name of the processing activity').fill(`TEST-Newsletter-${tag}`);
    await form.getByLabel('Purpose (id)').fill(purpose.id);
    await form.getByLabel('Lawful ground').selectOption('LEGITIMATE_USE');
    await form.getByLabel('Section 7 clause').selectOption('S7_B');
    await form.getByLabel('Data principal categories').fill('customers, newsletter subscribers');
    await form.getByLabel(`TEST-Asset-${tag}-CRM`).check();
    await form.getByLabel(`TEST-Processor-${tag}`).check();
    await form.getByLabel('Data is transferred outside India').check();
    await form.getByLabel('Destination countries (2-letter codes)').fill('sg');
    await shot('22-governance-ropa-builder');

    // At least one system is required: the form is refused by the API when none is chosen.
    await form.getByLabel(`TEST-Asset-${tag}-CRM`).uncheck();
    await form.getByRole('button', { name: 'Save record' }).click();
    await expect(alertBox(admin)).toBeVisible();
    await form.getByLabel(`TEST-Asset-${tag}-CRM`).check();
    await form.getByRole('button', { name: 'Save record' }).click();

    await expect(admin).toHaveURL(/\/governance\/ropa$/);
    const rows = admin.getByTestId('ropa-rows');
    await expect(rows).toContainText(`TEST-Newsletter-${tag}`);
    await expect(rows).toContainText('Legitimate use');
    await expect(rows).toContainText('SG');
    await expect(rows).toContainText('Draft');

    const download = admin.waitForEvent('download');
    await admin.getByRole('button', { name: 'Export CSV' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe('ropa.csv');
    const { readFile } = await import('node:fs/promises');
    const csv = await readFile((await file.path())!, 'utf8');
    expect(csv).toContain('lawful_ground');
    expect(csv).toContain(`TEST-Newsletter-${tag}`);
    expect(csv).toContain(purpose.key);
    expect(csv).not.toContain(adminMember.email);
    await expect(admin.getByTestId('export-done')).toContainText('1 record exported');
  });

  test('upload evidence: it sits pending scan and cannot be approved or downloaded', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    // The client admin starts an assessment so a control exists to link to.
    await admin.goto('/compliance');
    await admin.getByRole('button', { name: 'Start assessment' }).click();
    await expect(admin).toHaveURL(/\/compliance\/assessment$/);

    await admin.goto('/governance/evidence');
    await expect(admin.getByText('No evidence yet')).toBeVisible();
    await expect(admin.getByTestId('scanner-notice')).toContainText(
      'Uploaded files are checked by a malware scanner',
    );
    const form = admin.getByTestId('evidence-form');
    await form.getByLabel('Title').fill(`TEST-Evidence-${tag}`);
    await form.getByLabel('File', { exact: true }).setInputFiles({
      name: FILE_NAME,
      mimeType: 'text/plain',
      buffer: Buffer.from(`Synthetic evidence ${tag}. Not a real document.\n`),
    });
    await form.getByLabel('Source').fill('Synthetic manual upload');
    await form.getByLabel('Date collected').fill(new Date().toISOString().slice(0, 10));
    await form.getByLabel('Scope').fill('Synthetic scope: test workspace only');
    await form
      .getByTestId('control-choices')
      .getByLabel(/^TEST-CTL-1:/)
      .check();
    await form.getByRole('button', { name: 'Add evidence' }).click();
    await expect(admin.getByTestId('evidence-saved')).toContainText('pending scan');

    const row = admin
      .getByTestId('evidence-rows')
      .getByRole('row')
      .filter({ hasText: `TEST-Evidence-${tag}` });
    await expect(row).toContainText('Pending scan');
    await expect(row).toContainText('Cannot be downloaded');
    await expect(row.getByRole('button', { name: 'Download' })).toHaveCount(0);
    await expect(row).toContainText('Submitted');
    await shot('23-governance-evidence');

    // The API agrees with the screen: no download for a file that was not scanned.
    const evidence = await ownerDb().evidence.findFirstOrThrow({
      where: { tenantId, title: `TEST-Evidence-${tag}` },
    });
    const download = await adminMember.context.request.get(
      `/api/v1/evidence/${evidence.id}/download`,
    );
    expect(download.status()).toBe(409);
  });

  test('review: the uploader cannot review their own upload, and a pending file cannot be approved', async ({}, testInfo) => {
    const shot = screenshotter(reviewer, testInfo);
    // The uploader sees the item, with the reason the decision is disabled.
    await admin.goto('/governance/evidence/review');
    const own = reviewItem(admin, `TEST-Evidence-${tag}`);
    await expect(own.getByTestId('review-blocked')).toContainText('You added this evidence');
    await expect(own.getByRole('button', { name: /Approve|Reject/ })).toBeDisabled();
    await expect(own.getByLabel('Rationale (required)')).toBeDisabled();
    // The page-wide notice and the second-approver hint are for the person who added it (U13).
    await expect(admin.getByTestId('own-evidence-notice')).toBeVisible();
    await expect(admin.getByTestId('second-approver-hint')).toContainText('privacy officer');

    // A second reviewer may reject, but not approve a file that was never scanned.
    await reviewer.goto('/governance/evidence/review');
    const item = reviewItem(reviewer, `TEST-Evidence-${tag}`);
    await expect(item.getByTestId('scan-status')).toHaveText('Pending scan');
    await expect(reviewer.getByTestId('own-evidence-notice')).toHaveCount(0);
    await expect(item.getByTestId('scan-meaning')).toContainText(
      'cannot be approved or downloaded',
    );
    await expect(item.getByTestId('approval-blocked')).toContainText(
      'has not passed a malware scan',
    );
    await expect(item.getByRole('option', { name: 'Approve' })).toBeDisabled();
    await shot('24-governance-evidence-review');

    // Forcing it through the API is refused too (the screen is not the control).
    const evidence = await ownerDb().evidence.findFirstOrThrow({
      where: { tenantId, title: `TEST-Evidence-${tag}` },
    });
    const forced = await reviewerMember.context.request.post(
      `/api/v1/evidence/${evidence.id}/review`,
      {
        headers: { origin: BASE_URL },
        data: {
          decision: 'APPROVED',
          rationale: 'Synthetic: trying to approve an unscanned file.',
        },
      },
    );
    expect(forced.status()).toBe(409);
    const own403 = await adminMember.context.request.post(
      `/api/v1/evidence/${evidence.id}/review`,
      {
        headers: { origin: BASE_URL },
        data: { decision: 'APPROVED', rationale: 'Synthetic: approving my own upload.' },
      },
    );
    expect(own403.status()).toBe(403);
    expect(((await own403.json()) as { error: { code: string } }).error.code).toBe(
      'separation_of_duties',
    );
  });

  test('once the scan is clean a second person approves it, and the control counts it', async () => {
    // Stand-in for the scanner worker (see governance-helpers.ts). The app has no such button.
    await markScanClean(tenantId, FILE_NAME);

    await reviewer.goto('/governance/evidence/review');
    const item = reviewItem(reviewer, `TEST-Evidence-${tag}`);
    await expect(item.getByTestId('scan-status')).toHaveText('Scanned: clean');
    await item.getByLabel('Rationale (required)').fill('Synthetic rationale: content reviewed.');
    const next = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    await item.getByLabel('Valid until (optional)').fill(next);
    await item.getByRole('button', { name: 'Approve' }).click();
    await expect(reviewer.getByText('Nothing is waiting for review')).toBeVisible();

    await admin.goto('/governance/evidence');
    const row = admin
      .getByTestId('evidence-rows')
      .getByRole('row')
      .filter({ hasText: `TEST-Evidence-${tag}` });
    await expect(row).toContainText('Accepted');
    await expect(row).toContainText('Scanned: clean');
    await expect(row.getByRole('button', { name: 'Download' })).toBeVisible();

    // D1's control page counts the evidence; Verified is now allowed and the readiness page counts it.
    await admin.goto('/compliance/controls');
    await admin.getByTestId('control-TEST-CTL-1').getByRole('link', { name: 'TEST-CTL-1' }).click();
    await expect(admin.getByTestId('evidence-count')).toHaveText('1');
    for (const [status, reason] of [
      ['GAP', 'Synthetic reason: nothing yet.'],
      ['IN_REVIEW', 'Synthetic reason: ready.'],
    ] as const) {
      await admin.getByLabel('New status').selectOption(status);
      await admin.getByLabel('Reason').fill(reason);
      await admin.getByRole('button', { name: 'Update status' }).click();
      await expect(admin.getByText('Status updated.')).toBeVisible();
    }
    // Separation of duties (21 Dec 2026): the workspace has two approvers, so the admin who submitted the
    // control cannot verify it. The second approver (the reviewer) does.
    await reviewer.goto('/compliance/controls');
    await reviewer
      .getByTestId('control-TEST-CTL-1')
      .getByRole('link', { name: 'TEST-CTL-1' })
      .click();
    await reviewer.getByLabel('New status').selectOption('VERIFIED');
    await reviewer.getByLabel('Reason').fill('Synthetic reason: evidence accepted.');
    await reviewer.getByRole('button', { name: 'Update status' }).click();
    await expect(reviewer.getByText('Status updated.')).toBeVisible();
    await admin.goto('/compliance/readiness');
    await expect(admin.getByTestId('readiness-counts')).toContainText('1 verified of');
  });
});
