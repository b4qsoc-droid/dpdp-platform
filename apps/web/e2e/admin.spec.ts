/**
 * Super Admin console in the browser: a platform operator lists and filters tenants, sees metadata
 * only, suspends and reactivates with a reason (the workspace's admins are told the category, never the
 * text), and a super admin changes the plan. Staff without a support grant cannot open a workspace.
 */
import { BASE_URL } from './env';
import { seedMembership, seedPlatformStaff, seedTenant } from '@dpdp/database/test-support';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import {
  alertBox,
  createVerifiedUser,
  enrolMfaInUi,
  enrolMfaViaApi,
  newContext,
  ownerDb,
  screenshotter,
  signInInUi,
  signInViaApi,
  uniqueEmail,
  waitForEmail,
} from './helpers';

const isoDay = (offsetDays: number) =>
  new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
const shown = (offsetDays: number) =>
  new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' }).format(
    new Date(`${isoDay(offsetDays)}T23:59:59Z`),
  );

test.describe.serial('platform console', () => {
  const adminEmail = uniqueEmail('tenant-admin');
  const operatorEmail = uniqueEmail('operator');
  const superEmail = uniqueEmail('super');
  const outsiderEmail = uniqueEmail('outsider');
  let tenantId = '';
  let tenantName = '';
  let adminContext: BrowserContext;
  let admin: Page;
  let operatorContext: BrowserContext;
  let operator: Page;

  test.beforeAll(async ({ browser }) => {
    const owner = ownerDb();
    // A workspace with an admin who passed MFA, on a trial that ends in 10 days.
    adminContext = await newContext(browser);
    const adminId = await createVerifiedUser(adminContext, adminEmail, 'Tess Tenant-Admin');
    await signInViaApi(adminContext, adminEmail);
    await enrolMfaViaApi(adminContext);
    const tenant = await seedTenant(owner, adminId, 'ACTIVE');
    tenantId = tenant.id;
    tenantName = tenant.name;
    await seedMembership(owner, tenantId, adminId, 'CLIENT_ADMIN');
    const trial = await owner.plan.findUniqueOrThrow({ where: { code: 'TRIAL' } });
    await owner.subscription.create({
      data: {
        tenantId,
        planId: trial.id,
        status: 'TRIALING',
        startsAt: new Date(),
        trialEndsAt: new Date(`${isoDay(10)}T23:59:59Z`),
      },
    });
    const select = await adminContext.request.put('/api/v1/session/tenant', {
      headers: { origin: BASE_URL },
      data: { tenant_id: tenantId },
    });
    expect(select.status()).toBe(200);
    admin = await adminContext.newPage();

    // A platform operator (OPERATOR: tenants.manage, not plans.manage).
    operatorContext = await newContext(browser);
    const operatorId = await createVerifiedUser(operatorContext, operatorEmail, 'Olive Operator');
    await seedPlatformStaff(owner, operatorId, 'OPERATOR');
    operator = await operatorContext.newPage();
  });
  test.afterAll(async () => {
    await adminContext.close();
    await operatorContext.close();
  });

  test('staff sign in, set up the second factor and land in the console; the list filters by status', async ({}, testInfo) => {
    const shot = screenshotter(operator, testInfo);
    await operator.goto('/sign-in');
    await signInInUi(operator, operatorEmail);
    // Staff with no workspace need the second factor before anything else.
    await expect(operator).toHaveURL(/\/mfa\/setup$/);
    await enrolMfaInUi(operator);
    await expect(operator).toHaveURL(/\/admin$/);
    await expect(operator.getByTestId('platform-role')).toHaveText('OPERATOR');

    const rows = operator.getByTestId('tenant-rows');
    await expect(rows).toContainText(tenantName);
    await shot('10-admin-tenants');
    await operator.getByLabel('Status').selectOption('SUSPENDED');
    await operator.getByRole('button', { name: 'Filter' }).click();
    await expect(operator).toHaveURL(/status=SUSPENDED/);
    await expect(operator.getByRole('main')).not.toContainText(tenantName);
    await operator.getByLabel('Status').selectOption('ACTIVE');
    await operator.getByRole('button', { name: 'Filter' }).click();
    await expect(operator.getByTestId('tenant-rows')).toContainText(tenantName);
  });

  test('the detail page shows metadata only, and suspending tells the admins the category, not the text', async ({}, testInfo) => {
    const shot = screenshotter(operator, testInfo);
    await operator.getByRole('link', { name: tenantName }).click();
    await expect(operator.getByTestId('tenant-name')).toHaveText(tenantName);
    await expect(operator.getByTestId('tenant-status')).toHaveText('ACTIVE');
    await expect(operator.getByTestId('subscription')).toContainText('Trial');
    await expect(operator.getByText('metadata only')).toBeVisible();
    // No member names or emails anywhere on the page.
    await expect(operator.locator('body')).not.toContainText(adminEmail);
    await expect(operator.locator('body')).not.toContainText('Tess Tenant-Admin');
    await shot('11-admin-tenant-detail');

    const reason = 'unpaid invoice 4711 for the Example Corp account';
    await operator.getByLabel('Category').selectOption('BILLING');
    await operator.getByLabel('Reason (staff only)').fill(reason);
    await operator.getByRole('button', { name: 'Suspend workspace' }).click();
    await expect(operator.getByTestId('tenant-status')).toHaveText('SUSPENDED');
    await expect(operator.getByTestId('suspended-reason')).toHaveText(reason);
    await expect(operator.getByTestId('reactivate')).toBeVisible();

    // The workspace's admin: banner, a notification with the category, and no writes.
    await expect
      .poll(
        async () => {
          await admin.goto('/workspace');
          return admin
            .getByTestId('notifications')
            .getByText('Your workspace was suspended')
            .count();
        },
        { timeout: 40_000, intervals: [1000, 2000] },
      )
      .toBe(1);
    await expect(admin.getByText('This workspace is suspended')).toBeVisible();
    await expect(admin.getByTestId('tenant-status')).toHaveText('SUSPENDED');
    const mail = await waitForEmail(adminEmail, 'Your workspace was suspended');
    expect(mail).toContain('category: billing');
    for (const text of [mail, await admin.locator('body').innerText()]) {
      expect(text).not.toContain('4711');
      expect(text).not.toContain('Example Corp');
    }
    // The email (unlike the workspace's own page) names no workspace at all.
    expect(mail).not.toContain(tenantName);
    // Reads stay open, every write is refused by the API.
    await admin.goto('/settings/team');
    await expect(admin.getByTestId('member-rows')).toContainText(adminEmail);
    await admin.getByLabel('Email address').fill(uniqueEmail('late'));
    await admin.getByRole('button', { name: 'Send invitation' }).click();
    await expect(alertBox(admin)).toContainText('suspended');
    await shot('12-suspended-workspace');
  });

  test('reactivating restores the workspace and notifies the admins', async () => {
    await operator.getByTestId('reactivate').click();
    await expect(operator.getByTestId('tenant-status')).toHaveText('ACTIVE');
    await expect
      .poll(
        async () => {
          await admin.goto('/workspace');
          return admin
            .getByTestId('notifications')
            .getByText('Your workspace was reactivated')
            .count();
        },
        { timeout: 40_000, intervals: [1000, 2000] },
      )
      .toBe(1);
    await expect(admin.getByText('This workspace is suspended')).toHaveCount(0);
  });

  test('an operator cannot change plans; a super admin extends the trial and activates a plan', async ({
    browser,
  }, testInfo) => {
    // OPERATOR: the form is there, the API says no, and the page says so plainly.
    await operator.goto(`/admin/tenants/${tenantId}`);
    await operator.getByLabel('Action').selectOption('extend_trial');
    await operator.getByLabel('New trial end date (UTC)').fill(isoDay(30));
    await operator.getByRole('button', { name: 'Extend trial' }).click();
    await expect(alertBox(operator)).toContainText('Your role is not allowed');

    const owner = ownerDb();
    const context = await newContext(browser);
    const superId = await createVerifiedUser(context, superEmail, 'Sam Super');
    await seedPlatformStaff(owner, superId, 'SUPER_ADMIN');
    await signInViaApi(context, superEmail);
    await enrolMfaViaApi(context);
    const page = await context.newPage();
    const shot = screenshotter(page, testInfo);
    await page.goto(`/admin/tenants/${tenantId}`);
    await expect(page.getByTestId('platform-role')).toHaveText('SUPER_ADMIN');

    await page.getByLabel('Action').selectOption('extend_trial');
    await page.getByLabel('New trial end date (UTC)').fill(isoDay(30));
    await page.getByLabel('Note (optional, staff only)').fill('goodwill extension');
    await page.getByRole('button', { name: 'Extend trial' }).click();
    await expect(page.getByText('The trial was extended.')).toBeVisible();
    await expect(page.getByTestId('subscription')).toContainText(shown(30));
    await admin.goto('/workspace');
    await expect(admin.getByTestId('trial-end')).toContainText(shown(30));

    await page.getByLabel('Action').selectOption('activate');
    await page.getByLabel('Plan').selectOption({ label: 'Starter (STARTER)' });
    await page.getByLabel('Paid until (UTC)').fill(isoDay(365));
    await shot('13-admin-plan-change');
    await page.getByRole('button', { name: 'Activate plan' }).click();
    await expect(page.getByText('The plan was activated.')).toBeVisible();
    await expect(page.getByTestId('subscription')).toContainText('Starter');
    await admin.goto('/workspace');
    await expect(admin.getByTestId('plan-name')).toHaveText('Starter');
    await expect(admin.getByTestId('plan-status')).toHaveText('Active');
    await expect(admin.getByText(`Paid until ${shown(365)}`)).toBeVisible();
    await context.close();
  });

  test('staff without a support grant cannot open a workspace; a non-staff user cannot open the console', async ({
    browser,
  }) => {
    // The operator belongs to no workspace and holds no grant for this one.
    const select = await operatorContext.request.put('/api/v1/session/tenant', {
      headers: { origin: BASE_URL },
      data: { tenant_id: tenantId },
    });
    expect(select.status()).toBe(404);
    const members = await operatorContext.request.get('/api/v1/tenant/members');
    expect(members.status()).toBeGreaterThanOrEqual(400);
    expect(await operatorContext.request.get('/api/v1/tenant/members')).not.toBeOK();
    // The workspace pages send staff back to the console instead of a workspace.
    await operator.goto('/workspace');
    await expect(operator).toHaveURL(/\/admin$/);
    await operator.goto('/settings/team');
    await expect(operator).toHaveURL(/\/admin$/);

    // A workspace admin is not staff: the console does not exist for them, and the API refuses.
    await admin.goto('/admin');
    await expect(admin.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await admin.goto(`/admin/tenants/${tenantId}`);
    await expect(admin.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    const list = await adminContext.request.get('/api/v1/admin/tenants');
    expect(list.status()).toBe(403);
    const suspend = await adminContext.request.post(`/api/v1/admin/tenants/${tenantId}/suspend`, {
      headers: { origin: BASE_URL },
      data: { reason: 'trying to suspend my own tenant' },
    });
    expect(suspend.status()).toBe(403);

    // A user with no workspace at all: same.
    const outsiderContext = await newContext(browser);
    await createVerifiedUser(outsiderContext, outsiderEmail);
    await signInViaApi(outsiderContext, outsiderEmail);
    const page = await outsiderContext.newPage();
    await page.goto('/admin');
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await outsiderContext.close();
  });
});
