/**
 * Consent and privacy in the browser (D2): a client admin sets up an application, a purpose (a second
 * person approves), a notice and the privacy centre; a Data Principal uses the public centre
 * (verifies by emailed code, withdraws consent, makes a request, raises a grievance); staff work the
 * request and the Data Principal reads the response; role limits hold. Synthetic @example.test
 * identities only. Webhook creation is not clicked through here: the platform refuses any address that
 * does not resolve to a public host, and a test must not depend on the internet.
 */
import { createHash } from 'node:crypto';
import { BASE_URL } from './env';
import { seedMembership, seedTenant } from '@dpdp/database/test-support';
import {
  expect,
  request as playwrightRequest,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import {
  alertBox,
  createVerifiedUser,
  enrolMfaViaApi,
  newContext,
  ownerDb,
  screenshotter,
  signInViaApi,
  suffix,
  uniqueEmail,
  waitForPortalCode,
} from './helpers';

const headers = { origin: BASE_URL };

test.describe.serial('consent and privacy screens', () => {
  const slug = `e2e-${suffix()}`;
  const principalEmail = uniqueEmail('principal');
  const officerEmail = uniqueEmail('officer');
  const deptEmail = uniqueEmail('dept');
  const seenCodes = new Set<string>();

  let tenantId = '';
  let admin: Page;
  let officer: Page;
  let dept: Page;
  let adminContext: BrowserContext;
  let officerContext: BrowserContext;
  let deptContext: BrowserContext;
  let appId = '';
  let noticeId = '';
  let noticeVersionId = '';
  let purposeVersionId = '';
  let requestRef = '';
  let secondRequestRef = '';
  let grievanceRef = '';

  async function member(
    browser: Browser,
    email: string,
    name: string,
    role: 'CLIENT_ADMIN' | 'PRIVACY_OFFICER' | 'DEPARTMENT_OWNER',
  ) {
    const context = await newContext(browser);
    const userId = await createVerifiedUser(context, email, name);
    await signInViaApi(context, email);
    if (role !== 'DEPARTMENT_OWNER') await enrolMfaViaApi(context);
    return { context, userId };
  }

  test.beforeAll(async ({ browser }) => {
    const owner = ownerDb();
    const a = await member(browser, uniqueEmail('cadmin'), 'Ada Admin', 'CLIENT_ADMIN');
    adminContext = a.context;
    const o = await member(browser, officerEmail, 'Olive Officer', 'PRIVACY_OFFICER');
    officerContext = o.context;
    const d = await member(browser, deptEmail, 'Dee Dept', 'DEPARTMENT_OWNER');
    deptContext = d.context;

    tenantId = (await seedTenant(owner, a.userId, 'ACTIVE')).id;
    await seedMembership(owner, tenantId, a.userId, 'CLIENT_ADMIN');
    await seedMembership(owner, tenantId, o.userId, 'PRIVACY_OFFICER');
    await seedMembership(owner, tenantId, d.userId, 'DEPARTMENT_OWNER');
    const trial = await owner.plan.findUniqueOrThrow({ where: { code: 'TRIAL' } });
    await owner.subscription.create({
      data: {
        tenantId,
        planId: trial.id,
        status: 'TRIALING',
        startsAt: new Date(),
        trialEndsAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000),
      },
    });
    // No tenant profile is seeded: the privacy contact is set on the settings screen (see the privacy centre test).
    for (const context of [adminContext, officerContext, deptContext]) {
      const select = await context.request.put('/api/v1/session/tenant', {
        headers,
        data: { tenant_id: tenantId },
      });
      expect(select.status()).toBe(200);
    }
    admin = await adminContext.newPage();
    officer = await officerContext.newPage();
    dept = await deptContext.newPage();
  });
  test.afterAll(async () => {
    await adminContext.close();
    await officerContext.close();
    await deptContext.close();
  });

  // ---- (a) the admin sets everything up -------------------------------------------------

  test('applications: create, add a domain (token shown once), create and revoke an API key', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await admin.goto('/consent/applications');
    await expect(admin.getByText('No applications yet')).toBeVisible();
    await admin.getByLabel('Name', { exact: true }).fill('E2E site');
    await admin.getByRole('button', { name: 'Create application' }).click();
    const card = admin.getByTestId('application-E2E site');
    await expect(card).toBeVisible();
    await expect(card.getByTestId('install-snippet')).toContainText('data-site-key="');

    await card.getByLabel('Host name').fill('shop.example.test');
    await card.getByRole('button', { name: 'Add domain' }).click();
    const shown = card.getByTestId('one-time-values');
    await expect(shown).toContainText('shown only once');
    await expect(shown.getByTestId('one-time-verification-token')).not.toBeEmpty();
    await expect(shown.getByTestId('one-time-dns-txt-record-name')).toContainText(
      '_dpdp-verify.shop.example.test',
    );
    await expect(card.getByRole('button', { name: 'Check DNS now' })).toBeVisible();
    await expect(card.getByText('HTTP file) is not available yet')).toBeVisible();
    await shown.getByRole('button', { name: 'I have stored it' }).click();
    await expect(card.getByTestId('one-time-values')).toHaveCount(0);

    await card.getByLabel('Key name').fill('Server key');
    await card.getByLabel('consent:write').check();
    await card.getByRole('button', { name: 'Create API key' }).click();
    await expect(card.getByTestId('one-time-api-key')).toContainText(/^dpdp_/);
    await shot('24-applications');
    await card.getByRole('button', { name: 'I have stored it' }).click();

    await card.getByTestId('revoke-Server key').getByRole('button', { name: 'Revoke' }).click();
    await expect(card.getByText('Revoke this key?')).toBeVisible();
    await card.getByRole('button', { name: 'Yes, continue' }).click();
    await expect(card.getByText('Revoked', { exact: true })).toBeVisible();

    const list = await adminContext.request.get('/api/v1/applications');
    appId = ((await list.json()) as { data: { id: string }[] }).data[0]!.id;
  });

  test('purposes: a second person approves, the creator cannot', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await admin.goto('/consent/purposes');
    const elements = admin.getByTestId('form-add-data-element');
    await elements.getByLabel('Name', { exact: true }).fill('Email address');
    await elements.getByRole('button', { name: 'Add data element' }).click();
    await expect(admin.getByTestId('data-elements')).toContainText('Email address');

    const form = admin.getByTestId('create-purpose');
    await form.getByLabel('Key').fill('newsletter');
    await form.getByLabel('Name', { exact: true }).fill('Newsletter');
    await form.getByLabel('Description', { exact: true }).fill('Send product updates by email.');
    await form.getByLabel('Email address').check();
    await form.getByRole('button', { name: 'Create purpose' }).click();
    const card = admin.getByTestId('purpose-newsletter');
    await expect(card).toBeVisible();
    await card.getByTestId('submit-newsletter-v1').getByRole('button').click();
    await expect(card.getByText('Pending approval')).toBeVisible();
    await expect(card.getByText('Another person must approve this.')).toBeVisible();
    await expect(card.getByRole('button', { name: 'Approve' })).toHaveCount(0);
    await shot('25-purposes');

    // The server refuses the creator even when the request is sent anyway.
    const purposes = await adminContext.request.get('/api/v1/purposes');
    const purpose = ((await purposes.json()) as { data: { versions: { id: string }[] }[] })
      .data[0]!;
    purposeVersionId = purpose.versions[0]!.id;
    const own = await adminContext.request.post(
      `/api/v1/purpose-versions/${purposeVersionId}/approve`,
      {
        headers,
      },
    );
    expect(own.status()).toBeGreaterThanOrEqual(400);

    await officer.goto('/consent/purposes');
    await officer
      .getByTestId('purpose-newsletter')
      .getByTestId('approve-newsletter-v1')
      .getByRole('button', { name: 'Approve' })
      .click();
    await expect(officer.getByTestId('purpose-newsletter').getByText('Approved')).toBeVisible();
  });

  test('legacy import: a report with row numbers, then a different admin approves', async ({}, testInfo) => {
    const shot = screenshotter(officer, testInfo);
    const header = 'subject_ref,ref_type,purpose_key,purpose_version,decision,occurred_at';
    const upload = async (page: Page, csv: string) => {
      await page.goto('/consent/imports');
      const form = page.getByTestId('form-import-csv');
      await form
        .getByLabel('Provenance')
        .fill('Newsletter sign-ups collected on the old site in 2024.');
      await form.getByLabel('CSV text').fill(csv);
      await form.getByRole('button', { name: 'Upload for validation' }).click();
      await expect(page.getByTestId('import-status')).toHaveText('Uploaded');
    };

    // A bad row rejects the whole file, and the report names the row and the code (never the value).
    await upload(
      officer,
      `${header}\nlegacy-1,CLIENT_REF,newsletter,1,GRANTED,2024-05-01T10:00:00Z\nlegacy-2,CLIENT_REF,nope,1,GRANTED,2024-05-01T10:00:00Z\n`,
    );
    await officer.getByTestId('import-validate').getByRole('button').click();
    await expect(officer.getByTestId('import-status')).toHaveText('Rejected');
    await expect(officer.getByTestId('import-errors')).toContainText('2');
    await expect(officer.getByTestId('import-errors')).toContainText('UNKNOWN_PURPOSE');
    await expect(officer.getByTestId('import-errors')).not.toContainText('legacy-2');

    // A clean file: the uploader (officer) cannot approve; a CLIENT_ADMIN who did not upload can.
    await upload(
      officer,
      `${header}\nlegacy-1,CLIENT_REF,newsletter,1,GRANTED,2024-05-01T10:00:00Z\n`,
    );
    await officer.getByTestId('import-validate').getByRole('button').click();
    await expect(officer.getByTestId('import-status')).toHaveText('Validated');
    await expect(officer.getByTestId('import-approve')).toHaveCount(0);
    await shot('37-import-validated');
    await admin.goto(officer.url());
    const approve = admin.getByTestId('import-approve');
    await approve.getByRole('button', { name: 'Approve and import' }).click();
    await approve.getByRole('button', { name: 'Yes, continue' }).click();
    await expect(admin.getByTestId('import-status')).toHaveText('Imported');
    await expect(admin.getByTestId('import-timeline')).not.toContainText('not yet');
  });

  test('cookie categories and trackers: add, refuse a bad pattern, switch off, preview', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await admin.goto(`/consent/applications/${appId}/cookies`);
    const essential = admin.getByTestId('add-category-essential');
    await essential.getByLabel('Key').fill('necessary');
    await essential.getByLabel('Name', { exact: true }).fill('Necessary');
    await essential.getByLabel('Description').fill('Needed for the site to work.');
    await essential.getByRole('button', { name: 'Add essential category' }).click();
    await expect(admin.getByTestId('category-necessary')).toContainText('Essential');

    const consent = admin.getByTestId('add-category-consent');
    await consent.getByLabel('Key').fill('analytics');
    await consent.getByLabel('Name', { exact: true }).fill('Analytics');
    await consent.getByLabel('Description').fill('Counts visits.');
    await consent.getByLabel('Controlling purpose').selectOption({ index: 0 });
    await consent.getByRole('button', { name: 'Add category that needs consent' }).click();
    const card = admin.getByTestId('category-analytics');
    await expect(card).toContainText('Needs consent');

    const add = card.getByTestId('add-tracker-analytics');
    await add.getByLabel('Name', { exact: true }).fill('Visit counter');
    await add.getByLabel('Pattern').fill('/regex.*/');
    await add.getByRole('button', { name: 'Add tracker' }).click();
    await expect(add.getByRole('alert')).toBeVisible();
    await add.getByLabel('Pattern').fill('_ga*');
    await add.getByRole('button', { name: 'Add tracker' }).click();
    await expect(card.getByRole('cell', { name: '_ga*' })).toBeVisible();
    const preview = admin.getByTestId('sdk-preview');
    await expect(preview).toContainText('"pattern": "_ga*"');
    await shot('38-cookies');

    await card.getByTestId('toggle-analytics-_ga*').getByRole('button').click();
    await expect(card.getByText('Switch on')).toBeVisible();
    await expect(preview).not.toContainText('_ga*');
  });

  test('developer centre: install snippet per application, validate example, no secrets', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await admin.goto('/consent/developers');
    await expect(admin.getByTestId('dev-snippet-E2E site')).toContainText('data-site-key="');
    // The snippet points at this app's /sdk/v1/sdk.js and pins the exact bytes it serves.
    const served = await adminContext.request.get('/sdk/v1/sdk.js');
    expect(served.status()).toBe(200);
    const integrity = `sha384-${createHash('sha384')
      .update(await served.body())
      .digest('base64')}`;
    const snippet = admin.getByTestId('dev-snippet-E2E site');
    await expect(snippet).toContainText(`src="${BASE_URL}/sdk/v1/sdk.js"`);
    await expect(snippet).toContainText(`integrity="${integrity}"`);
    await expect(snippet).toContainText('crossorigin="anonymous"');
    await expect(admin.getByTestId('dev-validate-request')).toContainText('/processing/validate');
    await expect(admin.getByTestId('dev-validate-response')).toContainText('decision_id');
    await expect(admin.getByText('subject-token.md')).toBeVisible();
    await expect(admin.locator('body')).not.toContainText(/dpdp_(live|test)_/);
    await shot('39-developers');
    // A privacy officer opens it too (consent:manage, product owner decision of 22 Dec 2026).
    await officer.goto('/consent/developers');
    await expect(officer.getByTestId('dev-snippet-E2E site')).toContainText('data-site-key="');
    await expect(officer.getByTestId('access-denied')).toHaveCount(0);
  });

  test('notices: draft with a live preview, approve, publish; history is read-only', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await admin.goto('/consent/notices');
    await admin.getByLabel('Name', { exact: true }).fill('Website notice');
    await admin.getByLabel('Application (optional)').selectOption({ label: 'E2E site' });
    await admin.getByRole('button', { name: 'Create notice' }).click();
    const card = admin.getByTestId('notice-Website notice');
    await expect(card).toBeVisible();
    await card.getByRole('link', { name: 'New version' }).click();
    await expect(admin.getByTestId('version-editor')).toBeVisible();

    await admin.getByLabel('Title').fill('Privacy notice');
    await admin.getByLabel('Heading').fill('How we use your data');
    // Markup typed into the content shows as text in the preview and is refused when saved.
    await admin.getByLabel('Paragraphs').fill('We use your email <b>only</b> for updates.');
    const body = admin.getByTestId('notice-body');
    await expect(body).toContainText('<b>only</b>');
    await expect(body.locator('b')).toHaveCount(0);
    await admin.getByRole('button', { name: 'Add link' }).click();
    await admin.getByRole('button', { name: 'Add link' }).click();
    await admin.getByLabel('Link text').nth(0).fill('Withdraw consent');
    await admin.getByLabel('Link address').nth(0).fill(`/p/${slug}/me?tab=consents`);
    await admin.getByLabel('Kind').nth(0).selectOption('WITHDRAWAL');
    await admin.getByLabel('Link text').nth(1).fill('Your rights');
    await admin.getByLabel('Link address').nth(1).fill(`/p/${slug}/verify?purpose=privacy_request`);
    await admin.getByLabel('Kind').nth(1).selectOption('RIGHTS');
    await admin.getByLabel('Newsletter (v1, newsletter)').check();
    await expect(admin.getByTestId('preview-title')).toHaveText('Privacy notice');
    await admin.getByRole('button', { name: 'Save as draft' }).click();
    await expect(alertBox(admin)).toBeVisible();

    await admin.getByLabel('Paragraphs').fill('We use your email only for updates.');
    await shot('26-notice-editor');
    await admin.getByRole('button', { name: 'Save as draft' }).click();
    await expect(admin).toHaveURL(/\/consent\/notices$/);
    await expect(card.getByText('Draft')).toBeVisible();

    await card
      .getByTestId('approve-Website notice-en-IN-v1')
      .getByRole('button', { name: 'Approve' })
      .click();
    await expect(card.getByText('Approved', { exact: true })).toBeVisible();
    const publish = card.getByTestId('publish-Website notice-en-IN-v1');
    await publish.getByRole('button', { name: 'Publish' }).click();
    await expect(publish.getByText('Publish this version?')).toBeVisible();
    await publish.getByRole('button', { name: 'Yes, continue' }).click();
    await expect(card.getByText('Published', { exact: true })).toBeVisible();
    await shot('27-notices');

    // A second version replaces it; the first is then SUPERSEDED and opens read-only with its hash.
    const notices = await adminContext.request.get('/api/v1/notices');
    const n = ((await notices.json()) as { data: { id: string; versions: { id: string }[] }[] })
      .data[0]!;
    noticeId = n.id;
    noticeVersionId = n.versions[0]!.id;
    const second = await adminContext.request.post(`/api/v1/notices/${noticeId}/versions`, {
      headers,
      data: {
        locale: 'en-IN',
        title: 'Privacy notice (updated)',
        content: {
          sections: [
            {
              heading: 'How we use your data',
              paragraphs: ['Updated text.'],
              links: [
                {
                  label: 'Withdraw consent',
                  href: `/p/${slug}/me?tab=consents`,
                  kind: 'WITHDRAWAL',
                },
                {
                  label: 'Your rights',
                  href: `/p/${slug}/verify?purpose=privacy_request`,
                  kind: 'RIGHTS',
                },
              ],
            },
          ],
        },
        purposes: [{ purpose_version_id: purposeVersionId, is_optional: true, display_order: 0 }],
      },
    });
    expect(second.status()).toBe(201);
    const v2 = ((await second.json()) as { id: string }).id;
    expect(
      (
        await adminContext.request.post(`/api/v1/notice-versions/${v2}/approve`, { headers })
      ).status(),
    ).toBe(200);
    expect(
      (
        await adminContext.request.post(`/api/v1/notices/${noticeId}/publish`, {
          headers,
          data: { notice_version_id: v2 },
        })
      ).status(),
    ).toBe(200);
    await admin.goto(`/consent/notices/${noticeId}/versions/${noticeVersionId}`);
    await expect(admin.getByText('Superseded', { exact: true })).toBeVisible();
    await expect(admin.getByTestId('content-hash')).toHaveText(/^[0-9a-f]{64}$/);
    await expect(admin.getByRole('main').getByRole('button')).toHaveCount(0);
    // The published version is the one the public sees.
    noticeVersionId = v2;
  });

  test('privacy centre settings: the server refuses bad input and shows why; publish', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await admin.goto('/privacy/centre');
    await expect(admin.getByTestId('centre-status')).toHaveText('Not published');
    await admin.getByLabel('Address (slug)').fill(slug);
    await admin.getByLabel('Display name').fill('Synthetic Shop');
    await admin.getByLabel('Primary colour (optional)').fill('red');
    await admin.getByRole('button', { name: 'Save settings' }).click();
    await expect(alertBox(admin)).toBeVisible();
    await admin.getByLabel('Primary colour (optional)').fill('#1f4e79');
    await admin.getByRole('button', { name: 'Save settings' }).click();
    await expect(admin.getByText('Saved.')).toBeVisible();
    // No privacy contact yet: the server refuses to publish and says why.
    await admin.getByRole('button', { name: 'Publish privacy centre' }).click();
    await expect(alertBox(admin)).toContainText('privacy contact');
    await expect(admin.getByTestId('centre-status')).toHaveText('Not published');

    // The contact screen: bad input is refused, valid input is saved, and nothing is defaulted.
    await admin.getByRole('link', { name: 'Privacy contact and response period' }).click();
    const contact = admin.getByTestId('contact-settings');
    await expect(contact.getByLabel('Rights request response period (days)')).toHaveValue('');
    await contact.getByLabel('Privacy contact name').fill('Priya Contact');
    await contact.getByLabel('Privacy contact email').fill('privacy@example.test');
    await contact.getByLabel('Postal address').fill('1 Synthetic Road, Example City');
    await contact.getByLabel('Rights request response period (days)').fill('400');
    await contact.getByRole('button', { name: 'Save' }).click();
    await expect(alertBox(admin)).toBeVisible();
    await contact.getByLabel('Rights request response period (days)').fill('');
    await contact.getByRole('button', { name: 'Save' }).click();
    await expect(admin.getByText('Saved.')).toBeVisible();

    await admin.goto('/privacy/centre');
    await admin.getByRole('button', { name: 'Publish privacy centre' }).click();
    await expect(admin.getByTestId('centre-status')).toHaveText('Published');
    await shot('28-privacy-centre-settings');
  });

  test('webhooks: the screen loads, and the server refuses a non-public address with its reason', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await admin.goto('/consent/webhooks');
    await expect(admin.getByText('No webhooks yet')).toBeVisible();
    await admin.getByLabel('HTTPS address').fill('https://127.0.0.1/hook');
    await admin.getByLabel('consent.withdrawn').check();
    await admin.getByRole('button', { name: 'Create webhook' }).click();
    await expect(alertBox(admin)).toBeVisible();
    await expect(admin.getByText('No webhooks yet')).toBeVisible();
    await shot('29-webhooks');
  });

  // ---- (b) the Data Principal ----------------------------------------------------------

  test('a Data Principal reads the centre and the notice; an unknown address is a plain 404', async ({
    browser,
  }, testInfo) => {
    // Seed one consent through the server API (what a client's backend does), as the SDK would.
    const key = await adminContext.request.post(`/api/v1/applications/${appId}/api-keys`, {
      headers,
      data: { name: 'Seed key', scopes: ['consent:write'] },
    });
    const secret = ((await key.json()) as { secret: string }).secret;
    const server = await playwrightRequest.newContext({ baseURL: BASE_URL });
    const granted = await server.post('/api/v1/consent/events', {
      headers: {
        authorization: `Bearer ${secret}`,
        'idempotency-key': `e2e-${suffix()}-${suffix()}`,
      },
      data: {
        subject_ref: principalEmail,
        notice_version_id: noticeVersionId,
        occurred_at: new Date().toISOString(),
        nonce: `${suffix()}${suffix()}${suffix()}`,
        decisions: [{ purpose_version_id: purposeVersionId, decision: 'GRANTED' }],
      },
    });
    expect(granted.status(), await granted.text()).toBe(201);
    await server.dispose();

    const context = await newContext(browser);
    const page = await context.newPage();
    const shot = screenshotter(page, testInfo);
    await page.goto(`/p/${slug}`);
    await expect(page.getByTestId('centre-name')).toHaveText('Synthetic Shop');
    await expect(page.getByTestId('privacy-contact')).toContainText('privacy@example.test');
    await expect(page.getByTestId('notice-list')).toContainText('Privacy notice (updated)');
    await shot('30-portal-home');
    await page.getByTestId('notice-list').getByRole('link').click();
    await expect(page.getByTestId('notice-title')).toHaveText('Privacy notice (updated)');
    await expect(page.getByTestId('notice-body')).toContainText('Updated text.');
    await expect(page.getByRole('link', { name: 'Withdraw consent' })).toBeVisible();
    await shot('31-portal-notice');

    await page.goto('/p/does-not-exist');
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await page.goto(`/p/${slug}/notices/00000000-0000-4000-8000-000000000000`);
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();

    // 360 px wide: nothing scrolls sideways.
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto(`/p/${slug}`);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await context.close();
  });

  // One browser context for the principal across the next tests (its cookies hold the portal session).
  let principal: Page;
  let principalContext: BrowserContext;

  async function verify(purpose: string) {
    await principal.goto(`/p/${slug}/verify?purpose=${purpose}`);
    await principal.getByLabel('Your email address').fill(principalEmail);
    await principal.getByRole('button', { name: 'Send me a code' }).click();
    await expect(principal.getByTestId('verify-sent')).toBeVisible();
    await expect(principal.getByTestId('verify-status')).toContainText('expires at');
    await expect(principal.getByTestId('verify-status')).toContainText('of 5');
    const code = await waitForPortalCode(principalEmail, seenCodes);
    await principal.getByLabel('The 6-digit code').fill(code);
    await principal.getByRole('button', { name: 'Verify' }).click();
  }

  test('the Data Principal verifies by email code and withdraws consent', async ({
    browser,
  }, testInfo) => {
    principalContext = await newContext(browser);
    principal = await principalContext.newPage();
    const shot = screenshotter(principal, testInfo);

    // Without a session the page asks for the check first.
    await principal.goto(`/p/${slug}/me?tab=consents`);
    await expect(principal.getByTestId('needs-verify')).toBeVisible();

    await principal.goto(`/p/${slug}/verify?purpose=manage_consent`);
    await principal.getByLabel('Your email address').fill(principalEmail);
    await principal.getByRole('button', { name: 'Send me a code' }).click();
    await shot('32-portal-verify');
    // A wrong code is refused with the same plain message.
    await principal.getByLabel('The 6-digit code').fill('000000');
    await principal.getByRole('button', { name: 'Verify' }).click();
    await expect(alertBox(principal)).toContainText('not right, or it has expired');
    await expect(principal.getByTestId('verify-status')).toContainText('4 of 5');
    const code = await waitForPortalCode(principalEmail, seenCodes);
    await principal.getByLabel('The 6-digit code').fill(code);
    await principal.getByRole('button', { name: 'Verify' }).click();

    await expect(principal).toHaveURL(/\/me\?tab=consents$/);
    const list = principal.getByTestId('consent-list');
    await expect(list).toContainText('Newsletter');
    await expect(list).toContainText('Granted');
    await shot('33-portal-consents');
    await principal.getByRole('button', { name: 'Withdraw consent: Newsletter' }).click();
    await expect(principal.getByText('Withdraw your consent for “Newsletter”?')).toBeVisible();
    await principal.getByRole('button', { name: 'Yes, withdraw' }).click();
    await expect(principal.getByTestId('withdraw-receipt')).toContainText('Receipt:');
    await expect(list).toContainText('Withdrawn');
    await expect(principal.getByRole('button', { name: /Withdraw consent/ })).toHaveCount(0);
  });

  test('the consent ledger: look a subject up by reference, read the events, verify the chain', async ({}, testInfo) => {
    const shot = screenshotter(admin, testInfo);
    await admin.goto('/consent/ledger');
    await admin.getByLabel('Subject reference').fill('nobody-with-this-reference');
    await admin.getByRole('button', { name: 'Find' }).click();
    await expect(alertBox(admin)).toContainText('No consent was recorded for that reference');
    // The Data Principal's consent was recorded under their normalised email (privacy-centre convention).
    await admin.getByLabel('Subject reference').fill(principalEmail);
    await admin.getByRole('button', { name: 'Find' }).click();
    await expect(admin).toHaveURL(/\/consent\/ledger\?subject=/);
    const rows = admin.getByRole('row');
    await expect(rows.filter({ hasText: 'Granted' })).toHaveCount(1);
    await expect(rows.filter({ hasText: 'Withdrawn' })).toHaveCount(1);
    await admin.getByRole('button', { name: 'Verify chain' }).click();
    await expect(admin.getByTestId('chain-ok')).toContainText('The chain is intact: 2 events');
    await shot('33b-consent-ledger');
  });

  test('the Data Principal raises requests (and a nominee) and a grievance', async ({}, testInfo) => {
    const shot = screenshotter(principal, testInfo);
    await verify('privacy_request');
    await expect(principal).toHaveURL(/\/me\?tab=requests$/);
    await principal.getByLabel('What do you need?').selectOption({ label: 'Access my data' });
    await principal
      .getByLabel('Details')
      .fill('Please send me a copy of the data you hold about me.');
    await principal.getByRole('button', { name: 'Send request' }).click();
    const sent = principal.getByTestId('request-sent');
    await expect(sent).toContainText(/PR-\d{4}-\d{6}/);
    requestRef = /PR-\d{4}-\d{6}/.exec(await sent.innerText())![0];

    await principal.getByLabel('What do you need?').selectOption({ label: 'Correct my data' });
    await principal.getByLabel('Details').fill('My surname is spelled wrong.');
    await principal.getByRole('button', { name: 'Send request' }).click();
    await expect(sent).not.toContainText(requestRef);
    secondRequestRef = /PR-\d{4}-\d{6}/.exec(await sent.innerText())![0];
    await expect(principal.getByTestId('request-list')).toContainText(requestRef);
    await expect(principal.getByTestId(`status-${requestRef}`)).toHaveText('Identity verified');

    await principal
      .getByLabel('What do you need?')
      .selectOption({ label: 'Nominate someone to act for me' });
    await principal.getByLabel('Nominee’s name').fill('Nina Nominee');
    await principal.getByLabel('Nominee’s email or phone').fill('nina@example.test');
    await principal.getByRole('button', { name: 'Send request' }).click();
    await expect(principal.getByTestId('nomination-list')).toContainText('Nina Nominee');
    await shot('34-portal-requests');
    await principal.getByRole('button', { name: 'Revoke nomination: Nina Nominee' }).click();
    await expect(principal.getByText('Revoke this nomination?')).toBeVisible();
    await principal.getByRole('button', { name: 'Yes, revoke' }).click();
    await expect(principal.getByTestId('nomination-list')).toContainText('Revoked');

    await verify('grievance');
    await expect(principal).toHaveURL(/\/me\?tab=grievances$/);
    await principal.getByLabel('What is it about?').selectOption({ label: 'Consent' });
    await principal
      .getByLabel('Describe the problem')
      .fill('I still got an email after I withdrew.');
    await principal.getByRole('button', { name: 'Send grievance' }).click();
    const gsent = principal.getByTestId('grievance-sent');
    await expect(gsent).toContainText(/GR-\d{4}-\d{6}/);
    grievanceRef = /GR-\d{4}-\d{6}/.exec(await gsent.innerText())![0];
    await expect(principal.getByTestId('grievance-list')).toContainText(grievanceRef);
  });

  // ---- (c) staff work the request; the principal reads the response -----------------------------

  test('staff assign, work, respond and close the request', async ({}, testInfo) => {
    const shot = screenshotter(officer, testInfo);
    await officer.goto('/privacy/requests');
    await expect(officer.getByTestId('request-rows')).toContainText(requestRef);
    await expect(officer.getByTestId('request-rows')).toContainText(secondRequestRef);
    await officer.getByRole('link', { name: requestRef }).click();
    await expect(officer.getByTestId('request-status')).toHaveText('Verified');
    await expect(officer.getByTestId('request-details')).toContainText('send me a copy');

    const status = officer.getByTestId('request-status');
    await officer
      .getByTestId('action-assign')
      .getByLabel('Assign to')
      .selectOption({ label: `Olive Officer (${officerEmail})` });
    await officer.getByTestId('action-assign').getByRole('button', { name: 'Assign' }).click();
    await expect(status).toHaveText('Assigned');
    await officer.getByTestId('action-start').getByRole('button', { name: 'Start work' }).click();
    await expect(status).toHaveText('In progress');

    const approve = officer.getByTestId('action-approve_action');
    await approve.getByLabel('What will be done').fill('Send a copy of the data by email.');
    await approve.getByRole('button', { name: 'Approve action' }).click();
    await expect(approve.getByText('Approve the action?')).toBeVisible();
    await approve.getByRole('button', { name: 'Yes, continue' }).click();
    await expect(status).toHaveText('Action approved');

    const respond = officer.getByTestId('action-respond');
    await respond
      .getByLabel('Response to the Data Principal')
      .fill('Your copy has been emailed to you.');
    await respond.getByRole('button', { name: 'Send response' }).click();
    await expect(status).toHaveText('Responded');
    await shot('35-staff-request');
    const close = officer.getByTestId('action-close');
    await close.getByRole('button', { name: 'Close' }).click();
    await expect(close.getByText('Close it?')).toBeVisible();
    await close.getByRole('button', { name: 'Yes, continue' }).click();
    await expect(status).toHaveText('Closed');
    await expect(officer.getByTestId('timeline')).toContainText('Responded');

    // A grievance: assign, start, resolve.
    await officer.goto('/privacy/grievances');
    await officer.getByRole('link', { name: grievanceRef }).click();
    await expect(officer.getByTestId('grievance-description')).toContainText('after I withdrew');
    const gstatus = officer.getByTestId('grievance-status');
    await officer
      .getByTestId('action-assign')
      .getByLabel('Assign to')
      .selectOption({ label: `Olive Officer (${officerEmail})` });
    await officer.getByTestId('action-assign').getByRole('button', { name: 'Assign' }).click();
    await expect(gstatus).toHaveText('Assigned');
    await officer.getByTestId('action-start').getByRole('button', { name: 'Start work' }).click();
    await expect(gstatus).toHaveText('In progress');
    await officer
      .getByTestId('action-resolve')
      .getByLabel('Resolution summary')
      .fill('We stopped the emails.');
    await officer.getByTestId('action-resolve').getByRole('button', { name: 'Resolve' }).click();
    await expect(gstatus).toHaveText('Resolved');
  });

  test('staff log a request and a grievance received by phone, and verify the identity', async ({}, testInfo) => {
    const shot = screenshotter(officer, testInfo);
    await officer.goto('/privacy/requests');
    await officer.getByRole('link', { name: 'Log a request' }).click();
    const form = officer.getByTestId('form-log-request');
    await form.getByLabel('Type').selectOption('CORRECTION');
    await form.getByLabel('Received by').selectOption('PHONE');
    await form.getByLabel("Requester's name").fill('Pia Phone');
    await form.getByLabel("Requester's phone").fill('+910000000042');
    await form.getByLabel('What they asked').fill('Please correct my surname.');
    await shot('36-log-request');
    await form.getByRole('button', { name: 'Log a request' }).click();
    const status = officer.getByTestId('request-status');
    await expect(status).toHaveText('Identity pending');
    await expect(officer.getByTestId('request-details')).toContainText('correct my surname');
    const verify = officer.getByTestId('action-verify_identity');
    await verify.getByLabel('How was identity checked?').selectOption('MANUAL_OTHER');
    await verify.getByLabel('What was reviewed').fill('Called back on the number on file.');
    await verify.getByRole('button', { name: 'Verify identity' }).click();
    await expect(status).toHaveText('Verified');

    await officer.goto('/privacy/grievances');
    await officer.getByRole('link', { name: 'Log a grievance' }).click();
    const g = officer.getByTestId('form-log-grievance');
    await g.getByLabel('Received by').selectOption('IN_PERSON');
    await g.getByLabel('What the complaint is about').fill('Asked at the counter about a notice.');
    await g.getByRole('button', { name: 'Log a grievance' }).click();
    await expect(officer.getByTestId('grievance-status')).toHaveText('Received');
    await expect(officer.getByTestId('grievance-description')).toContainText('at the counter');
  });

  test('the Data Principal sees the staff response only in the privacy centre', async () => {
    await verify('privacy_request');
    await expect(principal).toHaveURL(/\/me\?tab=requests$/);
    await expect(principal.getByTestId(`status-${requestRef}`)).toHaveText('Closed');
    await principal.getByRole('button', { name: `View ${requestRef}` }).click();
    await expect(principal.getByTestId('staff-response')).toHaveText(
      'Your copy has been emailed to you.',
    );
    await principalContext.close();
  });

  // ---- (d) role limits -------------------------------------------------------------------------

  test('a privacy officer opens the D2 admin screens but gets no API key controls, and the server agrees', async () => {
    // Product owner decision, 22 Dec 2026: consent:manage for PRIVACY_OFFICER; API keys stay CLIENT_ADMIN's.
    await officer.goto('/workspace');
    const nav = officer.getByRole('navigation', { name: 'Workspace' });
    await expect(nav.getByRole('link', { name: 'Requests' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Notices' })).toBeVisible();
    for (const name of ['Applications', 'Developers', 'Privacy centre', 'Webhooks']) {
      await expect(nav.getByRole('link', { name, exact: true }), name).toBeVisible();
    }
    for (const path of [
      '/consent/applications',
      '/consent/developers',
      '/consent/webhooks',
      '/privacy/centre',
    ]) {
      await officer.goto(path);
      await expect(officer.getByTestId('access-denied'), path).toHaveCount(0);
    }
    // Applications: domains and subject-signing secrets are theirs to manage, API keys are not. A live key
    // made by the admin is listed for the officer (metadata only) without its rotate and revoke controls.
    const live = await adminContext.request.post(`/api/v1/applications/${appId}/api-keys`, {
      headers,
      data: { name: 'Officer view key', scopes: ['consent:read'] },
    });
    expect(live.status()).toBe(201);
    await officer.goto('/consent/applications');
    const card = officer.getByTestId('application-E2E site');
    await expect(card.getByTestId('add-domain-E2E site')).toBeVisible();
    await expect(card.getByTestId('create-secret-E2E site')).toBeVisible();
    await expect(card.getByTestId('create-key-E2E site')).toHaveCount(0);
    await expect(card.getByTestId('keys-admin-only-E2E site')).toBeVisible();
    await expect(card.getByRole('cell', { name: 'Officer view key' })).toBeVisible();
    await expect(card.getByTestId('rotate-Officer view key')).toHaveCount(0);
    await expect(card.getByTestId('revoke-Officer view key')).toHaveCount(0);
    // The admin's page has them, so the checks above are not vacuous.
    await admin.goto('/consent/applications');
    await expect(admin.getByTestId('rotate-Officer view key')).toBeVisible();
    const key = await officerContext.request.post(`/api/v1/applications/${appId}/api-keys`, {
      headers,
      data: { name: 'Sneaky', scopes: ['consent:read'] },
    });
    expect(key.status()).toBe(403);
    expect((await officerContext.request.get('/api/v1/webhooks')).status()).toBe(200);
    // Team management stays with the client admin.
    const invite = await officerContext.request.post('/api/v1/users/invite', {
      headers,
      data: { email: 'officer-invite@example.test', role: 'AUDITOR' },
    });
    expect(invite.status()).toBe(403);
  });

  test('a department owner sees only the requests assigned to them', async () => {
    // The officer assigns the second request to the department owner.
    await officer.goto('/privacy/requests');
    await officer.getByRole('link', { name: secondRequestRef }).click();
    await officer
      .getByTestId('action-assign')
      .getByLabel('Assign to')
      .selectOption({ label: `Dee Dept (${deptEmail})` });
    await officer.getByTestId('action-assign').getByRole('button', { name: 'Assign' }).click();
    await expect(officer.getByTestId('request-status')).toHaveText('Assigned');

    await dept.goto('/privacy/requests');
    const rows = dept.getByTestId('request-rows');
    await expect(rows).toContainText(secondRequestRef);
    await expect(rows).not.toContainText(requestRef);
    await expect(dept.getByText('You see only requests assigned to you.')).toBeVisible();

    await dept.getByRole('link', { name: secondRequestRef }).click();
    await expect(dept.getByTestId('action-start')).toBeVisible();
    await expect(dept.getByTestId('action-assign')).toHaveCount(0);
    await dept.getByTestId('action-start').getByRole('button', { name: 'Start work' }).click();
    await expect(dept.getByTestId('request-status')).toHaveText('In progress');
    await expect(dept.getByTestId('action-refuse')).toHaveCount(0);

    // Someone else's request is not theirs to open; grievances are not part of their role at all.
    const all = await officerContext.request.get('/api/v1/privacy-requests');
    const first = ((await all.json()) as { data: { id: string; reference: string }[] }).data.find(
      (r) => r.reference === requestRef,
    )!;
    await dept.goto(`/privacy/requests/${first.id}`);
    await expect(dept.getByTestId('request-status')).toHaveCount(0);
    await dept.goto('/privacy/grievances');
    await expect(dept.getByTestId('access-denied')).toBeVisible();
    // Nor are the D2 admin screens (no consent:manage).
    for (const path of ['/consent/applications', '/consent/webhooks', '/privacy/centre']) {
      await dept.goto(path);
      await expect(dept.getByTestId('access-denied'), path).toBeVisible();
    }
    await dept.goto('/privacy/grievances');
    await expect(
      dept.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: 'Grievances' }),
    ).toHaveCount(0);

    // Even a forged write is refused by the API.
    const forged = await deptContext.request.patch(`/api/v1/privacy-requests/${first.id}`, {
      headers,
      data: { action: 'reopen', reason: 'not mine' },
    });
    expect(forged.status()).toBeGreaterThanOrEqual(403);
  });
});
