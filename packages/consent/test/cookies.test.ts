/**
 * M11 cookie categories and trackers against real Better Auth, Postgres (RLS) and Redis, plus the
 * category/tracker part of GET /sdk/config. Every identity, host and pattern is synthetic.
 */
import type { AuthServer } from '@dpdp/auth';
import {
  seedApplication,
  seedMembership,
  seedSubscription,
  seedTenant,
  type OwnerClient,
} from '@dpdp/database/test-support';
import type { Schemas } from '@dpdp/shared-types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Browser,
  enrollMfa,
  ownerClient,
  selectTenant,
  signUpVerifiedAndSignIn,
  uniqueEmail,
} from '../../auth/test/support/helpers.js';
import { validateTrackerPattern } from '../src/tracker-pattern.js';
import { FakeVerifier, createConsentTestServer } from './support/server.js';

type Category = Schemas['CookieCategory'];
type Tracker = Schemas['Tracker'];
interface Actor {
  browser: Browser;
  userId: string;
}

const SITE = 'https://shop.example.test';
const code = (res: { body: unknown }) => (res.body as Schemas['ErrorEnvelope']).error.code;

let server: AuthServer;
let owner: OwnerClient;
let tenantA: string;
let tenantB: string;
let adminA: Actor;
let officerA: Actor;
let officer2A: Actor;
let consultantA: Actor;
let adminB: Actor;
let app: { id: string; siteKey: string };
let appB: { id: string; siteKey: string };
let consentPurpose: string;
let consentPurpose2: string;
let legitPurpose: string;
let draftOnlyPurpose: string;
let retiredPurpose: string;
let purposeB: string;

async function newUser(label: string): Promise<Actor> {
  const browser = new Browser(server);
  const userId = await signUpVerifiedAndSignIn(browser, uniqueEmail(label));
  await enrollMfa(browser);
  return { browser, userId };
}
const call = <T = unknown>(actor: Actor, method: string, path: string, body?: unknown) =>
  actor.browser.json<T>(`/api/v1${path}`, { method, ...(body === undefined ? {} : { body }) });
const siteCall = <T = unknown>(path: string, key = app.siteKey) =>
  new Browser(server).json<T>(`/api/v1${path}`, { headers: { 'x-site-key': key }, origin: SITE });
const auditActions = async (tenantId: string) =>
  (await owner.auditEvent.findMany({ where: { tenantId }, select: { action: true } })).map(
    (e) => e.action,
  );

async function makePurpose(
  actor: Actor,
  approver: Actor,
  key: string,
  over: Record<string, unknown> = {},
  approve = true,
): Promise<string> {
  const el = await owner.dataElement.findFirstOrThrow({
    where: { name: 'Email address', tenantId: actor === adminB ? tenantB : tenantA },
  });
  const p = await call<Schemas['PurposeCreated']>(actor, 'POST', '/purposes', {
    key,
    name: key,
    description: `Purpose ${key}.`,
    lawful_ground: 'CONSENT',
    data_element_ids: [el.id],
    ...over,
  });
  expect(p.status, key).toBe(201);
  if (approve) {
    await call(actor, 'POST', `/purpose-versions/${p.body.version_id}/submit`);
    expect(
      (await call(approver, 'POST', `/purpose-versions/${p.body.version_id}/approve`)).status,
    ).toBe(200);
  }
  return p.body.id;
}

