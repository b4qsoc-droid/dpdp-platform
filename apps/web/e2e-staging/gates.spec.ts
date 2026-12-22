/**
 * D3 release gates on STAGING: T08 governance, T09 breach, T10 readiness (evidence), the D3 part of T12 and T02.
 * One serial run; every check is recorded as PASS / FAIL (or NOT PROVEN with the reason). Results go to
 * results.jsonl and are written up in docs/D3-GATE-EVIDENCE.md. Synthetic data only.
 *
 * What is NOT done through a screen is listed in ./staging.ts (staff grant, purpose seed, backdating).
 */
import { expect, test, type Page, type BrowserContext } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import {
  BASE_URL,
  HOUR,
  check,
  enqueue,
  firstUrl,
  inviteMember,
  json,
  mailText,
  mailTo,
  notProven,
  onboardAdmin,
  record,
  resetResults,
  shot,
  sql,
  superAdmin,
  tag,
  utcLocal,
  type Person,
} from './staging';
import { syntheticCatalogue } from '../e2e/synthetic-catalogue';

const ws = (label: string) => `TEST ${label} ${tag} Ltd`;
type Owner = Person & { tenantId: string };
const reviewItem = (page: Page, title: string) =>
  page.getByTestId('review-queue').locator('[data-testid^="review-"]', { hasText: title });
const esc = (s: string) => s.replace(/'/g, "''");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function poll<T>(
  fn: () => T | Promise<T>,
  ok: (v: T) => boolean,
  ms = 120_000,
  every = 2_000,
): Promise<T> {
  const end = Date.now() + ms;
  let last = await fn();
  while (!ok(last) && Date.now() < end) {
    await sleep(every);
    last = await fn();
  }
  if (!ok(last))
    throw new Error(`condition not met within ${ms / 1000}s (last: ${String(last).slice(0, 80)})`);
  return last;
}

