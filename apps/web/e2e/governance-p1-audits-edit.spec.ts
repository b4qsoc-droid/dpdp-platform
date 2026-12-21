/**
 * Audit status moves and finding edits on screen (M30). CLOSED needs approval and is final; a closed or
 * risk-accepted finding cannot be edited; a scoped auditor cannot change anything.
 * Synthetic @example.test identities and TEST-* content only.
 */
import { BASE_URL } from './env';
import { expect, test, type Page } from '@playwright/test';
import { addMember, type Member } from './governance-helpers';

const json = () => ({ origin: BASE_URL, 'idempotency-key': crypto.randomUUID() });
const tag = Math.random().toString(16).slice(2, 8).toUpperCase();

test.describe.serial('audit moves and finding edits', () => {
  let admin: Page;
  let adminMember: Member & { tenantId: string };
  let auditorMember: Member;
  let moveAuditId = '';
  let editAuditId = '';
  let findingId = '';

  const create = async (path: string, data: unknown) => {
    const res = await adminMember.context.request.post(path, { headers: json(), data });
    expect(res.status(), await res.text()).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };

  test.beforeAll(async ({ browser }) => {
    adminMember = await addMember(browser, null, 'ae-admin', 'CLIENT_ADMIN', true);
    admin = await adminMember.context.newPage();
    moveAuditId = await create('/api/v1/audits', {
      title: `TEST-Moves-${tag}`,
      audit_type: 'INTERNAL',
    });
    editAuditId = await create('/api/v1/audits', {
      title: `TEST-Edit-${tag}`,
      audit_type: 'INTERNAL',
    });
    findingId = await create('/api/v1/findings', {
      audit_id: editAuditId,
      title: `TEST-Finding-${tag}`,
      description: 'Synthetic gap found by the test',
      severity: 'LOW',
    });
    auditorMember = await addMember(browser, adminMember.tenantId, 'ae-auditor', 'AUDITOR', false, {
      auditScope: moveAuditId,
    });
  });
  test.afterAll(async () => {
    await adminMember.context.close();
    await auditorMember.context.close();
  });

  test('an audit moves through fieldwork and reporting; closing asks first and is final', async () => {
    await admin.goto('/governance/audits');
    const row = admin.getByTestId(`audit-${moveAuditId}`);
    await expect(row).toContainText('Planned');
    await row.getByRole('button', { name: 'Start fieldwork' }).click();
    await expect(row).toContainText('Fieldwork');
    await row.getByRole('button', { name: 'Move to reporting' }).click();
    await expect(row).toContainText('Reporting');
    await row.getByRole('button', { name: 'Back to fieldwork' }).click();
    await expect(row).toContainText('Fieldwork');
    await row.getByRole('button', { name: 'Move to reporting' }).click();
    await expect(row).toContainText('Reporting');

    // Declining the confirmation changes nothing.
    admin.once('dialog', (d) => void d.dismiss());
    await row.getByRole('button', { name: 'Close the audit' }).click();
    await expect(row).toContainText('Reporting');
    admin.once('dialog', (d) => void d.accept());
    await row.getByRole('button', { name: 'Close the audit' }).click();
    await expect(row.getByRole('button')).toHaveCount(0);
    await expect(row).toContainText('Closed');

    // Final: the API refuses any further move or edit.
    const again = await adminMember.context.request.post(
      `/api/v1/audits/${moveAuditId}/transitions`,
      { headers: { origin: BASE_URL }, data: { to_status: 'FIELDWORK' } },
    );
    expect(again.status()).toBe(409);
    const edit = await adminMember.context.request.patch(`/api/v1/audits/${moveAuditId}`, {
      headers: { origin: BASE_URL },
      data: { title: 'Changed after closing' },
    });
    expect(edit.status()).toBe(409);
  });

  test('a scoped auditor sees no moves or edit controls, and the API refuses them', async () => {
    const page = await auditorMember.context.newPage();
    await page.goto('/governance/audits');
    await expect(page.getByTestId(`audit-${moveAuditId}`)).toContainText('Closed');
    await expect(page.getByRole('main').getByRole('button')).toHaveCount(0);
    await expect(page.getByText('Edit', { exact: true })).toHaveCount(0);
    await page.close();
    const move = await auditorMember.context.request.post(
      `/api/v1/audits/${moveAuditId}/transitions`,
      { headers: { origin: BASE_URL }, data: { to_status: 'CLOSED' } },
    );
    expect(move.status()).toBe(403);
    const edit = await auditorMember.context.request.patch(`/api/v1/findings/${findingId}`, {
      headers: { origin: BASE_URL },
      data: { title: 'Not allowed' },
    });
    expect([403, 404]).toContain(edit.status());
  });

  test('a finding is edited; nothing changed says so; a risk-accepted finding cannot be edited', async () => {
    await admin.goto('/governance/audits');
    const row = admin.getByTestId(`finding-${findingId}`);
    await expect(row).toContainText('Low');
    // Accepting the risk needs a plan: the screen refuses it, then the edit supplies one.
    await row.getByRole('button', { name: 'Accept the risk' }).click();
    await expect(row.getByTestId('action-error')).toBeVisible();

    await row.getByText('Edit', { exact: true }).click();
    const form = row.getByRole('form', { name: 'Edit finding' });
    await form.getByRole('button', { name: 'Save changes' }).click();
    await expect(form).toContainText('Nothing was changed.');
    await form.getByLabel('Finding title').fill(`TEST-Edited-${tag}`);
    await form.getByLabel('Severity').selectOption({ label: 'High' });
    await form.getByLabel('Remediation plan (optional)').fill('Synthetic plan added by the edit');
    await form.getByRole('button', { name: 'Save changes' }).click();
    await expect(form).toContainText('The finding was saved.');
    await expect(row).toContainText(`TEST-Edited-${tag}`);
    await expect(row).toContainText('High');

    await row.getByRole('button', { name: 'Accept the risk' }).click();
    await expect(row).toContainText('Risk accepted');
    await expect(row.getByText('Edit', { exact: true })).toHaveCount(0);
    const refused = await adminMember.context.request.patch(`/api/v1/findings/${findingId}`, {
      headers: { origin: BASE_URL },
      data: { title: 'Changed after the risk was accepted' },
    });
    expect(refused.status()).toBe(409);
  });
});