beforeAll(async () => {
  server = createConsentTestServer(new FakeVerifier());
  owner = ownerClient();
  adminA = await newUser('m11-admin-a');
  officerA = await newUser('m11-officer-a');
  officer2A = await newUser('m11-officer2-a');
  consultantA = await newUser('m11-consultant-a');
  adminB = await newUser('m11-admin-b');
  tenantA = (await seedTenant(owner, adminA.userId)).id;
  tenantB = (await seedTenant(owner, adminB.userId)).id;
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
  expect((await call(adminB, 'POST', '/data-elements', { name: 'Email address' })).status).toBe(
    201,
  );

  consentPurpose = await makePurpose(officerA, officer2A, 'analytics_use');
  consentPurpose2 = await makePurpose(officerA, officer2A, 'marketing_use');
  draftOnlyPurpose = await makePurpose(officerA, officer2A, 'draft_only', {}, false);
  retiredPurpose = await makePurpose(officerA, officer2A, 'soon_retired');
  expect((await call(officerA, 'POST', `/purposes/${retiredPurpose}/retire`)).status).toBe(200);
  legitPurpose = await makePurpose(officerA, officer2A, 'legal_duty', {
    lawful_ground: 'LEGITIMATE_USE',
    legitimate_use_clause: 'S7_F',
    ground_rationale: 'Synthetic rationale for tests.',
  });
  purposeB = await makePurpose(adminB, adminB, 'b_purpose', {}, false);

  app = await seedApplication(owner, tenantA, adminA.userId, 'shop.example.test');
  appB = await seedApplication(owner, tenantB, adminB.userId, 'other.example.test');
});

afterAll(async () => {
  await server.close();
  await owner.$disconnect();
});

describe('tracker pattern rules (pure)', () => {
  const ok = (type: string, p: string) => expect(validateTrackerPattern(type, p).ok, p).toBe(true);
  const bad = (type: string, p: string) =>
    expect(validateTrackerPattern(type, p).ok, p).toBe(false);

  it('accepts exact cookie names, trailing-star prefixes and host[/path] script prefixes', () => {
    for (const p of ['_ga', '_ga*', '_fbp', 'amp_*', 'x-y.z']) ok('COOKIE', p);
    for (const p of [
      'https://www.example.test/analytics/lib.js',
      'cdn.example.test',
      'cdn.example.test/v1/',
      'Cdn.Example.Test:8080/a',
      'localhost:4010/tags/pixel.js',
    ]) {
      ok('SCRIPT', p);
    }
  });

  it('rejects regex, wildcards in the middle, reserved names, queries and other schemes', () => {
    for (const p of [
      '',
      '*',
      '**',
      'a*b',
      '*a',
      '_ga**',
      'a b',
      '/^_ga/',
      'dpdp_sid',
      'dpdp_*',
      'd*',
      'dp*',
      'DPDP_x',
      'a;b',
    ]) {
      bad('COOKIE', p);
    }
    for (const p of [
      '',
      'http://cdn.example.test/a.js',
      'https://',
      'https://cdn.example.test/a.js?x=1',
      'cdn.example.test/a#frag',
      '/^cdn\\.example\\.test/',
      '*.example.test',
      'cdn.example.test/a*',
      'cdn example.test',
      'user@cdn.example.test',
      'cdn.example.test:99999',
      'cdn.example.test/(a|b)',
    ]) {
      bad('SCRIPT', p);
    }
    bad('COOKIE', 'a'.repeat(513));
    bad('PIXEL', 'x');
    bad('OTHER', 'x');
  });
});

