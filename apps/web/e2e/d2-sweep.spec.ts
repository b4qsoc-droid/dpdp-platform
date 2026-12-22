/**
 * D2 freeze sweep: every D2 screen opened by CLIENT_ADMIN, PRIVACY_OFFICER, AUDITOR and DEPARTMENT_OWNER on a
 * fresh workspace holding only the synthetic D2 staging seed (`seedD2Staging`) and no tenant profile (so no
 * response period, no privacy contact). It checks what a person would notice: no raw error text or stack, no
 * "undefined", a real heading or the access-denied page, 404 for an id that does not exist, no personal data
 * (an email address) in any URL, and no uncaught page error. Synthetic @example.test identities only.
 */
import { seedMembership, seedTenant } from '@dpdp/database/test-support';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { seedD2Staging } from '../../../packages/consent/scripts/seed-staging-d2';
import { BASE_URL } from './env';
import {
  createVerifiedUser,
  enrolMfaViaApi,
  newContext,
  ownerDb,
  uniqueEmail,
  signInViaApi,
} from './helpers';

type Role = 'CLIENT_ADMIN' | 'PRIVACY_OFFICER' | 'AUDITOR' | 'DEPARTMENT_OWNER';
const ROLES: Role[] = ['CLIENT_ADMIN', 'PRIVACY_OFFICER', 'AUDITOR', 'DEPARTMENT_OWNER'];
const GHOST = '01900000-0000-7000-8000-000000000000';
const headers = { origin: BASE_URL };

/** What a person must never see on a screen. */
const RAW = [
  /Internal Server Error/i,
  /Unhandled/i,
  /\b(Type|Reference|Syntax)Error\b/,
  /\bat [\w.<>$ ]+ \(.*:\d+:\d+\)/,
  /\[object Object\]/,
  /\bundefined\b/,
  /\bNaN\b/,
  /Application error/i,
];

const contexts = new Map<Role, BrowserContext>();
const pages = new Map<Role, Page>();
const urls: string[] = [];
const pageErrors: string[] = [];
const matrix: Record<string, Record<string, string>> = {};
let paths: [string, string][] = [];

