/**
 * The HTTP status of the "not found" and "no access" pages. Monitoring and the release gates read the
 * status, not the text, so a page that says "not found" must also answer 404:
 *
 * - an unknown URL: 404, signed in or not;
 * - an object of another workspace (or one that does not exist): 404, never its content;
 * - /admin for anyone signed in who is not platform staff: 404 (the console is not revealed);
 * - a workspace page the member's role does not include: 403, with the access-denied notice;
 * - a malformed ?cursor= on the staff tenant list: the first page (200), never a 500.
 *
 * The consent and privacy screens sit under a loading boundary (loading.tsx), so they are checked too.
 * Synthetic @example.test identities and TEST-* content only.
 */
import { seedPlatformStaff } from '@dpdp/database/test-support';
import { expect, test, type Page } from '@playwright/test';
import { seedD2Staging } from '../../../packages/consent/scripts/seed-staging-d2';
import { BASE_URL } from './env';
import { addMember, type Member } from './governance-helpers';
import {
  createVerifiedUser,
  enrolMfaViaApi,
  newContext,
  ownerDb,
  signInViaApi,
  suffix,
  uniqueEmail,
} from './helpers';

const GHOST = '01900000-0000-7000-8000-000000000000';
const tag = suffix().toUpperCase();
const ASSET_NAME = `TEST-Status-Asset-${tag}`;

type Signed = Member & { tenantId: string; page: Page };

async function statusOf(page: Page, path: string): Promise<number> {
  const response = await page.goto(path);
  expect(response, path).not.toBeNull();
  return response!.status();
}

test.describe.serial('page status codes', () => {
  let admin: Signed;
  let dept: Signed;
  let other: Signed;
  let hookId = '';
  let assetId = '';

  test.beforeAll(async ({ browser }) => {
    const signed = async (m: Member & { tenantId: string }) => ({
      ...m,
      page: await m.context.newPage(),
    });
    admin = await signed(await addMember(browser, null, 'status-admin', 'CLIENT_ADMIN', true));
    dept = await signed(
      await addMember(browser, admin.tenantId, 'status-dept', 'DEPARTMENT_OWNER'),
    );
    other = await signed(await addMember(browser, null, 'status-other', 'CLIENT_ADMIN', true));

    const owner = ownerDb();
    const tenant = await owner.tenant.findUniqueOrThrow({ where: { id: admin.tenantId } });
    await seedD2Staging(owner, tenant.slug);
    hookId = (await owner.webhookEndpoint.findFirstOrThrow({ where: { tenantId: tenant.id } })).id;
    const asset = await admin.context.request.post('/api/v1/data-assets', {
      headers: { origin: BASE_URL, 'idempotency-key': crypto.randomUUID() },
      data: { name: ASSET_NAME, asset_type: 'DATABASE' },
    });
    expect(asset.status()).toBe(201);
    assetId = ((await asset.json()) as { id: string }).id;
  });

  test.afterAll(async () => {
    for (const m of [admin, dept, other]) await m?.context.close();
  });

  test('an unknown URL is 404, signed in or not', async ({ browser }) => {
    const anon = await newContext(browser);
    const page = await anon.newPage();
    expect(await statusOf(page, `/no-such-page-${tag}`)).toBe(404);
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await anon.close();

    for (const path of [`/no-such-page-${tag}`, `/governance/no-such-tab-${tag}`]) {
      expect(await statusOf(admin.page, path), path).toBe(404);
      await expect(admin.page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    }
  });

  test('/admin is 404 for members who are not platform staff', async () => {
    for (const member of [admin, dept]) {
      for (const path of ['/admin', '/admin/catalogues', `/admin/tenants/${admin.tenantId}`]) {
        expect(await statusOf(member.page, path), path).toBe(404);
        await expect(member.page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
        await expect(member.page.getByTestId('platform-role')).toHaveCount(0);
      }
    }
  });

  test('a workspace page the role does not include is 403 with the access-denied notice', async () => {
    // The admin may open every one of these (the pages exist and are in the product's navigation).
    for (const path of ['/settings/team', '/governance/inventory', '/consent/webhooks']) {
      expect(await statusOf(admin.page, path), `CLIENT_ADMIN ${path}`).toBe(200);
      await expect(admin.page.getByTestId('access-denied')).toHaveCount(0);
    }
    // A department owner's role includes none of them.
    for (const path of [
      '/settings/team', // denied by the API (tenant_admin)
      '/governance/inventory', // denied by the governance layout
      '/consent/webhooks', // under the consent loading boundary
      '/privacy/grievances', // under the privacy loading boundary
    ]) {
      expect(await statusOf(dept.page, path), `DEPARTMENT_OWNER ${path}`).toBe(403);
      await expect(dept.page.getByTestId('access-denied')).toBeVisible();
      await expect(dept.page.getByText(ASSET_NAME)).toHaveCount(0);
    }
  });

  test("another workspace's objects, and ids that do not exist, are 404 with none of the content", async () => {
    // The ids are real: their own workspace sees them.
    expect(await statusOf(admin.page, `/governance/inventory/${assetId}`)).toBe(200);
    await expect(admin.page.getByText(ASSET_NAME).first()).toBeVisible();
    expect(await statusOf(admin.page, `/consent/webhooks/${hookId}`)).toBe(200);

    for (const path of [
      `/governance/inventory/${assetId}`,
      `/consent/webhooks/${hookId}`,
      `/privacy/requests/${GHOST}`,
      `/privacy/grievances/${GHOST}`,
    ]) {
      expect(await statusOf(other.page, path), path).toBe(404);
      await expect(other.page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
      // (The id itself is in the URL, and so in Next's router state; the content must not be.)
      const html = await other.page.content();
      for (const secret of [ASSET_NAME, admin.tenantId]) {
        expect(html, `${path} shows ${secret}`).not.toContain(secret);
      }
    }
  });
});

test('the staff tenant list drops a malformed cursor: the first page, never a 500', async ({
  browser,
}) => {
  const context = await newContext(browser);
  const email = uniqueEmail('status-staff');
  const id = await createVerifiedUser(context, email, 'Synthetic Staff');
  await seedPlatformStaff(ownerDb(), id, 'SUPER_ADMIN');
  await signInViaApi(context, email);
  await enrolMfaViaApi(context);
  const page = await context.newPage();

  expect(await statusOf(page, '/admin')).toBe(200);
  const firstPage = await page.locator('main').innerText();
  for (const cursor of ['not-a-uuid', '0190000-0000', `${GHOST}x`]) {
    const path = `/admin?cursor=${encodeURIComponent(cursor)}`;
    expect(await statusOf(page, path), path).toBe(200);
    await expect(page.getByTestId('platform-role')).toHaveText('SUPER_ADMIN');
    expect(await page.locator('main').innerText(), path).toBe(firstPage);
  }
  // A well-formed cursor is passed on as before (here past the end of the list: an empty page, still 200).
  expect(await statusOf(page, `/admin?cursor=${GHOST}`)).toBe(200);
  await context.close();
});
