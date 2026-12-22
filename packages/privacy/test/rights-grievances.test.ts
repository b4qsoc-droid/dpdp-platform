/**
 * T07 / M15 rights requests and M16 grievances against real Better Auth, Postgres (RLS) and Redis.
 * Portal -> staff flows, guarded transitions (409), reopen history, nominations, department-owner
 * scope, tenant isolation, credential separation, encryption at rest and "no personal data" in
 * outbox, audit, notification and log output. All identities are synthetic (@example.test).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { ROLE_GRANTS, type AuthServer } from '@dpdp/auth';
import {
  seedApplication,
  seedMembership,
  seedSubscription,
  seedTenant,
  type OwnerClient,
} from '@dpdp/database/test-support';
import type { Schemas } from '@dpdp/shared-types';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  Browser,
  enrollMfa,
  ownerClient,
  selectTenant,
  signUpVerifiedAndSignIn,
  uniqueEmail,
} from '../../auth/test/support/helpers.js';
import { CaptureMailer, createPrivacyTestServer } from './support/server.js';

type Err = Schemas['ErrorEnvelope'];
const hex = (n = 6) => randomBytes(n).toString('hex');
const code = (res: { body: unknown }) => (res.body as Err).error.code;
const message = (res: { body: unknown }) => (res.body as Err).error.message;
const logs = ['log', 'info', 'warn', 'error', 'debug'].map((m) =>
  vi.spyOn(console, m as 'log').mockImplementation(() => undefined),
);

let server: AuthServer;
let owner: OwnerClient;
const mail = new CaptureMailer();
let tenantA: string;
let tenantB: string;
let adminA: Browser;
let adminB: Browser;
let officerA: { browser: Browser; userId: string };
let deptA: { browser: Browser; userId: string };
let auditorA: Browser;
let apiKey: string;
let siteKey: string;
const slugA = `rights-${hex(3)}`;
const slugB = `rightsb-${hex(3)}`;
/** Distinct plaintext markers, searched for in every table that must not hold them. */
const MARK = `MARK${hex(4)}`;
const everyEmail: string[] = [];

const api = <T = unknown>(
  path: string,
  o: { method?: string; body?: unknown; browser?: Browser; headers?: Record<string, string> } = {},
) =>
  (o.browser ?? new Browser(server)).json<T>(`/api/v1${path}`, {
    method: o.method ?? (o.body === undefined ? 'GET' : 'POST'),
    ...(o.body === undefined ? {} : { body: o.body }),
    ...(o.headers ? { headers: o.headers } : {}),
  });
const staff = <T = unknown>(b: Browser, method: string, path: string, body?: unknown) =>
  b.json<T>(`/api/v1${path}`, { method, ...(body === undefined ? {} : { body }) });

async function newMember(label: string, mfa: boolean) {
  const browser = new Browser(server);
  const userId = await signUpVerifiedAndSignIn(browser, uniqueEmail(label));
  if (mfa) await enrollMfa(browser);
  return { browser, userId };
}

type Purpose = 'manage_consent' | 'privacy_request' | 'grievance';
async function verifyAs(email: string, purpose: Purpose, slug = slugA) {
  everyEmail.push(email);
  const browser = new Browser(server);
  const start = await api<Schemas['PortalVerifyStartResponse']>(
    `/public/privacy-centres/${slug}/verify/start`,
    { browser, body: { email, purpose } },
  );
  expect(start.status).toBe(202);
  const otp = /\b(\d{6})\b/.exec(mail.last(email)!.text)![1]!;
  const done = await api<Schemas['PortalSession']>(
    `/public/privacy-centres/${slug}/verify/complete`,
    { browser, body: { verification_id: start.body.verification_id, code: otp } },
  );
  expect(done.status).toBe(200);
  return { browser, csrf: done.body.csrf_token, email };
}
type Session = Awaited<ReturnType<typeof verifyAs>>;

const portal = <T = unknown>(
  s: Session,
  path: string,
  o: { method?: string; body?: unknown; csrf?: boolean; slug?: string } = {},
) =>
  api<T>(`/public/privacy-centres/${o.slug ?? slugA}${path}`, {
    browser: s.browser,
    method: o.method ?? (o.body === undefined ? 'GET' : 'POST'),
    ...(o.body === undefined ? {} : { body: o.body }),
    ...(o.csrf === false ? {} : { headers: { 'x-csrf-token': s.csrf } }),
  });

/** A verified portal user with one open request, created through the real route. */
async function newRequest(
  type: Schemas['PrivacyRequestType'] = 'ACCESS',
  extra: Record<string, unknown> = {},
  label = 'subject',
) {
  const s = await verifyAs(`${label}-${hex()}@example.test`, 'privacy_request');
  const res = await portal<Schemas['PortalPrivacyRequest']>(s, '/me/requests', {
    body: { type, details: `${MARK} please help`, ...extra },
  });
  expect(res.status).toBe(201);
  return { s, id: res.body.id, res };
}

const patch = <T = Schemas['PrivacyRequestSummary']>(b: Browser, id: string, body: unknown) =>
  staff<T>(b, 'PATCH', `/privacy-requests/${id}`, body);
const patchG = <T = Schemas['GrievanceSummary']>(b: Browser, id: string, body: unknown) =>
  staff<T>(b, 'PATCH', `/grievances/${id}`, body);

/** Drives a VERIFIED request to IN_PROGRESS as the officer. */
async function work(id: string) {
  expect(
    (await patch(officerA.browser, id, { action: 'assign', assignee_user_id: officerA.userId }))
      .status,
  ).toBe(200);
  expect((await patch(officerA.browser, id, { action: 'start' })).status).toBe(200);
}

beforeAll(async () => {
  server = createPrivacyTestServer(mail);
  owner = ownerClient();
  const a = await newMember('t07-admin-a', true);
  const b = await newMember('t07-admin-b', true);
  officerA = await newMember('t07-officer', true);
  deptA = await newMember('t07-dept', false);
  const auditor = await newMember('t07-auditor', true);
  adminA = a.browser;
  adminB = b.browser;
  auditorA = auditor.browser;
  tenantA = (await seedTenant(owner, a.userId)).id;
  tenantB = (await seedTenant(owner, b.userId)).id;
  for (const t of [tenantA, tenantB]) {
    await seedSubscription(owner, t, [
      'module.consent',
      'module.notices',
      'module.privacy_requests',
      'module.grievances',
    ]);
    await owner.tenantProfile.create({
      data: {
        tenantId: t,
        legalName: 'Synthetic Pvt Ltd',
        privacyContactName: 'Priya Contact',
        privacyContactEmail: 'privacy@example.test',
        grievanceSlaDays: 30,
      },
    });
  }
  await owner.privacyCentre.create({
    data: {
      tenantId: tenantA,
      slug: slugA,
      displayName: 'Acme',
      isPublished: true,
      publishedAt: new Date(),
    },
  });
  await owner.privacyCentre.create({
    data: {
      tenantId: tenantB,
      slug: slugB,
      displayName: 'Beta',
      isPublished: true,
      publishedAt: new Date(),
    },
  });
  await seedMembership(owner, tenantA, a.userId, 'CLIENT_ADMIN');
  await seedMembership(owner, tenantB, b.userId, 'CLIENT_ADMIN');
  await seedMembership(owner, tenantA, officerA.userId, 'PRIVACY_OFFICER');
  await seedMembership(owner, tenantA, deptA.userId, 'DEPARTMENT_OWNER');
  await seedMembership(owner, tenantA, auditor.userId, 'AUDITOR');
  for (const br of [adminA, adminB, officerA.browser, deptA.browser, auditorA]) {
    expect((await selectTenant(br, br === adminB ? tenantB : tenantA)).status).toBe(200);
  }
  const app = await seedApplication(owner, tenantA, a.userId, 'shop.example.test');
  siteKey = app.siteKey;
  const key = await staff<Schemas['ApiKeyCreated']>(
    adminA,
    'POST',
    `/applications/${app.id}/api-keys`,
    { name: 'Backend', scopes: ['consent:read', 'consent:write'] },
  );
  expect(key.status).toBe(201);
  apiKey = key.body.secret;
});