test.describe.serial('D3 gates on staging', () => {
  let staff: BrowserContext;
  let versionId = '';
  let A: Owner;
  let officer: Person;
  let B: Owner;
  let C: Owner;
  let officerC: Person;
  const purposeFor = (tenantId: string) => {
    const key = `test_purpose_${tag.toLowerCase()}_${tenantId.slice(0, 4)}`;
    return {
      key,
      id: sql(
        `insert into purposes (id, tenant_id, key, updated_at) values (gen_random_uuid(), '${tenantId}', '${key}', now()) returning id`,
      ).split('\n')[0]!,
    };
  };
  const api = (p: Person) => p.context.request;
  const controlId = (tenantId: string, code: string) =>
    sql(
      `select c.id from controls c join control_definitions d on d.id = c.control_definition_id where c.tenant_id='${tenantId}' and d.code='${code}'`,
    );
  const controlStatus = (id: string) => sql(`select status from controls where id='${id}'`);
  const readiness = async (p: Person) =>
    (await (await api(p).get('/api/v1/readiness')).json()) as {
      verified_count: number;
      applicable_count: number;
      score_percent: number;
    };

  /** Assessment on the published synthetic catalogue, answered by the officer (as in the UAT guide). */
  async function startAssessment(admin: Page, off: Page) {
    await admin.goto('/compliance');
    await admin.getByLabel('Catalogue version').selectOption(versionId);
    await admin.getByRole('button', { name: 'Start assessment' }).click();
    await expect(admin).toHaveURL(/\/compliance\/assessment$/);
    await off.goto('/compliance/assessment');
    await off.getByLabel('Synthetic yes/no question one?').selectOption('true');
    await off.getByLabel('Synthetic yes/no question two?').selectOption('false');
    await off.getByLabel('Synthetic choice question?').selectOption('large');
    await off.getByRole('button', { name: 'Save answers' }).click();
    await expect(off.getByText('3 of 3 answered')).toBeVisible();
  }

  /** Uploads a real file from the Evidence screen, linked to a control. Returns after "pending scan". */
  async function uploadEvidence(
    admin: Page,
    title: string,
    code: string,
    file: { name: string; body: Buffer },
  ) {
    await admin.goto('/governance/evidence');
    const form = admin.getByTestId('evidence-form');
    await form.getByLabel('Title').fill(title);
    await form
      .getByLabel('File', { exact: true })
      .setInputFiles({ name: file.name, mimeType: 'text/plain', buffer: file.body });
    await form.getByLabel('Source').fill('Synthetic manual upload');
    await form.getByLabel('Date collected').fill(new Date().toISOString().slice(0, 10));
    await form.getByLabel('Scope').fill('Synthetic scope: test workspace only');
    await form
      .getByTestId('control-choices')
      .getByLabel(new RegExp(`^${code}:`))
      .check();
    await form.getByRole('button', { name: 'Add evidence' }).click();
    await expect(admin.getByTestId('evidence-saved')).toContainText('pending scan');
  }

  /** The real worker + ClamAV scan the file; waits until the reviewer's queue shows "Scanned: clean". */
  async function waitScanned(off: Page, title: string, expected = 'Scanned: clean') {
    await poll(
      async () => {
        await off.goto('/governance/evidence/review');
        const item = reviewItem(off, title);
        if ((await item.count()) === 0) return 'not listed';
        return (await item.getByTestId('scan-status').innerText()).trim();
      },
      (v) => v === expected,
      180_000,
      4_000,
    );
  }

  async function approveEvidence(off: Page, title: string) {
    await off.goto('/governance/evidence/review');
    const item = reviewItem(off, title);
    await item.getByLabel('Rationale (required)').fill('Synthetic rationale: content reviewed.');
    const next = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    await item.getByLabel('Valid until (optional)').fill(next);
    await item.getByRole('button', { name: 'Approve' }).click();
    await expect(
      off.getByText('Nothing is waiting for review').or(reviewItem(off, title)),
    ).toBeVisible();
  }

  async function setControlStatus(p: Page, id: string, status: string, reason: string) {
    await p.goto(`/compliance/controls/${id}`);
    await p.getByLabel('New status').selectOption(status);
    await p.getByLabel('Reason').fill(reason);
    await p.getByRole('button', { name: 'Update status' }).click();
    await expect(p.getByText('Status updated.')).toBeVisible();
  }

  test.beforeAll(async ({ browser }) => {
    resetResults();
    staff = await superAdmin(browser);
    const headers = { origin: BASE_URL };
    const imported = await staff.request.post('/api/v1/admin/catalogue/versions', {
      headers,
      data: { format: 'json', content: JSON.stringify(syntheticCatalogue()) },
    });
    expect(imported.status()).toBe(201);
    versionId = ((await imported.json()) as { id: string }).id;
    const published = await staff.request.post(
      `/api/v1/admin/catalogue/versions/${versionId}/publish`,
      {
        headers,
        data: { confirm_grc_approval: true },
      },
    );
    expect(published.status()).toBe(200);

    A = await onboardAdmin(browser, 'gate-admin', ws('Alpha'));
    officer = await inviteMember(browser, A.page, 'Privacy officer', 'gate-officer');
    B = await onboardAdmin(browser, 'gate-other', ws('Bravo'));
    record({
      gate: 'setup',
      id: 'S1',
      check: 'Environment, tenants and people for the run',
      verdict: 'PASS',
      detail: `Staging ${BASE_URL} (images built from develop 529e098). Tenant Alpha: client admin + privacy officer (both with MFA). Tenant Bravo: client admin. Synthetic catalogue TEST-FW published by a super admin (staff role granted by SQL, as the runbook's db:grant-staff does).`,
    });
  });
  test.afterAll(async () => {
    for (const p of [A, officer, B, C, officerC]) await p?.context.close();
    await staff?.close();
  });

  // ================================================================ T08
  let ruleId = '';
  test('T08 governance', async () => {
    const admin = A.page;
    const purpose = purposeFor(A.tenantId);

    await check('T08', 'T08.1', 'An inventory asset is linked to a RoPA record', async () => {
      await admin.goto('/governance/inventory');
      const form = admin.getByTestId('asset-form');
      await form.getByLabel('Name', { exact: true }).fill(`TEST-Asset-${tag}-CRM`);
      await form.getByLabel('Type').selectOption('SAAS_SERVICE');
      await form.getByLabel('Where the data comes from').fill('Synthetic website form');
      await form.getByLabel('Hosting country (2-letter code)').fill('in');
      await form.getByRole('button', { name: 'Add asset' }).click();
      await expect(admin.getByTestId('asset-saved')).toContainText('Asset added');

      await admin.goto('/governance/ropa');
      await admin.getByRole('link', { name: 'New record' }).click();
      const form2 = admin.getByTestId('ropa-form');
      await form2.getByLabel('Name of the processing activity').fill(`TEST-Newsletter-${tag}`);
      await form2.getByLabel('Purpose (id)').fill(purpose.id);
      await form2.getByLabel('Lawful ground').selectOption('LEGITIMATE_USE');
      await form2.getByLabel('Section 7 clause').selectOption('S7_B');
      await form2.getByLabel('Data principal categories').fill('customers, newsletter subscribers');
      await form2.getByLabel(`TEST-Asset-${tag}-CRM`).check();
      await form2.getByRole('button', { name: 'Save record' }).click();
      await expect(admin).toHaveURL(/\/governance\/ropa$/);
      await expect(admin.getByTestId('ropa-rows')).toContainText(`TEST-Newsletter-${tag}`);
      await shot(admin, 't08-1-ropa-linked-to-asset');
      const linked = sql(
        `select count(*) from processing_activity_assets l join processing_activities a on a.id = l.processing_activity_id join data_assets d on d.id = l.data_asset_id where a.tenant_id='${A.tenantId}' and a.name='TEST-Newsletter-${tag}' and d.name='TEST-Asset-${tag}-CRM'`,
      );
      expect(Number(linked)).toBe(1);
      return 'RoPA record saved from the UI; the stored link row ties it to the asset.';
    });

    await check(
      'T08',
      'T08.2a',
      'A retention rule is added and approved; its review is made due (setup)',
      async () => {
        await admin.goto('/governance/retention');
        const rule = admin.getByRole('form', { name: 'New retention rule' });
        await rule.getByLabel('Name').fill(`TEST-Rule-${tag}`);
        await rule.getByLabel('Retention period in days (optional)').fill('365');
        await rule.getByLabel('Legal basis').fill('Synthetic policy for the test');
        await rule.getByLabel(/Review every/).fill('30');
        await rule.getByRole('button', { name: 'Add rule' }).click();
        const row = admin.getByRole('row', { name: new RegExp(`TEST-Rule-${tag}`) });
        await row.getByRole('button', { name: 'Approve' }).click();
        await expect(row).toContainText('Approved');
        ruleId = sql(
          `select id from retention_rules where tenant_id='${A.tenantId}' and name='TEST-Rule-${tag}'`,
        );
        // Setup: no screen can move the approval date into the past, so 40 days are taken off it. The review
        // (every 30 days) is then overdue and the nightly job (run below) has something to find.
        sql(
          `update retention_rules set approved_at = now() - interval '40 days' where id='${ruleId}'`,
        );
        return 'Rule approved from the UI with a 30-day review; approval date moved back 40 days (setup).';
      },
    );

    await check(
      'T08',
      'T08.3',
      'A legal hold blocks erasure (D3-created task); releasing it lets the task go ahead',
      async () => {
        await admin.goto('/governance/retention');
        const hold = admin.getByRole('form', { name: 'New legal hold' });
        await hold.getByLabel('Name').fill(`TEST-Hold-${tag}`);
        await hold.getByLabel('Reason').fill('Synthetic dispute');
        await hold.getByLabel('Scope description').fill('Synthetic scope: test workspace');
        await hold.getByRole('button', { name: 'Add legal hold' }).click();
        await expect(
          admin.getByRole('row', { name: new RegExp(`TEST-Hold-${tag}`) }),
        ).toContainText('Active since');

        await admin.goto('/governance/erasure');
        await admin
          .getByRole('form', { name: 'New erasure task' })
          .getByLabel('What is deleted, and where')
          .fill(`TEST-Held-${tag}: synthetic export files`);
        await admin.getByRole('button', { name: 'Add erasure task' }).click();
        const card = admin
          .getByTestId('erasure-list')
          .locator('[data-testid^="erasure-"]', { hasText: `TEST-Held-${tag}` });
        await expect(card).toBeVisible();
        await expect(card.getByTestId('blocked-by-hold')).toBeVisible();
        await expect(card.getByRole('button', { name: 'Approve' })).toHaveCount(0);
        const taskId = sql(
          `select id from deletion_tasks where tenant_id='${A.tenantId}' and scope_description like 'TEST-Held-${tag}%'`,
        );
        expect(sql(`select status from deletion_tasks where id='${taskId}'`)).toBe(
          'BLOCKED_BY_HOLD',
        );
        const forced = await api(A).post(`/api/v1/erasure/${taskId}/approve`, {
          headers: { origin: BASE_URL },
          data: {},
        });
        // By design the approval does not fail: the hold check runs again and the response shows the task still BLOCKED_BY_HOLD.
        expect(forced.status()).toBe(200);
        expect(((await forced.json()) as { status: string }).status).toBe('BLOCKED_BY_HOLD');
        expect(sql(`select status from deletion_tasks where id='${taskId}'`)).toBe(
          'BLOCKED_BY_HOLD',
        );
        const forcedStatus = forced.status();
        await shot(admin, 't08-3-hold-blocks-erasure');

        await admin.goto('/governance/retention');
        admin.once('dialog', (d) => void d.accept());
        await admin
          .getByRole('row', { name: new RegExp(`TEST-Hold-${tag}`) })
          .getByRole('button', { name: 'Release hold' })
          .click();
        await expect(
          admin.getByRole('row', { name: new RegExp(`TEST-Hold-${tag}`) }),
        ).toContainText('Released');
        await admin.goto('/governance/erasure');
        const card2 = admin
          .getByTestId('erasure-list')
          .locator('[data-testid^="erasure-"]', { hasText: `TEST-Held-${tag}` });
        await card2.getByRole('button', { name: /Check legal holds again/ }).click();
        await expect(card2.getByTestId('blocked-by-hold')).toHaveCount(0);
        await card2.getByRole('button', { name: 'Approve' }).click();
        await expect(card2).toContainText('Approved');
        return `Created while the hold was active, the task was BLOCKED_BY_HOLD (screen alert, no Approve button, an API approve answered HTTP ${forcedStatus} with the task still BLOCKED_BY_HOLD). After the hold was released and holds re-checked it was approved. The platform deleted nothing.`;
      },
    );
    notProven(
      'T08',
      'T08.3b',
      'A legal hold blocks an erasure started by a D2 rights request',
      'Pending hand-off: D2 PR #12 is not merged and the erasure hand-off consumer (fix/d3-erasure-handoff) is not built yet. The D3 side (a task with source PRIVACY_REQUEST and a subject hold) is covered by unit tests only.',
    );

    await check(
      'T08',
      'T08.4',
      'Each processor task closes with its own evidence, and the evidence is retained',
      async () => {
        const evidence: Record<'parent' | 'a' | 'b', { id: string; title: string }> = {
          parent: { id: '', title: `TEST-Parent-Evidence-${tag}` },
          a: { id: '', title: `TEST-ProcA-Evidence-${tag}` },
          b: { id: '', title: `TEST-ProcB-Evidence-${tag}` },
        };
        const vendorA = `TEST-ProcA-${tag}`;
        const vendorB = `TEST-ProcB-${tag}`;
        for (const name of [vendorA, vendorB]) {
          const made = await api(A).post('/api/v1/vendors', {
            headers: json(),
            data: { name, role: 'DATA_PROCESSOR' },
          });
          expect(made.status()).toBe(201);
        }
        for (const item of Object.values(evidence)) {
          const made = await api(A).post('/api/v1/evidence', {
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
          const reviewed = await api(officer).post(`/api/v1/evidence/${item.id}/review`, {
            headers: { origin: BASE_URL },
            data: { decision: 'APPROVED', rationale: 'Synthetic acceptance' },
          });
          expect(reviewed.status()).toBe(200);
        }
        const admin = A.page;
        const scope = `TEST-Erase-Proc-${tag}: synthetic exports held by two processors`;
        await admin.goto('/governance/erasure');
        await admin
          .getByRole('form', { name: 'New erasure task' })
          .getByLabel('What is deleted, and where')
          .fill(scope);
        await admin.getByRole('button', { name: 'Add erasure task' }).click();
        const parentCard = () =>
          admin
            .getByTestId('erasure-list')
            .locator('[data-testid^="erasure-"]', { hasText: scope });
        await expect(parentCard()).toContainText('Pending review');
        const parentId = sql(
          `select id from deletion_tasks where tenant_id='${A.tenantId}' and scope_description='${esc(scope)}'`,
        );
        const own = admin.getByTestId(`erasure-actions-${parentId}`);
        await own.getByRole('button', { name: 'Approve' }).click();
        await own.getByRole('button', { name: 'Start erasure' }).click();
        await expect(parentCard()).toContainText('In progress');
        const add = parentCard().getByRole('form', { name: 'Add processor tasks' });
        await add.getByLabel(vendorA).check();
        await add.getByLabel(vendorB).check();
        await add.getByRole('button', { name: 'Add processor tasks' }).click();
        const row = (vendor: string) =>
          parentCard().locator('[data-testid^="processor-task-"]', { hasText: vendor });
        await expect(row(vendorA)).toContainText('Pending review');
        const refused = await api(A).post(`/api/v1/erasure/${parentId}/complete`, {
          headers: { origin: BASE_URL },
          data: { records_deleted: 1, confirmation_evidence_id: evidence.parent.id },
        });
        expect(refused.status()).toBe(422);
        expect(JSON.stringify(await refused.json())).toContain('processor_tasks_open');
        for (const [vendor, ev, n] of [
          [vendorA, evidence.a, '3'],
          [vendorB, evidence.b, '4'],
        ] as const) {
          const r = row(vendor);
          await r.getByRole('button', { name: 'Approve' }).click();
          await r.getByRole('button', { name: 'Start erasure' }).click();
          const form = r.getByRole('form', { name: 'Complete erasure' });
          await form.getByLabel(/Records deleted/).fill(n);
          await form.getByLabel('Confirmation evidence').selectOption({ label: ev.title });
          await form.getByRole('button', { name: 'Mark complete' }).click();
          await expect(r).toContainText('Completed');
          await expect(r.getByTestId('processor-evidence')).toContainText(ev.title);
        }
        await shot(admin, 't08-4-processor-tasks-closed');
        const done = own.getByRole('form', { name: 'Complete erasure' });
        await done.getByLabel(/Records deleted/).fill('12');
        await done
          .getByLabel('Confirmation evidence')
          .selectOption({ label: evidence.parent.title });
        await done.getByRole('button', { name: 'Mark complete' }).click();
        await poll(
          async () =>
            ((await (await api(A).get(`/api/v1/erasure/${parentId}`)).json()) as { status: string })
              .status,
          (s) => s === 'COMPLETED',
          30_000,
        );
        await admin.reload();
        await expect(row(vendorA).getByTestId('processor-evidence')).toContainText(
          evidence.a.title,
        );
        await expect(row(vendorB).getByTestId('processor-evidence')).toContainText(
          evidence.b.title,
        );
        const accepted = sql(
          `select count(*) from evidence where tenant_id='${A.tenantId}' and title like 'TEST-%Evidence-${tag}' and status='ACCEPTED'`,
        );
        expect(Number(accepted)).toBe(3);
        return 'Two processor tasks each closed with a different accepted evidence item; the parent was refused while they were open (422 processor_tasks_open), then completed; the evidence is still on each task after a reload and still ACCEPTED in the database.';
      },
    );
  });

  // ================================================================ T09
  test('T09 breach', async () => {
    const admin = A.page;
    const incidentTitle = `TEST-Incident-${tag}`;
    let incidentId = '';
    let awareMs = 0;

    await check(
      'T09',
      'T09.1',
      'Awareness time is recorded and the deadline follows from it',
      async () => {
        await admin.goto('/governance/breach');
        awareMs = Date.now() - HOUR;
        await admin.getByLabel('Title').fill(incidentTitle);
        await admin.getByLabel('Detected at (UTC)').fill(utcLocal(awareMs - HOUR));
        await admin.getByLabel('Aware at (UTC)').fill(utcLocal(awareMs));
        await admin.getByRole('button', { name: 'Report incident' }).click();
        await expect(admin).toHaveURL(/\/governance\/breach\/[0-9a-f-]{36}$/);
        incidentId = admin.url().split('/').pop()!;
        await expect(admin.getByTestId('clock')).toContainText(/\d+ h \d+ min left/);
        await shot(admin, 't09-1-breach-clock');
        const row = sql(
          `select extract(epoch from (detailed_report_due_at - aware_at))/3600, to_char(aware_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI') from incidents where id='${incidentId}'`,
        );
        const [hours, awareStored] = row.split('|');
        expect(Number(hours)).toBe(72);
        expect(awareStored).toBe(utcLocal(awareMs));
        return `aware_at stored as ${awareStored} UTC (what was entered); report deadline = aware_at + ${hours} h; the page shows the time left.`;
      },
    );

    await check(
      'T09',
      'T09.2',
      'The immediate-notice task exists (and the detailed-report task with it)',
      async () => {
        await expect(admin.getByTestId('incident-tasks').locator('li')).not.toHaveCount(0);
        const titles = sql(
          `select title from tasks where tenant_id='${A.tenantId}' and source_type='incident' and source_id='${incidentId}' order by title`,
        );
        expect(titles).toContain('Send the detailed breach report and record delivery proof');
        expect(titles.split('\n').length).toBeGreaterThanOrEqual(2);
        return `Tasks created with the incident: ${titles
          .split('\n')
          .map((t) => `"${t}"`)
          .join('; ')}.`;
      },
    );

    await check(
      'T09',
      'T09.5',
      'The close gate needs the CERT-In assessment (and delivery proof for the notices)',
      async () => {
        for (const step of [
          'Start triage',
          'Confirm as a breach',
          'Mark contained',
          'Start notifying',
        ]) {
          await admin.getByRole('button', { name: step }).click();
          await expect(admin.getByRole('button', { name: step })).toHaveCount(0);
        }
        await admin.getByRole('button', { name: 'Close the incident' }).click();
        await expect(admin.getByTestId('transition-error')).toContainText('refused');
        expect(sql(`select status from incidents where id='${incidentId}'`)).not.toBe('CLOSED');
        await shot(admin, 't09-5-close-refused');

        // Notices with delivery proof (the Board's intimation and detailed report), but still no CERT-In assessment.
        for (const kind of ['Intimation', 'Detailed report']) {
          const add = admin.getByRole('form', { name: 'Add a notice draft' });
          await add.getByLabel('Audience').selectOption({ label: 'Data Protection Board' });
          await add.getByLabel('Kind').selectOption({ label: kind });
          await add.getByLabel('Draft text (optional)').fill(`TEST draft ${kind}`);
          await add.getByRole('button', { name: 'Add draft' }).click();
          const notice = admin
            .getByTestId('notifications')
            .locator('li', { hasText: `${kind} to Data Protection Board` });
          await notice.getByRole('button', { name: 'Approve draft' }).click();
          const send = notice.getByRole('form', { name: 'Mark as sent' });
          await send.getByLabel('Sent at (UTC)').fill(utcLocal(Date.now() - 60_000));
          const proof = `TEST-ACK-${kind.slice(0, 3)}-${tag}`;
          await send.getByLabel(/Delivery proof/).fill(proof);
          await send.getByRole('button', { name: 'Mark as sent' }).click();
          await expect(notice).toContainText(`Delivery proof: ${proof}`);
        }
        await admin.getByRole('button', { name: 'Close the incident' }).click();
        await expect(admin.getByTestId('transition-error')).toContainText('refused');
        expect(sql(`select status from incidents where id='${incidentId}'`)).not.toBe('CLOSED');
        const refusedWithoutCertIn = true;

        const certIn = admin.getByRole('form', { name: 'CERT-In assessment' });
        await certIn.getByLabel('Does CERT-In reporting apply?').selectOption('no');
        await certIn.getByRole('button', { name: 'Save assessment' }).click();
        await expect(certIn.getByRole('button', { name: 'Save assessment' })).toBeEnabled();
        await admin.getByRole('button', { name: 'Close the incident' }).click();
        await expect(admin.getByTestId('clock')).toContainText('Incident closed');
        expect(sql(`select status from incidents where id='${incidentId}'`)).toBe('CLOSED');
        await shot(admin, 't09-5-closed-after-cert-in');
        return `Close refused before the notices (and again with both notices sent with proof but no CERT-In assessment: ${refusedWithoutCertIn}); closed only after the CERT-In assessment was recorded.`;
      },
    );

    await check('T09', 'T09.4', 'Delivery proof is recorded on a sent notice', async () => {
      const proofs = sql(
        `select count(*) from incident_notifications where tenant_id='${A.tenantId}' and incident_id='${incidentId}' and status='SENT'`,
      );
      expect(Number(proofs)).toBe(2);
      return 'Both Board notices were marked SENT only with a send time and a delivery-proof reference. Note: the reference is text; no file can be uploaded as proof in Phase 1.';
    });

    await check('T09', 'T09.6', 'A Board extension is recorded and audited', async () => {
      // A second, open incident: closed incidents take no extension.
      await admin.goto('/governance/breach');
      const aware = Date.now() - 2 * HOUR;
      await admin.getByLabel('Title').fill(`TEST-Extension-${tag}`);
      await admin.getByLabel('Detected at (UTC)').fill(utcLocal(aware - HOUR));
      await admin.getByLabel('Aware at (UTC)').fill(utcLocal(aware));
      await admin.getByRole('button', { name: 'Report incident' }).click();
      await expect(admin).toHaveURL(/\/governance\/breach\/[0-9a-f-]{36}$/);
      const id = admin.url().split('/').pop()!;
      const ext = admin.getByRole('form', { name: 'Record a Board extension' });
      await ext.getByLabel('New deadline (UTC)').fill(utcLocal(aware + 96 * HOUR));
      await ext.getByLabel("The Board's reference").fill(`TEST-REF-${tag}`);
      await ext.getByLabel('Reason').fill('Synthetic extension for the test');
      await ext.getByRole('button', { name: 'Record extension' }).click();
      await expect(admin.getByTestId('extension-note')).toContainText(`TEST-REF-${tag}`);
      await shot(admin, 't09-6-board-extension');
      const audit = sql(
        `select count(*), min(metadata::text) from audit_events where tenant_id='${A.tenantId}' and action='incident.extension_recorded' and target_id='${id}'`,
      );
      const [n, metadata] = audit.split('|');
      expect(Number(n)).toBe(1);
      expect(metadata).not.toContain(`TEST-REF-${tag}`);
      expect(metadata).not.toContain('Synthetic extension');
      // The client's own route: the audit trail export shows the same action.
      await admin.goto('/reports');
      await admin.getByLabel('Report').selectOption('AUDIT_TRAIL');
      const day = new Date().toISOString().slice(0, 10);
      await admin.getByLabel('From (UTC, inclusive)').fill(day);
      await admin.getByLabel('To (UTC, inclusive)').fill(day);
      await admin.getByRole('button', { name: 'Request report' }).click();
      const rep = admin.getByTestId('report-row').first();
      await expect(rep.getByTestId('report-status')).toHaveText('Ready', { timeout: 90_000 });
      const [csv] = await Promise.all([
        admin.waitForEvent('download'),
        rep.getByTestId('report-download').click(),
      ]);
      const text = readFileSync((await csv.path())!, 'utf8');
      expect(text).toContain(',incident.extension_recorded,');
      expect(text).not.toContain(`TEST-REF-${tag}`);
      return `Audit row incident.extension_recorded written once, metadata holds ids/enums only (no reference text); the row also appears in the audit-trail CSV export.`;
    });

    // ---- reminders: two incidents positioned in the 24 h and 6 h windows through their awareness time -----------
    await check(
      'T09',
      'T09.3',
      'The 24 h and 6 h reminders fire and carry no personal data',
      async () => {
        const create = async (title: string, awareAgoH: number) => {
          await admin.goto('/governance/breach');
          const aware = Date.now() - awareAgoH * HOUR;
          await admin.getByLabel('Title').fill(title);
          await admin.getByLabel('Detected at (UTC)').fill(utcLocal(aware - HOUR));
          await admin.getByLabel('Aware at (UTC)').fill(utcLocal(aware));
          await admin.getByRole('button', { name: 'Report incident' }).click();
          await expect(admin).toHaveURL(/\/governance\/breach\/[0-9a-f-]{36}$/);
          return admin.url().split('/').pop()!;
        };
        const t24 = `TEST-Window24-${tag}`;
        const t6 = `TEST-Window6-${tag}`;
        const id24 = await create(t24, 54); // report due about 18 h from now
        const id6 = await create(t6, 68); // report due about 4 h from now
        const due = (id: string) =>
          sql(
            `select to_char(detailed_report_due_at,'YYYY-MM-DD HH24:MI') from incidents where id='${id}'`,
          );
        const before = Date.now();
        enqueue('reminders', 'governance-deadline-scan');
        enqueue('reminders', 'reminder-scan');
        const seen = await poll(
          async () => {
            const mails = [...(await mailTo(A.email)), ...(await mailTo(officer.email))];
            return mails.map((m) => m.Subject);
          },
          (subjects) =>
            subjects.some((s) => /breach report task is due within a day/i.test(s)) &&
            subjects.some((s) => /breach report task is due within hours/i.test(s)),
          120_000,
          4_000,
        );
        const bodies: string[] = [];
        for (const to of [A.email, officer.email]) {
          for (const m of await mailTo(to)) {
            if (/breach/i.test(m.Subject)) bodies.push(await mailText(m.ID));
          }
        }
        const forbidden = [
          incidentTitle,
          t24,
          t6,
          `TEST-Extension-${tag}`,
          ws('Alpha'),
          'Synthetic gate-admin',
          'Synthetic gate-officer',
          A.email,
          officer.email,
        ];
        for (const body of bodies) {
          for (const bad of forbidden)
            expect(body, `reminder mail must not contain "${bad}"`).not.toContain(bad);
          expect(body).toContain(BASE_URL);
        }
        const recipients = [...(await mailTo(A.email)), ...(await mailTo(officer.email))].filter(
          (m) => /breach/i.test(m.Subject),
        );
        await shot(admin, 't09-3-incident-in-window');
        return `Reports due at ${due(id24)} UTC (24 h window) and ${due(id6)} UTC (6 h window). Subjects received: ${[...new Set(seen.filter((s) => /breach/i.test(s)))].join(' | ')}. ${recipients.length} breach mails checked for the incident titles, workspace name, user names and addresses: none present; each carries only a category and a link. (Scan started ${Math.round((Date.now() - before) / 1000)} s before the last mail.)`;
      },
    );
  });

  // ================================================================ T10 (before the nightly job)
  let ctl1 = '';
  let ctl2 = '';
  let ev1 = '';
  let ev2 = '';
  let readyBeforeExpiry = { verified_count: 0, applicable_count: 0, score_percent: 0 };
  const title1 = () => `TEST-File-Evidence-1-${tag}`;
  const title2 = () => `TEST-File-Evidence-2-${tag}`;
  test('T10 readiness: build up verified controls on scanned, reviewed evidence', async () => {
    const admin = A.page;
    await check(
      'T10',
      'T10.0',
      'Two controls become verified through real uploads, a real malware scan, a second reviewer and a second verifier',
      async () => {
        await startAssessment(admin, officer.page);
        ctl1 = controlId(A.tenantId, 'TEST-CTL-1');
        ctl2 = controlId(A.tenantId, 'TEST-CTL-2');
        await uploadEvidence(admin, title1(), 'TEST-CTL-1', {
          name: `TEST-evidence-1-${tag}.txt`,
          body: Buffer.from(`Synthetic evidence one ${tag}. Not a real document.\n`),
        });
        await uploadEvidence(admin, title2(), 'TEST-CTL-2', {
          name: `TEST-evidence-2-${tag}.txt`,
          body: Buffer.from(`Synthetic evidence two ${tag}. Not a real document.\n`),
        });
        await waitScanned(officer.page, title1());
        await waitScanned(officer.page, title2());
        await approveEvidence(officer.page, title1());
        await approveEvidence(officer.page, title2());
        ev1 = sql(
          `select id from evidence where tenant_id='${A.tenantId}' and title='${title1()}'`,
        );
        ev2 = sql(
          `select id from evidence where tenant_id='${A.tenantId}' and title='${title2()}'`,
        );
        expect(sql(`select status from evidence where id='${ev1}'`)).toBe('ACCEPTED');
        for (const id of [ctl1, ctl2]) {
          await setControlStatus(admin, id, 'IN_REVIEW', 'Synthetic reason: submitted for review.');
          await setControlStatus(
            officer.page,
            id,
            'VERIFIED',
            'Synthetic reason: evidence reviewed.',
          );
          expect(controlStatus(id)).toBe('VERIFIED');
        }
        const r = await readiness(A);
        expect(r.verified_count).toBe(2);
        await officer.page.goto('/compliance/readiness');
        await shot(officer.page, 't10-0-readiness-two-verified');
        return `Evidence files scanned by ClamAV through the worker (status "Scanned: clean"), accepted by the privacy officer (not the uploader), controls submitted by the admin and verified by the officer. Readiness: ${r.verified_count} verified of ${r.applicable_count} applicable, score ${r.score_percent}%.`;
      },
    );

    await check(
      'T10',
      'T10.3',
      'Separation of duties: the submitter cannot verify their own submission; the uploader cannot accept their own evidence',
      async () => {
        const id = controlId(A.tenantId, 'TEST-CTL-4');
        await setControlStatus(admin, id, 'IN_REVIEW', 'Synthetic reason: submitted for review.');
        await admin.getByLabel('New status').selectOption('VERIFIED');
        await expect(admin.getByTestId('separation-rule')).toBeVisible();
        await expect(admin.getByTestId('verifier-must-differ')).toBeVisible();
        await expect(admin.getByTestId('update-status')).toBeDisabled();
        await shot(admin, 't10-3-submitter-cannot-verify');
        for (const confirm of [false, true]) {
          const refused = await api(A).patch(`/api/v1/controls/${id}`, {
            headers: { origin: BASE_URL },
            data: {
              status: 'VERIFIED',
              reason: 'Synthetic: verifying my own submission.',
              ...(confirm ? { confirm_self_verification: true } : {}),
            },
          });
          expect(refused.status()).toBe(409);
          expect(((await refused.json()) as { error: { code: string } }).error.code).toBe(
            'verifier_must_differ',
          );
        }
        expect(controlStatus(id)).toBe('IN_REVIEW');
        const own = await api(A).post(`/api/v1/evidence/${ev1}/review`, {
          headers: { origin: BASE_URL },
          data: { decision: 'APPROVED', rationale: 'Synthetic: approving my own upload.' },
        });
        expect(own.status()).toBe(403);
        expect(((await own.json()) as { error: { code: string } }).error.code).toBe(
          'separation_of_duties',
        );
        return 'Admin (submitter) refused with 409 verifier_must_differ, with and without the self-verification confirmation (workspace has two approvers); the page disables the button. The uploader is refused 403 separation_of_duties on reviewing their own evidence.';
      },
    );

    // Setup for the nightly job: one accepted evidence item lapses (its expiry date is moved into the past).
    await check(
      'T10',
      'T10.1a',
      'Setup: evidence expiry date moved into the past for the first item',
      async () => {
        readyBeforeExpiry = await readiness(A);
        sql(`update evidence set expires_at = now() - interval '1 day' where id='${ev1}'`);
        return `Readiness before: ${readyBeforeExpiry.verified_count} verified, ${readyBeforeExpiry.score_percent}%. evidence.expires_at set one day in the past (no screen can set a past expiry: approval requires a future date).`;
      },
    );
  });

  // ================================================================ nightly job: T08.2 and T10.1
  test('Nightly governance job (run by the worker)', async () => {
    const tasksBefore = Number(
      sql(`select count(*) from deletion_tasks where tenant_id='${A.tenantId}'`),
    );
    const readyAfterBackdate = await readiness(A);
    const jobId = enqueue('governance', 'governance-nightly');

    await check(
      'T08',
      'T08.2',
      'A retention rule falls due and the nightly job creates a review task (and deletes nothing)',
      async () => {
        const n = await poll(
          () =>
            Number(
              sql(
                `select count(*) from tasks where tenant_id='${A.tenantId}' and source_type='retention_rule' and source_id='${ruleId}'`,
              ),
            ),
          (v) => v >= 1,
          150_000,
          3_000,
        );
        expect(n).toBe(1);
        const title = sql(
          `select title from tasks where tenant_id='${A.tenantId}' and source_type='retention_rule' and source_id='${ruleId}'`,
        );
        expect(title).toBe(`Review retention rule: TEST-Rule-${tag}`);
        expect(
          Number(sql(`select count(*) from deletion_tasks where tenant_id='${A.tenantId}'`)),
        ).toBe(tasksBefore);
        const audited = sql(
          `select count(*) from audit_events where tenant_id='${A.tenantId}' and action='retention_rule.review_due' and target_id='${ruleId}'`,
        );
        expect(Number(audited)).toBe(1);
        await A.page.goto('/governance/retention');
        await shot(A.page, 't08-2-retention-review-created');
        return `Job ${jobId} (queue governance, name governance-nightly) ran in the staging worker: one OPEN review task "${title}" and one audit event retention_rule.review_due; the number of erasure tasks is unchanged (${tasksBefore}), nothing deleted.`;
      },
    );

    await check(
      'T10',
      'T10.1',
      'Expired evidence: the control drops out of verified and readiness falls',
      async () => {
        await poll(
          () => controlStatus(ctl1),
          (s) => s !== 'VERIFIED',
          150_000,
          3_000,
        );
        expect(controlStatus(ctl1)).toBe('IN_REVIEW');
        expect(controlStatus(ctl2)).toBe('VERIFIED');
        const after = await readiness(A);
        expect(after.verified_count).toBe(readyBeforeExpiry.verified_count - 1);
        expect(after.score_percent).toBeLessThan(readyBeforeExpiry.score_percent);
        expect(
          Number(
            sql(
              `select count(*) from audit_events where tenant_id='${A.tenantId}' and action in ('evidence.invalidated','control.evidence_invalidated')`,
            ),
          ),
        ).toBeGreaterThanOrEqual(1);
        await officer.page.goto('/compliance/readiness');
        await expect(officer.page.getByTestId('readiness-counts')).toContainText(
          `${after.verified_count} verified of`,
        );
        await shot(officer.page, 't10-1-readiness-after-expiry');
        return `Verified ${readyBeforeExpiry.verified_count} -> ${after.verified_count}, score ${readyBeforeExpiry.score_percent}% -> ${after.score_percent}% (the engine already treated the lapsed item as not counting when read right after the date change: ${readyAfterBackdate.verified_count} verified). After the nightly job the control is stored as IN_REVIEW with an evidence.invalidated audit event; the other control stayed VERIFIED.`;
      },
    );
  });

  test('T10 rejected evidence', async () => {
    await check(
      'T10',
      'T10.2',
      'A rejected (revoked) evidence item also drops its control out of verified',
      async () => {
        const before = await readiness(A);
        expect(controlStatus(ctl2)).toBe('VERIFIED');
        const rejected = await api(officer).post(`/api/v1/evidence/${ev2}/review`, {
          headers: { origin: BASE_URL },
          data: { decision: 'REJECTED', rationale: 'Synthetic: the document no longer applies.' },
        });
        expect(rejected.status()).toBe(200);
        expect(sql(`select status from evidence where id='${ev2}'`)).toBe('REJECTED');
        await poll(
          () => controlStatus(ctl2),
          (s) => s !== 'VERIFIED',
          30_000,
          1_000,
        );
        const after = await readiness(A);
        expect(after.verified_count).toBe(before.verified_count - 1);
        expect(after.score_percent).toBeLessThan(before.score_percent);
        await officer.page.goto('/compliance/readiness');
        await shot(officer.page, 't10-2-readiness-after-rejection');
        return `Verified ${before.verified_count} -> ${after.verified_count}, score ${before.score_percent}% -> ${after.score_percent}%; control ${controlStatus(ctl2)}.`;
      },
    );
    await check(
      'T10',
      'T10.7',
      'A file with a known malware test signature is not accepted (scan result recorded, no download)',
      async () => {
        // The standard antivirus test string, built at run time so this source file does not contain it.
        const eicar = [
          'X5O!P%@AP[4\\PZX54(P^)7CC)7}$',
          'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!',
          '$H+H*',
        ].join('');
        const t = `TEST-Infected-${tag}`;
        await uploadEvidence(A.page, t, 'TEST-CTL-4', {
          name: `TEST-av-test-${tag}.txt`,
          body: Buffer.from(eicar),
        });
        const status = await poll(
          async () => {
            await officer.page.goto('/governance/evidence/review');
            const item = reviewItem(officer.page, t);
            return (await item.count())
              ? (await item.getByTestId('scan-status').innerText()).trim()
              : 'not listed';
          },
          (s) => s !== 'Pending scan' && s !== 'not listed',
          180_000,
          4_000,
        );
        expect(status).not.toBe('Scanned: clean');
        const ev = sql(`select id from evidence where tenant_id='${A.tenantId}' and title='${t}'`);
        const dl = await api(A).get(`/api/v1/evidence/${ev}/download`);
        expect(dl.status()).toBeGreaterThanOrEqual(400);
        await shot(officer.page, 't10-7-infected-file');
        return `Scan status shown to the reviewer: "${status}"; download refused with HTTP ${dl.status()}.`;
      },
    );
  });

  // ================================================================ T12 (D3 part)
  test('T12 D3 journey on a new tenant', async ({ browser }) => {
    let reportId = '';
    await check('T12', 'T12.1', 'A new synthetic tenant is created and gets a team', async () => {
      C = await onboardAdmin(browser, 'j-admin', ws('Charlie'));
      officerC = await inviteMember(browser, C.page, 'Privacy officer', 'j-officer');
      return 'Sign-up, e-mail confirmation (Mailpit), MFA, terms, workspace and DPA by the new admin; privacy officer invited by e-mail and accepted with MFA.';
    });
    if (!C || !officerC) return;
    const admin = C.page;
    const purpose = purposeFor(C.tenantId);

    await check(
      'T12',
      'T12.2',
      'Inventory asset and RoPA record are created and the RoPA register is exported',
      async () => {
        await admin.goto('/governance/inventory');
        const form = admin.getByTestId('asset-form');
        await form.getByLabel('Name', { exact: true }).fill(`TEST-Asset-${tag}-J`);
        await form.getByLabel('Type').selectOption('DATABASE');
        await form.getByLabel('Where the data comes from').fill('Synthetic import');
        await form.getByRole('button', { name: 'Add asset' }).click();
        await expect(admin.getByTestId('asset-saved')).toContainText('Asset added');
        await admin.goto('/governance/ropa');
        await admin.getByRole('link', { name: 'New record' }).click();
        const f = admin.getByTestId('ropa-form');
        await f.getByLabel('Name of the processing activity').fill(`TEST-Journey-${tag}`);
        await f.getByLabel('Purpose (id)').fill(purpose.id);
        await f.getByLabel('Lawful ground').selectOption('LEGITIMATE_USE');
        await f.getByLabel('Section 7 clause').selectOption('S7_B');
        await f.getByLabel('Data principal categories').fill('customers');
        await f.getByLabel(`TEST-Asset-${tag}-J`).check();
        await f.getByRole('button', { name: 'Save record' }).click();
        await expect(admin.getByTestId('ropa-rows')).toContainText(`TEST-Journey-${tag}`);
        const download = admin.waitForEvent('download');
        await admin.getByRole('button', { name: 'Export CSV' }).click();
        const csv = readFileSync((await (await download).path())!, 'utf8');
        expect(csv).toContain(`TEST-Journey-${tag}`);
        expect(csv).not.toContain(`TEST-Newsletter-${tag}`); // another tenant's record
        expect(csv).not.toContain(C.email);
        await shot(admin, 't12-2-ropa');
        return "Asset and RoPA record via the UI; CSV export contains this tenant's record only and no e-mail address.";
      },
    );

    const evidenceTitle = `TEST-Journey-Evidence-${tag}`;
    let c1 = '';
    await check('T12', 'T12.3', 'Evidence upload, malware scan, review and approval', async () => {
      await startAssessment(admin, officerC.page);
      c1 = controlId(C.tenantId, 'TEST-CTL-1');
      await uploadEvidence(admin, evidenceTitle, 'TEST-CTL-1', {
        name: `TEST-journey-${tag}.txt`,
        body: Buffer.from(`Synthetic journey evidence ${tag}. Not a real document.\n`),
      });
      await shot(admin, 't12-3-evidence-pending-scan');
      await waitScanned(officerC.page, evidenceTitle);
      await shot(officerC.page, 't12-3-evidence-scanned-clean');
      await approveEvidence(officerC.page, evidenceTitle);
      const ev = sql(
        `select id from evidence where tenant_id='${C.tenantId}' and title='${evidenceTitle}'`,
      );
      expect(sql(`select status from evidence where id='${ev}'`)).toBe('ACCEPTED');
      const dl = await api(C).get(`/api/v1/evidence/${ev}/download`);
      expect(dl.status()).toBe(200);
      return 'Pending scan -> scanned clean by the worker (ClamAV) -> accepted by a second person; the admin can now download it through a signed link.';
    });

    await check(
      'T12',
      'T12.4',
      'The control is verified by a different person and counted by readiness',
      async () => {
        await setControlStatus(admin, c1, 'IN_REVIEW', 'Synthetic reason: submitted for review.');
        await setControlStatus(
          officerC.page,
          c1,
          'VERIFIED',
          'Synthetic reason: evidence reviewed.',
        );
        await expect(officerC.page.getByTestId('evidence-count')).toHaveText('1');
        const r = await readiness(C);
        expect(r.verified_count).toBe(1);
        await admin.goto('/compliance/readiness');
        await expect(admin.getByTestId('readiness-counts')).toContainText('1 verified of');
        await shot(admin, 't12-4-readiness');
        return `Readiness: ${r.verified_count} verified of ${r.applicable_count} applicable, ${r.score_percent}%.`;
      },
    );

    await check(
      'T12',
      'T12.5',
      'An evidence-backed readiness report (PDF) is generated and is the stored snapshot',
      async () => {
        await admin.goto('/reports');
        await admin.getByLabel('Report').selectOption('READINESS');
        await admin.getByRole('button', { name: 'Request report' }).click();
        const row = admin.getByTestId('report-row').first();
        await expect(row.getByTestId('report-status')).toHaveText('Ready', { timeout: 120_000 });
        await shot(admin, 't12-5-readiness-report');
        const [pdf] = await Promise.all([
          admin.waitForEvent('download'),
          row.getByTestId('report-download').click(),
        ]);
        const bytes = readFileSync((await pdf.path())!);
        expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
        const stored = sql(
          `select id, sha256, assessment_id is not null, status from report_snapshots where tenant_id='${C.tenantId}' and report_type='READINESS'`,
        );
        const [id, sha, hasAssessment, status] = stored.split('|');
        reportId = id!;
        expect(status).toBe('SUCCEEDED');
        expect(sha).toBe(createHash('sha256').update(bytes).digest('hex'));
        expect(hasAssessment).toBe('t');
        const verified = sql(
          `select verified_count from readiness_results where tenant_id='${C.tenantId}' and details->>'trigger_event_id'='${reportId}'`,
        );
        expect(Number(verified)).toBe(1);
        return `PDF downloaded (${bytes.length} bytes); its SHA-256 equals the stored snapshot; the readiness result behind it counts 1 verified control (the one backed by the accepted, scanned evidence).`;
      },
    );
    notProven(
      'T12',
      'T12.6',
      'The report lists each evidence item',
      'The PDF text could not be extracted on this machine (no PDF tooling), so the report content was not read. The report builder source (packages/compliance/src/reports) has no evidence section, so it is expected NOT to list evidence items: a known D1-owned gap (RELEASE_GATES T10.6). See Findings.',
    );
  });

  // ================================================================ T02
  test('T02 isolation on staging', async () => {
    const collections: [string, string][] = [
      ['data-assets', 'asset'],
      ['ropa', 'RoPA record'],
      ['retention', 'retention rule'],
      ['vendors', 'vendor'],
      ['erasure', 'erasure task'],
      ['incidents', 'incident'],
      ['evidence', 'evidence item'],
    ];
    const ids: Record<string, string> = {};
    await check('T02', 'T02.0', 'Tenant Alpha has one object of each kind (setup)', async () => {
      for (const [path] of collections) {
        const list = (await (await api(A).get(`/api/v1/${path}?limit=5`)).json()) as {
          data: { id: string }[];
        };
        expect(list.data.length, path).toBeGreaterThan(0);
        ids[path] = list.data[0]!.id;
      }
      return "Ids read through Alpha's own API.";
    });
    const random = '01a2b3c4-d5e6-7f80-9a0b-1c2d3e4f5a6b';

    await check(
      'T02',
      'T02.1',
      "Bravo gets 404 (the same answer as for a random id) for Alpha's governance objects",
      async () => {
        const lines: string[] = [];
        for (const [path, label] of collections) {
          const a = await api(B).get(`/api/v1/${path}/${ids[path]}`);
          const r = await api(B).get(`/api/v1/${path}/${random}`);
          expect(a.status(), `${label} GET`).toBe(404);
          expect(r.status(), `${label} random`).toBe(404);
          expect(((await a.json()) as { error: { code: string } }).error.code).toBe(
            ((await r.json()) as { error: { code: string } }).error.code,
          );
          const own = await api(A).get(`/api/v1/${path}/${ids[path]}`);
          expect(own.status(), `${label} as owner`).toBe(200);
          lines.push(`${label} ${a.status()}`);
        }
        for (const sub of [
          `incidents/${ids['incidents']}/actions`,
          `incidents/${ids['incidents']}/notifications`,
        ]) {
          expect((await api(B).get(`/api/v1/${sub}`)).status(), sub).toBe(404);
        }
        const patch = await api(B).patch(`/api/v1/data-assets/${ids['data-assets']}`, {
          headers: json(),
          data: { name: 'TEST-hijack' },
        });
        expect(patch.status()).toBe(404);
        expect(sql(`select name from data_assets where id='${ids['data-assets']}'`)).not.toBe(
          'TEST-hijack',
        );
        const approve = await api(B).post(`/api/v1/erasure/${ids['erasure']}/approve`, {
          headers: { origin: BASE_URL },
          data: {},
        });
        expect(approve.status()).toBe(404);
        return `GET ${lines.join(', ')} (and the same code as a random id; Alpha itself gets 200); incident sub-resources 404; PATCH and an erasure approval from Bravo 404 with no change.`;
      },
    );

    await check(
      'T02',
      'T02.2',
      "Lists in Bravo contain nothing of Alpha's, even with Alpha's ids in every filter, the cursor and tenant_id",
      async () => {
        const marks = [tag, ...Object.values(ids)];
        for (const [path] of collections) {
          const qs = `?limit=100&tenant_id=${A.tenantId}&cursor=${ids[path]}&asset_id=${ids['data-assets']}&data_asset_id=${ids['data-assets']}`;
          for (const url of [`/api/v1/${path}?limit=100`, `/api/v1/${path}${qs}`]) {
            const res = await api(B).get(url);
            expect([200, 400, 404, 422], `${url} ${res.status()}`).toContain(res.status());
            const text = await res.text();
            for (const m of marks) expect(text, `${path} leaked ${m}`).not.toContain(m);
          }
        }
        return "Seven governance lists, each read twice as Bravo (plain, and with Alpha's tenant id, cursor and object ids in the filters): no id or TEST-*-tag text of Alpha appears.";
      },
    );

    await check(
      'T02',
      'T02.3',
      "File URLs: Bravo cannot get a download link for Alpha's evidence; Alpha can",
      async () => {
        const evId = sql(
          `select id from evidence where tenant_id='${A.tenantId}' and title='${title2()}'`,
        );
        const ownerEv = sql(
          `select id from evidence where tenant_id='${A.tenantId}' and title='${title1()}'`,
        );
        const viaB = await api(B).get(`/api/v1/evidence/${evId}/download`);
        expect(viaB.status()).toBe(404);
        const viaBrandom = await api(B).get(`/api/v1/evidence/${random}/download`);
        expect(viaBrandom.status()).toBe(404);
        const viaA = await api(A).get(`/api/v1/evidence/${ownerEv}/download`);
        expect(viaA.status()).toBe(200);
        const body = (await viaA.json()) as { url?: string; download_url?: string };
        const link =
          body.url ?? body.download_url ?? firstUrl(JSON.stringify(body).replace(/\\u0026/g, '&'));
        expect(link).toBeTruthy();
        return 'Download as Bravo: 404 (same as a random id). As Alpha: 200 with a short-lived signed link. The link itself is a bearer link for its lifetime (about 5 minutes); it is only ever given to a member of the owning workspace.';
      },
    );

    await check(
      'T02',
      'T02.4',
      "Exports are tenant-scoped: Bravo's RoPA and audit exports hold nothing of Alpha",
      async () => {
        const ropa = await api(B).get('/api/v1/ropa/export');
        expect(ropa.status()).toBe(200);
        const text = await ropa.text();
        expect(text).not.toContain(tag);
        const reports = await api(B).get('/api/v1/reports?limit=100');
        const reportList = await reports.text();
        expect(reportList).not.toContain(A.tenantId);
        const aReport = sql(
          `select id from report_snapshots where tenant_id='${A.tenantId}' limit 1`,
        );
        expect((await api(B).get(`/api/v1/reports/${aReport}`)).status()).toBe(404);
        expect((await api(B).get(`/api/v1/reports/${aReport}/download`)).status()).toBe(404);
        return "Bravo's RoPA CSV has no Alpha text; Bravo's report list does not show Alpha's; Alpha's report id (and its download) is 404 for Bravo.";
      },
    );

    notProven(
      'T02',
      'T02.5',
      'Jobs under withTenantJob touch only their tenant (staging)',
      'Covered by the worker unit/integration tests (T08 in apps/worker). On staging the nightly job was run once and the checks above show the intended tenant (Alpha) changed; no deliberate cross-tenant probe of a running job was made, so it is not claimed as a staging pass.',
    );
  });
});
