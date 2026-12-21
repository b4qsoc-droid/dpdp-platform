/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are dynamic JSON checked field by field */
/**
 * The D2 objects (consent, privacy, webhooks) of one workspace for the release gates, created THROUGH
 * THE API as real people would: officers approve each other's purposes, a client admin creates the
 * application, the notice is published, a consent decision is recorded with a site key, and a data
 * principal verifies an email and files a request, a nomination and a grievance in the portal.
 * Only what no route can create is inserted as the owner role: the privacy contact the centre needs
 * before it can be published, and a webhook delivery (the worker makes those).
 */
import { randomUUID } from 'node:crypto';
import type { AuthServer } from '@dpdp/auth';
import type { OwnerClient } from '@dpdp/database/test-support';
import { expect } from 'vitest';
import { Browser, waitForEmail } from '../../../../packages/auth/test/support/helpers.js';
import { call, type Workspace } from '../../../../packages/auth/test/support/tenants.js';
import type { Ids } from './route-cases.js';

/** The two lookups that need the internet, answered locally by the gate's server. */
export class ProvenDomains {
  readonly proven = new Set<string>();
  async check(input: { hostname: string }) {
    return this.proven.has(input.hostname);
  }
}

export type D2Ids = Pick<
  Ids,
  | 'application'
  | 'domain'
  | 'apiKey'
  | 'signingSecret'
  | 'dataElement'
  | 'purpose'
  | 'purposeVersion'
  | 'liveVersion'
  | 'cookieCategory'
  | 'tracker'
  | 'notice'
  | 'noticeVersion'
  | 'consentImport'
  | 'receipt'
  | 'subject'
  | 'privacyRequest'
  | 'grievance'
  | 'nomination'
  | 'webhook'
  | 'delivery'
  | 'centreSlug'
  | 'siteKey'
  | 'apiSecret'
  | 'subjectRef'
> & {
  /** The verified origin of the application: the only origin its site key works from. */
  origin: string;
  /** The application's subject-signing secret, shown once at creation (B5). */
  signing: { kid: string; secret: string };
  /** The data principal's address. */
  portalEmail: string;
  /** Portal sessions of that person, one per verification purpose. */
  portal: Record<'manage_consent' | 'privacy_request' | 'grievance', PortalSession>;
};

export interface PortalSession {
  browser: Browser;
  csrf: string;
}

const content = {
  sections: [
    {
      heading: 'How we use your data',
      paragraphs: ['We use your email address for product updates.'],
      links: [
        { label: 'Withdraw consent', href: '/privacy/withdraw', kind: 'WITHDRAWAL' },
        { label: 'Your rights', href: 'https://www.example.test/rights', kind: 'RIGHTS' },
      ],
    },
  ],
};

const ok = (res: { status: number; body: any }, status: number | number[], what: string) =>
  expect([status].flat(), `${what}: ${res.status} ${JSON.stringify(res.body)}`).toContain(
    res.status,
  );

/** One portal session: the data principal asks for a code, reads it from the inbox and completes. */
export async function portalSession(
  server: AuthServer,
  slug: string,
  email: string,
  purpose: keyof D2Ids['portal'],
): Promise<PortalSession> {
  const browser = new Browser(server);
  const start = await browser.json<any>(`/api/v1/public/privacy-centres/${slug}/verify/start`, {
    body: { email, purpose },
  });
  ok(start, 202, 'verify/start');
  const text = await waitForEmail(email, 'verification code');
  const code = /\b(\d{6})\b/.exec(text)![1]!;
  const done = await browser.json<any>(`/api/v1/public/privacy-centres/${slug}/verify/complete`, {
    body: { verification_id: start.body.verification_id, code },
  });
  ok(done, 200, 'verify/complete');
  return { browser, csrf: done.body.csrf_token };
}

/** Portal call with the session cookie and the CSRF header (writes). */
export const portalCall = (
  s: PortalSession,
  slug: string,
  method: string,
  path: string,
  body?: unknown,
) =>
  s.browser.json<any>(`/api/v1/public/privacy-centres/${slug}${path}`, {
    method,
    ...(body === undefined ? {} : { body }),
    headers: { 'x-csrf-token': s.csrf },
  });