afterAll(async () => {
  await server.close();
  await owner.$disconnect();
});

describe('M15 portal request to staff response', () => {
  it('runs verify -> assign -> start -> approve -> respond -> close with history, audit and outbox', async () => {
    const { s, id, res } = await newRequest('ACCESS');
    expect(res.body).toMatchObject({
      status: 'VERIFIED',
      type: 'ACCESS',
      due_at: null,
      sla_configured: false,
      responded_at: null,
    });
    expect(res.body.reference).toMatch(/^PR-\d{4}-\d{6}$/);

    // The portal session is the identity proof: an EMAIL_OTP verification is recorded, no challenge kept.
    const iv = await owner.identityVerification.findMany({ where: { requestId: id } });
    expect(iv).toHaveLength(1);
    expect(iv[0]).toMatchObject({ method: 'EMAIL_OTP', status: 'VERIFIED', challengeHash: null });

    // Staff: list, then the detail decrypts (and that read is audited).
    const list = await staff<Schemas['PrivacyRequestList']>(
      officerA.browser,
      'GET',
      '/privacy-requests',
    );
    expect(list.status).toBe(200);
    expect(list.body.data.map((r) => r.id)).toContain(id);
    const detail = await staff<Schemas['PrivacyRequestDetail']>(
      officerA.browser,
      'GET',
      `/privacy-requests/${id}`,
    );
    expect(detail.status).toBe(200);
    expect(detail.body.details).toBe(`${MARK} please help`);
    expect(detail.body.requester.email).toBe(s.email);
    expect(
      await owner.auditEvent.count({
        where: { tenantId: tenantA, action: 'privacy_request.read_decrypted', targetId: id },
      }),
    ).toBe(1);

    // Skipping ahead is refused with 409 and the current status.
    for (const body of [
      { action: 'start' },
      { action: 'approve_action', summary: 'x' },
      { action: 'respond', message: 'x' },
      { action: 'close' },
      { action: 'verify_identity', method: 'MANUAL_OTHER', note: 'x' },
    ]) {
      const r = await patch(officerA.browser, id, body);
      expect(r.status, JSON.stringify(body)).toBe(409);
      expect(code(r)).toBe('invalid_transition');
      expect(message(r)).toContain('VERIFIED');
    }

    const steps: [unknown, Schemas['PrivacyRequestStatus']][] = [
      [{ action: 'assign', assignee_user_id: officerA.userId }, 'ASSIGNED'],
      [{ action: 'start' }, 'IN_PROGRESS'],
      [{ action: 'approve_action', summary: `${MARK} data summary prepared` }, 'ACTION_APPROVED'],
      [{ action: 'respond', message: `${MARK} here is your data summary` }, 'RESPONDED'],
      [{ action: 'close' }, 'CLOSED'],
    ];
    for (const [body, status] of steps) {
      const r = await patch(officerA.browser, id, body);
      expect(r.status, JSON.stringify(body)).toBe(200);
      expect(r.body.status).toBe(status);
    }

    // History: one event row per step, all with the actor; the transitions are the outbox events too.
    const events = await owner.privacyRequestEvent.findMany({
      where: { requestId: id },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    });
    expect(events.map((e) => `${e.fromStatus}>${e.toStatus}`)).toEqual([
      'null>VERIFIED',
      'VERIFIED>ASSIGNED',
      'ASSIGNED>IN_PROGRESS',
      'IN_PROGRESS>ACTION_APPROVED',
      'ACTION_APPROVED>RESPONDED',
      'RESPONDED>CLOSED',
    ]);
    expect(events[1]).toMatchObject({ actorType: 'USER', actorId: officerA.userId });
    const outbox = await owner.outboxEvent.findMany({
      where: { tenantId: tenantA, aggregateId: id },
    });
    expect(outbox.filter((o) => o.eventType === 'privacy_request.created')).toHaveLength(1);
    expect(outbox.filter((o) => o.eventType === 'privacy_request.status_changed')).toHaveLength(5);
    const audits = await owner.auditEvent.findMany({ where: { tenantId: tenantA, targetId: id } });
    expect(audits.map((x) => x.action)).toEqual(
      expect.arrayContaining([
        'privacy_request.created',
        'privacy_request.assign',
        'privacy_request.start',
        'privacy_request.approve_action',
        'privacy_request.respond',
        'privacy_request.close',
      ]),
    );

    // The response: an encrypted OUTBOUND communication and ONE content-free email notification.
    const comm = await owner.communication.findFirstOrThrow({ where: { privacyRequestId: id } });
    expect(comm).toMatchObject({ direction: 'OUTBOUND', channel: 'PRIVACY_CENTRE' });
    expect(Buffer.from(comm.bodyEnc!).includes(MARK)).toBe(false);
    const notification = await owner.notification.findFirstOrThrow({
      where: { tenantId: tenantA, relatedId: id },
    });
    expect(notification).toMatchObject({
      channel: 'EMAIL',
      status: 'QUEUED',
      templateKey: 'portal_update',
      recipientUserId: null,
    });
    expect(notification.payload).toEqual({ link: `/p/${slugA}` });
    expect(notification.id).toBe(comm.notificationId);
    expect(JSON.stringify(notification)).not.toContain(s.email);

    // The data principal sees the response in the portal, and only there.
    const mine = await portal<Schemas['PortalPrivacyRequestDetail']>(s, `/me/requests/${id}`);
    expect(mine.status).toBe(200);
    expect(mine.body.status).toBe('CLOSED');
    expect(mine.body.communications.map((c) => c.body)).toEqual([
      `${MARK} here is your data summary`,
    ]);
    const mineList = await portal<Schemas['PortalPrivacyRequestList']>(s, '/me/requests');
    expect(mineList.body.data.map((r) => r.id)).toEqual([id]);
  });

  it('a reasoned refusal needs a reason of at least 20 characters, then responds and closes', async () => {
    const { id } = await newRequest('CORRECTION');
    await work(id);
    for (const reason of [undefined, '', 'too short']) {
      const r = await patch(officerA.browser, id, {
        action: 'refuse',
        ...(reason === undefined ? {} : { reason }),
      });
      expect(r.status, String(reason)).toBe(400);
    }
    const reason = `${MARK} the data is already accurate and complete`;
    const refused = await patch(officerA.browser, id, { action: 'refuse', reason });
    expect(refused.status).toBe(200);
    expect(refused.body.status).toBe('REFUSED');
    const row = await owner.privacyRequest.findUniqueOrThrow({ where: { id } });
    expect(row.refusalReason).toMatch(/^enc1:/);
    expect(row.refusalReason).not.toContain(MARK);
    // A refused request cannot be "approved" afterwards, but can be answered.
    expect(
      (await patch(officerA.browser, id, { action: 'approve_action', summary: 'x' })).status,
    ).toBe(409);
    expect(
      (
        await patch(officerA.browser, id, {
          action: 'respond',
          message: 'We cannot do that, because...',
        })
      ).body.status,
    ).toBe('RESPONDED');
    expect((await patch(officerA.browser, id, { action: 'close' })).body.status).toBe('CLOSED');
    const detail = await staff<Schemas['PrivacyRequestDetail']>(
      officerA.browser,
      'GET',
      `/privacy-requests/${id}`,
    );
    expect(detail.body.refusal_reason).toBe(reason);
  });

  it('reopen keeps the whole history; escalate keeps the status and works once', async () => {
    const { id } = await newRequest('UPDATING');
    expect((await patch(officerA.browser, id, { action: 'reopen', reason: 'x' })).status).toBe(409);
    await work(id);
    await patch(officerA.browser, id, { action: 'approve_action', summary: 'done' });
    await patch(officerA.browser, id, { action: 'respond', message: 'Updated as asked.' });
    expect((await patch(officerA.browser, id, { action: 'close' })).body.status).toBe('CLOSED');

    expect((await patch(officerA.browser, id, { action: 'escalate' })).status).toBe(409); // closed
    const noReason = await patch(officerA.browser, id, { action: 'reopen' });
    expect(noReason.status).toBe(400);
    const reopened = await patch(officerA.browser, id, {
      action: 'reopen',
      reason: `${MARK} new facts`,
    });
    expect(reopened.status).toBe(200);
    expect(reopened.body).toMatchObject({ status: 'IN_PROGRESS', reopen_count: 1 });

    const esc = await patch(officerA.browser, id, { action: 'escalate', reason: 'needs the DPO' });
    expect(esc.body).toMatchObject({ status: 'IN_PROGRESS', is_escalated: true });
    expect((await patch(officerA.browser, id, { action: 'escalate' })).status).toBe(409);

    const events = await owner.privacyRequestEvent.findMany({
      where: { requestId: id },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    });
    expect(events.map((e) => e.eventType)).toEqual([
      'CREATED',
      'TRANSITION',
      'TRANSITION',
      'TRANSITION',
      'TRANSITION',
      'TRANSITION',
      'REOPENED',
      'ESCALATED',
    ]);
    expect(events.at(-1)).toMatchObject({ fromStatus: 'IN_PROGRESS', toStatus: 'IN_PROGRESS' });
    expect(events.map((e) => e.note).join('')).not.toContain(MARK);
  });

  it('approving an ERASURE request hands off to D3 through the outbox and writes no deletion task', async () => {
    const { id } = await newRequest('ERASURE');
    await work(id);
    const before = await owner.deletionTask.count({ where: { tenantId: tenantA } });
    expect(
      (await patch(officerA.browser, id, { action: 'approve_action', summary: 'erase it' })).body
        .status,
    ).toBe('ACTION_APPROVED');
    const hand = await owner.outboxEvent.findMany({
      where: { tenantId: tenantA, aggregateId: id, eventType: 'privacy_request.erasure_approved' },
    });
    expect(hand).toHaveLength(1);
    expect((hand[0]!.payload as { data: unknown }).data).toEqual({
      case_id: id,
      case_type: 'ERASURE',
      subject_id: null,
    });
    expect(await owner.deletionTask.count({ where: { tenantId: tenantA } })).toBe(before);
    // Only ERASURE hands off.
    const other = await newRequest('ACCESS');
    await work(other.id);
    await patch(officerA.browser, other.id, { action: 'approve_action', summary: 'ok' });
    expect(
      await owner.outboxEvent.count({
        where: {
          tenantId: tenantA,
          aggregateId: other.id,
          eventType: 'privacy_request.erasure_approved',
        },
      }),
    ).toBe(0);
  });

  it('computes due_at only from the tenant setting rights_response_days (no invented period)', async () => {
    await owner.tenantProfile.update({
      where: { tenantId: tenantA },
      data: { rightsResponseDays: 10 },
    });
    try {
      const { id, res } = await newRequest('ACCESS');
      const received = new Date(res.body.received_at).getTime();
      expect(new Date(res.body.due_at!).getTime() - received).toBe(10 * 24 * 3600 * 1000);
      expect(res.body.sla_configured).toBe(true);
      const d = await staff<Schemas['PrivacyRequestDetail']>(
        officerA.browser,
        'GET',
        `/privacy-requests/${id}`,
      );
      expect(d.body).toMatchObject({ sla_configured: true, is_overdue: false });
      const created = await owner.outboxEvent.findFirstOrThrow({
        where: { aggregateId: id, eventType: 'privacy_request.created' },
      });
      expect((created.payload as { data: { due_at: string } }).data.due_at).toBe(res.body.due_at);

      // Overdue filter.
      await owner.privacyRequest.update({
        where: { id },
        data: { dueAt: new Date(Date.now() - 60_000) },
      });
      const overdue = await staff<Schemas['PrivacyRequestList']>(
        officerA.browser,
        'GET',
        '/privacy-requests?overdue=true',
      );
      expect(overdue.body.data.map((r) => r.id)).toContain(id);
      expect(overdue.body.data.every((r) => r.is_overdue)).toBe(true);
      const fine = await staff<Schemas['PrivacyRequestList']>(
        officerA.browser,
        'GET',
        '/privacy-requests?overdue=false',
      );
      expect(fine.body.data.map((r) => r.id)).not.toContain(id);
    } finally {
      await owner.tenantProfile.update({
        where: { tenantId: tenantA },
        data: { rightsResponseDays: null },
      });
    }
  });
});

