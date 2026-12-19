/**
 * The breach actions log (M26): a read-only timeline of an incident's recorded actions and of the notices that
 * were approved or sent, built from the existing APIs. Synthetic @example.test identities and TEST-* content only.
 */
import { BASE_URL } from './env';
import { expect, test, type Page } from '@playwright/test';
import { addMember, type Member } from './governance-helpers';

const json = () => ({ origin: BASE_URL, 'idempotency-key': crypto.randomUUID() });
const HOUR = 3_600_000;
const tag = Math.random().toString(16).slice(2, 8).toUpperCase();

test.describe.serial('breach actions log', () => {
  let admin: Page;
  let adminMember: Member & { tenantId: string };
  let incidentId = '';
  let noticeId = '';

  test.beforeAll(async ({ browser }) => {
    adminMember = await addMember(browser, null, 'log-admin', 'CLIENT_ADMIN', true);
    admin = await adminMember.context.newPage();
  });
  test.afterAll(async () => {
    await adminMember.context.close();
  });

  const post = async (path: string, data: unknown, status: number) => {
    const res = await adminMember.context.request.post(path, { headers: json(), data });
    expect(res.status(), `${path}: ${await res.text()}`).toBe(status);
    return (await res.json()) as { id: string };
  };

  test('a new incident has an empty log, then actions and notices appear oldest first, read-only', async () => {
    const aware = Date.now() - 2 * HOUR;
    incidentId = (
      await post(
        '/api/v1/incidents',
        {
          title: `TEST-Log-${tag}`,
          severity: 'MEDIUM',
          detected_at: new Date(aware - HOUR).toISOString(),
          aware_at: new Date(aware).toISOString(),
        },
        201,
      )
    ).id;
    await admin.goto(`/governance/breach/${incidentId}`);
    const card = admin
      .locator('div', { has: admin.getByText('Actions log', { exact: true }) })
      .last();
    await expect(admin.getByText('Nothing has been recorded yet.')).toBeVisible();
    await expect(card).toBeVisible();

    await post(
      `/api/v1/incidents/${incidentId}/actions`,
      { action_type: 'CONTAINMENT', description: `TEST-Contained-${tag}: synthetic isolation` },
      201,
    );
    await post(
      `/api/v1/incidents/${incidentId}/actions`,
      { action_type: 'NOTE', description: `TEST-Note-${tag}` },
      201,
    );
    const notice = await post(
      `/api/v1/incidents/${incidentId}/notifications`,
      { audience: 'DATA_PROTECTION_BOARD', kind: 'INTIMATION', content_draft: `TEST draft ${tag}` },
      201,
    );
    noticeId = notice.id;
    const step = await adminMember.context.request.post(
      `/api/v1/incidents/${incidentId}/notifications/${notice.id}/transitions`,
      { headers: { origin: BASE_URL }, data: { to_status: 'APPROVED' } },
    );
    expect(step.status(), await step.text()).toBe(200);

    await admin.reload();
    const entries = admin.getByTestId('actions-log-entry');
    await expect(entries).toHaveCount(3);
    await expect(entries.nth(0)).toContainText(`Containment: TEST-Contained-${tag}`);
    await expect(entries.nth(1)).toContainText(`Note: TEST-Note-${tag}`);
    await expect(entries.nth(2)).toContainText('Intimation to Data Protection Board approved');
    await expect(entries.nth(0)).toContainText('By ');
    // Read-only: the log has no controls.
    await expect(
      admin.getByTestId('actions-log').locator('button, input, textarea, select, a'),
    ).toHaveCount(0);
  });

  test('a Board extension and a sent notice join the log, with the delivery proof', async () => {
    const sent = await adminMember.context.request.post(
      `/api/v1/incidents/${incidentId}/notifications/${noticeId}/transitions`,
      {
        headers: { origin: BASE_URL },
        data: {
          to_status: 'SENT',
          sent_at: new Date(Date.now() - 60_000).toISOString(),
          delivery_reference: `TEST-ACK-${tag}`,
        },
      },
    );
    expect(sent.status(), await sent.text()).toBe(200);
    const until = new Date(Date.now() + 96 * HOUR).toISOString();
    const ext = await adminMember.context.request.post(
      `/api/v1/incidents/${incidentId}/extension`,
      {
        headers: { origin: BASE_URL },
        data: {
          board_extension_until: until,
          board_extension_reference: `TEST-REF-${tag}`,
          reason: 'Synthetic',
        },
      },
    );
    expect(ext.status(), await ext.text()).toBe(200);
    await admin.reload();
    const entries = admin.getByTestId('actions-log-entry');
    await expect(entries.filter({ hasText: 'Board extension granted' })).toHaveCount(1);
    const sentEntry = entries.filter({ hasText: 'Intimation to Data Protection Board sent' });
    await expect(sentEntry).toContainText(`Delivery proof: TEST-ACK-${tag}`);
    // Oldest first by each entry's own time: the notice was sent a minute ago (the time the person
    // recorded), so it precedes the actions recorded just now; the extension, recorded last, ends the log.
    await expect(entries).toHaveCount(5);
    await expect(entries.first()).toContainText('Intimation to Data Protection Board sent');
    await expect(entries.filter({ hasText: 'Containment' })).toHaveCount(1);
    await expect(entries.last()).toContainText('Board extension granted');
  });
});
