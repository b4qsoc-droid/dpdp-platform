/**
 * The first clickable slice, as a person would walk it:
 * sign up -> confirm email (Mailpit) -> sign in -> TOTP -> agreements -> workspace -> home (real data)
 * -> invite a second person -> they accept -> a non-admin has no invite form and cannot call it.
 */
import { BASE_URL } from './env';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import {
  alertBox,
  confirmEmailFromMailpit,
  enrolMfaInUi,
  firstUrl,
  newContext,
  screenshotter,
  signInInUi,
  signInWithCode,
  signUpInUi,
  suffix,
  uniqueEmail,
  waitForEmail,
} from './helpers';

test.describe.serial('onboarding, workspace home, team', () => {
  const adminEmail = uniqueEmail('admin');
  const inviteeEmail = uniqueEmail('invitee');
  const revokedEmail = uniqueEmail('revoked');
  const workspaceName = `Acme ${suffix()} Ltd`;
  let adminContext: BrowserContext;
  let admin: Page;
  let secret = '';
  let inviteLink = '';

  test.beforeAll(async ({ browser }) => {
    adminContext = await newContext(browser);
    admin = await adminContext.newPage();
  });
  test.afterAll(async () => {
    await adminContext.close();
  });

  test('sign up, confirm the email, sign in, set up the second factor', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await admin.goto('/sign-up');
    await shot('01-sign-up');
    await signUpInUi(admin, 'Ada Admin', adminEmail);
    await shot('02-verify-email');
    // Not confirmed yet: signing in is refused.
    await admin.goto('/sign-in');
    await signInInUi(admin, adminEmail);
    await expect(alertBox(admin)).toContainText('Confirm your email address first');

    await confirmEmailFromMailpit(admin, adminEmail);
    await shot('03-sign-in');
    await signInInUi(admin, adminEmail);
    // A new account with no workspace is a future client admin: second factor comes first.
    await expect(admin).toHaveURL(/\/mfa\/setup$/);
    secret = await enrolMfaInUi(admin, shot);
    await expect(admin).toHaveURL(/\/terms$/);
  });

  test('accept the agreements and create a workspace', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await expect(admin.getByTestId('agreement-TERMS_OF_SERVICE')).toContainText(
      'DRAFT - pending legal approval',
    );
    await expect(admin.getByTestId('agreement-PLATFORM_PRIVACY_NOTICE')).toBeVisible();
    const accept = admin.getByRole('button', { name: 'Accept and continue' });
    await expect(accept).toBeDisabled();
    for (const box of await admin.getByRole('checkbox').all()) await box.check();
    await shot('05-terms');
    await accept.click();

    await expect(admin).toHaveURL(/\/workspace\/new$/);
    await expect(admin.getByTestId('agreement-DPA')).toBeVisible();
    await admin.getByLabel('Organisation name').fill(workspaceName);
    const submit = admin.getByRole('button', { name: 'Create workspace' });
    // The DPA needs its own explicit tick.
    await expect(submit).toBeDisabled();
    await expect(admin.getByLabel('Workspace address')).toHaveValue(/^acme-[0-9a-f]{8}-ltd$/);
    await admin.getByLabel(/I have read and accept the Data Processing Agreement/).check();
    await shot('06-create-workspace');
    await submit.click();
    await expect(admin).toHaveURL(/\/workspace$/);
  });

  test('the home page shows real data only', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await expect(admin.getByTestId('workspace-heading')).toHaveText(workspaceName);
    await expect(admin.getByTestId('plan-name')).toHaveText('Trial');
    await expect(admin.getByTestId('plan-status')).toHaveText('Trial');
    const end = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
    const formatted = new Intl.DateTimeFormat('en-GB', {
      dateStyle: 'medium',
      timeZone: 'UTC',
    }).format(end);
    await expect(admin.getByTestId('trial-end')).toContainText(formatted);
    await expect(admin.getByTestId('member-count')).toHaveText('1');
    await expect(admin.getByTestId('tenant-status')).toHaveText('Created');
    // Nothing is assessed yet, and the page says so instead of showing a score or zeros.
    await expect(admin.getByTestId('dashboard-readiness-empty')).toContainText('No assessment');
    await expect(admin.getByTestId('readiness-score')).toHaveCount(0);
    await expect(admin.getByText('Not built yet')).toHaveCount(0);

    // The creation event travels outbox -> relay -> BullMQ -> consumer -> notification.
    await expect
      .poll(
        async () => {
          await admin.reload();
          return admin.getByTestId('notifications').getByText('Your workspace is ready').count();
        },
        { timeout: 40_000, intervals: [1000, 2000] },
      )
      .toBe(1);
    await shot('07-workspace-home');
    await admin.getByRole('button', { name: 'Mark as read' }).click();
    await expect(
      admin.getByTestId('notifications').getByText('Read', { exact: true }),
    ).toBeVisible();

    // The workspace-ready email went to the creator, with no workspace name and our own link.
    const mail = await waitForEmail(adminEmail, 'Your workspace is ready');
    expect(mail).not.toContain(workspaceName);
    expect(firstUrl(mail)).toBe(`${BASE_URL}/workspace`);
  });

  test('the plan page uses plain words and never shows an unbuilt module as included', async () => {
    await admin.goto('/settings/subscription');
    await expect(admin.getByTestId('plan-page-status')).toHaveText('Trial');
    await expect(admin.getByTestId('plan-module-privacy_requests')).toContainText(
      'Rights requests',
    );
    // Risk and DPIA have no screens: never "Included: Yes" (U10).
    for (const unbuilt of ['risk', 'dpia', 'integrations']) {
      await expect(admin.getByTestId(`plan-module-${unbuilt}`)).toContainText('Not available yet');
    }
    await expect(admin.locator('main')).not.toContainText(
      /TRIALING|tenant_admin|privacy_requests|\balways\b/,
    );
  });

  test('a client admin invites people, lists them and revokes one', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await admin
      .getByRole('navigation', { name: 'Workspace' })
      .getByRole('link', { name: 'Team' })
      .click();
    await expect(admin).toHaveURL(/\/settings\/team$/);
    await expect(admin.getByTestId('invite-form')).toBeVisible();

    for (const [email, role] of [
      [inviteeEmail, 'Department owner'],
      [revokedEmail, 'Auditor'],
    ] as const) {
      await admin.getByLabel('Email address').fill(email);
      await admin.getByLabel('Role').selectOption({ label: role });
      await admin.getByRole('button', { name: 'Send invitation' }).click();
      await expect(admin.getByText(`Invitation sent to ${email}.`)).toBeVisible();
    }
    const rows = admin.getByTestId('invitation-rows').getByRole('row');
    await expect(rows).toHaveCount(2);
    await shot('08-team');

    await admin.getByRole('button', { name: `Revoke invitation for ${revokedEmail}` }).click();
    await expect(rows).toHaveCount(1);
    await expect(admin.getByTestId('invitation-rows')).toContainText(inviteeEmail);
    await expect(admin.getByTestId('invitation-rows')).not.toContainText(revokedEmail);

    inviteLink = firstUrl(await waitForEmail(inviteeEmail, 'invited'));
    expect(inviteLink).toContain(`${BASE_URL}/accept-invitation?token=`);
  });

  test('on a phone, the team table scrolls inside its card and the page keeps the phone width (U05)', async () => {
    await admin.setViewportSize({ width: 390, height: 844 });
    try {
      await admin.goto('/settings/team');
      await expect(admin.getByTestId('invitation-rows')).toBeVisible();
      // Before the fix a wide table stretched the page to about 530 px.
      const pageWidth = await admin.evaluate(() => document.documentElement.scrollWidth);
      expect(pageWidth).toBeLessThanOrEqual(390);
    } finally {
      await admin.setViewportSize({ width: 1280, height: 800 });
    }
  });

  test('the invitee signs up from the link and joins; a non-admin has no invite form and cannot call it', async ({
    browser,
  }, testInfo) => {
    const context = await newContext(browser);
    const page = await context.newPage();
    const shot = screenshotter(page, testInfo);

    // Not signed in: the link asks to sign in and remembers where to come back to.
    await page.goto(inviteLink);
    await expect(page).toHaveURL(/\/sign-in\?next=%2Faccept-invitation%3Ftoken%3D/);
    await page.getByRole('link', { name: 'Create an account' }).click();
    await signUpInUi(
      page,
      'Ivan Invitee',
      inviteeEmail,
      new URL(inviteLink).pathname + new URL(inviteLink).search,
    );
    await confirmEmailFromMailpit(page, inviteeEmail);
    await signInInUi(page, inviteeEmail);
    await expect(page.getByTestId('invitee-email')).toHaveText(inviteeEmail);
    await shot('09-accept-invitation');
    await page.getByRole('button', { name: 'Accept invitation' }).click();

    // A department owner needs no second factor: straight into the workspace.
    await expect(page).toHaveURL(/\/workspace$/);
    await expect(page.getByTestId('workspace-heading')).toHaveText(workspaceName);

    // The same token cannot be used twice.
    const again = await context.request.post('/api/v1/invitations/accept', {
      headers: { origin: BASE_URL },
      data: { token: new URL(inviteLink).searchParams.get('token') },
    });
    expect(again.status()).toBe(409);

    // Not a member list reader: the page says so and offers no form.
    await page.goto('/settings/team');
    await expect(page.getByTestId('access-denied')).toBeVisible();
    await expect(page.getByTestId('invite-form')).toHaveCount(0);

    // The form is not what protects the endpoint: the API refuses the call itself.
    const invite = await context.request.post('/api/v1/users/invite', {
      headers: { origin: BASE_URL },
      data: { email: uniqueEmail('x'), role: 'AUDITOR' },
    });
    expect(invite.status()).toBe(403);
    expect(((await invite.json()) as { error: { code: string } }).error.code).toBe(
      'role_not_permitted',
    );
    const revoke = await context.request.post(
      '/api/v1/tenant/invitations/018f0000-0000-7000-8000-000000000000/revoke',
      { headers: { origin: BASE_URL }, data: {} },
    );
    expect(revoke.status()).toBe(403);
    await context.close();
  });

  test('the admin now sees two members and the second factor is asked at the next sign-in', async ({
    browser,
  }) => {
    await admin.goto('/workspace');
    await expect(admin.getByTestId('member-count')).toHaveText('2');

    const fresh = await newContext(browser);
    const page = await fresh.newPage();
    await page.goto('/sign-in');
    await signInInUi(page, adminEmail);
    await expect(page.getByLabel('Authenticator code')).toBeVisible();
    // A wrong code is refused; the right one signs in.
    await page.getByLabel('Authenticator code').fill('000000');
    await page.getByRole('button', { name: 'Verify and sign in' }).click();
    await expect(alertBox(page)).toContainText('not valid');
    await signInWithCode(page, secret);
    await expect(page).toHaveURL(/\/workspace$/);
    await expect(page.getByTestId('workspace-heading')).toHaveText(workspaceName);
    await fresh.close();
  });
});
