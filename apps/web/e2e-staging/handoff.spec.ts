/**
 * T08.3b on STAGING: an erasure request approved by staff in D2's privacy workspace becomes one D3 erasure task
 * through the outbox, the relay and the worker, with legal holds applying as for any task. Run after gates.spec.ts
 * (results are appended to results.jsonl, not reset). Synthetic data only.
 *
 * Not done through a screen (setup): the privacy centre row is inserted by SQL (D2 publishes one only after a
 * notice is published; that is D2's flow and not under test). Everything else uses the real portal and staff routes.
 */
import { expect, request as pwRequest, test, type APIRequestContext } from '@playwright/test';
import {
  BASE_URL,
  check,
  enqueue,
  inviteMember,
  json,
  mailText,
  mailTo,
  onboardAdmin,
  shot,
  sql,
  tag,
  uniqueEmail,
  type Person,
} from './staging';

test.describe.configure({ mode: 'serial' });
test.setTimeout(900_000);

type Admin = Person & { tenantId: string };
let A: Admin;
let officer: Person;
let slug = '';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(
  what: string,
  fn: () => T | Promise<T>,
  ms = 90_000,
): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    await wait(1_000);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const patch = (id: string, data: object) =>
  officer.context.request.patch(`/api/v1/privacy-requests/${id}`, { headers: json(), data });

/** Drives a request the way staff do: (identity check), assign, start, approve the action. */
async function approveErasure(id: string, identityPending: boolean) {
  if (identityPending) {
    const v = await patch(id, {
      action: 'verify_identity',
      method: 'MANUAL_OTHER',
      note: 'Synthetic check',
    });
    expect(v.status()).toBe(200);
  }
  expect((await patch(id, { action: 'assign', assignee_user_id: officer.userId })).status()).toBe(
    200,
  );
  expect((await patch(id, { action: 'start' })).status()).toBe(200);
  const done = await patch(id, { action: 'approve_action', summary: 'Synthetic approval' });
  expect(done.status()).toBe(200);
  expect(((await done.json()) as { status: string }).status).toBe('ACTION_APPROVED');
}

/**
 * Setup shortcut: a portal request carries a consent subject only when the person already has consent records (D2's
 * consent capture creates it). To test the subject path, a pseudonymous subject row is inserted and linked to the
 * request before staff approve it.
 */
function linkSubject(requestId: string): string {
  const id = sql(
    `with s as (insert into subjects (id, tenant_id, ref_type, ref_hash, first_seen_at, created_at) values (gen_random_uuid(), '${A.tenantId}', 'email', md5(random()::text), now(), now()) returning id) select id from s`,
  ).split('\n')[0]!;
  sql(`update privacy_requests set subject_id='${id}' where id='${requestId}'`);
  return id;
}

const taskFor = (requestId: string) =>
  sql(
    `select id || '|' || status || '|' || coalesce(subject_id::text,'') || '|' || source || '|' || coalesce(source_request_id::text,'') from deletion_tasks where privacy_request_id='${requestId}' and parent_task_id is null`,
  );

/** A verified Data Principal in the portal who files an erasure request (real routes; the OTP comes from Mailpit). */
async function portalRequest(): Promise<{ id: string; email: string }> {
  const email = uniqueEmail('principal');
  const ctx: APIRequestContext = await pwRequest.newContext({ baseURL: BASE_URL });
  const base = `/api/v1/public/privacy-centres/${slug}`;
  const start = await ctx.post(`${base}/verify/start`, {
    headers: json(),
    data: { email, purpose: 'privacy_request' },
  });
  expect(start.status()).toBe(202);
  const verificationId = ((await start.json()) as { verification_id: string }).verification_id;
  const code = await until('the verification code e-mail', async () => {
    const hit = (await mailTo(email))[0];
    return hit ? /\b(\d{6})\b/.exec(await mailText(hit.ID))?.[1] : undefined;
  });
  const done = await ctx.post(`${base}/verify/complete`, {
    headers: json(),
    data: { verification_id: verificationId, code },
  });
  expect(done.status()).toBe(200);
  const csrf = ((await done.json()) as { csrf_token: string }).csrf_token;
  const made = await ctx.post(`${base}/me/requests`, {
    headers: { ...json(), 'x-csrf-token': csrf },
    data: { type: 'ERASURE', details: 'Synthetic request' },
  });
  expect(made.status()).toBe(201);
  const id = ((await made.json()) as { id: string }).id;
  await ctx.dispose();
  return { id, email };
}