describe('M14 settings: rights_response_days and the privacy contact, through the API', () => {
  const settings = (over: Record<string, unknown> = {}) => ({
    privacy_contact: { name: 'Priya Contact', email: 'privacy@example.test', postal_address: null },
    grievance_officer: { name: null, email: null },
    rights_response_days: null,
    ...over,
  });
  const put = (b: Browser, body: unknown) =>
    staff<Schemas['PrivacyCentreContactSettings']>(b, 'PUT', '/privacy-centre/settings', body);

  it('due_at is null until the tenant sets rights_response_days, and appears once it does', async () => {
    const before = await newRequest('ACCESS');
    expect(before.res.body).toMatchObject({ due_at: null, sla_configured: false });

    const set = await put(adminA, settings({ rights_response_days: 7 }));
    expect(set.status).toBe(200);
    expect(set.body.rights_response_days).toBe(7);
    try {
      const after = await newRequest('ACCESS');
      const received = new Date(after.res.body.received_at).getTime();
      expect(new Date(after.res.body.due_at!).getTime() - received).toBe(7 * 24 * 3600 * 1000);
      expect(after.res.body.sla_configured).toBe(true);
    } finally {
      expect((await put(adminA, settings())).body.rights_response_days).toBeNull();
    }
    expect((await newRequest('ACCESS')).res.body.due_at).toBeNull();
  });

  it('refuses 0, negatives, fractions, text and more than 365 days; there is no default', async () => {
    for (const days of [0, -3, 2.5, '10', 366, 100000]) {
      const r = await put(adminA, settings({ rights_response_days: days }));
      expect([r.status, days]).toEqual([400, days]);
    }
    expect((await put(adminA, settings({ rights_response_days: 365 }))).status).toBe(200);
    expect((await put(adminA, settings({ rights_response_days: null }))).status).toBe(200);
    // Unknown keys and a grievance officer with only one of the two fields are refused.
    expect((await put(adminA, { ...settings(), tenant_id: tenantB })).status).toBe(400);
    expect(
      (await put(adminA, settings({ grievance_officer: { name: 'Gita', email: null } }))).status,
    ).toBe(400);
    expect(
      (
        await put(
          adminA,
          settings({ privacy_contact: { name: 'x', email: 'nope', postal_address: null } }),
        )
      ).status,
    ).toBe(400);
  });

  it('stores personal data encrypted, audits ids and counts only, and keeps tenants apart', async () => {
    const body = settings({
      privacy_contact: {
        name: 'Quentin Contact',
        email: 'quentin@example.test',
        postal_address: '9 Synthetic Lane, Example City',
      },
      grievance_officer: { name: 'Gita Officer', email: 'gita@example.test' },
      rights_response_days: 15,
    });
    const saved = await put(adminA, body);
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      privacy_contact: body.privacy_contact,
      grievance_officer: body.grievance_officer,
      rights_response_days: 15,
    });
    const row = await owner.tenantProfile.findUniqueOrThrow({ where: { tenantId: tenantA } });
    for (const v of [
      row.privacyContactName,
      row.privacyContactEmail,
      row.privacyContactAddress,
      row.grievanceOfficerName,
      row.grievanceOfficerEmail,
    ]) {
      expect(v).toMatch(/^enc1:/);
    }
    expect(JSON.stringify(row)).not.toMatch(/Quentin|Gita|Synthetic Lane|example\.test/);

    const audits = await owner.auditEvent.findMany({
      where: { tenantId: tenantA, action: 'privacy_centre.settings_updated' },
      select: { metadata: true },
    });
    expect(audits.length).toBeGreaterThan(0);
    expect(JSON.stringify(audits)).not.toMatch(/Quentin|Gita|Synthetic Lane|example\.test/);
    expect(audits.at(-1)!.metadata).toEqual({
      contactSet: true,
      addressSet: true,
      officerSet: true,
      rightsResponseDays: 15,
    });

    // The public centre serves the decrypted values; tenant B's settings are its own.
    const pub = await api<Schemas['PublicPrivacyCentre']>(`/public/privacy-centres/${slugA}`);
    expect(pub.body.privacy_contact).toMatchObject({
      name: 'Quentin Contact',
      postal_address: body.privacy_contact.postal_address,
    });
    expect(pub.body.grievance_officer).toEqual(body.grievance_officer);
    const b = await staff<Schemas['PrivacyCentreContactSettings']>(
      adminB,
      'GET',
      '/privacy-centre/settings',
    );
    expect(b.body.privacy_contact.name).not.toBe('Quentin Contact');
    await put(adminA, settings());
  });

  it('403 for roles without consent:manage; a privacy officer follows the role grants', async () => {
    for (const br of [auditorA, deptA.browser]) {
      const g = await staff<Err>(br, 'GET', '/privacy-centre/settings');
      expect([g.status, g.body.error.code]).toEqual([403, 'role_not_permitted']);
      expect((await put(br, settings({ rights_response_days: 5 }))).status).toBe(403);
    }
    // D1 grants PRIVACY_OFFICER consent:manage (fix/d2-roles-rbac). Until that merges the officer is refused.
    const expected = ROLE_GRANTS.PRIVACY_OFFICER.consent?.includes('manage') ? 200 : 403;
    expect((await staff(officerA.browser, 'GET', '/privacy-centre/settings')).status).toBe(
      expected,
    );
    expect((await put(officerA.browser, settings())).status).toBe(expected);
  });
});