export async function seedD2(opts: {
  server: AuthServer;
  owner: OwnerClient;
  ws: Workspace;
  domains: ProvenDomains;
  label: string;
}): Promise<D2Ids> {
  const { server, owner, ws, domains, label } = opts;
  const tag = `${label}${randomUUID().slice(0, 6)}`;
  const admin = ws.admin;
  const officer = await ws.as('PRIVACY_OFFICER');
  const approver = await ws.as('PRIVACY_OFFICER');

  // M08: a data element, an APPROVED purpose and a draft second version.
  const element = await call(officer, 'POST', '/api/v1/data-elements', { name: `Email ${tag}` });
  ok(element, 201, 'data element');
  const purpose = await call(officer, 'POST', '/api/v1/purposes', {
    key: 'gate_purpose',
    name: 'Product updates',
    description: 'We email product updates to people who agree to them.',
    lawful_ground: 'CONSENT',
    data_element_ids: [element.body.id],
  });
  ok(purpose, 201, 'purpose');
  ok(
    await call(officer, 'POST', `/api/v1/purpose-versions/${purpose.body.version_id}/submit`),
    200,
    'submit',
  );
  ok(
    await call(approver, 'POST', `/api/v1/purpose-versions/${purpose.body.version_id}/approve`),
    200,
    'approve',
  );
  const draft = await call(officer, 'POST', `/api/v1/purposes/${purpose.body.id}/versions`, {
    description: 'We email product updates and release notes to people who agree.',
  });
  ok(draft, 201, 'purpose version');

  // M07: an application with a verified domain and a server API key.
  const hostname = `shop-${tag}.example.test`;
  const origin = `https://${hostname}`;
  const app = await call(admin, 'POST', '/api/v1/applications', {
    name: `Shop ${tag}`,
    environment: 'DEVELOPMENT',
  });
  ok(app, 201, 'application');
  const domain = await call(admin, 'POST', `/api/v1/applications/${app.body.id}/domains`, {
    hostname,
    method: 'DNS_TXT',
  });
  ok(domain, 201, 'domain');
  domains.proven.add(hostname);
  ok(
    await call(
      admin,
      'POST',
      `/api/v1/applications/${app.body.id}/domains/${domain.body.id}/verify`,
    ),
    200,
    'verify domain',
  );
  const key = await call(admin, 'POST', `/api/v1/applications/${app.body.id}/api-keys`, {
    name: 'Gate backend',
    scopes: ['consent:read', 'consent:write'],
  });
  ok(key, 201, 'api key');
  const signing = await call(
    admin,
    'POST',
    `/api/v1/applications/${app.body.id}/subject-signing-secrets`,
    {},
  );
  ok(signing, 201, 'subject-signing secret');

  // M11: a cookie category and a tracker.
  const category = await call(
    officer,
    'POST',
    `/api/v1/applications/${app.body.id}/cookie-categories`,
    {
      key: 'analytics',
      name: 'Analytics',
      description: 'Counts visits to improve the site.',
      essential: false,
      purpose_id: purpose.body.id,
    },
  );
  ok(category, 201, 'cookie category');
  const tracker = await call(
    officer,
    'POST',
    `/api/v1/cookie-categories/${category.body.id}/trackers`,
    {
      name: 'Visit counter',
      type: 'COOKIE',
      pattern: '_gate_visits',
    },
  );
  ok(tracker, 201, 'tracker');

  // M09: a notice with one approved, published version that names the purpose.
  const notice = await call(officer, 'POST', '/api/v1/notices', {
    name: `Website notice ${tag}`,
    channel: 'WEB',
    application_id: app.body.id,
  });
  ok(notice, 201, 'notice');
  const version = await call(officer, 'POST', `/api/v1/notices/${notice.body.id}/versions`, {
    locale: 'en-IN',
    title: 'Privacy notice',
    content,
    purposes: [
      { purpose_version_id: purpose.body.version_id, is_optional: true, display_order: 0 },
    ],
  });
  ok(version, 201, 'notice version');
  ok(
    await call(officer, 'POST', `/api/v1/notice-versions/${version.body.id}/approve`),
    200,
    'approve notice',
  );
  ok(
    await call(officer, 'POST', `/api/v1/notices/${notice.body.id}/publish`, {
      notice_version_id: version.body.id,
    }),
    200,
    'publish notice',
  );

  // M10: one consent decision recorded with the site key (a receipt and a subject), and a legacy import.
  const subjectRef = `subject-${tag}`;
  const headers = { 'x-site-key': app.body.site_key };
  const config = await new Browser(server).json<any>('/api/v1/sdk/config', { headers, origin });
  ok(config, 200, 'sdk config');
  const receipt = await new Browser(server).json<any>('/api/v1/consent/events', {
    body: {
      subject_ref: subjectRef,
      notice_version_id: version.body.id,
      occurred_at: new Date().toISOString(),
      nonce: `n_${randomUUID().replaceAll('-', '')}`,
      decisions: [{ purpose_version_id: purpose.body.version_id, decision: 'GRANTED' }],
      sdk_token: config.body.sdk_token,
    },
    headers: { ...headers, 'idempotency-key': `idem_${randomUUID().replaceAll('-', '')}` },
    origin,
  });
  ok(receipt, [200, 201], 'consent event');
  const batch = await call(admin, 'POST', '/api/v1/consent/imports', {
    application_id: app.body.id,
    provenance: 'Synthetic legacy export for the release gate.',
    csv: 'subject_ref,ref_type,purpose_key,purpose_version,decision,occurred_at\nlegacy-1,CLIENT_REF,gate_purpose,1,GRANTED,2026-01-01T00:00:00Z\n',
  });
  ok(batch, 201, 'import');

  // M14: the privacy centre. The privacy contact is the profile the publish step requires.
  await owner.tenantProfile.create({
    data: {
      tenantId: ws.tenantId,
      legalName: 'Synthetic Pvt Ltd',
      privacyContactName: 'Priya Contact',
      privacyContactEmail: `privacy-${tag}@example.test`,
      grievanceSlaDays: 30,
    },
  });
  const centreSlug = `gate-${tag}`.toLowerCase();
  ok(
    await call(admin, 'PUT', '/api/v1/privacy-centre', {
      slug: centreSlug,
      display_name: `Centre ${tag}`,
    }),
    200,
    'centre',
  );
  ok(await call(admin, 'POST', '/api/v1/privacy-centre/publish'), 200, 'publish centre');

  // M15 / M16: a data principal verifies their email and files a request, a nomination and a grievance.
  const portalEmail = `principal-${tag}@example.test`.toLowerCase();
  const portal = {
    manage_consent: await portalSession(server, centreSlug, portalEmail, 'manage_consent'),
    privacy_request: await portalSession(server, centreSlug, portalEmail, 'privacy_request'),
    grievance: await portalSession(server, centreSlug, portalEmail, 'grievance'),
  };
  const request = await portalCall(portal.privacy_request, centreSlug, 'POST', '/me/requests', {
    type: 'ACCESS',
    details: 'TEST gate request',
  });
  ok(request, 201, 'portal request');
  ok(
    await portalCall(portal.privacy_request, centreSlug, 'POST', '/me/requests', {
      type: 'NOMINATION',
      nominee: { name: 'Synthetic Nominee', contact: `nominee-${tag}@example.test` },
    }),
    201,
    'nomination',
  );
  const nominations = await portalCall(
    portal.privacy_request,
    centreSlug,
    'GET',
    '/me/nominations',
  );
  ok(nominations, 200, 'nominations');
  const grievance = await portalCall(portal.grievance, centreSlug, 'POST', '/me/grievances', {
    category: 'OTHER',
    description: 'TEST gate grievance',
  });
  ok(grievance, 201, 'portal grievance');

  // M32: a webhook endpoint (the gate's resolver answers a public address) and one delivery.
  const hook = await call(admin, 'POST', '/api/v1/webhooks', {
    url: 'https://hooks.example.test/gate',
    event_types: ['consent.granted'],
    application_id: app.body.id,
  });
  ok(hook, 201, 'webhook');
  ok(
    await call(admin, 'POST', `/api/v1/webhooks/${hook.body.id}/test`),
    [200, 202],
    'webhook test',
  );
  const outbox = await owner.outboxEvent.findFirstOrThrow({ where: { tenantId: ws.tenantId } });
  const delivery = await owner.webhookDelivery.create({
    data: {
      tenantId: ws.tenantId,
      endpointId: hook.body.id,
      outboxEventId: outbox.id,
      attempt: 1,
      status: 'FAILED',
      error: 'synthetic',
    },
  });

  return {
    application: app.body.id,
    domain: domain.body.id,
    apiKey: key.body.id,
    signingSecret: signing.body.id,
    signing: { kid: signing.body.kid, secret: signing.body.secret },
    dataElement: element.body.id,
    purpose: purpose.body.id,
    purposeVersion: draft.body.version_id ?? draft.body.id,
    liveVersion: purpose.body.version_id,
    cookieCategory: category.body.id,
    tracker: tracker.body.id,
    notice: notice.body.id,
    noticeVersion: version.body.id,
    consentImport: batch.body.id,
    receipt: receipt.body.receipt_id,
    subject: receipt.body.subject_id,
    privacyRequest: request.body.id,
    grievance: grievance.body.id,
    nomination: nominations.body.data[0].id,
    webhook: hook.body.id,
    delivery: delivery.id,
    centreSlug,
    siteKey: app.body.site_key,
    apiSecret: key.body.secret,
    subjectRef,
    origin,
    portalEmail,
    portal,
  };
}
