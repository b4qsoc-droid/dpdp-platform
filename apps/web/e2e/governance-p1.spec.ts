/**
 * Governance P1 screens in the browser: breach with the 72-hour clock (M26), retention and legal holds (M22),
 * erasure (M23), vendors (M24), audits and findings (M30). A client admin works each screen; a second member
 * approves the evidence an erasure needs; a scoped auditor sees the audit screen read-only.
 * Synthetic @example.test identities and TEST-* content only.
 */
import { BASE_URL } from './env';
import { expect, test, type Page } from '@playwright/test';
import { addMember, type Member } from './governance-helpers';
import { screenshotter } from './helpers';

const json = () => ({ origin: BASE_URL, 'idempotency-key': crypto.randomUUID() });
/** `2026-12-19T09:30`, the value of a datetime-local input (read as UTC by the screens). */
const utcLocal = (ms: number) => new Date(ms).toISOString().slice(0, 16);
const HOUR = 3_600_000;
const tag = Math.random().toString(16).slice(2, 8).toUpperCase();

test.describe.serial('governance P1 screens', () => {
  let admin: Page;
  let adminMember: Member & { tenantId: string };
  let officerMember: Member;
  let auditorMember: Member;
  let auditId = '';

  test.beforeAll(async ({ browser }) => {
    adminMember = await addMember(browser, null, 'p1-admin', 'CLIENT_ADMIN', true);
    admin = await adminMember.context.newPage();
    officerMember = await addMember(browser, adminMember.tenantId, 'p1-officer', 'PRIVACY_OFFICER');
    const audit = await adminMember.context.request.post('/api/v1/audits', {
      headers: json(),
      data: { title: `TEST-Audit-${tag}`, audit_type: 'INTERNAL' },
    });
    expect(audit.status()).toBe(201);
    auditId = ((await audit.json()) as { id: string }).id;
    auditorMember = await addMember(browser, adminMember.tenantId, 'p1-auditor', 'AUDITOR', false, {
      auditScope: auditId,
    });
  });
  test.afterAll(async () => {
    await adminMember.context.close();
    await officerMember.context.close();
    await auditorMember.context.close();
  });

  test('the governance tabs list the P1 screens', async () => {
    await admin.goto('/governance/inventory');
    const nav = admin.getByRole('navigation', { name: 'Governance' });
    for (const name of ['Breach', 'Retention', 'Erasure', 'Vendors', 'Audits']) {
      await expect(nav.getByRole('link', { name })).toBeVisible();
    }
  });

  test('breach: the 72-hour clock, an extension, and a close that needs delivery proof', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await admin.goto('/governance/breach');
    await expect(admin.getByText('No incidents recorded')).toBeVisible();
    const aware = Date.now() - HOUR;
    await admin.getByLabel('Title').fill(`TEST-Incident-${tag}`);
    await admin.getByLabel('Detected at (UTC)').fill(utcLocal(aware - HOUR));
    await admin.getByLabel('Aware at (UTC)').fill(utcLocal(aware));
    await admin.getByRole('button', { name: 'Report incident' }).click();
    await expect(admin).toHaveURL(/\/governance\/breach\/[0-9a-f-]{36}$/);
    await expect(admin.getByTestId('clock')).toContainText(/\d+ h \d+ min left/);
    await expect(admin.getByTestId('incident-tasks').locator('li')).not.toHaveCount(0);
    // 72 h after awareness, shown in UTC.
    const due = new Date(Math.floor(aware / 60_000) * 60_000 + 72 * HOUR);
    await expect(admin.getByTestId('due-at')).toContainText(String(due.getUTCFullYear()));
    await shot('25-governance-breach-clock');

    for (const step of [
      'Start triage',
      'Confirm as a breach',
      'Mark contained',
      'Start notifying',
    ]) {
      await admin.getByRole('button', { name: step }).click();
      await expect(admin.getByRole('button', { name: step })).toHaveCount(0);
    }
    // Closing is refused until an intimation and a detailed report to the Board are sent with proof.
    await admin.getByRole('button', { name: 'Close the incident' }).click();
    await expect(admin.getByTestId('transition-error')).toContainText('refused');

    // The incident also needs a person's CERT-In assessment on record before it can close.
    const certIn = admin.getByRole('form', { name: 'CERT-In assessment' });
    await certIn.getByLabel('Does CERT-In reporting apply?').selectOption('no');
    await certIn.getByRole('button', { name: 'Save assessment' }).click();
    await expect(certIn.getByRole('button', { name: 'Save assessment' })).toBeEnabled();

    // A Board extension moves the deadline and is shown.
    const ext = admin.getByRole('form', { name: 'Record a Board extension' });
    await ext.getByLabel('New deadline (UTC)').fill(utcLocal(aware + 96 * HOUR));
    await ext.getByLabel("The Board's reference").fill(`TEST-REF-${tag}`);
    await ext.getByLabel('Reason').fill('Synthetic extension for the test');
    await ext.getByRole('button', { name: 'Record extension' }).click();
    await expect(admin.getByTestId('extension-note')).toContainText(`TEST-REF-${tag}`);

    for (const kind of ['Intimation', 'Detailed report']) {
      const add = admin.getByRole('form', { name: 'Add a notice draft' });
      await add.getByLabel('Audience').selectOption({ label: 'Data Protection Board' });
      await add.getByLabel('Kind').selectOption({ label: kind });
      await add.getByLabel('Draft text (optional)').fill(`TEST draft ${kind}`);
      await add.getByRole('button', { name: 'Add draft' }).click();
      const notice = admin
        .getByTestId('notifications')
        .locator('li', { hasText: `${kind} to Data Protection Board` });
      await expect(notice).toBeVisible();
      await notice.getByRole('button', { name: 'Approve draft' }).click();
      const send = notice.getByRole('form', { name: 'Mark as sent' });
      await send.getByLabel('Sent at (UTC)').fill(utcLocal(Date.now() - 60_000));
      const proof = `TEST-ACK-${kind.slice(0, 3)}-${tag}`;
      await send.getByLabel(/Delivery proof/).fill(proof);
      await send.getByRole('button', { name: 'Mark as sent' }).click();
      // Only a sent notice shows its proof (the form's own label says 'Delivery proof (', not 'Delivery proof:').
      await expect(notice).toContainText(`Delivery proof: ${proof}`);
    }
    await admin.getByRole('button', { name: 'Close the incident' }).click();
    await expect(admin.getByTestId('clock')).toContainText('Incident closed');
  });

  test('breach: a report past its deadline says how long it is overdue', async () => {
    await admin.goto('/governance/breach');
    const aware = Date.now() - 80 * HOUR;
    await admin.getByLabel('Title').fill(`TEST-Overdue-${tag}`);
    await admin.getByLabel('Detected at (UTC)').fill(utcLocal(aware - HOUR));
    await admin.getByLabel('Aware at (UTC)').fill(utcLocal(aware));
    await admin.getByRole('button', { name: 'Report incident' }).click();
    await expect(admin.getByTestId('clock')).toContainText(/Overdue by \d+ h/);
  });

  test('retention: add a rule and approve it; place a legal hold and release it', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await admin.goto('/governance/retention');
    const rule = admin.getByRole('form', { name: 'New retention rule' });
    await rule.getByLabel('Name').fill(`TEST-Rule-${tag}`);
    await rule.getByLabel('Retention period in days (optional)').fill('365');
    await rule.getByLabel('Legal basis').fill('Synthetic policy for the test');
    await rule.getByRole('button', { name: 'Add rule' }).click();
    const row = admin.getByRole('row', { name: new RegExp(`TEST-Rule-${tag}`) });
    await expect(row).toContainText('Not approved');
    await row.getByRole('button', { name: 'Approve' }).click();
    await expect(row).toContainText('Approved');

    const hold = admin.getByRole('form', { name: 'New legal hold' });
    await hold.getByLabel('Name').fill(`TEST-Hold-${tag}`);
    await hold.getByLabel('Reason').fill('Synthetic dispute');
    await hold.getByLabel('Scope description').fill('Synthetic scope: test workspace');
    await hold.getByRole('button', { name: 'Add legal hold' }).click();
    const holdRow = admin.getByRole('row', { name: new RegExp(`TEST-Hold-${tag}`) });
    await expect(holdRow).toContainText('Active since');
    await shot('26-governance-retention');
    admin.once('dialog', (d) => void d.accept());
    await holdRow.getByRole('button', { name: 'Release hold' }).click();
    await expect(holdRow).toContainText('Released');
  });

  test('erasure: approve, start, fail with a reason, reopen; complete with accepted evidence', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    // Confirmation evidence: an attestation the admin adds and a different member accepts.
    const made = await adminMember.context.request.post('/api/v1/evidence', {
      headers: json(),
      data: {
        title: `TEST-Erasure-Confirmation-${tag}`,
        evidence_type: 'ATTESTATION',
        source: 'Synthetic',
        collected_at: new Date().toISOString(),
      },
    });
    expect(made.status()).toBe(201);
    const evidenceId = ((await made.json()) as { id: string }).id;
    const reviewed = await officerMember.context.request.post(
      `/api/v1/evidence/${evidenceId}/review`,
      {
        headers: { origin: BASE_URL },
        data: { decision: 'APPROVED', rationale: 'Synthetic acceptance' },
      },
    );
    expect(reviewed.status()).toBe(200);

    await admin.goto('/governance/erasure');
    await expect(admin.getByText('No erasure tasks')).toBeVisible();
    await admin
      .getByRole('form', { name: 'New erasure task' })
      .getByLabel('What is deleted, and where')
      .fill(`TEST-Erase-${tag}: synthetic export files in the test system`);
    await admin.getByRole('button', { name: 'Add erasure task' }).click();
    const card = admin.getByTestId('erasure-list').locator('[data-testid^="erasure-"]', {
      hasText: `TEST-Erase-${tag}`,
    });
    await expect(card).toContainText('Pending review');
    await card.getByRole('button', { name: 'Approve' }).click();
    await expect(card).toContainText('Approved');
    await card.getByRole('button', { name: 'Start erasure' }).click();
    await expect(card).toContainText('In progress');
    await card.getByLabel(/^Reason/).fill('Synthetic failure');
    await card.getByRole('button', { name: 'Mark failed' }).click();
    await expect(card).toContainText('Failed');
    await card.getByLabel(/^Reason/).fill('Retry after a fix');
    await card.getByRole('button', { name: 'Reopen' }).click();
    await expect(card).toContainText('Pending review');
    await card.getByRole('button', { name: 'Approve' }).click();
    await card.getByRole('button', { name: 'Start erasure' }).click();
    const done = card.getByRole('form', { name: 'Complete erasure' });
    await done.getByLabel(/Records deleted/).fill('12');
    await done
      .getByLabel('Confirmation evidence')
      .selectOption({ label: `TEST-Erasure-Confirmation-${tag}` });
    await done.getByRole('button', { name: 'Mark complete' }).click();
    await expect(card).toContainText('Completed');
    await shot('27-governance-erasure');
  });

  test('vendors: add one, activate it, offboard it', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await admin.goto('/governance/vendors');
    await expect(admin.getByText('No vendors yet')).toBeVisible();
    const form = admin.getByRole('form', { name: 'New vendor' });
    await form.getByLabel('Vendor name').fill(`TEST-Vendor-${tag}`);
    await form.getByLabel('Services (optional)').fill('Synthetic hosting');
    await form.getByRole('button', { name: 'Add vendor' }).click();
    const row = admin.getByRole('row', { name: new RegExp(`TEST-Vendor-${tag}`) });
    await expect(row).toContainText('Proposed');
    await row.getByRole('button', { name: 'Activate' }).click();
    await expect(row).toContainText('Active');
    await shot('28-governance-vendors');
    admin.once('dialog', (d) => void d.accept());
    await row.getByRole('button', { name: 'Offboard' }).click();
    await expect(row).toContainText('Offboarded');
  });

  test('findings: remediation needs a plan, owner and date; a finding closes only after a passed retest', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await admin.goto('/governance/audits');
    await expect(admin.getByRole('row', { name: new RegExp(`TEST-Audit-${tag}`) })).toBeVisible();
    const form = admin.getByRole('form', { name: 'New finding' });

    // A finding with no plan, owner or due date cannot start remediation, and the screen says what is missing.
    await form.getByLabel('Audit').selectOption({ label: `TEST-Audit-${tag}` });
    await form.getByLabel('Finding title').fill(`TEST-Bare-${tag}`);
    await form.getByLabel('What was found').fill('Synthetic gap found by the test');
    await form.getByRole('button', { name: 'Add finding' }).click();
    const bare = admin.getByRole('row', { name: new RegExp(`TEST-Bare-${tag}`) });
    await bare.getByRole('button', { name: 'Start remediation' }).click();
    await expect(bare.getByTestId('action-error')).toContainText('remediation plan');
    await expect(bare.getByTestId('action-error')).toContainText('owner');
    await expect(bare.getByTestId('action-error')).toContainText('due at');

    // A complete finding goes through remediation and retest to closed.
    await form.getByLabel('Audit').selectOption({ label: `TEST-Audit-${tag}` });
    await form.getByLabel('Finding title').fill(`TEST-Finding-${tag}`);
    await form.getByLabel('What was found').fill('Synthetic gap found by the test');
    await form.getByLabel('Remediation plan (optional)').fill('Synthetic plan');
    await form.getByLabel('Remediation owner (optional)').selectOption({ index: 1 });
    await form.getByLabel('Due date (optional)').fill('2027-03-31');
    await form.getByRole('button', { name: 'Add finding' }).click();
    const row = admin.getByRole('row', { name: new RegExp(`TEST-Finding-${tag}`) });
    await expect(row).toContainText('Open');
    await row.getByRole('button', { name: 'Start remediation' }).click();
    await expect(row).toContainText('In remediation');
    await row.getByRole('button', { name: 'Ready for retest' }).click();
    await expect(row).toContainText('Awaiting retest');
    await row.getByRole('button', { name: /^Close/ }).click();
    await expect(row.getByTestId('action-error')).toBeVisible();
    await row.getByRole('button', { name: 'Retest passed' }).click();
    await row.getByRole('button', { name: /^Close/ }).click();
    await expect(row).toContainText('Closed');
    await shot('29-governance-findings');
  });

  test('a scoped auditor reads the audit screen and has no way to change anything', async () => {
    const page = await auditorMember.context.newPage();
    await page.goto('/governance/audits');
    await expect(page.getByTestId(`audit-${auditId}`)).toContainText(`TEST-Audit-${tag}`);
    await expect(page.getByRole('row', { name: new RegExp(`TEST-Finding-${tag}`) })).toBeVisible();
    await expect(page.getByRole('form', { name: 'New audit' })).toHaveCount(0);
    await expect(page.getByRole('form', { name: 'New finding' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /remediation|retest|Close/i })).toHaveCount(0);
    await page.close();
  });
});