describe('M11 categories', () => {
  let essential: Category;
  let analytics: Category;
  let marketing: Category;

  it('lets a CLIENT_ADMIN and a PRIVACY_OFFICER create categories and audits each', async () => {
    const e = await call<Category>(adminA, 'POST', `/applications/${app.id}/cookie-categories`, {
      key: 'strictly_necessary',
      name: 'Strictly necessary',
      description: 'Needed for the site to work.',
      essential: true,
      display_order: 5,
    });
    expect(e.status).toBe(201);
    expect(e.body).toMatchObject({ essential: true, purpose_id: null, application_id: app.id });
    essential = e.body;

    const a = await call<Category>(officerA, 'POST', `/applications/${app.id}/cookie-categories`, {
      key: 'analytics',
      name: 'Analytics',
      description: 'Helps us count visits.',
      essential: false,
      purpose_id: consentPurpose,
      display_order: 2,
    });
    expect(a.status).toBe(201);
    expect(a.body.purpose_id).toBe(consentPurpose);
    analytics = a.body;

    const m = await call<Category>(officerA, 'POST', `/applications/${app.id}/cookie-categories`, {
      key: 'marketing',
      name: 'Marketing',
      description: 'Advertising measurement.',
      essential: false,
      purpose_id: consentPurpose2,
      display_order: 1,
    });
    expect(m.status).toBe(201);
    marketing = m.body;
    const row = await owner.cookieCategory.findUniqueOrThrow({ where: { id: analytics.id } });
    expect(row.tenantId).toBe(tenantA);
    expect(await auditActions(tenantA)).toContain('cookie_category.created');
  });

  it('enforces the purpose rules', async () => {
    const base = { name: 'Group', description: 'Some group.' };
    const create = (b: Record<string, unknown>) =>
      call(adminA, 'POST', `/applications/${app.id}/cookie-categories`, { ...base, ...b });
    const cases: [Record<string, unknown>, string][] = [
      [
        { key: 'ess_with_purpose', essential: true, purpose_id: consentPurpose },
        'essential_category_has_purpose',
      ],
      [{ key: 'no_purpose', essential: false }, 'purpose_required'],
      [{ key: 'null_purpose', essential: false, purpose_id: null }, 'purpose_required'],
      [{ key: 'legit', essential: false, purpose_id: legitPurpose }, 'purpose_not_consent_based'],
      [
        { key: 'draft', essential: false, purpose_id: draftOnlyPurpose },
        'purpose_not_consent_based',
      ],
      [{ key: 'retired', essential: false, purpose_id: retiredPurpose }, 'purpose_retired'],
      [
        { key: 'ghost', essential: false, purpose_id: '0190d1c0-0000-7000-8000-000000000001' },
        'unknown_purpose',
      ],
    ];
    cases.push([{ key: 'foreign', essential: false, purpose_id: purposeB }, 'unknown_purpose']);
    for (const [body, expected] of cases) {
      const res = await create(body);
      expect(res.status, expected).toBe(400);
      expect(code(res), expected).toBe(expected);
    }
    expect(await owner.cookieCategory.count({ where: { applicationId: app.id } })).toBe(3);
  });

  it('refuses bad keys, duplicates and fields the client must not choose', async () => {
    const create = (b: Record<string, unknown>) =>
      call(adminA, 'POST', `/applications/${app.id}/cookie-categories`, {
        name: 'Group',
        description: 'Some group.',
        essential: true,
        ...b,
      });
    for (const key of ['Analytics', 'my-cat', '1abc', 'a', 'x'.repeat(64)]) {
      expect((await create({ key })).status, key).toBe(400);
    }
    const dup = await create({ key: 'analytics' });
    expect(dup.status).toBe(409);
    expect(code(dup)).toBe('category_key_exists');
    expect((await create({ key: 'ok_key', tenant_id: tenantB })).status).toBe(400);
    expect((await create({ key: 'ok_key', application_id: appB.id })).status).toBe(400);
    // Same key on another application is fine: keys are unique per application.
    const other = await seedApplication(owner, tenantA, adminA.userId, 'second.example.test');
    const ok = await call(adminA, 'POST', `/applications/${other.id}/cookie-categories`, {
      key: 'analytics',
      name: 'Analytics',
      description: 'Helps us count visits.',
      essential: false,
      purpose_id: consentPurpose,
    });
    expect(ok.status).toBe(201);
  });

  it('denies wrong roles, no session, site keys and API keys; other tenants get 404', async () => {
    const path = `/applications/${app.id}/cookie-categories`;
    const body = { key: 'denied', name: 'Denied', description: 'Nope.', essential: true };
    expect((await call(consultantA, 'GET', path)).status).toBe(403);
    expect((await call(consultantA, 'POST', path, body)).status).toBe(403);
    expect(
      (await call(consultantA, 'PATCH', `/cookie-categories/${analytics.id}`, { name: 'Zed' }))
        .status,
    ).toBe(403);
    expect((await new Browser(server).json(`/api/v1${path}`)).status).toBe(401);
    expect((await siteCall(path)).status).toBe(401);
    expect((await call(adminB, 'GET', path)).status).toBe(404);
    expect((await call(adminB, 'POST', path, body)).status).toBe(404);
    expect(
      (await call(adminB, 'PATCH', `/cookie-categories/${analytics.id}`, { name: 'Hijack' }))
        .status,
    ).toBe(404);
    expect((await call(adminB, 'GET', `/cookie-categories/${analytics.id}/trackers`)).status).toBe(
      404,
    );
    expect((await call(adminA, 'GET', '/applications/not-a-uuid/cookie-categories')).status).toBe(
      404,
    );
    const row = await owner.cookieCategory.findUniqueOrThrow({ where: { id: analytics.id } });
    expect(row.name).toBe('Analytics');
  });

  it("lists with cursor pagination, only the tenant's own", async () => {
    const path = `/applications/${app.id}/cookie-categories`;
    const all = await call<Schemas['CookieCategoryPage']>(officerA, 'GET', path);
    expect(all.status).toBe(200);
    expect(all.body.data.map((c) => c.key)).toEqual([
      'strictly_necessary',
      'analytics',
      'marketing',
    ]);
    const first = await call<Schemas['CookieCategoryPage']>(officerA, 'GET', `${path}?limit=2`);
    expect(first.body.data).toHaveLength(2);
    const next = await call<Schemas['CookieCategoryPage']>(
      officerA,
      'GET',
      `${path}?limit=2&cursor=${first.body.next_cursor}`,
    );
    expect(next.body.data.map((c) => c.key)).toEqual(['marketing']);
    expect(next.body.next_cursor).toBeNull();
    expect(
      (
        await call<Schemas['CookieCategoryPage']>(
          adminB,
          'GET',
          `/applications/${appB.id}/cookie-categories`,
        )
      ).body.data,
    ).toEqual([]);
  });

  it('updates name, order and purpose under the same rules; key and essential stay fixed', async () => {
    const patch = (id: string, b: Record<string, unknown>, actor = officerA) =>
      call<Category>(actor, 'PATCH', `/cookie-categories/${id}`, b);
    const renamed = await patch(analytics.id, {
      name: 'Analytics and statistics',
      display_order: 3,
    });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({
      name: 'Analytics and statistics',
      display_order: 3,
      key: 'analytics',
    });
    const legit = await patch(analytics.id, { purpose_id: legitPurpose });
    expect(legit.status).toBe(400);
    expect(code(legit)).toBe('purpose_not_consent_based');
    expect(code(await patch(analytics.id, { purpose_id: null }))).toBe('purpose_required');
    const moved = await patch(analytics.id, { purpose_id: consentPurpose2 }, adminA);
    expect(moved.body.purpose_id).toBe(consentPurpose2);
    expect((await patch(analytics.id, { purpose_id: consentPurpose })).status).toBe(200);
    expect(code(await patch(essential.id, { purpose_id: consentPurpose }))).toBe(
      'essential_category_has_purpose',
    );
    expect((await patch(essential.id, { purpose_id: null })).status).toBe(200);
    for (const b of [{}, { key: 'renamed' }, { essential: true }, { tenant_id: tenantB }]) {
      expect((await patch(analytics.id, b)).status, JSON.stringify(b)).toBe(400);
    }
    expect((await patch('0190d1c0-0000-7000-8000-000000000001', { name: 'Ghost' })).status).toBe(
      404,
    );
    expect(await auditActions(tenantA)).toContain('cookie_category.updated');
  });

  describe('trackers', () => {
    let ga: Tracker;

    it('adds COOKIE and SCRIPT trackers and audits them', async () => {
      const path = `/cookie-categories/${analytics.id}/trackers`;
      const cookie = await call<Tracker>(officerA, 'POST', path, {
        name: 'Analytics cookies',
        provider: 'Example Analytics',
        type: 'COOKIE',
        pattern: '_test_analytics*',
      });
      expect(cookie.status).toBe(201);
      expect(cookie.body).toMatchObject({
        type: 'COOKIE',
        pattern: '_test_analytics*',
        is_active: true,
      });
      ga = cookie.body;
      const script = await call<Tracker>(officerA, 'POST', path, {
        name: 'Analytics script',
        type: 'SCRIPT',
        pattern: 'https://cdn.example.test/analytics/',
        description: 'Loads the statistics library.',
      });
      expect(script.status).toBe(201);
      const mk = await call<Tracker>(
        adminA,
        'POST',
        `/cookie-categories/${marketing.id}/trackers`,
        {
          name: 'Marketing pixel',
          type: 'SCRIPT',
          pattern: 'pixel.example.test',
        },
      );
      expect(mk.status).toBe(201);

      const row = await owner.tracker.findUniqueOrThrow({ where: { id: ga.id } });
      expect(row).toMatchObject({
        tenantId: tenantA,
        applicationId: app.id,
        categoryId: analytics.id,
      });
      expect(await auditActions(tenantA)).toContain('tracker.created');
    });

    it('refuses bad patterns, unenforceable types and duplicates', async () => {
      const path = `/cookie-categories/${analytics.id}/trackers`;
      const add = (b: Record<string, unknown>) =>
        call(officerA, 'POST', path, { name: 'Tracker', type: 'COOKIE', pattern: '_x', ...b });
      for (const b of [
        { pattern: '*' },
        { pattern: 'a*b' },
        { pattern: 'dpdp_sid' },
        { type: 'SCRIPT', pattern: '/^cdn/' },
        { type: 'SCRIPT', pattern: 'http://cdn.example.test/a.js' },
        { type: 'SCRIPT', pattern: 'x'.repeat(513) },
        { type: 'PIXEL', pattern: 'pixel.example.test' },
        { type: 'LOCAL_STORAGE', pattern: 'k' },
        { tenant_id: tenantB },
        { is_active: 'yes' },
      ]) {
        const res = await add(b);
        expect(res.status, JSON.stringify(b)).toBe(400);
      }
      expect(code(await add({ pattern: '_test_analytics*' }))).toBe('tracker_exists');
    });

    it('enforces roles and tenant isolation on trackers', async () => {
      const path = `/cookie-categories/${analytics.id}/trackers`;
      const body = { name: 'Tracker', type: 'COOKIE', pattern: '_y' };
      expect((await call(consultantA, 'POST', path, body)).status).toBe(403);
      expect((await call(consultantA, 'GET', path)).status).toBe(403);
      expect(
        (await call(consultantA, 'PATCH', `/trackers/${ga.id}`, { is_active: false })).status,
      ).toBe(403);
      expect((await call(adminB, 'POST', path, body)).status).toBe(404);
      expect((await call(adminB, 'PATCH', `/trackers/${ga.id}`, { is_active: false })).status).toBe(
        404,
      );
      expect((await siteCall(path)).status).toBe(401);
      const list = await call<Schemas['TrackerPage']>(officerA, 'GET', `${path}?limit=1`);
      expect(list.body.data).toHaveLength(1);
      expect(list.body.next_cursor).toBe(list.body.data[0]!.id);
      expect((await owner.tracker.findUniqueOrThrow({ where: { id: ga.id } })).isActive).toBe(true);
    });

    it('updates a tracker, revalidating the pattern against its type', async () => {
      const patch = (id: string, b: Record<string, unknown>) =>
        call<Tracker>(officerA, 'PATCH', `/trackers/${id}`, b);
      const renamed = await patch(ga.id, {
        name: 'Renamed',
        provider: null,
        pattern: '_test_analytics_v2*',
      });
      expect(renamed.status).toBe(200);
      expect(renamed.body).toMatchObject({
        name: 'Renamed',
        provider: null,
        pattern: '_test_analytics_v2*',
        type: 'COOKIE',
      });
      for (const pattern of ['https://cdn.example.test/x.js', '*', 'dpdp_x']) {
        expect((await patch(ga.id, { pattern })).status, pattern).toBe(400);
      }
      expect((await patch(ga.id, {})).status).toBe(400);
      expect((await patch(ga.id, { type: 'SCRIPT' })).status).toBe(400);
      // Moving onto an existing pattern of the same category is a conflict.
      const second = await call<Tracker>(
        officerA,
        'POST',
        `/cookie-categories/${analytics.id}/trackers`,
        {
          name: 'Second',
          type: 'COOKIE',
          pattern: '_second',
        },
      );
      expect(code(await patch(second.body.id, { pattern: '_test_analytics_v2*' }))).toBe(
        'tracker_exists',
      );
      expect((await patch(second.body.id, { pattern: '_second' })).status).toBe(200);
      expect((await patch(second.body.id, { is_active: false })).body.is_active).toBe(false);
      expect(await auditActions(tenantA)).toContain('tracker.updated');
    });

    it('GET /sdk/config returns essential first, then display order, with only active configured trackers', async () => {
      // The category list is not enough on its own: add a notice so /sdk/config has something to serve.
      const notice = await call<Schemas['CreatedResource']>(officerA, 'POST', '/notices', {
        name: 'Website notice',
        channel: 'WEB',
        application_id: app.id,
      });
      const versions = await owner.purposeVersion.findMany({
        where: { purposeId: { in: [consentPurpose, consentPurpose2] }, status: 'APPROVED' },
        orderBy: { id: 'asc' },
      });
      const v = await call<Schemas['NoticeVersionSummary']>(
        officerA,
        'POST',
        `/notices/${notice.body.id}/versions`,
        {
          locale: 'en-IN',
          title: 'Our privacy notice',
          content: {
            sections: [
              {
                heading: 'How we use your data',
                paragraphs: ['We use cookies for statistics.'],
                links: [
                  { label: 'Withdraw consent', href: '/privacy/withdraw', kind: 'WITHDRAWAL' },
                  { label: 'Your rights', href: 'https://www.example.test/rights', kind: 'RIGHTS' },
                ],
              },
            ],
          },
          purposes: versions.map((pv, i) => ({
            purpose_version_id: pv.id,
            is_optional: true,
            display_order: i,
          })),
        },
      );
      expect(v.status).toBe(201);
      expect((await call(officerA, 'POST', `/notice-versions/${v.body.id}/approve`)).status).toBe(
        200,
      );
      expect(
        (
          await call(officerA, 'POST', `/notices/${notice.body.id}/publish`, {
            notice_version_id: v.body.id,
          })
        ).status,
      ).toBe(200);

      // An unenforceable tracker type can only exist through the database; it must never be served.
      await owner.tracker.create({
        data: {
          tenantId: tenantA,
          applicationId: app.id,
          categoryId: analytics.id,
          name: 'Legacy pixel',
          type: 'PIXEL',
          pattern: 'pixel.example.test/p.gif',
        },
      });
      const cfg = await siteCall<Schemas['SdkConfig']>('/sdk/config');
      expect(cfg.status).toBe(200);
      expect(cfg.body.title).toBe('Our privacy notice');
      const cats = cfg.body.cookie_categories!;
      // essential (order 5) first, then marketing (1), then analytics (3).
      expect(cats.map((c) => c.key)).toEqual(['strictly_necessary', 'marketing', 'analytics']);
      expect(cats[0]).toMatchObject({ essential: true, purpose_id: null, trackers: [] });
      expect(cats[1]!.trackers).toEqual([{ type: 'SCRIPT', pattern: 'pixel.example.test' }]);
      // analytics: "_test_analytics_v2*" (renamed) and the script; "_second" is inactive; the PIXEL is not served.
      expect(cats[2]!.trackers).toEqual([
        { type: 'COOKIE', pattern: '_test_analytics_v2*' },
        { type: 'SCRIPT', pattern: 'https://cdn.example.test/analytics/' },
      ]);
      expect(cats[2]!.purpose_id).toBe(consentPurpose);
      expect(cfg.body.purposes.map((p) => p.purpose_key).sort()).toEqual([
        'analytics_use',
        'marketing_use',
      ]);

      // Switching a tracker off removes it from the config straight away.
      const first = await owner.tracker.findFirstOrThrow({ where: { categoryId: marketing.id } });
      expect(
        (await call(officerA, 'PATCH', `/trackers/${first.id}`, { is_active: false })).status,
      ).toBe(200);
      const after = await siteCall<Schemas['SdkConfig']>('/sdk/config');
      expect(after.body.cookie_categories!.find((c) => c.key === 'marketing')!.trackers).toEqual(
        [],
      );
      // Another application's site key sees none of this.
      const none = await siteCall('/sdk/config', appB.siteKey);
      expect(none.status).toBe(403);
    });
  });
});
