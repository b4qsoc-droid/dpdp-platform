/**
 * Erasure processor tasks on screen (M23, T08). Each processor task shows its status and its own closure
 * evidence, and the parent erasure cannot complete until every processor task is closed with evidence.
 * Synthetic @example.test identities and TEST-* content only.
 */
import { BASE_URL } from './env';
import { expect, test, type Page } from '@playwright/test';
import { addMember, type Member } from './governance-helpers';

const json = () => ({ origin: BASE_URL, 'idempotency-key': crypto.randomUUID() });
const tag = Math.random().toString(16).slice(2, 8).toUpperCase();

test.describe.serial('erasure processor tasks', () => {
  let admin: Page;
  let adminMember: Member & { tenantId: string };
  let officerMember: Member;
  const evidence: Record<'parent' | 'a' | 'b', { id: string; title: string }> = {
    parent: { id: '', title: `TEST-Parent-Evidence-${tag}` },
    a: { id: '', title: `TEST-ProcA-Evidence-${tag}` },
    b: { id: '', title: `TEST-ProcB-Evidence-${tag}` },
  };
  const vendorA = `TEST-ProcA-${tag}`;
  const vendorB = `TEST-ProcB-${tag}`;
  const scope = `TEST-Erase-Proc-${tag}: synthetic exports held by two processors`;
  let parentId = '';

  test.beforeAll(async ({ browser }) => {
    adminMember = await addMember(browser, null, 'proc-admin', 'CLIENT_ADMIN', true);
    admin = await adminMember.context.newPage();
    officerMember = await addMember(
      browser,
      adminMember.tenantId,
      'proc-officer',
      'PRIVACY_OFFICER',
    );
    for (const name of [vendorA, vendorB]) {
      const made = await adminMember.context.request.post('/api/v1/vendors', {
        headers: json(),
        data: { name, role: 'DATA_PROCESSOR' },
      });
      expect(made.status()).toBe(201);
    }
    // One accepted piece of closure evidence per task: a second member accepts what the admin adds.
    for (const item of Object.values(evidence)) {
      const made = await adminMember.context.request.post('/api/v1/evidence', {
        headers: json(),
        data: {
          title: item.title,
          evidence_type: 'ATTESTATION',
          source: 'Synthetic',
          collected_at: new Date().toISOString(),
        },
      });
      expect(made.status()).toBe(201);
      item.id = ((await made.json()) as { id: string }).id;
      const reviewed = await officerMember.context.request.post(
        `/api/v1/evidence/${item.id}/review`,
        {
          headers: { origin: BASE_URL },
          data: { decision: 'APPROVED', rationale: 'Synthetic acceptance' },
        },
      );
      expect(reviewed.status()).toBe(200);
    }
  });
  test.afterAll(async () => {
    await adminMember.context.close();
    await officerMember.context.close();
  });

  const parentCard = () =>
    admin.getByTestId('erasure-list').locator('[data-testid^="erasure-"]', { hasText: scope });
  const row = (vendor: string) =>
    parentCard().locator('[data-testid^="processor-task-"]', { hasText: vendor });

  test('add processor tasks to a running erasure; the parent cannot complete while they are open', async () => {
    await admin.goto('/governance/erasure');
    await admin
      .getByRole('form', { name: 'New erasure task' })
      .getByLabel('What is deleted, and where')
      .fill(scope);
    await admin.getByRole('button', { name: 'Add erasure task' }).click();
    await expect(parentCard()).toContainText('Pending review');
    const listed = await adminMember.context.request.get('/api/v1/erasure?limit=100');
    parentId = (
      (await listed.json()) as { data: { id: string; scope_description: string }[] }
    ).data.find((t) => t.scope_description === scope)!.id;
    const own = admin.getByTestId(`erasure-actions-${parentId}`);
    await own.getByRole('button', { name: 'Approve' }).click();
    await own.getByRole('button', { name: 'Start erasure' }).click();
    await expect(parentCard()).toContainText('In progress');

    await expect(parentCard().getByText('No processor tasks yet.')).toBeVisible();
    const add = parentCard().getByRole('form', { name: 'Add processor tasks' });
    await add.getByLabel(vendorA).check();
    await add.getByLabel(vendorB).check();
    await add.getByRole('button', { name: 'Add processor tasks' }).click();
    await expect(row(vendorA)).toContainText('Pending review');
    await expect(row(vendorB)).toContainText('Pending review');
    await expect(row(vendorA)).toContainText('No closure evidence yet.');

    // The screen offers no way to complete the parent, and the API refuses it too.
    await expect(admin.getByTestId('processor-tasks-open')).toContainText(
      'Processor tasks still open: 2.',
    );
    await expect(own.getByRole('form', { name: 'Complete erasure' })).toHaveCount(0);
    const refused = await adminMember.context.request.post(`/api/v1/erasure/${parentId}/complete`, {
      headers: { origin: BASE_URL },
      data: { records_deleted: 1, confirmation_evidence_id: evidence.parent.id },
    });
    expect(refused.status()).toBe(422);
    expect(JSON.stringify(await refused.json())).toContain('processor_tasks_open');
    // A processor that already has a task is no longer offered.
    await expect(add).toHaveCount(0);
  });

  test('each processor task is closed with its own evidence; then the parent completes', async () => {
    const close = async (vendor: string, ev: { title: string }, deleted: string) => {
      const r = row(vendor);
      await r.getByRole('button', { name: 'Approve' }).click();
      await r.getByRole('button', { name: 'Start erasure' }).click();
      const form = r.getByRole('form', { name: 'Complete erasure' });
      await form.getByLabel(/Records deleted/).fill(deleted);
      await form.getByLabel('Confirmation evidence').selectOption({ label: ev.title });
      await form.getByRole('button', { name: 'Mark complete' }).click();
      await expect(r).toContainText('Completed');
      await expect(r.getByTestId('processor-evidence')).toContainText(ev.title);
    };
    await close(vendorA, evidence.a, '3');
    await expect(admin.getByTestId('processor-tasks-open')).toContainText(
      'Processor tasks still open: 1.',
    );
    await expect(row(vendorB)).toContainText('Pending review');
    await close(vendorB, evidence.b, '4');
    // Each closed with a different piece of evidence.
    await expect(row(vendorA).getByTestId('processor-evidence')).not.toContainText(
      evidence.b.title,
    );

    await expect(admin.getByTestId('processor-tasks-open')).toHaveCount(0);
    const own = admin.getByTestId(`erasure-actions-${parentId}`);
    const done = own.getByRole('form', { name: 'Complete erasure' });
    await done.getByLabel(/Records deleted/).fill('12');
    await done.getByLabel('Confirmation evidence').selectOption({ label: evidence.parent.title });
    await done.getByRole('button', { name: 'Mark complete' }).click();
    await expect
      .poll(async () => {
        const got = await adminMember.context.request.get(`/api/v1/erasure/${parentId}`);
        return ((await got.json()) as { status: string }).status;
      })
      .toBe('COMPLETED');
  });
});
