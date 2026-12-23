/**
 * M14 against real Better Auth, Postgres (RLS) and Redis: the admin privacy-centre routes, the public
 * centre, email OTP identity verification, the portal session and consent withdrawal. All identities
 * are synthetic (@example.test).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { AuthServer } from '@dpdp/auth';
import { LookupHasher, sha256Hex } from '@dpdp/crypto';
import { PLATFORM_LANGUAGES } from '@dpdp/i18n';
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
import { signPortalSession } from '../src/index.js';
import { CaptureMailer, createPrivacyTestServer } from './support/server.js';

type Err = Schemas['ErrorEnvelope'];
const hex = (n = 6) => randomBytes(n).toString('hex');
const code = (res: { body: unknown }) => (res.body as Err).error.code;
const logs = ['log', 'info', 'warn', 'error', 'debug'].map((m) =>
  vi.spyOn(console, m as 'log').mockImplementation(() => undefined),
);

let server: AuthServer;
let owner: OwnerClient;
let hasher: LookupHasher;
const mail = new CaptureMailer();
let tenantA: string;
let tenantB: string;
let adminA: Browser;
let adminB: Browser;
let userA: string;
let appA: { id: string; siteKey: string };
let pA: { id: string; versionId: string };
let noticeVersionId: string;
let noticeId: string;
let apiKey: string;
const slugA = `acme-${hex(3)}`;
const slugB = `beta-${hex(3)}`;

const api = <T = unknown>(
  path: string,
  o: { method?: string; body?: unknown; browser?: Browser; headers?: Record<string, string> } = {},
) =>
  (o.browser ?? new Browser(server)).json<T>(`/api/v1${path}`, {
    method: o.method ?? (o.body === undefined ? 'GET' : 'POST'),
    ...(o.body === undefined ? {} : { body: o.body }),
    ...(o.headers ? { headers: o.headers } : {}),
  });
const admin = <T = unknown>(b: Browser, method: string, path: string, body?: unknown) =>
  b.json<T>(`/api/v1${path}`, { method, ...(body === undefined ? {} : { body }) });

async function newAdmin(label: string) {
  const browser = new Browser(server);
  const userId = await signUpVerifiedAndSignIn(browser, uniqueEmail(label));
  await enrollMfa(browser);
  return { browser, userId };
}

async function seedPurposeAndNotice(tenantId: string, appId: string, createdById: string) {
  const purpose = await owner.purpose.create({ data: { tenantId, key: `news_${hex(3)}` } });
  const pv = await owner.purposeVersion.create({
    data: {
      tenantId,
      purposeId: purpose.id,
      version: 1,
      name: 'Newsletter',
      description: 'Send the newsletter.',
      lawfulGround: 'CONSENT',
      status: 'APPROVED',
      createdById,
      approvedById: createdById,
      approvedAt: new Date(),
    },
  });
  const notice = await owner.notice.create({
    data: { tenantId, applicationId: appId, name: 'Web notice', channel: 'WEB' },
  });
  return { purposeId: purpose.id, versionId: pv.id, noticeId: notice.id };
}

/** A PUBLISHED notice version (content hash and approval are required by database checks). */
async function seedPublishedNotice(tenantId: string, noticeId: string, createdById: string) {
  const content = { sections: [{ heading: 'What we collect', body: 'Your email address.' }] };
  const nv = await owner.noticeVersion.create({
    data: {
      tenantId,
      noticeId,
      version: 1,
      locale: 'en-IN',
      status: 'PUBLISHED',
      title: 'Privacy notice',
      content,
      contentHash: sha256Hex(JSON.stringify(content)),
      createdById,
      approvedById: createdById,
      approvedAt: new Date(),
      publishedById: createdById,
      publishedAt: new Date(),
    },
  });
  return nv.id;
}