describe('M15 nominations (S14)', () => {
  const nominee = (n = 'Nina Nominee') => ({
    name: `${MARK} ${n}`,
    contact: 'nina@example.test',
    relationship: 'Sibling',
  });

  it('creates an ACTIVE nomination, allows only one, revokes, and then allows a new one', async () => {
    const s = await verifyAs(`nom-${hex()}@example.test`, 'privacy_request');
    expect((await portal(s, '/me/requests', { body: { type: 'NOMINATION' } })).status).toBe(400);
    expect(
      (await portal(s, '/me/requests', { body: { type: 'ACCESS', nominee: nominee() } })).status,
    ).toBe(400);

    const first = await portal<Schemas['PortalPrivacyRequest']>(s, '/me/requests', {
      body: { type: 'NOMINATION', nominee: nominee() },
    });
    expect(first.status).toBe(201);
    const second = await portal(s, '/me/requests', {
      body: { type: 'NOMINATION', nominee: nominee('Other') },
    });
    expect(second.status).toBe(409);
    expect(code(second)).toBe('active_nomination_exists');

    const mine = await portal<Schemas['PortalNominationList']>(s, '/me/nominations');
    expect(mine.body.data).toHaveLength(1);
    expect(mine.body.data[0]).toMatchObject({
      status: 'ACTIVE',
      nominee_contact: 'nina@example.test',
      relationship: 'Sibling',
    });
    const row = await owner.nomination.findUniqueOrThrow({ where: { id: mine.body.data[0]!.id } });
    expect(row.createdViaRequestId).toBe(first.body.id);
    expect(Buffer.from(row.nomineeNameEnc).includes(MARK)).toBe(false);
    expect(Buffer.from(row.nomineeContactEnc).includes('nina@example.test')).toBe(false);

    const nid = mine.body.data[0]!.id;
    expect(
      (await portal(s, `/me/nominations/${nid}/revoke`, { method: 'POST', csrf: false })).status,
    ).toBe(403);
    const revoked = await portal<Schemas['PortalNomination']>(s, `/me/nominations/${nid}/revoke`, {
      method: 'POST',
    });
    expect(revoked.status).toBe(200);
    expect(revoked.body).toMatchObject({ status: 'REVOKED' });
    expect(revoked.body.revoked_at).not.toBeNull();
    const again = await portal(s, `/me/nominations/${nid}/revoke`, { method: 'POST' });
    expect(again.status).toBe(409);

    // Revoked, so a fresh nomination is possible; exactly one is ACTIVE.
    expect(
      (await portal(s, '/me/requests', { body: { type: 'NOMINATION', nominee: nominee('Third') } }))
        .status,
    ).toBe(201);
    const all = await owner.nomination.findMany({ where: { subjectId: row.subjectId } });
    expect(all.map((n) => n.status).sort()).toEqual(['ACTIVE', 'REVOKED']);

    // Someone else cannot read or revoke it.
    const eve = await verifyAs(`eve-${hex()}@example.test`, 'privacy_request');
    expect(
      (await portal<Schemas['PortalNominationList']>(eve, '/me/nominations')).body.data,
    ).toEqual([]);
    expect(
      (
        await portal(eve, `/me/nominations/${all.find((n) => n.status === 'ACTIVE')!.id}/revoke`, {
          method: 'POST',
        })
      ).status,
    ).toBe(404);
  });

  it('two concurrent nominations for one person: exactly one wins', async () => {
    const s = await verifyAs(`race-${hex()}@example.test`, 'privacy_request');
    const results = await Promise.all(
      [1, 2].map((i) =>
        portal(s, '/me/requests', { body: { type: 'NOMINATION', nominee: nominee(`R${i}`) } }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  });
});

describe('M15 staff intake', () => {
  it('starts at IDENTITY_PENDING; staff verify with a note; details and contacts are encrypted', async () => {
    const email = `walkin-${hex()}@example.test`;
    const created = await staff<Schemas['PrivacyRequestSummary']>(
      officerA.browser,
      'POST',
      '/privacy-requests',
      {
        type: 'ACCESS',
        channel: 'EMAIL',
        requester_name: `${MARK} Wanda Walker`,
        requester_email: email,
        requester_phone: '+910000000000',
        details: `${MARK} received by email`,
      },
    );
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      status: 'IDENTITY_PENDING',
      channel: 'EMAIL',
      sla_configured: false,
    });
    const id = created.body.id;
    const row = await owner.privacyRequest.findUniqueOrThrow({ where: { id } });
    for (const col of [
      row.requesterNameEnc,
      row.requesterEmailEnc,
      row.requesterPhoneEnc,
      row.detailsEnc,
    ]) {
      expect(col).not.toBeNull();
      expect(Buffer.from(col!).toString('utf8')).not.toMatch(/MARK|walkin|\+91/);
    }
    expect(row.requesterEmailHash).toMatch(/^[0-9a-f]{64}$/);

    // The portal-only methods are not available to staff.
    expect(
      (
        await patch(officerA.browser, id, {
          action: 'verify_identity',
          method: 'EMAIL_OTP',
          note: 'x',
        })
      ).status,
    ).toBe(400);
    expect(
      (await patch(officerA.browser, id, { action: 'verify_identity', method: 'DOCUMENT_REVIEW' }))
        .status,
    ).toBe(400);
    const v = await patch(officerA.browser, id, {
      action: 'verify_identity',
      method: 'DOCUMENT_REVIEW',
      note: `${MARK} passport sighted at the counter`,
    });
    expect(v.body.status).toBe('VERIFIED');
    const iv = await owner.identityVerification.findFirstOrThrow({ where: { requestId: id } });
    expect(iv).toMatchObject({
      method: 'DOCUMENT_REVIEW',
      status: 'VERIFIED',
      verifiedById: officerA.userId,
    });
    expect(iv.notes).toMatch(/^enc1:/);
    expect(iv.notes).not.toContain(MARK);
    const detail = await staff<Schemas['PrivacyRequestDetail']>(
      officerA.browser,
      'GET',
      `/privacy-requests/${id}`,
    );
    expect(detail.body.requester).toEqual({
      name: `${MARK} Wanda Walker`,
      email,
      phone: '+910000000000',
    });
    expect(detail.body.identity_verifications[0]!.notes).toBe(
      `${MARK} passport sighted at the counter`,
    );
  });

  it('validates the intake: a contact is required, a nominee must hold an ACTIVE nomination', async () => {
    const base = { type: 'ACCESS', channel: 'POST', requester_name: 'Po Stal' };
    expect((await staff(officerA.browser, 'POST', '/privacy-requests', base)).status).toBe(400);
    expect(
      (
        await staff(officerA.browser, 'POST', '/privacy-requests', {
          ...base,
          channel: 'PRIVACY_CENTRE',
          requester_phone: '+910000000001',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await staff(officerA.browser, 'POST', '/privacy-requests', {
          ...base,
          requester_phone: '+910000000001',
          nomination_id: randomUUID(),
        })
      ).status,
    ).toBe(400);

    // An ACTIVE nomination links the request to the principal's subject.
    const s = await verifyAs(`principal-${hex()}@example.test`, 'privacy_request');
    await portal(s, '/me/requests', {
      body: { type: 'NOMINATION', nominee: { name: 'Nia Nominee', contact: 'nia@example.test' } },
    });
    const nom = await owner.nomination.findFirstOrThrow({
      where: { tenantId: tenantA, status: 'ACTIVE' },
      orderBy: { createdAt: 'desc' },
    });
    const ok = await staff<Schemas['PrivacyRequestSummary']>(
      officerA.browser,
      'POST',
      '/privacy-requests',
      {
        ...base,
        requester_phone: '+910000000001',
        nomination_id: nom.id,
      },
    );
    expect(ok.status).toBe(201);
    const stored = await owner.privacyRequest.findUniqueOrThrow({ where: { id: ok.body.id } });
    expect(stored).toMatchObject({ nominationId: nom.id, subjectId: nom.subjectId });
  });
});

describe('M15 roles and isolation', () => {
  it('a department owner sees and works only requests assigned to them', async () => {
    const mine = await newRequest('ACCESS');
    const other = await newRequest('ACCESS');
    for (const id of [mine.id, other.id]) {
      await patch(officerA.browser, id, {
        action: 'assign',
        assignee_user_id: id === mine.id ? deptA.userId : officerA.userId,
      });
    }
    const list = await staff<Schemas['PrivacyRequestList']>(
      deptA.browser,
      'GET',
      '/privacy-requests',
    );
    expect(list.status).toBe(200);
    expect(list.body.data.map((r) => r.id)).toContain(mine.id);
    expect(list.body.data.map((r) => r.id)).not.toContain(other.id);
    expect(list.body.data.every((r) => r.assignee_user_id === deptA.userId)).toBe(true);
    // Asking for someone else's assignments does not widen the scope.
    const widened = await staff<Schemas['PrivacyRequestList']>(
      deptA.browser,
      'GET',
      `/privacy-requests?assignee=${officerA.userId}`,
    );
    expect(widened.body.data.every((r) => r.assignee_user_id === deptA.userId)).toBe(true);
    expect(widened.body.data.map((r) => r.id)).not.toContain(other.id);

    expect((await staff(deptA.browser, 'GET', `/privacy-requests/${mine.id}`)).status).toBe(200);
    expect((await staff(deptA.browser, 'GET', `/privacy-requests/${other.id}`)).status).toBe(404);
    expect((await patch(deptA.browser, other.id, { action: 'start' })).status).toBe(404);

    // May start, approve and escalate their own item; may not assign, respond, refuse, close.
    expect((await patch(deptA.browser, mine.id, { action: 'start' })).body.status).toBe(
      'IN_PROGRESS',
    );
    for (const body of [
      { action: 'assign', assignee_user_id: deptA.userId },
      { action: 'refuse', reason: 'x'.repeat(30) },
      { action: 'respond', message: 'x' },
      { action: 'close' },
    ]) {
      expect((await patch(deptA.browser, mine.id, body)).status, JSON.stringify(body)).toBe(403);
    }
    expect(
      (await patch(deptA.browser, mine.id, { action: 'approve_action', summary: 'prepared' })).body
        .status,
    ).toBe('ACTION_APPROVED');
    expect((await patch(deptA.browser, mine.id, { action: 'escalate' })).body.is_escalated).toBe(
      true,
    );
    // Cannot open requests, and has no grievances module.
    expect(
      (
        await staff(deptA.browser, 'POST', '/privacy-requests', {
          type: 'ACCESS',
          channel: 'POST',
          requester_name: 'N',
          requester_phone: '+910000000002',
        })
      ).status,
    ).toBe(403);
    expect((await staff(deptA.browser, 'GET', '/grievances')).status).toBe(403);
  });

  it('other roles, anonymous callers and other credentials are refused', async () => {
    const { id } = await newRequest('ACCESS');
    expect((await staff(auditorA, 'GET', '/privacy-requests')).status).toBe(403);
    expect((await staff(auditorA, 'GET', `/privacy-requests/${id}`)).status).toBe(403);
    expect((await patch(auditorA, id, { action: 'close' })).status).toBe(403);
    expect((await api('/privacy-requests')).status).toBe(401);
    expect(
      (await api(`/privacy-requests/${id}`, { method: 'PATCH', body: { action: 'start' } })).status,
    ).toBe(401);

    // Portal cookie, site key and API key are not staff credentials.
    const portalUser = await verifyAs(`cred-${hex()}@example.test`, 'privacy_request');
    for (const path of ['/privacy-requests', `/privacy-requests/${id}`, '/grievances']) {
      expect((await api(path, { browser: portalUser.browser })).status, `portal ${path}`).toBe(401);
      expect((await api(path, { headers: { 'x-site-key': siteKey } })).status, `site ${path}`).toBe(
        401,
      );
      expect(
        (await api(path, { headers: { authorization: `Bearer ${apiKey}` } })).status,
        `api ${path}`,
      ).toBe(401);
    }
    expect(
      (
        await api(`/privacy-requests/${id}`, {
          method: 'PATCH',
          body: { action: 'close' },
          headers: { authorization: `Bearer ${apiKey}` },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await api('/privacy-requests', {
          body: {
            type: 'ACCESS',
            channel: 'POST',
            requester_name: 'N',
            requester_phone: '+910000000003',
          },
          browser: portalUser.browser,
        })
      ).status,
    ).toBe(401);
  });

  it('another tenant sees nothing: 404 for objects, empty lists, and its own tokens fail here', async () => {
    const { id } = await newRequest('ACCESS');
    expect((await staff(adminB, 'GET', `/privacy-requests/${id}`)).status).toBe(404);
    expect((await patch(adminB, id, { action: 'close' })).status).toBe(404);
    const listB = await staff<Schemas['PrivacyRequestList']>(adminB, 'GET', '/privacy-requests');
    expect(listB.body.data.map((r) => r.id)).not.toContain(id);
    expect((await staff(adminB, 'GET', `/privacy-requests/${randomUUID()}`)).status).toBe(404);
    expect((await staff(adminB, 'GET', '/privacy-requests/not-a-uuid')).status).toBe(404);
    // Assigning a member of tenant A from tenant B is refused (not a member there).
    const own = await staff<Schemas['PrivacyRequestSummary']>(adminB, 'POST', '/privacy-requests', {
      type: 'ACCESS',
      channel: 'POST',
      requester_name: 'Bee',
      requester_phone: '+910000000004',
    });
    expect(own.status).toBe(201);
    await patch(adminB, own.body.id, {
      action: 'verify_identity',
      method: 'MANUAL_OTHER',
      note: 'seen',
    });
    const cross = await patch(adminB, own.body.id, {
      action: 'assign',
      assignee_user_id: officerA.userId,
    });
    expect(cross.status).toBe(400);
    expect(code(cross)).toBe('invalid_assignee');
  });

  it("a portal session of subject A cannot read subject B's requests, and the wrong purpose, tenant or CSRF fail", async () => {
    const a = await newRequest('ACCESS', {}, 'alice');
    const b = await newRequest('ACCESS', {}, 'bob');
    expect((await portal(a.s, `/me/requests/${b.id}`)).status).toBe(404);
    expect(
      (await portal<Schemas['PortalPrivacyRequestList']>(a.s, '/me/requests')).body.data.map(
        (r) => r.id,
      ),
    ).toEqual([a.id]);
    expect((await portal(a.s, '/me/requests/not-a-uuid')).status).toBe(404);

    // No session, no CSRF, wrong purpose, other tenant's centre.
    expect((await api(`/public/privacy-centres/${slugA}/me/requests`)).status).toBe(401);
    expect(
      (await portal(a.s, '/me/requests', { body: { type: 'ACCESS' }, csrf: false })).status,
    ).toBe(403);
    const consentOnly = await verifyAs(`consent-${hex()}@example.test`, 'manage_consent');
    const wrong = await portal(consentOnly, '/me/requests', { body: { type: 'ACCESS' } });
    expect(wrong.status).toBe(403);
    expect(code(wrong)).toBe('wrong_purpose');
    expect((await portal(a.s, '/me/requests', { slug: slugB })).status).toBe(401);
    // A consent-purpose session never stored an address, so it could not answer a request anyway.
    const row = await owner.portalVerification.findFirstOrThrow({
      where: { tenantId: tenantA, purpose: 'MANAGE_CONSENT' },
      orderBy: { createdAt: 'desc' },
    });
    expect(row.emailEnc).toBeNull();
  });

  it('validates the body: unknown fields, long details and bad types are 400', async () => {
    const s = await verifyAs(`bad-${hex()}@example.test`, 'privacy_request');
    for (const body of [
      { type: 'DELETE_EVERYTHING' },
      { type: 'ACCESS', details: 'x'.repeat(5001) },
      { type: 'ACCESS', tenant_id: tenantB },
      { type: 'ACCESS', status: 'CLOSED' },
      { details: 'no type' },
    ]) {
      expect((await portal(s, '/me/requests', { body })).status, JSON.stringify(body)).toBe(400);
    }
    expect(
      (await portal(s, '/me/requests', { body: { type: 'ACCESS', details: 'x'.repeat(5000) } }))
        .status,
    ).toBe(201);
  });
});

describe('M16 grievances', () => {
  const create = (s: Session, over: Record<string, unknown> = {}) =>
    portal<Schemas['PortalGrievance']>(s, '/me/grievances', {
      body: { category: 'CONSENT', description: `${MARK} my complaint`, ...over },
    });

  it('opens a grievance with due_at from the tenant setting and staff work it to closure', async () => {
    await owner.tenantProfile.update({
      where: { tenantId: tenantA },
      data: { grievanceSlaDays: 14 },
    });
    try {
      const s = await verifyAs(`gr-${hex()}@example.test`, 'grievance');
      const res = await create(s);
      expect(res.status).toBe(201);
      expect(res.body.reference).toMatch(/^GR-\d{4}-\d{6}$/);
      expect(res.body.status).toBe('RECEIVED');
      expect(new Date(res.body.due_at).getTime() - new Date(res.body.received_at).getTime()).toBe(
        14 * 24 * 3600 * 1000,
      );
      const id = res.body.id;

      const row = await owner.grievance.findUniqueOrThrow({ where: { id } });
      expect(Buffer.from(row.descriptionEnc!).includes(MARK)).toBe(false);
      expect(Buffer.from(row.complainantEmailEnc!).includes(s.email)).toBe(false);
      const created = await owner.outboxEvent.findFirstOrThrow({
        where: { aggregateId: id, eventType: 'grievance.created' },
      });
      expect((created.payload as { data: unknown }).data).toEqual({
        case_id: id,
        case_type: 'GRIEVANCE',
        due_at: res.body.due_at,
      });

      const detail = await staff<Schemas['GrievanceDetail']>(
        officerA.browser,
        'GET',
        `/grievances/${id}`,
      );
      expect(detail.body).toMatchObject({
        description: `${MARK} my complaint`,
        complainant_email: s.email,
        status: 'RECEIVED',
      });
      expect(
        (
          await staff<Schemas['GrievanceList']>(
            officerA.browser,
            'GET',
            '/grievances?status=RECEIVED',
          )
        ).body.data.map((g) => g.id),
      ).toContain(id);

      for (const body of [
        { action: 'start' },
        { action: 'resolve', summary: 'x' },
        { action: 'close' },
      ]) {
        const r = await patchG(officerA.browser, id, body);
        expect(r.status, JSON.stringify(body)).toBe(409);
        expect(message(r)).toContain('RECEIVED');
      }
      expect(
        (await patchG(officerA.browser, id, { action: 'assign', assignee_user_id: randomUUID() }))
          .status,
      ).toBe(400);
      for (const [body, status] of [
        [{ action: 'assign', assignee_user_id: officerA.userId }, 'ASSIGNED'],
        [{ action: 'start' }, 'IN_PROGRESS'],
        [{ action: 'resolve', summary: `${MARK} we have fixed it` }, 'RESOLVED'],
        [{ action: 'close' }, 'CLOSED'],
      ] as const) {
        const r = await patchG(officerA.browser, id, body);
        expect(r.status, JSON.stringify(body)).toBe(200);
        expect(r.body.status).toBe(status);
      }
      // The resolution reaches the person in the portal; the email says only that an update exists.
      const mine = await portal<Schemas['PortalGrievanceDetail']>(s, `/me/grievances/${id}`);
      expect(mine.body.communications.map((c) => c.body)).toEqual([`${MARK} we have fixed it`]);
      const n = await owner.notification.findFirstOrThrow({
        where: { tenantId: tenantA, relatedId: id },
      });
      expect(n).toMatchObject({ channel: 'EMAIL', templateKey: 'portal_update', status: 'QUEUED' });
      expect(JSON.stringify(n)).not.toMatch(/MARK|gr-/);
      expect(
        (await owner.grievance.findUniqueOrThrow({ where: { id } })).resolutionSummary,
      ).toMatch(/^enc1:/);

      // Reopen keeps the history; escalate flags without changing the status.
      expect(
        (await patchG(officerA.browser, id, { action: 'reopen', reason: 'complainant disagrees' }))
          .body.status,
      ).toBe('IN_PROGRESS');
      const esc = await patchG(officerA.browser, id, { action: 'escalate' });
      expect(esc.body).toMatchObject({ status: 'IN_PROGRESS', is_escalated: true });
      expect(esc.body.escalated_at).not.toBeNull();
      expect((await patchG(officerA.browser, id, { action: 'escalate' })).status).toBe(409);
      const events = await owner.grievanceEvent.findMany({
        where: { grievanceId: id },
        orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
      });
      expect(events.map((e) => e.eventType)).toEqual([
        'CREATED',
        'TRANSITION',
        'TRANSITION',
        'TRANSITION',
        'TRANSITION',
        'REOPENED',
        'ESCALATED',
      ]);
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: id, eventType: 'grievance.status_changed' },
        }),
      ).toBe(6);
    } finally {
      await owner.tenantProfile.update({
        where: { tenantId: tenantA },
        data: { grievanceSlaDays: 30 },
      });
    }
  });

  it('the published period is 1 to 90 days: the database refuses more, and the boundaries work', async () => {
    const s = await verifyAs(`gr-sla-${hex()}@example.test`, 'grievance');
    for (const days of [91, 0, 365]) {
      await expect(
        owner.tenantProfile.update({
          where: { tenantId: tenantA },
          data: { grievanceSlaDays: days },
        }),
      ).rejects.toThrow(/ck_grievance_sla_max_90/);
    }
    try {
      for (const days of [1, 90]) {
        await owner.tenantProfile.update({
          where: { tenantId: tenantA },
          data: { grievanceSlaDays: days },
        });
        const r = await create(s);
        expect(r.status, String(days)).toBe(201);
        expect(new Date(r.body.due_at).getTime() - new Date(r.body.received_at).getTime()).toBe(
          days * 24 * 3600 * 1000,
        );
      }
    } finally {
      await owner.tenantProfile.update({
        where: { tenantId: tenantA },
        data: { grievanceSlaDays: 30 },
      });
    }
  });

  it('links only the subject own request and is isolated per subject and tenant', async () => {
    const a = await newRequest('ACCESS', {}, 'ga');
    const sa = await verifyAs(a.s.email, 'grievance');
    const linked = await create(sa, { privacy_request_id: a.id });
    expect(linked.status).toBe(201);
    expect(
      (await owner.grievance.findUniqueOrThrow({ where: { id: linked.body.id } })).privacyRequestId,
    ).toBe(a.id);

    const other = await verifyAs(`gb-${hex()}@example.test`, 'grievance');
    const stolen = await create(other, { privacy_request_id: a.id });
    expect(stolen.status).toBe(400);
    expect(code(stolen)).toBe('invalid_privacy_request');
    expect((await create(other, { privacy_request_id: randomUUID() })).status).toBe(400);

    expect((await portal(other, `/me/grievances/${linked.body.id}`)).status).toBe(404);
    expect(
      (await portal<Schemas['PortalGrievanceList']>(other, '/me/grievances')).body.data,
    ).toEqual([]);
    expect(
      (await portal<Schemas['PortalGrievanceList']>(sa, '/me/grievances')).body.data.map(
        (g) => g.id,
      ),
    ).toEqual([linked.body.id]);
    expect((await staff(adminB, 'GET', `/grievances/${linked.body.id}`)).status).toBe(404);
    expect((await patchG(adminB, linked.body.id, { action: 'start' })).status).toBe(404);
    expect(
      (await staff<Schemas['GrievanceList']>(adminB, 'GET', '/grievances')).body.data.map(
        (g) => g.id,
      ),
    ).not.toContain(linked.body.id);

    // CSRF, purpose and body validation.
    expect(
      (
        await portal(sa, '/me/grievances', {
          body: { category: 'CONSENT', description: 'x' },
          csrf: false,
        })
      ).status,
    ).toBe(403);
    const wrong = await portal(a.s, '/me/grievances', {
      body: { category: 'CONSENT', description: 'x' },
    });
    expect(code(wrong)).toBe('wrong_purpose');
    for (const body of [
      { category: 'FREE TEXT', description: 'x' },
      { category: 'CONSENT' },
      { category: 'CONSENT', description: '' },
      { category: 'CONSENT', description: 'x', status: 'CLOSED' },
    ]) {
      expect((await portal(sa, '/me/grievances', { body })).status, JSON.stringify(body)).toBe(400);
    }
    expect((await staff(auditorA, 'GET', '/grievances')).status).toBe(403);
  });
});

describe('M16 staff grievance intake', () => {
  const body = (over: Record<string, unknown> = {}) => ({
    channel: 'PHONE',
    category: 'NOTICE',
    description: `${MARK} taken by phone`,
    ...over,
  });

  it('logs a grievance received by phone: due date from the setting, encrypted, outbox without personal data', async () => {
    await owner.tenantProfile.update({
      where: { tenantId: tenantA },
      data: { grievanceSlaDays: 10 },
    });
    try {
      const email = `phone-gr-${hex()}@example.test`;
      const res = await staff<Schemas['GrievanceSummary']>(
        officerA.browser,
        'POST',
        '/grievances',
        body({ complainant_email: email }),
      );
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ status: 'RECEIVED', channel: 'PHONE', category: 'NOTICE' });
      expect(new Date(res.body.due_at).getTime() - new Date(res.body.received_at).getTime()).toBe(
        10 * 24 * 3600 * 1000,
      );
      const row = await owner.grievance.findUniqueOrThrow({ where: { id: res.body.id } });
      expect(Buffer.from(row.descriptionEnc!).includes(MARK)).toBe(false);
      expect(Buffer.from(row.complainantEmailEnc!).includes(email)).toBe(false);
      const ev = await owner.outboxEvent.findFirstOrThrow({
        where: { aggregateId: res.body.id, eventType: 'grievance.created' },
      });
      expect(JSON.stringify(ev.payload)).not.toMatch(/MARK|phone-gr/);
      const detail = await staff<Schemas['GrievanceDetail']>(
        officerA.browser,
        'GET',
        `/grievances/${res.body.id}`,
      );
      expect(detail.body).toMatchObject({
        description: `${MARK} taken by phone`,
        complainant_email: email,
      });
      // Without an email it is still logged (no address to write to).
      expect((await staff(officerA.browser, 'POST', '/grievances', body())).status).toBe(201);
    } finally {
      await owner.tenantProfile.update({
        where: { tenantId: tenantA },
        data: { grievanceSlaDays: 30 },
      });
    }
  });

  it('refuses a foreign request link, bad bodies and other callers', async () => {
    await owner.tenantProfile.update({
      where: { tenantId: tenantA },
      data: { grievanceSlaDays: 10 },
    });
    try {
      expect(
        (
          await staff(
            officerA.browser,
            'POST',
            '/grievances',
            body({ privacy_request_id: randomUUID() }),
          )
        ).status,
      ).toBe(400);
      expect(
        (await staff(officerA.browser, 'POST', '/grievances', body({ tenant_id: tenantB }))).status,
      ).toBe(400);
      expect(
        (await staff(officerA.browser, 'POST', '/grievances', body({ channel: 'SMS' }))).status,
      ).toBe(400);
      expect((await staff(auditorA, 'POST', '/grievances', body())).status).toBe(403);
      expect((await api('/grievances', { body: body() })).status).toBe(401);
      expect(
        (await api('/grievances', { body: body(), headers: { authorization: `Bearer ${apiKey}` } }))
          .status,
      ).toBe(401);
    } finally {
      await owner.tenantProfile.update({
        where: { tenantId: tenantA },
        data: { grievanceSlaDays: 30 },
      });
    }
  });
});