test('T08.3b: D2-initiated erasure becomes one D3 task; holds apply; redelivery adds none', async ({
  browser,
}) => {
  A = await onboardAdmin(browser, 'handoff-admin', `TEST Handoff ${tag} Ltd`);
  officer = await inviteMember(browser, A.page, 'Privacy officer', 'handoff-officer');
  slug = `h-${tag.toLowerCase()}`;
  // Setup shortcut: the centre row (D2 publishes through a notice flow that is not under test here).
  sql(
    `insert into privacy_centres (id, tenant_id, slug, display_name, branding, is_published, published_at, updated_at) values (gen_random_uuid(), '${A.tenantId}', '${slug}', 'TEST Centre', '{}', true, now(), now())`,
  );

  // 1. A Data Principal's request, no hold: one task, linked to the subject, waiting for review.
  let subjectless = '';
  await check(
    'T08',
    'T08.3b-1',
    'Portal erasure request linked to a consent subject (setup), approved by staff, creates one D3 task',
    async () => {
      const r = await portalRequest();
      const subject = linkSubject(r.id);
      await approveErasure(r.id, false);
      const row = await until('the D3 task', () => taskFor(r.id));
      const [taskId, status, subjectId, source, sourceRequest] = row.split('|');
      expect(status).toBe('PENDING_REVIEW');
      expect(subjectId).toBe(subject);
      expect(source).toBe('PRIVACY_REQUEST');
      expect(sourceRequest).toBe(r.id);
      expect(
        Number(sql(`select count(*) from deletion_tasks where privacy_request_id='${r.id}'`)),
      ).toBe(1);
      expect(
        Number(
          sql(
            `select count(*) from audit_events where tenant_id='${A.tenantId}' and action='erasure.created' and target_id='${taskId}'`,
          ),
        ),
      ).toBe(1);
      return `Approved through D2's staff route; the outbox event reached the worker and one task (PENDING_REVIEW, source PRIVACY_REQUEST) was created with the request id and the pseudonymous subject id. Nothing was deleted.`;
    },
  );

  // 2. A hold on the subject blocks the task.
  await check(
    'T08',
    'T08.3b-2',
    'A legal hold on the subject blocks the D2-initiated task',
    async () => {
      const r = await portalRequest();
      const subject = linkSubject(r.id);
      const hold = await A.context.request.post('/api/v1/legal-holds', {
        headers: json(),
        data: {
          name: `TEST-Subject-Hold-${tag}`,
          reason: 'Synthetic dispute',
          subject_id: subject,
        },
      });
      expect(hold.status()).toBe(201);
      await approveErasure(r.id, false);
      const [taskId, status] = (await until('the D3 task', () => taskFor(r.id))).split('|');
      expect(status).toBe('BLOCKED_BY_HOLD');
      const forced = await A.context.request.post(`/api/v1/erasure/${taskId}/approve`, {
        headers: json(),
        data: {},
      });
      expect(forced.status()).toBe(200);
      expect(((await forced.json()) as { status: string }).status).toBe('BLOCKED_BY_HOLD');
      expect(sql(`select status from deletion_tasks where id='${taskId}'`)).toBe('BLOCKED_BY_HOLD');
      await A.page.goto('/governance/erasure');
      await expect(A.page.getByTestId('blocked-by-hold').first()).toBeVisible();
      await shot(A.page, 't08-3b-subject-hold-blocks');
      return `The task was created BLOCKED_BY_HOLD; an API approve answered HTTP ${forced.status()} with the task still BLOCKED_BY_HOLD. Nothing was deleted.`;
    },
  );

  // 3. Staff intake with no consent subject: one task with no subject, and the screen says so.
  await check(
    'T08',
    'T08.3b-3',
    'Staff-intake erasure request with no consent subject creates one task with no linked subject',
    async () => {
      const made = await officer.context.request.post('/api/v1/privacy-requests', {
        headers: json(),
        data: {
          type: 'ERASURE',
          channel: 'EMAIL',
          requester_name: 'Synthetic Requester',
          requester_email: uniqueEmail('requester'),
          details: 'Synthetic request',
        },
      });
      expect(made.status()).toBe(201);
      subjectless = ((await made.json()) as { id: string }).id;
      await approveErasure(subjectless, true);
      const [taskId, status, subjectId, source, sourceRequest] = (
        await until('the D3 task', () => taskFor(subjectless))
      ).split('|');
      expect(subjectId).toBe('');
      expect(source).toBe('PRIVACY_REQUEST');
      expect(sourceRequest).toBe(subjectless);
      // The workspace has a subject hold from step 2, but a hold on another subject does not apply to a task with none.
      expect(status).toBe('PENDING_REVIEW');
      await A.page.goto('/governance/erasure');
      const card = A.page.getByTestId(`erasure-${taskId}`);
      await expect(card.getByTestId('no-linked-subject')).toContainText(
        'No linked consent subject: locate the records manually',
      );
      await shot(A.page, 't08-3b-no-linked-subject');
      return 'The request was filed by staff (no consent subject), identity checked, approved. One task was created with no subject (PENDING_REVIEW) and the Erasure screen shows "No linked consent subject: locate the records manually".';
    },
  );

  // 4. The same event delivered again (a BullMQ redelivery with a new job id) adds no task.
  await check('T08', 'T08.3b-4', 'A redelivered event creates no second task', async () => {
    const eventId = sql(
      `select id from outbox_events where tenant_id='${A.tenantId}' and event_type='privacy_request.erasure_approved' and aggregate_id='${subjectless}'`,
    );
    expect(eventId).not.toBe('');
    const before = Number(
      sql(`select count(*) from deletion_tasks where tenant_id='${A.tenantId}'`),
    );
    const queued = enqueue('outbox-events', 'outbox-event', {
      tenantId: A.tenantId,
      requestId: null,
      triggeredBy: null,
      outboxEventId: eventId,
      eventType: 'privacy_request.erasure_approved',
    });
    const jobId = /enqueued (\S+)/.exec(queued)![1]!;
    // The redelivered job really ran (job_runs), and succeeded: it found the task and did nothing.
    await until('the redelivered job to finish', () =>
      sql(
        `select status from job_runs where tenant_id='${A.tenantId}' and queue='outbox-events' and job_id='${jobId}'`,
      ) === 'SUCCEEDED'
        ? true
        : undefined,
    );
    const after = Number(
      sql(`select count(*) from deletion_tasks where tenant_id='${A.tenantId}'`),
    );
    expect(after).toBe(before);
    expect(
      Number(sql(`select count(*) from deletion_tasks where privacy_request_id='${subjectless}'`)),
    ).toBe(1);
    return `The same event was added to the events queue a second time (a new job id, as a redelivery would be); that job ran and SUCCEEDED in job_runs; tasks in the workspace stayed at ${after} and the request still has one task.`;
  });
});