/** A granted consent for an email, as a client backend would have recorded it (ref_type CLIENT_REF). */
async function seedGrant(email: string, refType = 'CLIENT_REF') {
  const refHash = hasher.hash('subject_ref', `${refType}:${email}`);
  const subject = await owner.subject.upsert({
    where: { tenantId_refType_refHash: { tenantId: tenantA, refType, refHash } },
    update: {},
    create: { tenantId: tenantA, refType, refHash },
  });
  const receipt = await owner.consentReceipt.create({
    data: {
      tenantId: tenantA,
      receiptNumber: `CR-T-${hex()}`,
      subjectId: subject.id,
      applicationId: appA.id,
      noticeVersionId,
      source: 'SERVER_API',
      summary: [],
      receiptHash: hex(32),
    },
  });
  await owner.consentEvent.create({
    data: {
      tenantId: tenantA,
      subjectId: subject.id,
      purposeId: pA.id,
      purposeVersionId: pA.versionId,
      noticeVersionId,
      applicationId: appA.id,
      receiptId: receipt.id,
      decision: 'GRANTED',
      source: 'SERVER_API',
      actorType: 'API_KEY',
      occurredAt: new Date(),
      idempotencyKey: `seed-${hex(16)}`,
    },
  });
  return subject.id;
}

/** Runs start + complete from a fresh browser (own IP, own cookie jar). */
async function verifyAs(
  email: string,
  purpose: 'manage_consent' | 'privacy_request' | 'grievance' = 'manage_consent',
  slug = slugA,
) {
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
  return { browser, csrf: done.body.csrf_token, verificationId: start.body.verification_id, otp };
}
const validate = (email: string) =>
  new Browser(server).json<Schemas['ProcessingDecision']>('/api/v1/processing/validate', {
    method: 'POST',
    body: { application_id: appA.id, subject_ref: email, purpose_id: pA.id },
    headers: { authorization: `Bearer ${apiKey}` },
    origin: null,
  });

beforeAll(async () => {
  server = createPrivacyTestServer(mail);
  owner = ownerClient();
  hasher = LookupHasher.fromEnv({ LOOKUP_HMAC_KEY: server.env.LOOKUP_HMAC_KEY });
  const a = await newAdmin('m14-admin-a');
  const b = await newAdmin('m14-admin-b');
  adminA = a.browser;
  adminB = b.browser;
  userA = a.userId;
  tenantA = (await seedTenant(owner, a.userId)).id;
  tenantB = (await seedTenant(owner, b.userId)).id;
  for (const t of [tenantA, tenantB]) {
    await seedSubscription(owner, t, [
      'module.consent',
      'module.notices',
      'module.privacy_requests',
    ]);
  }
  await seedMembership(owner, tenantA, a.userId, 'CLIENT_ADMIN');
  await seedMembership(owner, tenantB, b.userId, 'CLIENT_ADMIN');
  expect((await selectTenant(adminA, tenantA)).status).toBe(200);
  expect((await selectTenant(adminB, tenantB)).status).toBe(200);

  appA = await seedApplication(owner, tenantA, a.userId, 'shop.example.test');
  const sa = await seedPurposeAndNotice(tenantA, appA.id, a.userId);
  pA = { id: sa.purposeId, versionId: sa.versionId };
  noticeId = sa.noticeId;
  const key = await admin<Schemas['ApiKeyCreated']>(
    adminA,
    'POST',
    `/applications/${appA.id}/api-keys`,
    { name: 'Backend', scopes: ['consent:read', 'consent:write'] },
  );
  expect(key.status).toBe(201);
  apiKey = key.body.secret;
});

afterAll(async () => {
  await server.close();
  await owner.$disconnect();
});