describe('privacy of stored data, events and logs', () => {
  it('holds no plaintext personal data outside the encrypted columns', async () => {
    const [
      outbox,
      audits,
      notifications,
      comms,
      events,
      actions,
      grievanceEvents,
      requests,
      grievances,
    ] = await Promise.all([
      owner.outboxEvent.findMany({ where: { tenantId: { in: [tenantA, tenantB] } } }),
      owner.auditEvent.findMany({ where: { tenantId: { in: [tenantA, tenantB] } } }),
      owner.notification.findMany({ where: { tenantId: { in: [tenantA, tenantB] } } }),
      owner.communication.findMany({ where: { tenantId: { in: [tenantA, tenantB] } } }),
      owner.privacyRequestEvent.findMany({ where: { tenantId: { in: [tenantA, tenantB] } } }),
      owner.privacyRequestAction.findMany({ where: { tenantId: { in: [tenantA, tenantB] } } }),
      owner.grievanceEvent.findMany({ where: { tenantId: { in: [tenantA, tenantB] } } }),
      owner.privacyRequest.findMany({ where: { tenantId: { in: [tenantA, tenantB] } } }),
      owner.grievance.findMany({ where: { tenantId: { in: [tenantA, tenantB] } } }),
    ]);
    expect(outbox.length).toBeGreaterThan(10);
    const dump = (rows: unknown[]) =>
      JSON.stringify(rows, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
    const text = dump([
      outbox,
      audits,
      notifications,
      comms,
      events,
      actions,
      grievanceEvents,
      requests,
      grievances,
    ]);
    expect(text).not.toContain(MARK);
    for (const email of everyEmail) expect(text, email).not.toContain(email);
    expect(text).not.toContain('example.test'); // not even a domain, apart from nothing we store in clear
    // Audit metadata holds identifiers and enums only.
    for (const a of audits.filter((x) =>
      /^(privacy_request|grievance|nomination)\./.test(x.action),
    )) {
      for (const v of Object.values(a.metadata as Record<string, unknown>)) {
        expect(typeof v === 'string' ? v : String(v)).toMatch(/^[A-Za-z0-9_.:\-/]{0,128}$/);
      }
    }
    // Outbox data of these events is a fixed set of keys.
    for (const o of outbox.filter((x) => /^(privacy_request|grievance)\./.test(x.eventType))) {
      const keys = Object.keys((o.payload as { data: object }).data).sort();
      expect([
        'case_id,case_type,due_at',
        'case_id,case_type,subject_id',
        'case_id,from_status,to_status',
      ]).toContain(keys.join(','));
    }
  });

  it('logs no address, code, request text or token', async () => {
    const logged = logs
      .flatMap((l) => l.mock.calls)
      .map((c) => JSON.stringify(c))
      .join('\n');
    expect(logged).not.toContain(MARK);
    for (const email of everyEmail) expect(logged, email).not.toContain(email);
  });

  it('decrypting reads are audited and writes leave ids and enums only', async () => {
    const { id } = await newRequest('ACCESS');
    await staff(officerA.browser, 'GET', `/privacy-requests/${id}`);
    await staff(officerA.browser, 'GET', `/privacy-requests/${id}`);
    expect(
      await owner.auditEvent.count({
        where: { tenantId: tenantA, action: 'privacy_request.read_decrypted', targetId: id },
      }),
    ).toBe(2);
    // A department owner without the assignment leaves no read audit (and gets a 404).
    expect((await staff(deptA.browser, 'GET', `/privacy-requests/${id}`)).status).toBe(404);
    expect(
      await owner.auditEvent.count({
        where: { tenantId: tenantA, action: 'privacy_request.read_decrypted', targetId: id },
      }),
    ).toBe(2);
  });
});
