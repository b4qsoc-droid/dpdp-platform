/**
 * M10 against real Better Auth, Postgres (RLS, hash-chain and state triggers) and Redis:
 * GET /sdk/config, POST /consent/events, POST /consent/withdraw, POST /processing/validate,
 * legacy import and the ledger read routes. Every identity, host and subject reference is synthetic.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { AuthServer } from '@dpdp/auth';
import { LookupHasher } from '@dpdp/crypto';
import {
  seedApplication,
  seedMembership,
  seedSubscription,
  seedTenant,
  type OwnerClient,
} from '@dpdp/database/test-support';
import type { Schemas } from '@dpdp/shared-types';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  Browser,
  enrollMfa,
  ownerClient,
  selectTenant,
  signUpVerifiedAndSignIn,
  uniqueEmail,
} from '../../auth/test/support/helpers.js';
import { signSdkToken } from '../src/sdk-token.js';
import { approveLanguagesForTest, enableLanguagesForTest } from './support/locales.js';
import { FakeVerifier, createConsentTestServer } from './support/server.js';
import { signSubjectToken } from './support/subject-token.js';

type Err = Schemas['ErrorEnvelope'];
interface Actor {
  browser: Browser;
  userId: string;
}
interface Purpose {
  id: string;
  version_id: string;
}

const SITE = 'https://shop.example.test';
const hex = (n = 8) => randomBytes(n).toString('hex');
const idem = () => `idem_${hex()}`;
const nonce = () => `n_${hex(12)}`;
const code = (res: { body: unknown }) => (res.body as Err).error.code;

let server: AuthServer;
let owner: OwnerClient;
let hasher: LookupHasher;
let tenantA: string;
let tenantB: string;
let adminA: Actor;
let officerA: Actor;
let officer2A: Actor;
let consultantA: Actor;
let adminB: Actor;
let app: { id: string; siteKey: string };
let appB: { id: string; siteKey: string };
let pA: Purpose;
let pB: Purpose;
let pC: Purpose;
let pReq: Purpose;
let pLegit: Purpose;
let pOutside: Purpose;
let noticeId: string;
let nv1: string;
let serverKey: string;
let readOnlyKey: string;
let noScopeKey: string;
let keyB: string;
const logs = ['log', 'info', 'warn', 'error', 'debug'].map((m) =>
  vi.spyOn(console, m as 'log').mockImplementation(() => undefined),
);

async function newUser(label: string): Promise<Actor> {
  const browser = new Browser(server);
  const userId = await signUpVerifiedAndSignIn(browser, uniqueEmail(label));
  await enrollMfa(browser);
  return { browser, userId };
}
const call = <T = unknown>(actor: Actor, method: string, path: string, body?: unknown) =>
  actor.browser.json<T>(`/api/v1${path}`, { method, ...(body === undefined ? {} : { body }) });

const site = <T = unknown>(
  path: string,
  o: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    origin?: string;
    key?: string;
    browser?: Browser;
  } = {},
) =>
  (o.browser ?? new Browser(server)).json<T>(`/api/v1${path}`, {
    method: o.method ?? (o.body === undefined ? 'GET' : 'POST'),
    ...(o.body === undefined ? {} : { body: o.body }),
    headers: { 'x-site-key': o.key ?? app.siteKey, ...o.headers },
    origin: o.origin ?? SITE,
  });
const api = <T = unknown>(
  secret: string,
  path: string,
  o: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
) =>
  new Browser(server).json<T>(`/api/v1${path}`, {
    method: o.method ?? (o.body === undefined ? 'GET' : 'POST'),
    ...(o.body === undefined ? {} : { body: o.body }),
    headers: { authorization: `Bearer ${secret}`, ...o.headers },
    origin: null,
  });

const sdkConfig = (subject?: string, locale?: string) =>
  site<Schemas['SdkConfig']>(`/sdk/config${locale ? `?locale=${locale}` : ''}`, {
    ...(subject ? { headers: { 'x-subject-ref': subject } } : {}),
  });
const decisions = (...d: [Purpose, 'GRANTED' | 'DECLINED'][]) =>
  d.map(([p, decision]) => ({ purpose_version_id: p.version_id, decision }));
const noticeOf = (token: string) =>
  (
    JSON.parse(Buffer.from(token.split('.')[0]!, 'base64url').toString()) as {
      notice_version_id: string;
    }
  ).notice_version_id;
const eventBody = (
  subject: string,
  token: string | undefined,
  ds: ReturnType<typeof decisions>,
  over: Record<string, unknown> = {},
) => ({
  subject_ref: subject,
  notice_version_id: token ? noticeOf(token) : nv1,
  occurred_at: new Date().toISOString(),
  nonce: nonce(),
  decisions: ds,
  ...(token ? { sdk_token: token } : {}),
  ...over,
});
const postEvents = (body: unknown, key: string, headers: Record<string, string> = {}) =>
  site<Schemas['ConsentReceipt']>('/consent/events', {
    body,
    headers: { 'idempotency-key': key, ...headers },
  });
const newSubject = () => `subject-${hex()}`;
const tokenFor = async (subject?: string) => (await sdkConfig(subject)).body.sdk_token!;

// B5: the client's backend signs a subject token; the site key alone cannot withdraw.
let signing: { id: string; kid: string; secret: string };
const subjectToken = (
  subject: string,
  over: Partial<Parameters<typeof signSubjectToken>[0]> = {},
) =>
  signSubjectToken({
    secret: signing.secret,
    kid: signing.kid,
    tenantId: tenantA,
    applicationId: app.id,
    subject,
    ...over,
  });
const siteWithdraw = async (
  subject: string,
  body: Record<string, unknown> = {},
  token: string | null = subjectToken(subject),
) =>
  site<Schemas['ConsentReceipt']>('/consent/withdraw', {
    // The sdk_token still binds the request to the application and origin.
    body: { purpose_id: pA.id, sdk_token: await tokenFor(), ...body },
    headers: {
      'idempotency-key': idem(),
      ...(token === null ? {} : { 'x-subject-token': token }),
    },
  });
const grantA = async (who: string) =>
  expect(
    (await postEvents(eventBody(who, await tokenFor(who), decisions([pA, 'GRANTED'])), idem()))
      .status,
  ).toBe(201);
async function createSecret(actor: Actor, appId: string) {
  const res = await call<Schemas['SubjectSigningSecretCreated']>(
    actor,
    'POST',
    `/applications/${appId}/subject-signing-secrets`,
    {},
  );
  expect(res.status).toBe(201);
  return res.body;
}

async function approvedPurpose(key: string, over: Record<string, unknown> = {}): Promise<Purpose> {
  const el = await owner.dataElement.findFirstOrThrow({
    where: { tenantId: tenantA, name: 'Email address' },
  });
  const p = await call<Schemas['PurposeCreated']>(officerA, 'POST', '/purposes', {
    key,
    name: key,
    description: `Purpose ${key}.`,
    lawful_ground: 'CONSENT',
    data_element_ids: [el.id],
    ...over,
  });
  expect(p.status, key).toBe(201);
  await call(officerA, 'POST', `/purpose-versions/${p.body.version_id}/submit`);
  const ok = await call(officer2A, 'POST', `/purpose-versions/${p.body.version_id}/approve`);
  expect(ok.status, key).toBe(200);
  return { id: p.body.id, version_id: p.body.version_id };
}

const content = {
  sections: [
    {
      heading: 'How we use your data',
      paragraphs: ['We use your email address to send product updates.'],
      links: [
        { label: 'Withdraw consent', href: '/privacy/withdraw', kind: 'WITHDRAWAL' },
        { label: 'Your rights', href: 'https://www.example.test/rights', kind: 'RIGHTS' },
      ],
    },
  ],
};
async function publishVersion(
  notice: string,
  locale: string,
  links: Purpose[],
  required: Purpose[],
) {
  const v = await call<Schemas['NoticeVersionSummary']>(
    officerA,
    'POST',
    `/notices/${notice}/versions`,
    {
      locale,
      title: `Privacy notice ${locale}`,
      content,
      purposes: [
        ...links.map((p, i) => ({
          purpose_version_id: p.version_id,
          is_optional: true,
          display_order: i,
        })),
        ...required.map((p, i) => ({
          purpose_version_id: p.version_id,
          is_optional: false,
          display_order: 10 + i,
        })),
      ],
    },
  );
  expect(v.status).toBe(201);
  expect((await call(officerA, 'POST', `/notice-versions/${v.body.id}/approve`)).status).toBe(200);
  const pub = await call(officerA, 'POST', `/notices/${notice}/publish`, {
    notice_version_id: v.body.id,
  });
  expect(pub.status).toBe(200);
  return v.body.id;
}
async function makeKey(actor: Actor, appId: string, scopes: string[]) {
  const res = await call<Schemas['ApiKeyCreated']>(
    actor,
    'POST',
    `/applications/${appId}/api-keys`,
    {
      name: 'Backend',
      scopes,
    },
  );
  expect(res.status).toBe(201);
  return res.body.secret;
}

beforeAll(async () => {
  server = createConsentTestServer(new FakeVerifier());
  owner = ownerClient();
  hasher = LookupHasher.fromEnv({ LOOKUP_HMAC_KEY: server.env.LOOKUP_HMAC_KEY });
  adminA = await newUser('m10-admin-a');
  officerA = await newUser('m10-officer-a');
  officer2A = await newUser('m10-officer2-a');
  consultantA = await newUser('m10-consultant-a');
  adminB = await newUser('m10-admin-b');
  tenantA = (await seedTenant(owner, adminA.userId)).id;
  tenantB = (await seedTenant(owner, adminB.userId)).id;
  approveLanguagesForTest('hi-IN');
  await enableLanguagesForTest(owner, tenantA, adminA.userId, ['hi-IN']);
  for (const t of [tenantA, tenantB]) {
    await seedSubscription(owner, t, ['module.consent', 'module.notices']);
  }
  await seedMembership(owner, tenantA, adminA.userId, 'CLIENT_ADMIN');
  await seedMembership(owner, tenantA, officerA.userId, 'PRIVACY_OFFICER');
  await seedMembership(owner, tenantA, officer2A.userId, 'PRIVACY_OFFICER');
  await seedMembership(owner, tenantA, consultantA.userId, 'CONSULTANT');
  await seedMembership(owner, tenantB, adminB.userId, 'CLIENT_ADMIN');
  for (const [a, t] of [
    [adminA, tenantA],
    [officerA, tenantA],
    [officer2A, tenantA],
    [consultantA, tenantA],
    [adminB, tenantB],
  ] as const) {
    expect((await selectTenant(a.browser, t)).status).toBe(200);
  }

  expect((await call(officerA, 'POST', '/data-elements', { name: 'Email address' })).status).toBe(
    201,
  );
  pA = await approvedPurpose('newsletter_a');
  pB = await approvedPurpose('research_b');
  pC = await approvedPurpose('offers_c');
  pReq = await approvedPurpose('terms_required');
  pOutside = await approvedPurpose('not_in_notice');
  pLegit = await approvedPurpose('legal_duty', {
    lawful_ground: 'LEGITIMATE_USE',
    legitimate_use_clause: 'S7_F',
    ground_rationale: 'Synthetic rationale for tests.',
  });

  app = await seedApplication(owner, tenantA, adminA.userId, 'shop.example.test');
  appB = await seedApplication(owner, tenantB, adminB.userId, 'other.example.test');
  const notice = await call<Schemas['CreatedResource']>(officerA, 'POST', '/notices', {
    name: 'Website notice',
    channel: 'WEB',
    application_id: app.id,
  });
  noticeId = notice.body.id;
  nv1 = await publishVersion(noticeId, 'en-IN', [pA, pB, pC], [pReq]);

  serverKey = await makeKey(adminA, app.id, ['consent:read', 'consent:write']);
  readOnlyKey = await makeKey(adminA, app.id, ['consent:read']);
  noScopeKey = await makeKey(adminA, app.id, ['notices:read']);
  keyB = await makeKey(adminB, appB.id, ['consent:read', 'consent:write']);
  signing = await createSecret(adminA, app.id);
});

afterAll(async () => {
  await server.close();
  await owner.$disconnect();
});

// =================================================================================================
describe('GET /sdk/config', () => {
  it('returns the published notice, approved purposes, a bound token and short cache headers', async () => {
    const res = await server.handle(
      new Request(new URL('/api/v1/sdk/config', server.env.BETTER_AUTH_URL), {
        headers: { 'x-site-key': app.siteKey, origin: SITE, 'x-forwarded-for': '10.9.9.9' },
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, max-age=60');
    expect(res.headers.get('vary')).toContain('Origin');
    const body = (await res.json()) as Schemas['SdkConfig'];
    expect(body.application_id).toBe(app.id);
    expect(body.notice_version_id).toBe(nv1);
    expect(body.locale).toBe('en-IN');
    expect(body.notice_url).toBeNull();
    expect(body.cookie_categories).toEqual([]);
    const byId = new Map(body.purposes.map((p) => [p.purpose_version_id, p]));
    expect(byId.get(pReq.version_id)?.required).toBe(true);
    expect(byId.get(pA.version_id)?.required).toBe(false);
    expect(body.purposes).toHaveLength(4);
    expect(body.purposes.some((p) => p.purpose_version_id === pOutside.version_id)).toBe(false);
    const expires = new Date(body.sdk_token_expires_at!).getTime();
    expect(expires - Date.now()).toBeLessThanOrEqual(15 * 60 * 1000);
    expect(expires - Date.now()).toBeGreaterThan(14 * 60 * 1000);
    // The token carries identifiers and hashes only.
    const claims = JSON.parse(Buffer.from(body.sdk_token!.split('.')[0]!, 'base64url').toString());
    expect(Object.keys(claims).sort()).toEqual(
      ['application_id', 'exp', 'jti', 'notice_version_id', 'origin', 'sub', 'tenant_id'].sort(),
    );
  });

  it('refuses unknown keys, unverified origins, other tenants, bad input and a missing notice', async () => {
    expect((await site('/sdk/config', { key: 'sk_unknown' })).status).toBe(401);
    expect((await new Browser(server).json('/api/v1/sdk/config')).status).toBe(401);
    const evil = await site('/sdk/config', { origin: 'https://evil.example.test' });
    expect(evil.status).toBe(403);
    expect(code(evil)).toBe('origin_not_verified');
    // Tenant B's origin with tenant A's site key, and the reverse.
    expect((await site('/sdk/config', { origin: 'https://other.example.test' })).status).toBe(403);
    expect((await site('/sdk/config', { key: appB.siteKey, origin: SITE })).status).toBe(403);
    expect((await sdkConfig(undefined, 'not a locale!')).status).toBe(400);
    // B has no published notice: 404, and nothing of A leaks.
    const none = await site('/sdk/config', {
      key: appB.siteKey,
      origin: 'https://other.example.test',
    });
    expect(none.status).toBe(404);
    expect(code(none)).toBe('no_published_notice');
    // Server keys are not site keys.
    expect((await api(serverKey, '/sdk/config')).status).toBe(401);
  });
});

// =================================================================================================
describe('POST /consent/events, withdraw and validate (T05)', () => {
  const subject = newSubject();
  const key = idem();
  let receipt: Schemas['ConsentReceipt'];
  let token: string;

  it('T05: grant A and required, decline B in one request: 3 events, 1 receipt, 3 outbox rows', async () => {
    token = await tokenFor(subject);
    const body = eventBody(
      subject,
      token,
      decisions([pA, 'GRANTED'], [pReq, 'GRANTED'], [pB, 'DECLINED']),
    );
    const res = await postEvents(body, key);
    expect(res.status).toBe(201);
    receipt = res.body;
    expect(receipt.notice_version_id).toBe(nv1);
    expect(receipt.decisions).toEqual([
      { purpose_key: 'newsletter_a', purpose_version: 1, decision: 'GRANTED' },
      { purpose_key: 'terms_required', purpose_version: 1, decision: 'GRANTED' },
      { purpose_key: 'research_b', purpose_version: 1, decision: 'DECLINED' },
    ]);

    const events = await owner.consentEvent.findMany({
      where: { subjectId: receipt.subject_id },
      orderBy: { seq: 'asc' },
    });
    expect(events.map((e) => e.decision)).toEqual(['GRANTED', 'GRANTED', 'DECLINED']);
    expect(events.map((e) => Number(e.seq))).toEqual([1, 2, 3]);
    for (const e of events) {
      expect(e.receiptId).toBe(receipt.receipt_id);
      expect(e.source).toBe('WEB_SDK');
      expect(e.actorType).toBe('WEB_SDK');
      expect(e.noticeVersionId).toBe(nv1);
      expect(e.applicationId).toBe(app.id);
      expect(e.idempotencyKey).toMatch(/^[0-9a-f]{64}$/);
      expect(e.hash).toMatch(/^[0-9a-f]{64}$/);
      expect(e.ipHash).toMatch(/^[0-9a-f]{64}$/);
      expect(e.userAgentHash).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(new Set(events.map((e) => e.idempotencyKey)).size).toBe(3);
    const receipts = await owner.consentReceipt.findMany({
      where: { subjectId: receipt.subject_id },
    });
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.receiptNumber).toMatch(/^CR-\d{8}-[0-9A-F]{12}$/);
    expect(receipts[0]!.receiptHash).toMatch(/^[0-9a-f]{64}$/);

    const sub = await owner.subject.findUniqueOrThrow({ where: { id: receipt.subject_id } });
    expect(sub.refType).toBe('CLIENT_REF');
    expect(sub.refHash).toBe(hasher.hash('subject_ref', `CLIENT_REF:${subject}`));

    const states = await owner.consentState.findMany({ where: { subjectId: receipt.subject_id } });
    expect(Object.fromEntries(states.map((s) => [s.purposeId, s.decision]))).toEqual({
      [pA.id]: 'GRANTED',
      [pReq.id]: 'GRANTED',
      [pB.id]: 'DECLINED',
    });

    const outbox = await owner.outboxEvent.findMany({
      where: { tenantId: tenantA, aggregateId: { in: events.map((e) => e.id) } },
    });
    expect(outbox.map((o) => o.eventType).sort()).toEqual(
      ['consent.declined', 'consent.granted', 'consent.granted'].sort(),
    );
    for (const o of outbox) {
      const p = o.payload as {
        version: number;
        actor: { type: string };
        subject_ref: string;
        data: Record<string, unknown>;
      };
      expect(p.version).toBe(1);
      expect(p.subject_ref).toBe(receipt.subject_id);
      expect(Object.keys(p.data).sort()).toEqual([
        'application_id',
        'consent_event_id',
        'notice_version_id',
        'purpose_id',
        'purpose_version_id',
      ]);
      const text = JSON.stringify(o);
      expect(text).not.toContain(subject);
      expect(text).not.toContain(key);
    }
  });

  it('replays the same request: same receipt, 200, nothing new written', async () => {
    const before = await owner.consentEvent.count({ where: { tenantId: tenantA } });
    const outboxBefore = await owner.outboxEvent.count({ where: { tenantId: tenantA } });
    const body = eventBody(
      subject,
      token,
      decisions([pA, 'GRANTED'], [pReq, 'GRANTED'], [pB, 'DECLINED']),
    );
    // Same nonce is not needed for a retry with the same body: send the original request bytes again.
    const first = await owner.consentReceipt.findUniqueOrThrow({
      where: { id: receipt.receipt_id },
    });
    const again = await postEvents(
      { ...body, nonce: first.id.replaceAll('-', '').slice(0, 20) },
      key,
    );
    expect(again.status).toBe(200);
    expect(again.body).toEqual(receipt);
    expect(await owner.consentEvent.count({ where: { tenantId: tenantA } })).toBe(before);
    expect(await owner.outboxEvent.count({ where: { tenantId: tenantA } })).toBe(outboxBefore);
    expect(await owner.consentReceipt.count({ where: { subjectId: receipt.subject_id } })).toBe(1);
  });

  it('refuses a reused Idempotency-Key for different decisions, or only partly overlapping ones', async () => {
    const changed = await postEvents(
      eventBody(subject, token, decisions([pA, 'DECLINED'], [pReq, 'GRANTED'], [pB, 'DECLINED'])),
      key,
    );
    expect(changed.status).toBe(409);
    expect(code(changed)).toBe('idempotency_key_reused');
    const partial = await postEvents(
      eventBody(subject, token, decisions([pA, 'GRANTED'], [pC, 'GRANTED'])),
      key,
    );
    expect(partial.status).toBe(409);
    expect(code(partial)).toBe('idempotency_partial_overlap');
    const otherSubject = newSubject();
    const stolen = await postEvents(
      eventBody(
        otherSubject,
        await tokenFor(otherSubject),
        decisions([pA, 'GRANTED'], [pReq, 'GRANTED'], [pB, 'DECLINED']),
      ),
      key,
    );
    expect(stolen.status).toBe(409);
    expect(await owner.consentEvent.count({ where: { subjectId: receipt.subject_id } })).toBe(3);
  });

  it('single-use nonce: a different body with the same nonce is 409; a failed request frees it', async () => {
    const s = newSubject();
    const t = await tokenFor(s);
    const n = nonce();
    const ok = await postEvents(
      eventBody(s, t, decisions([pReq, 'GRANTED']), { nonce: n }),
      idem(),
    );
    expect(ok.status).toBe(201);
    const reuse = await postEvents(
      eventBody(s, t, decisions([pReq, 'GRANTED'], [pA, 'GRANTED']), { nonce: n }),
      idem(),
    );
    expect(reuse.status).toBe(409);
    expect(code(reuse)).toBe('nonce_reused');

    const n2 = nonce();
    const key2 = idem();
    const bad = await postEvents(
      eventBody(s, t, decisions([pReq, 'DECLINED']), { nonce: n2 }),
      key2,
    );
    expect(bad.status).toBe(400);
    const fixed = await postEvents(
      eventBody(s, t, decisions([pReq, 'GRANTED']), { nonce: n2 }),
      key2,
    );
    expect(fixed.status).toBe(201);
  });

  it('withdraw A: receipt + event + outbox, and validate flips to DENY at once', async () => {
    const allow = await api<Schemas['ProcessingDecision']>(serverKey, '/processing/validate', {
      body: { application_id: app.id, subject_ref: subject, purpose_id: pA.id },
    });
    expect(allow.body).toMatchObject({ decision: 'ALLOW', reason: 'CONSENT_GRANTED' });

    const wKey = idem();
    const wToken = await tokenFor(subject);
    const w = await site<Schemas['ConsentReceipt']>('/consent/withdraw', {
      body: { purpose_id: pA.id, sdk_token: wToken },
      headers: { 'idempotency-key': wKey, 'x-subject-token': subjectToken(subject) },
    });
    expect(w.status).toBe(201);
    expect(w.body.subject_id).toBe(receipt.subject_id);
    expect(w.body.decisions).toEqual([
      { purpose_key: 'newsletter_a', purpose_version: 1, decision: 'WITHDRAWN' },
    ]);

    const deny = await api<Schemas['ProcessingDecision']>(serverKey, '/processing/validate', {
      body: { application_id: app.id, subject_ref: subject, purpose_id: pA.id },
    });
    expect(deny.body).toMatchObject({ decision: 'DENY', reason: 'CONSENT_WITHDRAWN' });
    const state = await owner.consentState.findFirstOrThrow({
      where: { subjectId: receipt.subject_id, purposeId: pA.id },
    });
    expect(state.decision).toBe('WITHDRAWN');
    const outbox = await owner.outboxEvent.findMany({
      where: { tenantId: tenantA, eventType: 'consent.withdrawn' },
    });
    expect(outbox.map((o) => (o.payload as { subject_ref: string }).subject_ref)).toContain(
      receipt.subject_id,
    );

    // Retry with the same key: original receipt, no second event.
    const count = await owner.consentEvent.count({ where: { subjectId: receipt.subject_id } });
    const retry = await site<Schemas['ConsentReceipt']>('/consent/withdraw', {
      body: { purpose_id: pA.id, sdk_token: wToken },
      headers: { 'idempotency-key': wKey, 'x-subject-token': subjectToken(subject) },
    });
    expect(retry.status).toBe(200);
    expect(retry.body).toEqual(w.body);
    expect(await owner.consentEvent.count({ where: { subjectId: receipt.subject_id } })).toBe(
      count,
    );

    // A new withdrawal of the same purpose, or of one that was only declined or never given: 409.
    for (const p of [pA, pB, pC]) {
      const again = await site('/consent/withdraw', {
        body: { purpose_id: p.id, sdk_token: wToken },
        headers: { 'idempotency-key': idem(), 'x-subject-token': subjectToken(subject) },
      });
      expect(again.status, p.id).toBe(409);
      expect(code(again)).toBe('no_active_consent');
    }
    // The same key for another purpose is not a replay.
    const reused = await site('/consent/withdraw', {
      body: { purpose_id: pReq.id, sdk_token: wToken },
      headers: { 'idempotency-key': wKey, 'x-subject-token': subjectToken(subject) },
    });
    expect(reused.status).toBe(201); // different purpose version => different hashed key
  });

  it('validate: declined, never asked, unknown subject, legitimate use, retired and unapproved purposes', async () => {
    const v = (purpose: string, ref = subject, key = serverKey) =>
      api<Schemas['ProcessingDecision']>(key, '/processing/validate', {
        body: { application_id: app.id, subject_ref: ref, purpose_id: purpose },
      });
    expect((await v(pB.id)).body).toMatchObject({ decision: 'DENY', reason: 'CONSENT_DECLINED' });
    expect((await v(pC.id)).body).toMatchObject({ decision: 'DENY', reason: 'NO_CONSENT' });
    expect((await v(pA.id, 'nobody-here')).body).toMatchObject({
      decision: 'DENY',
      reason: 'NO_CONSENT',
    });
    expect((await v(pLegit.id, 'nobody-here')).body).toMatchObject({
      decision: 'ALLOW',
      reason: 'LEGITIMATE_USE_APPROVED',
    });
    // A purpose with no approved version needs a person to look at it.
    const draft = await call<Schemas['PurposeCreated']>(officerA, 'POST', '/purposes', {
      key: 'draft_only',
      name: 'Draft only',
      description: 'Not approved.',
      lawful_ground: 'CONSENT',
      data_element_ids: [
        (await owner.dataElement.findFirstOrThrow({ where: { tenantId: tenantA } })).id,
      ],
    });
    expect((await v(draft.body.id)).body).toMatchObject({ decision: 'REVIEW' });
    const retired = await approvedPurpose('retired_one');
    expect((await call(officerA, 'POST', `/purposes/${retired.id}/retire`)).status).toBe(200);
    expect((await v(retired.id)).body).toMatchObject({
      decision: 'DENY',
      reason: 'PURPOSE_RETIRED',
    });
    expect((await v(randomUUID())).status).toBe(404);

    const res = await v(pB.id);
    const row = await owner.processingDecision.findUniqueOrThrow({
      where: { id: res.body.decision_id },
    });
    expect(row).toMatchObject({
      tenantId: tenantA,
      applicationId: app.id,
      result: 'DENY',
      reasonCode: 'CONSENT_DECLINED',
    });
    expect(row.subjectId).toBe(receipt.subject_id);
    expect(row.apiKeyId).not.toBeNull();
    expect(JSON.stringify(row)).not.toContain(subject);
  });

  it('T04: consent under V1 stays on V1 after V2 is published', async () => {
    const v2 = await publishVersion(noticeId, 'en-IN', [pA, pB, pC], [pReq]);
    expect((await sdkConfig()).body.notice_version_id).toBe(v2);
    const r = await call<Schemas['ConsentReceiptDetail']>(
      officerA,
      'GET',
      `/consent/receipts/${receipt.receipt_id}`,
    );
    expect(r.status).toBe(200);
    expect(r.body.notice_version_id).toBe(nv1);
    expect(r.body.source).toBe('WEB_SDK');
    const events = await call<Schemas['ConsentLedgerEventPage']>(
      officerA,
      'GET',
      `/consent/subjects/${receipt.subject_id}/events`,
    );
    for (const e of events.body.data.filter((x) => x.receipt_id === receipt.receipt_id)) {
      expect(e.notice_version_id).toBe(nv1);
    }
    // A visitor who loaded V1 can still submit it with the token they hold (within 15 minutes).
    const s = newSubject();
    const late = await postEvents(
      eventBody(s, await tokenForVersion(s, nv1), decisions([pReq, 'GRANTED'])),
      idem(),
    );
    expect(late.status).toBe(201);
    expect(late.body.notice_version_id).toBe(nv1);
  });

  it('keeps the ledger chain intact and the raw idempotency key and subject_ref out of every row and log', async () => {
    const subjects = await owner.subject.findMany({ where: { tenantId: tenantA } });
    for (const s of subjects) {
      const [row] = await owner.$queryRaw<{ ok: boolean; checked: bigint }[]>`
        SELECT * FROM app_verify_consent_chain(${tenantA}::uuid, ${s.id}::uuid)`;
      expect(row?.ok, s.id).toBe(true);
    }
    const needles = [subject, key, 'nobody-here'];
    for (const table of [
      'consent_events',
      'consent_receipts',
      'subjects',
      'consent_states',
      'processing_decisions',
      'outbox_events',
      'audit_events',
    ]) {
      const rows = await owner.$queryRawUnsafe<{ r: string }[]>(
        `SELECT t::text AS r FROM ${table} t`,
      );
      const blob = rows.map((r) => r.r).join('\n');
      for (const n of needles) expect(blob, table).not.toContain(n);
    }
    const logged = logs
      .flatMap((l) => l.mock.calls)
      .map((c) => JSON.stringify(c))
      .join('\n');
    for (const n of needles) expect(logged).not.toContain(n);
  });
});

/** A token for a given (possibly superseded) notice version, as GET /sdk/config issued it earlier. */
async function tokenForVersion(subject: string, noticeVersionId: string) {
  return signSdkToken(hasher, {
    application_id: app.id,
    tenant_id: tenantA,
    origin: SITE,
    notice_version_id: noticeVersionId,
    sub: hasher.hash('subject_ref', `CLIENT_REF:${subject}`),
  }).token;
}