describe('admin: privacy centre settings and publishing', () => {
  const put = (b: Browser, over: Record<string, unknown> = {}) =>
    admin<Schemas['PrivacyCentreSettings']>(b, 'PUT', '/privacy-centre', {
      slug: slugA,
      display_name: 'Acme Privacy',
      branding: { primary_color: '#112233', accent_color: '#AABBCC' },
      ...over,
    });

  it('creates the centre, and publishing needs a privacy contact and a published notice', async () => {
    expect((await admin(adminA, 'GET', '/privacy-centre')).status).toBe(404);
    const created = await put(adminA);
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ slug: slugA, is_published: false, published_at: null });

    // No privacy contact yet.
    const noContact = await admin(adminA, 'POST', '/privacy-centre/publish');
    expect(noContact.status).toBe(400);
    expect(code(noContact)).toBe('privacy_contact_required');

    await owner.tenantProfile.upsert({
      where: { tenantId: tenantA },
      update: { privacyContactName: 'Priya Contact', privacyContactEmail: 'privacy@example.test' },
      create: {
        tenantId: tenantA,
        legalName: 'Acme Synthetic Pvt Ltd',
        privacyContactName: 'Priya Contact',
        privacyContactEmail: 'privacy@example.test',
      },
    });
    // No published notice yet.
    const noNotice = await admin(adminA, 'POST', '/privacy-centre/publish');
    expect(noNotice.status).toBe(400);
    expect(code(noNotice)).toBe('no_published_notice');
    noticeVersionId = await seedPublishedNotice(tenantA, noticeId, userA);

    const published = await admin<Schemas['PrivacyCentreSettings']>(
      adminA,
      'POST',
      '/privacy-centre/publish',
    );
    expect(published.status).toBe(200);
    expect(published.body.is_published).toBe(true);
    const audits = await owner.auditEvent.findMany({
      where: { tenantId: tenantA, action: { startsWith: 'privacy_centre.' } },
      select: { action: true, metadata: true },
    });
    expect(audits.map((x) => x.action)).toEqual(
      expect.arrayContaining(['privacy_centre.created', 'privacy_centre.published']),
    );
    // Audit rows hold ids, booleans and counts only.
    expect(JSON.stringify(audits)).not.toContain('Priya');
  });

  it('refuses reserved, malformed and taken slugs, and a slug change while published', async () => {
    for (const slug of ['admin', 'ab', 'Has-Upper', 'a_b', '-lead', 'trail-', 'x'.repeat(41)]) {
      const r = await put(adminA, { slug });
      expect(r.status, slug).toBe(400);
    }
    // Tenant B cannot take tenant A's slug.
    const taken = await put(adminB, { slug: slugA });
    expect(taken.status).toBe(409);
    expect(code(taken)).toBe('slug_taken');
    const moved = await put(adminA, { slug: `moved-${hex(2)}` });
    expect(moved.status).toBe(409);
    expect(code(moved)).toBe('slug_locked');
  });

  it('rejects HTML, CSS and anything outside the branding allow-list', async () => {
    for (const branding of [
      { css: 'body{display:none}' },
      { html: '<b>x</b>' },
      { primary_color: 'red' },
      { primary_color: '#12345' },
      { primary_color: 'url(javascript:alert(1))' },
      { accent_color: '#ggg000' },
      { logo_file_id: 'not-a-uuid' },
      { logo_url: 'https://evil.example.test/x.png' },
    ]) {
      expect((await put(adminA, { branding })).status, JSON.stringify(branding)).toBe(400);
    }
    expect((await put(adminA, { display_name: '<script>alert(1)</script>' })).status).toBe(400);
    // A file id that is not a scanned image of this tenant.
    expect((await put(adminA, { branding: { logo_file_id: randomUUID() } })).status).toBe(400);
  });

  it('lets a PRIVACY_OFFICER manage it (consent:manage); denies other roles, anonymous callers and cross-tenant reads', async () => {
    expect((await api('/privacy-centre')).status).toBe(401);
    const officer = await newAdmin('m14-officer');
    await seedMembership(owner, tenantA, officer.userId, 'PRIVACY_OFFICER');
    await selectTenant(officer.browser, tenantA);
    const read = await admin<Schemas['PrivacyCentreSettings']>(
      officer.browser,
      'GET',
      '/privacy-centre',
    );
    expect(read.status).toBe(200);
    // The officer saves the same settings back (the centre is published, so the slug must not change).
    const saved = await admin(officer.browser, 'PUT', '/privacy-centre', {
      slug: read.body.slug,
      display_name: read.body.display_name,
      branding: read.body.branding,
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const consultant = await newAdmin('m14-consultant');
    await seedMembership(owner, tenantA, consultant.userId, 'CONSULTANT');
    await selectTenant(consultant.browser, tenantA);
    const refused = await admin(consultant.browser, 'GET', '/privacy-centre');
    expect([refused.status, code(refused)]).toEqual([403, 'role_not_permitted']);
    expect((await put(consultant.browser)).status).toBe(403);
    // Tenant B sees none of A's centre.
    expect((await admin(adminB, 'GET', '/privacy-centre')).status).toBe(404);
  });
});