test.describe.serial('D2 sweep', () => {
  test.beforeAll(async ({ browser }) => {
    const owner = ownerDb();
    const users = new Map<Role, string>();
    for (const role of ROLES) {
      const email = uniqueEmail(role.toLowerCase().replaceAll('_', ''));
      const context = await newContext(browser);
      users.set(role, await createVerifiedUser(context, email, `Synthetic ${role}`));
      await signInViaApi(context, email);
      // MFA is required for every role except DEPARTMENT_OWNER (ADR 0001).
      if (role !== 'DEPARTMENT_OWNER') await enrolMfaViaApi(context);
      contexts.set(role, context);
    }
    const tenant = await seedTenant(owner, users.get('CLIENT_ADMIN')!, 'ACTIVE');
    for (const role of ROLES) await seedMembership(owner, tenant.id, users.get(role)!, role);
    const trial = await owner.plan.findUniqueOrThrow({ where: { code: 'TRIAL' } });
    await owner.subscription.create({
      data: {
        tenantId: tenant.id,
        planId: trial.id,
        status: 'TRIALING',
        startsAt: new Date(),
        trialEndsAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000),
      },
    });
    const seeded = await seedD2Staging(owner, tenant.slug);
    const notice = await owner.notice.findFirstOrThrow({ where: { tenantId: tenant.id } });
    const version = await owner.noticeVersion.findFirstOrThrow({ where: { tenantId: tenant.id } });
    const hook = await owner.webhookEndpoint.findFirstOrThrow({ where: { tenantId: tenant.id } });
    paths = [
      ['/consent/applications', 'applications'],
      [`/consent/applications/${seeded.applicationId}/cookies`, 'cookies'],
      ['/consent/purposes', 'purposes'],
      ['/consent/notices', 'notices'],
      [`/consent/notices/${notice.id}/versions/new`, 'notice-new-version'],
      [`/consent/notices/${notice.id}/versions/${version.id}`, 'notice-version'],
      ['/consent/webhooks', 'webhooks'],
      [`/consent/webhooks/${hook.id}`, 'webhook-log'],
      ['/consent/ledger', 'ledger'],
      ['/consent/imports', 'imports'],
      ['/consent/developers', 'developers'],
      ['/privacy/centre', 'centre'],
      ['/privacy/requests', 'requests'],
      ['/privacy/requests/new', 'requests-new'],
      ['/privacy/grievances', 'grievances'],
      ['/privacy/grievances/new', 'grievances-new'],
      [`/privacy/requests/${GHOST}`, 'request-unknown-id'],
      [`/privacy/grievances/${GHOST}`, 'grievance-unknown-id'],
      [`/consent/webhooks/${GHOST}`, 'webhook-unknown-id'],
      [`/consent/imports/${GHOST}`, 'import-unknown-id'],
      [`/consent/notices/${notice.id}/versions/${GHOST}`, 'notice-version-unknown-id'],
      [`/consent/applications/${GHOST}/cookies`, 'cookies-unknown-id'],
    ];
    for (const role of ROLES) {
      const context = contexts.get(role)!;
      const select = await context.request.put('/api/v1/session/tenant', {
        headers,
        data: { tenant_id: tenant.id },
      });
      expect(select.status()).toBe(200);
      const page = await context.newPage();
      page.on('pageerror', (e) => pageErrors.push(`${role}: ${e.name}`));
      page.on('request', (r) => urls.push(r.url()));
      pages.set(role, page);
    }
  });
  test.afterAll(async () => {
    console.log(`D2-SWEEP-MATRIX ${JSON.stringify(matrix, null, 1)}`);
    for (const c of contexts.values()) await c.close();
  });

  for (const role of ROLES) {
    test(`${role}: every D2 screen is a clean page, a clean denial or a clean 404`, async () => {
      const page = pages.get(role)!;
      for (const [path, label] of paths) {
        const response = await page.goto(path);
        const status = response?.status() ?? 0;
        await page.waitForLoadState('networkidle');
        const denied = await page.getByTestId('access-denied').count();
        const notFound = await page.getByRole('heading', { name: 'Page not found' }).count();
        const text = await page.locator('body').innerText();
        matrix[label] ??= {};
        matrix[label]![role] = denied
          ? `denied(${status})`
          : notFound
            ? `404(${status})`
            : `ok(${status})`;
        expect(status, `${role} ${label}`).toBeLessThan(500);
        for (const raw of RAW) expect(text, `${role} ${label}: ${raw}`).not.toMatch(raw);
        // An error box must show a sentence, never an API code such as "tenant_admin_required".
        for (const alert of await page.getByRole('alert').allInnerTexts()) {
          expect(alert, `${role} ${label}`).not.toMatch(/^[a-z]+(_[a-z]+)+$/);
        }
        // Someone who may open the screen gets a 404 page for an id that does not exist, not an "access denied".
        if (role === 'CLIENT_ADMIN' && label.endsWith('unknown-id')) {
          expect(notFound, `${role} ${label}: must be the 404 page`).toBeGreaterThan(0);
        }
        if (label.endsWith('unknown-id')) {
          expect(
            denied + notFound,
            `${role} ${label}: unknown id must be a 404 or a denial`,
          ).toBeGreaterThan(0);
        }
      }
    });
  }

  test('no URL the browser requested carries an email address or a phone number', () => {
    expect(urls.length).toBeGreaterThan(20);
    for (const url of urls) {
      expect(decodeURIComponent(url), url.split('?')[0]).not.toMatch(/@|%40|\b\d{10}\b/);
    }
    expect(pageErrors).toEqual([]);
  });
});