// =================================================================================================
describe('denied paths', () => {
  const s = newSubject();
  const valid = async (over: Record<string, unknown> = {}) =>
    eventBody(s, await tokenFor(s), decisions([pReq, 'GRANTED']), over);

  it('rejects a missing, expired, tampered or foreign sdk_token and a wrong notice version', async () => {
    const body = await valid();
    expect((await postEvents({ ...body, sdk_token: undefined }, idem())).status).toBe(401);
    const expired = signSdkToken(
      hasher,
      {
        application_id: app.id,
        tenant_id: tenantA,
        origin: SITE,
        notice_version_id: nv1,
        sub: null,
      },
      Date.now() - 16 * 60 * 1000,
    ).token;
    expect((await postEvents({ ...body, sdk_token: expired }, idem())).status).toBe(401);
    const [claims, sig] = body.sdk_token!.split('.') as [string, string];
    const forged = Buffer.from(
      JSON.stringify({
        ...JSON.parse(Buffer.from(claims, 'base64url').toString()),
        origin: 'https://evil.example.test',
      }),
    ).toString('base64url');
    expect((await postEvents({ ...body, sdk_token: `${forged}.${sig}` }, idem())).status).toBe(401);
    expect(
      (
        await postEvents(
          { ...body, sdk_token: `${claims}.${sig.replace(/.$/, sig.endsWith('0') ? '1' : '0')}` },
          idem(),
        )
      ).status,
    ).toBe(401);
    // Validly signed, but for tenant B's application, or another origin.
    const foreign = signSdkToken(hasher, {
      application_id: appB.id,
      tenant_id: tenantB,
      origin: 'https://other.example.test',
      notice_version_id: nv1,
      sub: null,
    }).token;
    const f = await postEvents({ ...body, sdk_token: foreign }, idem());
    expect(f.status).toBe(403);
    expect(code(f)).toBe('sdk_token_mismatch');
    const wrongOrigin = signSdkToken(hasher, {
      application_id: app.id,
      tenant_id: tenantA,
      origin: 'https://evil.example.test',
      notice_version_id: nv1,
      sub: null,
    }).token;
    expect((await postEvents({ ...body, sdk_token: wrongOrigin }, idem())).status).toBe(403);
    const other = await postEvents({ ...body, notice_version_id: randomUUID() }, idem());
    expect(code(other)).toBe('notice_version_mismatch');
    // A token bound to another subject cannot be used for this one.
    const bound = await tokenFor('someone-else-entirely');
    const mismatch = await postEvents({ ...body, sdk_token: bound }, idem());
    expect(mismatch.status).toBe(403);
    expect(code(mismatch)).toBe('subject_mismatch');
  });

  it('rejects unverified origins, missing or ambiguous credentials and a bad Idempotency-Key', async () => {
    const body = await valid();
    const headers = { 'idempotency-key': idem() };
    expect(
      (await site('/consent/events', { body, headers, origin: 'https://evil.example.test' }))
        .status,
    ).toBe(403);
    expect(
      (await new Browser(server).json('/api/v1/consent/events', { body, headers })).status,
    ).toBe(401);
    const both = await new Browser(server).json('/api/v1/consent/events', {
      body,
      headers: { ...headers, 'x-site-key': app.siteKey, authorization: `Bearer ${serverKey}` },
      origin: SITE,
    });
    expect(both.status).toBe(400);
    expect(code(both)).toBe('ambiguous_credentials');
    expect(code(await site('/consent/events', { body }))).toBe('invalid_idempotency_key');
    expect(code(await postEvents(body, 'short'))).toBe('invalid_idempotency_key');
    // Tenant B's origin and site key cannot reach tenant A's notice.
    const b = await site('/consent/events', {
      key: appB.siteKey,
      origin: 'https://other.example.test',
      body,
      headers,
    });
    expect(b.status).toBe(403);
  });

  it('validates the body: required purposes, notice membership, duplicates, future time, extra fields', async () => {
    const t = await tokenFor(s);
    const declinedRequired = await postEvents(
      eventBody(s, t, decisions([pReq, 'DECLINED'])),
      idem(),
    );
    expect(declinedRequired.status).toBe(400);
    expect(code(declinedRequired)).toBe('required_purpose_not_granted');
    expect(code(await postEvents(eventBody(s, t, decisions([pOutside, 'GRANTED'])), idem()))).toBe(
      'purpose_not_in_notice',
    );
    expect(
      code(
        await postEvents(
          eventBody(s, t, [{ purpose_version_id: randomUUID(), decision: 'GRANTED' }]),
          idem(),
        ),
      ),
    ).toBe('purpose_not_in_notice');
    expect(
      code(await postEvents(eventBody(s, t, decisions([pA, 'GRANTED'], [pA, 'DECLINED'])), idem())),
    ).toBe('duplicate_decision');
    const future = new Date(Date.now() + 3_600_000).toISOString();
    expect(
      code(
        await postEvents(
          eventBody(s, t, decisions([pA, 'GRANTED']), { occurred_at: future }),
          idem(),
        ),
      ),
    ).toBe('occurred_at_in_future');
    for (const extra of [
      { tenant_id: tenantB },
      { decisions: [] },
      { nonce: 'short' },
      { decisions: [{ purpose_version_id: pA.version_id, decision: 'WITHDRAWN' }] },
    ]) {
      expect(
        (await postEvents(eventBody(s, t, decisions([pA, 'GRANTED']), extra), idem())).status,
      ).toBe(400);
    }
    expect(
      await owner.consentEvent.count({
        where: { subject: { refHash: hasher.hash('subject_ref', `CLIENT_REF:${s}`) } },
      }),
    ).toBe(0);
  });

  it('withdraw by site key needs a subject token signed by the client backend (B5)', async () => {
    const who = newSubject();
    await grantA(who);
    const state = () =>
      api<Schemas['ProcessingDecision']>(serverKey, '/processing/validate', {
        body: { application_id: app.id, subject_ref: who, purpose_id: pA.id },
      });
    const refused = async (r: { status: number; body: unknown }, status: number, c: string) => {
      expect(r.status, c).toBe(status);
      expect(code(r as never), c).toBe(c);
      expect((await state()).body, c).toMatchObject({ decision: 'ALLOW' });
    };
    const nowS = Math.floor(Date.now() / 1000);
    // No token, even with a perfectly valid sdk_token bound to the subject.
    await refused(
      await siteWithdraw(who, { sdk_token: await tokenFor(who) }, null),
      401,
      'subject_token_required',
    );
    await refused(
      await siteWithdraw(who, { subject_ref: who }, null),
      401,
      'subject_token_required',
    );
    await refused(await siteWithdraw(who, {}, 'garbage'), 401, 'subject_token_invalid');
    // Forged signature, key that does not exist, claims signed by someone else.
    const good = subjectToken(who);
    const [h, c, sig] = good.split('.') as [string, string, string];
    await refused(
      await siteWithdraw(who, {}, `${h}.${c}.${sig.replace(/.$/, sig.endsWith('A') ? 'B' : 'A')}`),
      401,
      'subject_token_bad_signature',
    );
    await refused(
      await siteWithdraw(who, {}, subjectToken(who, { secret: '0'.repeat(64) })),
      401,
      'subject_token_bad_signature',
    );
    await refused(
      await siteWithdraw(who, {}, subjectToken(who, { kid: 'f'.repeat(16) })),
      401,
      'subject_token_unknown_key',
    );
    // Expired, issued in the future, and lived longer than 10 minutes.
    await refused(
      await siteWithdraw(who, {}, subjectToken(who, { nowMs: Date.now() - 20 * 60 * 1000 })),
      401,
      'subject_token_expired',
    );
    await refused(
      await siteWithdraw(who, {}, subjectToken(who, { nowMs: Date.now() + 5 * 60 * 1000 })),
      401,
      'subject_token_not_yet_valid',
    );
    await refused(
      await siteWithdraw(who, {}, subjectToken(who, { lifetimeSeconds: 601 })),
      401,
      'subject_token_invalid',
    );
    // Another application or tenant (claims signed with a real secret of this application).
    await refused(
      await siteWithdraw(who, {}, subjectToken(who, { claims: { aid: appB.id } })),
      401,
      'subject_token_wrong_application',
    );
    await refused(
      await siteWithdraw(who, {}, subjectToken(who, { claims: { tid: tenantB } })),
      401,
      'subject_token_wrong_tenant',
    );
    // Another subject: the token names someone else, or the body does.
    await refused(
      await siteWithdraw(who, { subject_ref: who }, subjectToken('someone-else')),
      403,
      'subject_mismatch',
    );
    await refused(
      await siteWithdraw(who, { subject_ref: 'a-different-person' }),
      403,
      'subject_mismatch',
    );
    await refused(
      await siteWithdraw(who, { sdk_token: await tokenFor('someone-else') }),
      403,
      'subject_mismatch',
    );
    // A site key holds no other consent write, nor any admin route.
    for (const [method, path] of [
      ['POST', '/purposes'],
      ['POST', '/consent/imports'],
      ['GET', '/consent/states'],
    ] as const) {
      const r = await site(path, { method, body: method === 'POST' ? {} : undefined });
      expect([401, 403], `${method} ${path}`).toContain(r.status);
    }
    void nowS;

    // The valid token works once (sdk_token optional, subject_ref optional but must match).
    const ok = await siteWithdraw(who, { subject_ref: who }, good);
    expect(ok.status).toBe(201);
    expect(ok.body.decisions[0]?.decision).toBe('WITHDRAWN');
    // Same token again: replay, even for a request that would otherwise be refused anyway.
    await grantA(who);
    const replay = await siteWithdraw(who, {}, good);
    expect(replay.status).toBe(401);
    expect(code(replay)).toBe('subject_token_replayed');
    expect((await siteWithdraw(who)).status).toBe(201);
  });

  // ---- B5 follow-up: anonymous refs (the SDK's own random id) versus identified refs
  const anonRef = () => `anon_${hex(16)}`;
  const stateOf = (who: string) =>
    api<Schemas['ProcessingDecision']>(serverKey, '/processing/validate', {
      body: { application_id: app.id, subject_ref: who, purpose_id: pA.id },
    });
  const eventCount = async (who: string) =>
    owner.consentEvent.count({
      where: { subject: { refHash: hasher.hash('subject_ref', `CLIENT_REF:${who}`) } },
    });
  const declineA = async (who: string, sdk: string, headers: Record<string, string> = {}) =>
    postEvents(eventBody(who, sdk, decisions([pA, 'DECLINED'])), idem(), headers);

  it('anonymous ref withdraws with the sdk_token alone; another subject or no binding is refused', async () => {
    const who = anonRef();
    await grantA(who);
    const noToken = { 'idempotency-key': idem() };
    const mismatch = [
      // sdk_token bound to another subject, then one bound to nobody (no X-Subject-Ref on /sdk/config)
      await tokenFor(anonRef()),
      await tokenFor(),
    ];
    for (const sdk_token of mismatch) {
      const r = await site('/consent/withdraw', {
        body: { purpose_id: pA.id, subject_ref: who, sdk_token },
        headers: noToken,
      });
      expect(r.status).toBe(403);
      expect(code(r)).toBe('subject_mismatch');
      expect((await stateOf(who)).body).toMatchObject({ decision: 'ALLOW' });
    }
    // Without subject_ref the subject is unknown: the signed token is required.
    const bare = await site('/consent/withdraw', {
      body: { purpose_id: pA.id, sdk_token: await tokenFor(who) },
      headers: noToken,
    });
    expect(code(bare)).toBe('subject_token_required');
    const ok = await site<Schemas['ConsentReceipt']>('/consent/withdraw', {
      body: { purpose_id: pA.id, subject_ref: who, sdk_token: await tokenFor(who) },
      headers: { 'idempotency-key': idem() },
    });
    expect(ok.status).toBe(201);
    expect(ok.body.decisions[0]?.decision).toBe('WITHDRAWN');
    expect((await stateOf(who)).body).toMatchObject({ decision: 'DENY' });
    // A token that is sent is still verified, even though it is not needed here.
    await grantA(who);
    const badToken = await siteWithdraw(who, { subject_ref: who }, 'garbage');
    expect(code(badToken)).toBe('subject_token_invalid');
  });

  it('anonymous ref declines a granted purpose with the sdk_token alone; mismatch writes nothing', async () => {
    const who = anonRef();
    await grantA(who);
    const before = await eventCount(who);
    for (const sdk of [await tokenFor(anonRef()), await tokenFor()]) {
      const r = await declineA(who, sdk);
      expect(r.status).toBe(403);
      expect(code(r)).toBe('subject_mismatch');
    }
    expect(await eventCount(who)).toBe(before);
    const ok = await declineA(who, await tokenFor(who));
    expect(ok.status).toBe(201);
    expect((await stateOf(who)).body).toMatchObject({ decision: 'DENY' });
    expect(await eventCount(who)).toBe(before + 1);
  });

  it('identified ref: declining after a grant needs a valid subject token; a first decline does not', async () => {
    const who = newSubject();
    // First-time decline: nothing granted yet, so no token.
    expect((await declineA(who, await tokenFor(who))).status).toBe(201);
    await grantA(who);
    const before = await eventCount(who);
    const sdk = await tokenFor(who);
    const none = await declineA(who, sdk);
    expect(none.status).toBe(401);
    expect(code(none)).toBe('subject_token_required');
    const [h, c] = subjectToken(who).split('.') as [string, string];
    const bad = await declineA(who, sdk, { 'x-subject-token': `${h}.${c}.AAAA` });
    expect(code(bad)).toBe('subject_token_bad_signature');
    const other = await declineA(who, sdk, { 'x-subject-token': subjectToken('someone-else') });
    expect(code(other)).toBe('subject_mismatch');
    expect(await eventCount(who)).toBe(before); // no row for any refusal
    expect((await stateOf(who)).body).toMatchObject({ decision: 'ALLOW' });

    const good = subjectToken(who);
    const ok = await declineA(who, sdk, { 'x-subject-token': good });
    expect(ok.status).toBe(201);
    expect((await stateOf(who)).body).toMatchObject({ decision: 'DENY' });
    // Single use: after granting again the same token is a replay.
    await grantA(who);
    const replay = await declineA(who, await tokenFor(who), { 'x-subject-token': good });
    expect(code(replay)).toBe('subject_token_replayed');
    expect((await stateOf(who)).body).toMatchObject({ decision: 'ALLOW' });
  });

  it('the anon_ prefix is reserved: only the exact anonymous form, only from a site key', async () => {
    const reserved = ['anon_abc', `anon_${hex(16).toUpperCase()}`, `anon_${hex(17)}`, 'anon_'];
    for (const ref of reserved) {
      const ev = await postEvents(
        eventBody(ref, await tokenFor(), decisions([pA, 'GRANTED'])),
        idem(),
      );
      expect([ev.status, code(ev)], ref).toEqual([422, 'reserved_subject_ref']);
      const w = await site('/consent/withdraw', {
        body: { purpose_id: pA.id, subject_ref: ref, sdk_token: await tokenFor() },
        headers: { 'idempotency-key': idem() },
      });
      expect([w.status, code(w)], ref).toEqual([422, 'reserved_subject_ref']);
    }
    // Server keys may not use the prefix at all, not even the exact form.
    for (const ref of [...reserved, anonRef()]) {
      const ev = await api(serverKey, '/consent/events', {
        body: eventBody(ref, undefined, decisions([pA, 'GRANTED'])),
        headers: { 'idempotency-key': idem() },
      });
      expect([ev.status, code(ev)], ref).toEqual([422, 'reserved_subject_ref']);
      const w = await api(serverKey, '/consent/withdraw', {
        body: { purpose_id: pA.id, subject_ref: ref },
        headers: { 'idempotency-key': idem() },
      });
      expect([w.status, code(w)], ref).toEqual([422, 'reserved_subject_ref']);
    }
    // The browser may send the exact anonymous form.
    const ref = anonRef();
    const ok = await postEvents(
      eventBody(ref, await tokenFor(ref), decisions([pA, 'GRANTED'])),
      idem(),
    );
    expect(ok.status).toBe(201);
  });

  it('ledger: lookup by reference finds the subject, and the chain check detects a tampered event', async () => {
    const who = newSubject();
    await grantA(who);
    const found = await call<Schemas['ConsentSubjectLookup']>(
      officerA,
      'POST',
      '/consent/subjects/lookup',
      { subject_ref: who },
    );
    expect(found.status).toBe(200);
    expect(found.body.ref_type).toBe('CLIENT_REF');
    const events = await owner.consentEvent.findMany({
      where: { subjectId: found.body.subject_id },
      orderBy: { seq: 'asc' },
    });
    expect(events.length).toBeGreaterThan(0);
    // Unknown reference, and the same reference in another workspace: the same 404.
    expect(
      (await call(officerA, 'POST', '/consent/subjects/lookup', { subject_ref: 'nobody-here' }))
        .status,
    ).toBe(404);
    expect(
      (await call(adminB, 'POST', '/consent/subjects/lookup', { subject_ref: who })).status,
    ).toBe(404);
    // A tenant id in the body is not accepted.
    expect(
      (
        await call(officerA, 'POST', '/consent/subjects/lookup', {
          subject_ref: who,
          tenant_id: tenantB,
        })
      ).status,
    ).toBe(400);

    const chain = (actor: Actor, id: string) =>
      call<Schemas['ConsentChainVerification']>(actor, 'GET', `/consent/subjects/${id}/chain`);
    const ok = await chain(officerA, found.body.subject_id);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ ok: true, checked: events.length, first_bad_seq: null });
    expect((await chain(adminB, found.body.subject_id)).status).toBe(404);

    // Tamper with the first event the way only a database owner could, then put it back.
    const first = events[0]!;
    const forge = (decision: string) =>
      owner.$transaction([
        owner.$executeRaw`SET LOCAL session_replication_role = replica`,
        owner.$executeRaw`UPDATE consent_events SET decision = ${decision}::"ConsentDecision" WHERE id = ${first.id}::uuid`,
      ]);
    await forge(first.decision === 'GRANTED' ? 'DECLINED' : 'GRANTED');
    try {
      const bad = await chain(officerA, found.body.subject_id);
      expect(bad.body).toMatchObject({ ok: false, first_bad_seq: first.seq.toString() });
    } finally {
      await forge(first.decision);
    }
    expect((await chain(officerA, found.body.subject_id)).body.ok).toBe(true);
  });

  it('withdraw: a revoked secret stops working, and a rotated one works until revoked', async () => {
    const who = newSubject();
    await grantA(who);
    const first = signing;
    const rotated = await call<Schemas['SubjectSigningSecretCreated']>(
      adminA,
      'POST',
      `/subject-signing-secrets/${first.id}/rotate`,
    );
    expect(rotated.status).toBe(201);
    expect(rotated.body.rotated_from_id).toBe(first.id);
    expect(rotated.body.kid).not.toBe(first.kid);
    const withFirst = { secret: first.secret, kid: first.kid };
    const withNew = { secret: rotated.body.secret, kid: rotated.body.kid };
    // Both are accepted during the overlap; a third active secret is refused.
    expect((await siteWithdraw(who, {}, subjectToken(who, withNew))).status).toBe(201);
    const third = await call(adminA, 'POST', `/applications/${app.id}/subject-signing-secrets`, {});
    expect(third.status).toBe(409);
    expect(code(third)).toBe('max_active_secrets');
    await grantA(who);
    expect((await siteWithdraw(who, {}, subjectToken(who, withFirst))).status).toBe(201);
    await grantA(who);
    const revoked = await call(adminA, 'POST', `/subject-signing-secrets/${first.id}/revoke`);
    expect(revoked.status).toBe(200);
    const after = await siteWithdraw(who, {}, subjectToken(who, withFirst));
    expect(after.status).toBe(401);
    expect(code(after)).toBe('subject_token_unknown_key');
    expect((await siteWithdraw(who, {}, subjectToken(who, withNew))).status).toBe(201);
    const twice = await call(adminA, 'POST', `/subject-signing-secrets/${first.id}/revoke`);
    expect(twice.status).toBe(409);
    expect(code(twice)).toBe('already_revoked');
    signing = rotated.body; // later tests sign with the surviving secret
  });

  it("withdraw: another tenant's secret and kid are unknown here", async () => {
    const who = newSubject();
    await grantA(who);
    const b = await createSecret(adminB, appB.id);
    const r = await siteWithdraw(who, {}, subjectToken(who, { secret: b.secret, kid: b.kid }));
    expect(r.status).toBe(401);
    expect(code(r)).toBe('subject_token_unknown_key');
    // Tenant A's own secret cannot be rotated or revoked through tenant B (404, no leak).
    for (const path of [
      `/subject-signing-secrets/${signing.id}/rotate`,
      `/subject-signing-secrets/${signing.id}/revoke`,
    ]) {
      expect((await call(adminB, 'POST', path)).status, path).toBe(404);
    }
    expect(
      (await call(adminB, 'GET', `/applications/${app.id}/subject-signing-secrets`)).status,
    ).toBe(404);
  });

  it('withdraw: fails closed when Redis cannot take the single-use mark', async () => {
    const who = newSubject();
    await grantA(who);
    const spy = vi.spyOn(Redis.prototype, 'set').mockRejectedValue(new Error('redis down'));
    let r;
    try {
      r = await siteWithdraw(who);
    } finally {
      spy.mockRestore();
    }
    expect(r.status).toBe(503);
    expect(code(r)).toBe('subject_token_check_unavailable');
    expect(
      (
        await api<Schemas['ProcessingDecision']>(serverKey, '/processing/validate', {
          body: { application_id: app.id, subject_ref: who, purpose_id: pA.id },
        })
      ).body,
    ).toMatchObject({ decision: 'ALLOW' });
  });

  it('subject-signing secrets: shown once, stored encrypted, listed with a prefix, audited, role-gated', async () => {
    const created = await createSecret(adminA, app.id);
    expect(created.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(created.prefix).toBe(`sss_${created.kid.slice(0, 8)}`);
    const listed = await call<Schemas['SubjectSigningSecretList']>(
      adminA,
      'GET',
      `/applications/${app.id}/subject-signing-secrets`,
    );
    expect(listed.status).toBe(200);
    expect(JSON.stringify(listed.body)).not.toContain(created.secret);
    expect(listed.body.data.find((d) => d.id === created.id)).toMatchObject({
      kid: created.kid,
      status: 'ACTIVE',
    });
    const row = await owner.subjectSigningSecret.findFirstOrThrow({ where: { id: created.id } });
    expect(Buffer.from(row.secretEnc).includes(Buffer.from(created.secret))).toBe(false);
    // Roles: `manage` on consent. A consultant has none; a PRIVACY_OFFICER may list, create and revoke
    // (product owner decision, 22 Dec 2026), like a CLIENT_ADMIN.
    for (const [method, path] of [
      ['POST', `/applications/${app.id}/subject-signing-secrets`],
      ['GET', `/applications/${app.id}/subject-signing-secrets`],
      ['POST', `/subject-signing-secrets/${created.id}/revoke`],
    ] as const) {
      const res = await call(consultantA, method, path, method === 'POST' ? {} : undefined);
      expect([res.status, code(res)], `${method} ${path}`).toEqual([403, 'role_not_permitted']);
    }
    expect(
      (await call(officerA, 'GET', `/applications/${app.id}/subject-signing-secrets`)).status,
    ).toBe(200);
    const revoke = await call(officerA, 'POST', `/subject-signing-secrets/${created.id}/revoke`);
    expect(revoke.status).toBe(200);
    const byOfficer = await createSecret(officerA, app.id);
    expect(
      (await call(officerA, 'POST', `/subject-signing-secrets/${byOfficer.id}/revoke`)).status,
    ).toBe(200);
    const actions = (
      await owner.auditEvent.findMany({
        where: { tenantId: tenantA, targetId: created.id },
        select: { action: true, metadata: true },
      })
    ).map((a) => a.action);
    expect(actions).toEqual(
      expect.arrayContaining(['subject_signing_secret.created', 'subject_signing_secret.revoked']),
    );
    const meta = JSON.stringify(
      (await owner.auditEvent.findMany({ where: { tenantId: tenantA, targetId: created.id } })).map(
        (a) => a.metadata,
      ),
    );
    expect(meta).not.toContain(created.secret);
  });

  it('suspended tenant: withdrawal stays open, new consent capture is refused', async () => {
    const who = newSubject();
    expect(
      (await postEvents(eventBody(who, await tokenFor(who), decisions([pA, 'GRANTED'])), idem()))
        .status,
    ).toBe(201);
    const token = await tokenFor(who);
    await owner.tenant.update({ where: { id: tenantA }, data: { status: 'SUSPENDED' } });
    try {
      const capture = await postEvents(eventBody(who, token, decisions([pReq, 'GRANTED'])), idem());
      expect(capture.status).toBe(403);
      expect(code(capture)).toBe('tenant_suspended');
      const w = await site('/consent/withdraw', {
        body: { purpose_id: pA.id, sdk_token: token },
        headers: { 'idempotency-key': idem(), 'x-subject-token': subjectToken(who) },
      });
      expect(w.status).toBe(201);
      // An API key withdraws too (consent:write), still through the same route-local check.
      const via = await api(serverKey, '/consent/withdraw', {
        body: { purpose_id: pA.id, subject_ref: who },
        headers: { 'idempotency-key': idem() },
      });
      expect(via.status).toBe(409); // already withdrawn above: allowed in, refused by the ledger rule
    } finally {
      await owner.tenant.update({ where: { id: tenantA }, data: { status: 'ACTIVE' } });
    }
  });

  it('server keys: scopes are enforced and an API key is never a site key', async () => {
    const body = eventBody(s, undefined, decisions([pReq, 'GRANTED']));
    const hdr = { headers: { 'idempotency-key': idem() } };
    const noScope = await api(noScopeKey, '/consent/events', { body, ...hdr });
    expect(noScope.status).toBe(403);
    expect(code(noScope)).toBe('api_scope_missing');
    expect((await api(readOnlyKey, '/consent/events', { body, ...hdr })).status).toBe(403);
    expect(
      (
        await api(readOnlyKey, '/consent/withdraw', {
          body: { purpose_id: pA.id, subject_ref: s },
          ...hdr,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await api(noScopeKey, '/processing/validate', {
          body: { application_id: app.id, subject_ref: s, purpose_id: pA.id },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await api('dpdp_test_0000000000000000_' + '0'.repeat(64), '/consent/events', {
          body,
          ...hdr,
        })
      ).status,
    ).toBe(401);
    // /processing/validate is for server keys only.
    const validateBody = { application_id: app.id, subject_ref: s, purpose_id: pA.id };
    const viaSite = await site('/processing/validate', { body: validateBody });
    expect([401, 403]).toContain(viaSite.status);
    expect(
      (await new Browser(server).json('/api/v1/processing/validate', { body: validateBody }))
        .status,
    ).toBe(401);
    // The application in the body must be the key's own; the tenant is never taken from the body.
    const other = await api(serverKey, '/processing/validate', {
      body: { ...validateBody, application_id: appB.id },
    });
    expect(other.status).toBe(403);
    expect(code(other)).toBe('application_mismatch');
    expect(
      (
        await api(serverKey, '/processing/validate', {
          body: { ...validateBody, tenant_id: tenantB },
        })
      ).status,
    ).toBe(400);
    // Tenant B's key sees none of tenant A's purposes or notices.
    expect(
      (
        await api(keyB, '/processing/validate', {
          body: { application_id: appB.id, subject_ref: s, purpose_id: pA.id },
        })
      ).status,
    ).toBe(404);
    const crossNotice = await api(keyB, '/consent/events', { body, ...hdr });
    expect(crossNotice.status).toBe(400);
    expect(code(crossNotice)).toBe('invalid_notice_version');
  });

  it('server keys record consent as SERVER_API with the key as actor, and withdraw by subject_ref', async () => {
    const who = newSubject();
    const key = idem();
    const res = await api<Schemas['ConsentReceipt']>(serverKey, '/consent/events', {
      body: eventBody(who, undefined, decisions([pA, 'GRANTED'], [pB, 'DECLINED'])),
      headers: { 'idempotency-key': key },
    });
    expect(res.status).toBe(201);
    const events = await owner.consentEvent.findMany({ where: { receiptId: res.body.receipt_id } });
    expect(events).toHaveLength(2);
    for (const e of events) {
      expect(e.source).toBe('SERVER_API');
      expect(e.actorType).toBe('API_KEY');
      expect(e.actorId).not.toBeNull();
    }
    const replay = await api<Schemas['ConsentReceipt']>(serverKey, '/consent/events', {
      body: eventBody(who, undefined, decisions([pA, 'GRANTED'], [pB, 'DECLINED'])),
      headers: { 'idempotency-key': key },
    });
    expect(replay.status).toBe(200);
    expect(replay.body.receipt_id).toBe(res.body.receipt_id);
    const noRef = await api(serverKey, '/consent/withdraw', {
      body: { purpose_id: pA.id },
      headers: { 'idempotency-key': idem() },
    });
    expect(code(noRef)).toBe('subject_ref_required');
    const w = await api<Schemas['ConsentReceipt']>(serverKey, '/consent/withdraw', {
      body: { purpose_id: pA.id, subject_ref: who },
      headers: { 'idempotency-key': idem() },
    });
    expect(w.status).toBe(201);
    const v = await api<Schemas['ProcessingDecision']>(serverKey, '/processing/validate', {
      body: { application_id: app.id, subject_ref: who, purpose_id: pA.id },
    });
    expect(v.body.decision).toBe('DENY');
  });

  it('rate limits per site key and client IP', async () => {
    const browser = new Browser(server, '10.77.7.7');
    let limited: { status: number; body: unknown } | null = null;
    for (let i = 0; i < 125 && !limited; i++) {
      const r = await site('/sdk/config', { browser });
      if (r.status === 429) limited = r;
    }
    expect(limited?.status).toBe(429);
    expect(code(limited!)).toBe('rate_limited');
    // Another address is unaffected.
    expect((await sdkConfig()).status).toBe(200);
  });
});

// =================================================================================================
describe('ledger read routes', () => {
  it('lists events with a cursor, one receipt and current states; other tenants get 404', async () => {
    const who = newSubject();
    const rec = await postEvents(
      eventBody(
        who,
        await tokenFor(who),
        decisions([pA, 'GRANTED'], [pB, 'GRANTED'], [pC, 'DECLINED']),
      ),
      idem(),
    );
    const sid = rec.body.subject_id;
    const first = await call<Schemas['ConsentLedgerEventPage']>(
      officerA,
      'GET',
      `/consent/subjects/${sid}/events?limit=2`,
    );
    expect(first.status).toBe(200);
    expect(first.body.data.map((e) => e.seq)).toEqual(['1', '2']);
    expect(first.body.next_cursor).not.toBeNull();
    const second = await call<Schemas['ConsentLedgerEventPage']>(
      officerA,
      'GET',
      `/consent/subjects/${sid}/events?limit=2&cursor=${first.body.next_cursor}`,
    );
    expect(second.body.data.map((e) => e.seq)).toEqual(['3']);
    expect(second.body.next_cursor).toBeNull();
    expect(JSON.stringify(first.body)).not.toContain('idempotency');
    expect(first.body.data[0]).toMatchObject({
      receipt_id: rec.body.receipt_id,
      source: 'WEB_SDK',
    });

    const detail = await call<Schemas['ConsentReceiptDetail']>(
      adminA,
      'GET',
      `/consent/receipts/${rec.body.receipt_id}`,
    );
    expect(detail.body.decisions).toEqual(rec.body.decisions);
    expect(detail.body.receipt_hash).toMatch(/^[0-9a-f]{64}$/);

    const states = await call<Schemas['ConsentStatePage']>(
      officerA,
      'GET',
      `/consent/states?purpose_id=${pC.id}`,
    );
    expect(states.status).toBe(200);
    expect(states.body.data.length).toBeGreaterThan(0);
    expect(states.body.data.every((x) => x.purpose_id === pC.id)).toBe(true);
    expect((await call(officerA, 'GET', '/consent/states?purpose_id=nope')).status).toBe(400);
    const paged = await call<Schemas['ConsentStatePage']>(
      officerA,
      'GET',
      '/consent/states?limit=1',
    );
    expect(paged.body.data).toHaveLength(1);
    expect(paged.body.next_cursor).not.toBeNull();

    expect((await call(adminB, 'GET', `/consent/subjects/${sid}/events`)).status).toBe(404);
    expect((await call(adminB, 'GET', `/consent/receipts/${rec.body.receipt_id}`)).status).toBe(
      404,
    );
    expect(
      (await call<Schemas['ConsentStatePage']>(adminB, 'GET', '/consent/states')).body.data,
    ).toEqual([]);
    expect((await call(officerA, 'GET', '/consent/receipts/not-a-uuid')).status).toBe(404);
  });

  it('denies roles without consent access and anonymous callers', async () => {
    for (const path of [
      '/consent/states',
      `/consent/receipts/${randomUUID()}`,
      `/consent/subjects/${randomUUID()}/events`,
      `/consent/imports/${randomUUID()}`,
    ]) {
      expect((await call(consultantA, 'GET', path)).status, path).toBe(403);
      expect((await new Browser(server).json(`/api/v1${path}`)).status, path).toBe(401);
    }
  });
});

// =================================================================================================
describe('legacy import', () => {
  const header = 'subject_ref,ref_type,purpose_key,purpose_version,decision,occurred_at';
  const legacy = [newSubject(), newSubject(), newSubject()];
  const csv = [
    header,
    `${legacy[0]},LEGACY_ID,newsletter_a,1,GRANTED,2024-01-05T10:00:00Z`,
    `${legacy[1]},LEGACY_ID,newsletter_a,1,GRANTED,2024-02-05T10:00:00+05:30`,
    `${legacy[1]},LEGACY_ID,newsletter_a,1,WITHDRAWN,2024-03-05T10:00:00Z`,
    `"${legacy[2]}",LEGACY_ID,research_b,1,DECLINED,2024-01-09T10:00:00Z`,
  ].join('\r\n');
  const create = (actor: Actor, body: Record<string, unknown>) =>
    call<Schemas['ConsentImport']>(actor, 'POST', '/consent/imports', {
      provenance: 'Synthetic export from the old sign-up form, 2024.',
      ...body,
    });

  it('officer uploads, validates; only a different client admin approves; events are written once', async () => {
    const up = await create(officerA, { csv });
    expect(up.status).toBe(201);
    expect(up.body).toMatchObject({
      status: 'UPLOADED',
      row_count: 4,
      uploaded_by_id: officerA.userId,
    });
    const id = up.body.id;
    // Staged rows are encrypted at rest.
    const stored = await owner.consentImportBatch.findUniqueOrThrow({ where: { id } });
    for (const ref of legacy) expect(JSON.stringify(stored)).not.toContain(ref);

    expect((await call(adminB, 'GET', `/consent/imports/${id}`)).status).toBe(404);
    expect((await call(adminA, 'POST', `/consent/imports/${id}/approve`)).status).toBe(409); // not validated yet

    const val = await call<Schemas['ConsentImport']>(
      officer2A,
      'POST',
      `/consent/imports/${id}/validate`,
    );
    expect(val.status).toBe(200);
    expect(val.body.status).toBe('VALIDATED');
    expect(val.body.validation_report).toEqual({ row_count: 4, error_count: 0, errors: [] });
    expect((await call(officerA, 'POST', `/consent/imports/${id}/validate`)).status).toBe(409);

    // Officers cannot approve; nor can the uploader (admin uploads another batch below).
    const byOfficer = await call(officer2A, 'POST', `/consent/imports/${id}/approve`);
    expect(byOfficer.status).toBe(403);
    expect(await owner.consentEvent.count({ where: { importBatchId: id } })).toBe(0);
    expect((await call(adminB, 'POST', `/consent/imports/${id}/approve`)).status).toBe(404);

    const done = await call<Schemas['ConsentImport']>(
      adminA,
      'POST',
      `/consent/imports/${id}/approve`,
    );
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({
      status: 'IMPORTED',
      accepted_count: 4,
      rejected_count: 0,
      approved_by_id: adminA.userId,
    });
    expect(done.body.completed_at).not.toBeNull();

    const events = await owner.consentEvent.findMany({
      where: { importBatchId: id },
      include: { subject: true },
    });
    expect(events).toHaveLength(4);
    for (const e of events) {
      expect(e.source).toBe('LEGACY_IMPORT');
      expect(e.receiptId).toBeNull();
      expect(e.actorType).toBe('USER');
      expect(e.actorId).toBe(adminA.userId);
      expect(e.subject.refType).toBe('LEGACY_ID');
    }
    expect(events.map((e) => e.idempotencyKey).sort()).toEqual(
      [1, 2, 3, 4].map((n) => hasher.hash('consent-import-idem', `${id}:${n}`)).sort(),
    );
    const second = events.filter(
      (e) => e.subject.refHash === hasher.hash('subject_ref', `LEGACY_ID:${legacy[1]}`),
    );
    expect(second.map((e) => e.decision).sort()).toEqual(['GRANTED', 'WITHDRAWN']);
    const state = await owner.consentState.findFirstOrThrow({
      where: { subjectId: second[0]!.subjectId, purposeId: pA.id },
    });
    expect(state.decision).toBe('WITHDRAWN'); // the latest decision wins, whatever the file order
    const outbox = await owner.outboxEvent.count({
      where: { tenantId: tenantA, aggregateId: { in: events.map((e) => e.id) } },
    });
    expect(outbox).toBe(4);
    expect(
      JSON.stringify(await owner.consentImportBatch.findUniqueOrThrow({ where: { id } })),
    ).not.toContain('staged');

    expect((await call(adminA, 'POST', `/consent/imports/${id}/approve`)).status).toBe(409);
    const got = await call<Schemas['ConsentImport']>(adminA, 'GET', `/consent/imports/${id}`);
    expect(got.body.status).toBe('IMPORTED');
    const actions = (
      await owner.auditEvent.findMany({ where: { tenantId: tenantA, targetId: id } })
    ).map((a) => a.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'consent_import.created',
        'consent_import.validated',
        'consent_import.approved',
        'consent_import.imported',
      ]),
    );
    // Validate the chain of an imported subject.
    const [chain] = await owner.$queryRaw<
      { ok: boolean }[]
    >`SELECT * FROM app_verify_consent_chain(${tenantA}::uuid, ${second[0]!.subjectId}::uuid)`;
    expect(chain?.ok).toBe(true);
  });

  it('a user cannot approve their own upload', async () => {
    const up = await create(adminA, { csv });
    expect(
      (await call(adminA, 'POST', `/consent/imports/${up.body.id}/validate`)).body,
    ).toMatchObject({ status: 'VALIDATED' });
    const own = await call(adminA, 'POST', `/consent/imports/${up.body.id}/approve`);
    expect(own.status).toBe(403);
    expect(code(own)).toBe('self_approval_refused');
    expect(
      (await owner.consentImportBatch.findUniqueOrThrow({ where: { id: up.body.id } })).status,
    ).toBe('VALIDATED');
  });

  it('rejects the whole batch on any row error and reports row numbers and codes only', async () => {
    const secretRef = newSubject();
    const bad = [
      header,
      `${secretRef},LEGACY_ID,newsletter_a,1,GRANTED,2024-01-05T10:00:00Z`,
      `${secretRef},legacy,newsletter_a,1,GRANTED,2024-01-05T10:00:00Z`,
      `${secretRef},LEGACY_ID,no_such_purpose,1,GRANTED,2024-01-05T10:00:00Z`,
      `${secretRef},LEGACY_ID,newsletter_a,9,GRANTED,2024-01-05T10:00:00Z`,
      `${secretRef},LEGACY_ID,newsletter_a,1,MAYBE,2024-01-05T10:00:00Z`,
      `${secretRef},LEGACY_ID,newsletter_a,1,GRANTED,yesterday`,
      `${secretRef},LEGACY_ID,newsletter_a,1,GRANTED,2999-01-01T00:00:00Z`,
      `${secretRef},LEGACY_ID,newsletter_a,1,GRANTED,2024-01-05T10:00:00Z`,
      `only,three,columns`,
    ].join('\n');
    const up = await create(officerA, { csv: bad });
    const val = await call<Schemas['ConsentImport']>(
      officerA,
      'POST',
      `/consent/imports/${up.body.id}/validate`,
    );
    expect(val.body.status).toBe('REJECTED');
    expect(val.body.validation_report?.errors).toEqual([
      { row: 2, code: 'BAD_REF_TYPE' },
      { row: 3, code: 'UNKNOWN_PURPOSE' },
      { row: 4, code: 'UNKNOWN_PURPOSE_VERSION' },
      { row: 5, code: 'BAD_DECISION' },
      { row: 6, code: 'BAD_OCCURRED_AT' },
      { row: 7, code: 'OCCURRED_AT_IN_FUTURE' },
      { row: 8, code: 'DUPLICATE_ROW' },
      { row: 9, code: 'BAD_COLUMN_COUNT' },
    ]);
    expect(JSON.stringify(val.body)).not.toContain(secretRef);
    expect(
      JSON.stringify(
        await owner.consentImportBatch.findUniqueOrThrow({ where: { id: up.body.id } }),
      ),
    ).not.toContain('staged');
    const approve = await call(adminA, 'POST', `/consent/imports/${up.body.id}/approve`);
    expect(approve.status).toBe(409);
    expect(await owner.consentEvent.count({ where: { importBatchId: up.body.id } })).toBe(0);
  });

  it('refuses bad files at upload: header, size, row limit, application and extra fields', async () => {
    expect((await create(officerA, { csv: 'a,b\n1,2' })).status).toBe(400);
    expect((await create(officerA, { csv: '' })).status).toBe(400);
    expect((await create(officerA, { csv: `${header}\n"unterminated` })).status).toBe(400);
    const many = [
      header,
      ...Array.from(
        { length: 10_001 },
        (_, i) => `r${i},X_REF,newsletter_a,1,GRANTED,2024-01-01T00:00:00Z`,
      ),
    ].join('\n');
    const tooMany = await create(officerA, { csv: many });
    expect(tooMany.status).toBe(400);
    expect(code(tooMany)).toBe('invalid_csv_too_many_rows');
    const ok = [
      header,
      ...Array.from(
        { length: 10_000 },
        (_, i) => `r${i},X_REF,newsletter_a,1,GRANTED,2024-01-01T00:00:00Z`,
      ),
    ].join('\n');
    expect((await create(officerA, { csv: ok })).status).toBe(201);
    expect((await create(officerA, { csv, application_id: appB.id })).status).toBe(400);
    expect((await create(officerA, { csv, tenant_id: tenantB })).status).toBe(400);
    expect((await create(officerA, { csv, provenance: 'short' })).status).toBe(400);
    expect((await create(consultantA, { csv })).status).toBe(403);
    expect(
      (
        await new Browser(server).json('/api/v1/consent/imports', {
          body: { provenance: 'x'.repeat(20), csv },
        })
      ).status,
    ).toBe(401);
  });

  it('never lets an old legacy row overwrite a newer decision', async () => {
    const who = newSubject();
    const rec = await postEvents(
      eventBody(who, await tokenFor(who), decisions([pB, 'DECLINED'])),
      idem(),
    );
    const old = [
      header,
      `${who},CLIENT_REF,research_b,1,GRANTED,2020-01-01T00:00:00Z`,
      `${newSubject()},CLIENT_REF,research_b,1,GRANTED,2020-01-01T00:00:00Z`,
    ].join('\n');
    const up = await create(officerA, { csv: old });
    await call(officerA, 'POST', `/consent/imports/${up.body.id}/validate`);
    const done = await call<Schemas['ConsentImport']>(
      adminA,
      'POST',
      `/consent/imports/${up.body.id}/approve`,
    );
    expect(done.body).toMatchObject({ status: 'IMPORTED', accepted_count: 1, rejected_count: 1 });
    const state = await owner.consentState.findFirstOrThrow({
      where: { subjectId: rec.body.subject_id, purposeId: pB.id },
    });
    expect(state.decision).toBe('DECLINED');
  });
});

// =================================================================================================
// Last: publishes a second locale, which changes which version a locale-less config returns.
describe('GET /sdk/config locales (M35 contract)', () => {
  const sdkWith = (init: { locale?: string; acceptLanguage?: string }) =>
    site<Schemas['SdkConfig']>(`/sdk/config${init.locale ? `?locale=${init.locale}` : ''}`, {
      headers: init.acceptLanguage ? { 'accept-language': init.acceptLanguage } : {},
    });

  it('shows the workspace default until a Data Principal asks for a published language', async () => {
    const english = (await sdkConfig()).body.notice_version_id;
    const hi = await publishVersion(noticeId, 'hi-IN', [pA], [pReq]);
    // No preference: the tenant's default locale, not "the earliest published".
    expect((await sdkConfig()).body.notice_version_id).toBe(english);
    // ?locale= (the SDK's data-locale) and Accept-Language both choose the published hi-IN.
    expect((await sdkConfig(undefined, 'hi-IN')).body.notice_version_id).toBe(hi);
    expect(
      (await sdkWith({ acceptLanguage: 'hi-IN,hi;q=0.9,en;q=0.5' })).body.notice_version_id,
    ).toBe(hi);
    // The explicit choice wins over the header.
    expect(
      (await sdkWith({ locale: 'en-in', acceptLanguage: 'hi-IN' })).body.notice_version_id,
    ).toBe(english);
    // A language that is not published (or not usable) falls back to the default.
    expect((await sdkWith({ acceptLanguage: 'ta-IN' })).body.notice_version_id).toBe(english);
    expect((await sdkConfig(undefined, 'fr')).body.notice_version_id).toBe(english);
  });
});

describe('CORS on the SDK routes (served by @dpdp/auth, D1)', () => {
  const raw = (path: string, init: RequestInit) =>
    server.handle(new Request(`http://localhost:3000/api/v1${path}`, init));
  const preflight = (path: string, method: string, requestHeaders: string, origin: string) =>
    raw(path, {
      method: 'OPTIONS',
      headers: {
        origin,
        'access-control-request-method': method,
        'access-control-request-headers': requestHeaders,
      },
    });

  it('answers the preflight of both POST routes and of GET /sdk/config with X-Subject-Ref', async () => {
    for (const [path, method, headers] of [
      ['/consent/events', 'POST', 'content-type, x-site-key, idempotency-key'],
      ['/consent/withdraw', 'POST', 'content-type, x-site-key, idempotency-key, x-subject-token'],
      ['/sdk/config', 'GET', 'x-site-key, x-subject-ref'],
    ] as const) {
      const res = await preflight(path, method, headers, SITE);
      expect(res.status, path).toBe(204);
      expect(res.headers.get('access-control-allow-origin'), path).toBe(SITE);
      expect(res.headers.get('access-control-allow-methods'), path).toBe(method);
    }
  });

  it('gives an unverified origin no CORS headers, on the preflight and on the call', async () => {
    const evil = 'https://evil.example.test';
    const pre = await preflight('/consent/events', 'POST', 'content-type, x-site-key', evil);
    expect(pre.headers.get('access-control-allow-origin')).toBeNull();
    const res = await raw('/sdk/config', { headers: { origin: evil, 'x-site-key': app.siteKey } });
    expect(res.status).toBe(403);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('echoes a verified origin on the real call and leaves server-key calls without CORS', async () => {
    const withSite = await raw('/sdk/config', {
      headers: { origin: SITE, 'x-site-key': app.siteKey, 'x-subject-ref': 'cors-subject-1' },
    });
    expect(withSite.status).toBe(200);
    expect(withSite.headers.get('access-control-allow-origin')).toBe(SITE);
    expect(withSite.headers.get('vary')).toBe('Origin');
    // The same path with a server key is the api_key variant: it works and never gets CORS.
    const withKey = await raw('/consent/events', {
      method: 'POST',
      headers: { authorization: `Bearer ${serverKey}`, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(withKey.status).toBe(400);
    expect(withKey.headers.get('access-control-allow-origin')).toBeNull();
  });
});