describe('public centre', () => {
  it('serves the branded centre, notices, contact and grievance period without a session', async () => {
    const res = await api<Schemas['PublicPrivacyCentre']>(`/public/privacy-centres/${slugA}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      display_name: 'Acme Privacy',
      branding: { primary_color: '#112233', accent_color: '#AABBCC' },
      // Seeded as plain text before the settings screen existed: still served, until the next save.
      privacy_contact: {
        name: 'Priya Contact',
        email: 'privacy@example.test',
        phone: null,
        postal_address: null,
      },
      grievance_officer: { name: null, email: null },
      notices: [{ id: noticeVersionId, title: 'Privacy notice', locale: 'en-IN', version: 1 }],
      grievance_sla_days: 30,
    });
    expect(JSON.stringify(res.body)).not.toMatch(/<[a-z]/i);
  });

  it('serves the exact stored notice content; drafts and other tenants notices are 404', async () => {
    const res = await api<Schemas['PublicNoticeVersion']>(
      `/public/privacy-centres/${slugA}/notices/${noticeVersionId}`,
    );
    expect(res.status).toBe(200);
    const stored = await owner.noticeVersion.findUniqueOrThrow({ where: { id: noticeVersionId } });
    expect(res.body.content).toEqual(stored.content);
    const draft = await owner.noticeVersion.create({
      data: {
        tenantId: tenantA,
        noticeId: stored.noticeId,
        version: 2,
        locale: 'en-IN',
        status: 'DRAFT',
        title: 'Draft',
        content: {},
        createdById: userA,
      },
    });
    expect((await api(`/public/privacy-centres/${slugA}/notices/${draft.id}`)).status).toBe(404);
    expect((await api(`/public/privacy-centres/${slugA}/notices/not-a-uuid`)).status).toBe(404);
    expect((await api(`/public/privacy-centres/${slugA}/notices/${randomUUID()}`)).status).toBe(
      404,
    );
  });

  it('lists each notice once, in the language the Data Principal asks for, else the workspace default (M35)', async () => {
    // Phase 1 approves English only; simulate a later approval of Hindi, enabled by this workspace.
    (PLATFORM_LANGUAGES.find((l) => l.locale === 'hi-IN') as { status: string }).status =
      'APPROVED';
    await owner.tenantLanguage.create({
      data: {
        tenantId: tenantA,
        locale: 'hi-IN',
        isApproved: true,
        approvedById: userA,
        approvedAt: new Date(),
      },
    });
    const first = await owner.notice.findUniqueOrThrow({ where: { id: noticeId } });
    const bilingual = await owner.notice.create({
      data: {
        tenantId: tenantA,
        applicationId: first.applicationId,
        name: 'Two languages',
        channel: 'WEB',
      },
    });
    const versionIds: Record<string, string> = {};
    for (const locale of ['en-IN', 'hi-IN', 'ta-IN']) {
      const content = { sections: [{ heading: locale, body: 'x' }] };
      const v = await owner.noticeVersion.create({
        data: {
          tenantId: tenantA,
          noticeId: bilingual.id,
          version: 1,
          locale,
          status: 'PUBLISHED',
          title: `Notice ${locale}`,
          content,
          contentHash: sha256Hex(JSON.stringify(content)),
          createdById: userA,
          approvedById: userA,
          approvedAt: new Date(),
          publishedById: userA,
          publishedAt: new Date('2020-01-01T00:00:00Z'), // older, so later tests still see the seeded notice as the latest,
        },
      });
      versionIds[locale] = v.id;
    }
    const ids = async (headers?: Record<string, string>, query = '') => {
      const res = await api<Schemas['PublicPrivacyCentre']>(
        `/public/privacy-centres/${slugA}${query}`,
        headers ? { headers } : {},
      );
      return res.body.notices.map((n) => n.id);
    };
    // No preference: the workspace default (en-IN); the one-language notice is unaffected.
    expect(await ids()).toEqual(expect.arrayContaining([noticeVersionId, versionIds['en-IN']]));
    expect(await ids()).not.toContain(versionIds['hi-IN']);
    // Accept-Language hi-IN gets the published hi-IN; ?locale= wins over the header.
    const hindi = await ids({ 'accept-language': 'hi-IN,en;q=0.5' });
    expect(hindi).toContain(versionIds['hi-IN']);
    expect(hindi).not.toContain(versionIds['en-IN']);
    expect(hindi).toContain(noticeVersionId);
    expect(await ids({ 'accept-language': 'hi-IN' }, '?locale=en-IN')).toContain(
      versionIds['en-IN'],
    );
    // ta-IN is published but the platform has not approved it: never shown.
    expect(await ids({ 'accept-language': 'ta-IN' })).not.toContain(versionIds['ta-IN']);
  });

  it('unknown and unpublished slugs give the same 404; sdk/config links the notice only while published', async () => {
    // Tenant B has a centre that is saved but not published.
    expect(
      (await admin(adminB, 'PUT', '/privacy-centre', { slug: slugB, display_name: 'Beta' })).status,
    ).toBe(200);
    const unpublished = await api(`/public/privacy-centres/${slugB}`);
    const unknown = await api(`/public/privacy-centres/nope-${hex(3)}`);
    expect(unpublished.status).toBe(404);
    expect(unknown.status).toBe(404);
    const strip = (r: { body: unknown }) => {
      const e = (r.body as Err).error;
      return { code: e.code, message: e.message };
    };
    expect(strip(unpublished)).toEqual(strip(unknown));
    expect((await api(`/public/privacy-centres/${slugB}/notices/${noticeVersionId}`)).status).toBe(
      404,
    );
    expect(
      (
        await api(`/public/privacy-centres/${slugB}/verify/start`, {
          body: { email: 'x@example.test', purpose: 'manage_consent' },
        })
      ).status,
    ).toBe(404);

    const config = () =>
      new Browser(server).json<Schemas['SdkConfig']>('/api/v1/sdk/config', {
        headers: { 'x-site-key': appA.siteKey },
        origin: 'https://shop.example.test',
      });
    expect((await config()).body.notice_url).toBe(
      `https://privacy.example.test/p/${slugA}/notices/${noticeVersionId}`,
    );
  });
});

describe('email OTP identity verification', () => {
  const start = (browser: Browser, email: string, over: Record<string, unknown> = {}) =>
    api<Schemas['PortalVerifyStartResponse']>(`/public/privacy-centres/${slugA}/verify/start`, {
      browser,
      body: { email, purpose: 'manage_consent', ...over },
    });
  const complete = (browser: Browser, verification_id: string, codeValue: string) =>
    api<Schemas['PortalSession']>(`/public/privacy-centres/${slugA}/verify/complete`, {
      browser,
      body: { verification_id, code: codeValue },
    });
  const otpOf = (email: string) => /\b(\d{6})\b/.exec(mail.last(email)!.text)![1]!;
  const wrong = (c: string) => (c === '000000' ? '000001' : '000000');

  it('happy path: 202, code mailed, only hashes stored, cookie + CSRF issued', async () => {
    const email = `dp-${hex()}@example.test`;
    const b = new Browser(server);
    const s = await start(b, email);
    expect(s.status).toBe(202);
    const msg = mail.last(email)!;
    expect(msg.text).toMatch(/Hello,/);
    expect(msg.text).not.toContain(email);
    const otp = otpOf(email);

    const row = await owner.portalVerification.findUniqueOrThrow({
      where: { id: s.body.verification_id },
    });
    const stored = JSON.stringify(row);
    expect(stored).not.toContain(otp);
    expect(stored).not.toContain(email);
    // Keyed HMAC, not a bare hash: a 6-digit code must not be brute-forceable from a leaked row.
    expect(row.challengeHash).toBe(hasher.hash('portal-otp', `${otp}:${row.id}`));
    expect(row.challengeHash).not.toBe(sha256Hex(`${otp}${row.id}`));
    expect(row.challengeHash).not.toBe(sha256Hex(`${otp}:${row.id}`));
    expect(row.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(10 * 60 * 1000);

    const done = await b.fetch(`/api/v1/public/privacy-centres/${slugA}/verify/complete`, {
      body: { verification_id: s.body.verification_id, code: otp },
    });
    expect(done.status).toBe(200);
    const cookie = done.headers.get('set-cookie')!;
    expect(cookie).toMatch(/^dpdp_portal=/);
    for (const attr of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Max-Age=1800']) {
      expect(cookie).toContain(attr);
    }
    const body = (await done.json()) as Schemas['PortalSession'];
    expect(body.csrf_token.length).toBeGreaterThanOrEqual(32);
    expect(JSON.stringify(body)).not.toContain(email);
    expect(cookie).not.toContain(email);
  });

  it('answers 202 with the same shape for an email that has consent records and one that has none', async () => {
    const known = `known-${hex()}@example.test`;
    await seedGrant(known);
    const a = await start(new Browser(server), known);
    const b = await start(new Browser(server), `nobody-${hex()}@example.test`);
    expect(a.status).toBe(202);
    expect(b.status).toBe(202);
    expect(Object.keys(a.body).sort()).toEqual(Object.keys(b.body).sort());
    expect(a.body.expires_in_seconds).toBe(b.body.expires_in_seconds);
  });

  it('wrong code counts an attempt; 5 wrong codes fail the verification for good', async () => {
    const email = `dp-${hex()}@example.test`;
    const b = new Browser(server);
    const s = await start(b, email);
    const otp = otpOf(email);
    expect(s.body.attempts_remaining).toBe(5);
    expect(Date.parse(s.body.expires_at)).toBeGreaterThan(Date.now());
    expect(Date.parse(s.body.expires_at) - Date.now()).toBeLessThanOrEqual(10 * 60 * 1000);
    for (let i = 1; i <= 5; i++) {
      const r = await complete(b, s.body.verification_id, wrong(otp));
      expect(r.status).toBe(401);
      expect(code(r)).toBe('verification_failed');
      // A wrong code says how many tries are left and until when.
      expect(r.body).toMatchObject({ attempts_remaining: 5 - i, expires_at: s.body.expires_at });
    }
    const row = await owner.portalVerification.findUniqueOrThrow({
      where: { id: s.body.verification_id },
    });
    expect(row).toMatchObject({ attempts: 5, status: 'FAILED' });
    // Even the right code is refused now, and says nothing more than that.
    const refused = await complete(b, s.body.verification_id, otp);
    expect(refused.status).toBe(401);
    expect(refused.body).not.toHaveProperty('attempts_remaining');
    // An unknown verification id gets the same bare refusal.
    const unknown = await complete(b, randomUUID(), otp);
    expect(unknown.status).toBe(401);
    expect(unknown.body).not.toHaveProperty('attempts_remaining');
  });

  it('a code works once (replay refused) and not after it expires', async () => {
    const email = `dp-${hex()}@example.test`;
    const b = new Browser(server);
    const s = await start(b, email);
    const otp = otpOf(email);
    expect((await complete(b, s.body.verification_id, otp)).status).toBe(200);
    const replay = await complete(new Browser(server), s.body.verification_id, otp);
    expect(replay.status).toBe(401);

    const email2 = `dp-${hex()}@example.test`;
    const s2 = await start(b, email2);
    await owner.portalVerification.update({
      where: { id: s2.body.verification_id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect((await complete(b, s2.body.verification_id, otpOf(email2))).status).toBe(401);
    expect(
      (await owner.portalVerification.findUniqueOrThrow({ where: { id: s2.body.verification_id } }))
        .status,
    ).toBe('EXPIRED');
  });

  it('refuses a verification id from another tenant, bad input and PHONE_OTP', async () => {
    const email = `dp-${hex()}@example.test`;
    const s = await start(new Browser(server), email);
    // Publish B's centre so its slug resolves, then try A's verification there.
    await owner.privacyCentre.updateMany({
      where: { tenantId: tenantB },
      data: { isPublished: true },
    });
    const cross = await api(`/public/privacy-centres/${slugB}/verify/complete`, {
      body: { verification_id: s.body.verification_id, code: otpOf(email) },
    });
    expect(cross.status).toBe(401);
    expect((await complete(new Browser(server), s.body.verification_id, '12345')).status).toBe(400);
    expect((await start(new Browser(server), 'not-an-email')).status).toBe(400);
    expect((await start(new Browser(server), 'a@example.test', { purpose: 'other' })).status).toBe(
      400,
    );
    const phone = await start(new Browser(server), 'a@example.test', { method: 'PHONE_OTP' });
    expect(phone.status).toBe(501);
    expect(code(phone)).toBe('phone_otp_not_implemented');
  });

  it('rate limits start per client IP and per email', async () => {
    const b = new Browser(server);
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++)
      statuses.push((await start(b, `rl-${i}-${hex()}@example.test`)).status);
    expect(statuses.slice(0, 10).every((s) => s === 202)).toBe(true);
    expect(statuses[10]).toBe(429);

    const same = `same-${hex()}@example.test`;
    const results: number[] = [];
    for (let i = 0; i < 6; i++) results.push((await start(new Browser(server), same)).status);
    expect(results.slice(0, 5).every((s) => s === 202)).toBe(true);
    expect(results[5]).toBe(429);
  });
});

describe('portal session: consents and withdrawal', () => {
  it('lists only the verified subject consents and withdraws with CSRF; validate flips to DENY', async () => {
    const alice = `alice-${hex()}@example.test`;
    const bob = `bob-${hex()}@example.test`;
    await seedGrant(alice);
    await seedGrant(bob);
    expect((await validate(alice)).body).toMatchObject({ decision: 'ALLOW' });

    const s = await verifyAs(alice);
    const list = await api<Schemas['PortalConsentList']>(
      `/public/privacy-centres/${slugA}/me/consents`,
      { browser: s.browser },
    );
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0]).toMatchObject({
      purpose_id: pA.id,
      purpose_name: 'Newsletter',
      purpose_version: 1,
      decision: 'GRANTED',
    });

    const path = `/public/privacy-centres/${slugA}/me/consents/${pA.id}/withdraw`;
    // No CSRF header, wrong CSRF header: 403, nothing changes.
    const noCsrf = await api(path, { browser: s.browser, method: 'POST' });
    expect(noCsrf.status).toBe(403);
    expect(code(noCsrf)).toBe('csrf_invalid');
    expect(
      (
        await api(path, {
          browser: s.browser,
          method: 'POST',
          headers: { 'x-csrf-token': 'x'.repeat(32) },
        })
      ).status,
    ).toBe(403);
    expect((await validate(alice)).body).toMatchObject({ decision: 'ALLOW' });

    const w = await api<Schemas['ConsentReceipt']>(path, {
      browser: s.browser,
      method: 'POST',
      headers: { 'x-csrf-token': s.csrf },
    });
    expect(w.status).toBe(201);
    expect(w.body.decisions).toEqual([
      { purpose_key: expect.any(String), purpose_version: 1, decision: 'WITHDRAWN' },
    ]);
    expect((await validate(alice)).body).toMatchObject({
      decision: 'DENY',
      reason: 'CONSENT_WITHDRAWN',
    });
    // Bob is untouched.
    expect((await validate(bob)).body).toMatchObject({ decision: 'ALLOW' });

    const ev = await owner.consentEvent.findFirstOrThrow({
      where: { tenantId: tenantA, decision: 'WITHDRAWN', receiptId: w.body.receipt_id },
    });
    expect(ev).toMatchObject({ source: 'PRIVACY_CENTRE', actorType: 'DATA_PRINCIPAL' });
    expect(ev.seq).toBeGreaterThan(0n);
    expect(
      await owner.outboxEvent.count({
        where: { tenantId: tenantA, eventType: 'consent.withdrawn', aggregateId: ev.id },
      }),
    ).toBe(1);

    // Already withdrawn: 409. A purpose Alice never had: 409. An unknown purpose: 404.
    expect(
      (await api(path, { browser: s.browser, method: 'POST', headers: { 'x-csrf-token': s.csrf } }))
        .status,
    ).toBe(409);
    expect(
      (
        await api(`/public/privacy-centres/${slugA}/me/consents/${randomUUID()}/withdraw`, {
          browser: s.browser,
          method: 'POST',
          headers: { 'x-csrf-token': s.csrf },
        })
      ).status,
    ).toBe(404);
  });

  it('matches consent recorded under ref_type EMAIL too', async () => {
    const email = `legacy-${hex()}@example.test`;
    await seedGrant(email, 'EMAIL');
    const s = await verifyAs(email);
    const list = await api<Schemas['PortalConsentList']>(
      `/public/privacy-centres/${slugA}/me/consents`,
      { browser: s.browser },
    );
    expect(list.body.data).toHaveLength(1);
  });

  it('refuses no cookie, a forged or expired token, another tenant or purpose, and admin routes', async () => {
    const list = `/public/privacy-centres/${slugA}/me/consents`;
    expect((await api(list)).status).toBe(401);

    const s = await verifyAs(`carol-${hex()}@example.test`);
    const cookieValue = s.browser.cookies.get('dpdp_portal')!;
    // Tampered signature.
    const forged = new Browser(server);
    forged.cookies.set(
      'dpdp_portal',
      cookieValue.replace(/.$/, cookieValue.endsWith('a') ? 'b' : 'a'),
    );
    expect((await api(list, { browser: forged })).status).toBe(401);

    // Validly signed but expired.
    const claims = JSON.parse(Buffer.from(cookieValue.split('.')[0]!, 'base64url').toString());
    const old = signPortalSession(
      hasher,
      {
        tenant_id: claims.tenant_id,
        centre_id: claims.centre_id,
        purpose: 'manage_consent',
        sub: claims.sub,
        refs: claims.refs,
        vid: claims.vid,
      },
      Date.now() - 31 * 60 * 1000,
    );
    const expired = new Browser(server);
    expired.cookies.set('dpdp_portal', old.token);
    expect((await api(list, { browser: expired })).status).toBe(401);

    // A token from tenant A is useless on tenant B's slug (B is published above).
    const onB = await api(`/public/privacy-centres/${slugB}/me/consents`, { browser: s.browser });
    expect(onB.status).toBe(401);

    // A session verified for a grievance cannot manage consent.
    const g = await verifyAs(`gina-${hex()}@example.test`, 'grievance');
    const wrongPurpose = await api(list, { browser: g.browser });
    expect(wrongPurpose.status).toBe(403);
    expect(code(wrongPurpose)).toBe('wrong_purpose');

    // The portal cookie opens no admin or consent route.
    for (const path of ['/privacy-centre', '/me', '/consent/states']) {
      const r = await api(path, { browser: s.browser });
      expect([401, 403], path).toContain(r.status);
    }
    expect(
      (await api('/privacy-centre/unpublish', { browser: s.browser, method: 'POST' })).status,
    ).toBeGreaterThanOrEqual(401);
  });

  it('keeps withdrawal open while the tenant is suspended', async () => {
    const email = `dave-${hex()}@example.test`;
    await seedGrant(email);
    const s = await verifyAs(email);
    await owner.tenant.update({ where: { id: tenantA }, data: { status: 'SUSPENDED' } });
    try {
      const w = await api(`/public/privacy-centres/${slugA}/me/consents/${pA.id}/withdraw`, {
        browser: s.browser,
        method: 'POST',
        headers: { 'x-csrf-token': s.csrf },
      });
      expect(w.status).toBe(201);
    } finally {
      await owner.tenant.update({ where: { id: tenantA }, data: { status: 'ACTIVE' } });
    }
  });
});

describe('privacy of logs', () => {
  it('never logs an email address or a one-time code', async () => {
    const email = `quiet-${hex()}@example.test`;
    const s = await verifyAs(email);
    const logged = logs
      .flatMap((l) => l.mock.calls)
      .map((c) => JSON.stringify(c))
      .join('\n');
    expect(logged).not.toContain(email);
    expect(logged).not.toContain(s.otp);
    expect(logged).not.toContain(s.csrf);
  });
});
