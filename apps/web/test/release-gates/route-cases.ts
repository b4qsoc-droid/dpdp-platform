/**
 * The release-gate sweeps (T02 isolation, T03 credentials) walk every operation that docs/openapi.yaml marks
 * `x-status: implemented`. The route list comes from the contract, so a new operation is picked up on its
 * own; this table supplies what the contract cannot: a request that passes body validation (the router
 * validates the body before it authenticates) and which object ids go into the path, query and body.
 *
 * A new operation with no entry here fails `t02-isolation.test.ts`, naming the operation: add
 * its request below and say which tenant-owned ids it takes. Never add an entry that skips the checks.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

interface SpecParameter {
  name: string;
  in: string;
  schema?: { format?: string; type?: string };
  $ref?: string;
}
interface SpecOperation {
  'x-status'?: string;
  'x-served-by'?: string;
  parameters?: SpecParameter[];
}
type Spec = {
  paths: Record<
    string,
    Partial<Record<(typeof METHODS)[number], SpecOperation>> & { parameters?: SpecParameter[] }
  >;
};

export interface ContractOperation {
  /** "GET /tenant/members/{membershipId}/revoke" (paths as the contract writes them, without /api/v1). */
  key: string;
  method: string;
  path: string;
  pathParams: string[];
  queryParams: { name: string; format: string | null }[];
}

const spec = parse(
  readFileSync(fileURLToPath(new URL('../../../../docs/openapi.yaml', import.meta.url)), 'utf8'),
) as Spec;

function deref(p: SpecParameter): SpecParameter {
  if (!p.$ref) return p;
  return p.$ref
    .replace(/^#\//, '')
    .split('/')
    .reduce<unknown>((node, k) => (node as Record<string, unknown>)[k], spec) as SpecParameter;
}

/** Every implemented operation served by the REST router (health and readiness are Next.js handlers). */
export function implementedOperations(): ContractOperation[] {
  const out: ContractOperation[] = [];
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const method of METHODS) {
      const op = item[method];
      if (op?.['x-status'] !== 'implemented' || op['x-served-by'] !== undefined) continue;
      const params = [...(item.parameters ?? []), ...(op.parameters ?? [])].map(deref);
      out.push({
        key: `${method.toUpperCase()} ${path}`,
        method: method.toUpperCase(),
        path,
        pathParams: [...path.matchAll(/\{([A-Za-z_]+)\}/g)].map((m) => m[1]!),
        queryParams: params
          .filter((p) => p.in === 'query')
          .map((p) => ({ name: p.name, format: p.schema?.format ?? null })),
      });
    }
  }
  return out;
}

/** The ids a request may carry. A sweep fills them with one tenant's real objects, or with random ones. */
export interface Ids {
  tenant: string;
  user: string;
  membership: string;
  invitation: string;
  grant: string;
  notification: string;
  department: string;
  assessment: string;
  control: string;
  task: string;
  readinessSnapshot: string;
  /** A document generated from a template (it has the export). */
  document: string;
  documentExport: string;
  /** A document uploaded as a file (version 1 is a scanned file). */
  fileDocument: string;
  report: string;
  // ---- D2: consent, privacy and webhooks ----
  application: string;
  domain: string;
  apiKey: string;
  signingSecret: string;
  dataElement: string;
  purpose: string;
  /** The purpose's DRAFT second version (submit/approve routes). */
  purposeVersion: string;
  /** The purpose's APPROVED first version (the one notices and consent events name). */
  liveVersion: string;
  cookieCategory: string;
  tracker: string;
  notice: string;
  /** The notice's published version. */
  noticeVersion: string;
  consentImport: string;
  receipt: string;
  subject: string;
  privacyRequest: string;
  grievance: string;
  nomination: string;
  webhook: string;
  delivery: string;
  /** The published privacy centre's slug. */
  centreSlug: string;
  /** Credentials and references of the workspace's own application. Never a path or body id of another tenant. */
  siteKey: string;
  apiSecret: string;
  subjectRef: string;
  // ---- governance (D3) ----
  dataAsset: string;
  classification: string;
  ropa: string;
  recipient: string;
  retentionRule: string;
  legalHold: string;
  vendor: string;
  risk: string;
  dpia: string;
  erasure: string;
  incident: string;
  incidentNotification: string;
  evidence: string;
  audit: string;
  finding: string;
  dataFlow: string;
}

export function randomIds(): Ids {
  return {
    tenant: randomUUID(),
    user: randomUUID(),
    membership: randomUUID(),
    invitation: randomUUID(),
    grant: randomUUID(),
    notification: randomUUID(),
    department: randomUUID(),
    assessment: randomUUID(),
    control: randomUUID(),
    task: randomUUID(),
    readinessSnapshot: randomUUID(),
    document: randomUUID(),
    documentExport: randomUUID(),
    fileDocument: randomUUID(),
    report: randomUUID(),
    application: randomUUID(),
    domain: randomUUID(),
    apiKey: randomUUID(),
    signingSecret: randomUUID(),
    dataElement: randomUUID(),
    purpose: randomUUID(),
    purposeVersion: randomUUID(),
    liveVersion: randomUUID(),
    cookieCategory: randomUUID(),
    tracker: randomUUID(),
    notice: randomUUID(),
    noticeVersion: randomUUID(),
    consentImport: randomUUID(),
    receipt: randomUUID(),
    subject: randomUUID(),
    privacyRequest: randomUUID(),
    grievance: randomUUID(),
    nomination: randomUUID(),
    webhook: randomUUID(),
    delivery: randomUUID(),
    centreSlug: `gate-${randomUUID().slice(0, 8)}`,
    siteKey: `sk_${randomUUID().replaceAll('-', '')}`,
    apiSecret: `dpdp_test_${randomUUID().replaceAll('-', '')}`,
    subjectRef: `subject-${randomUUID().slice(0, 8)}`,
    dataAsset: randomUUID(),
    classification: randomUUID(),
    ropa: randomUUID(),
    recipient: randomUUID(),
    retentionRule: randomUUID(),
    legalHold: randomUUID(),
    vendor: randomUUID(),
    risk: randomUUID(),
    dpia: randomUUID(),
    erasure: randomUUID(),
    incident: randomUUID(),
    incidentNotification: randomUUID(),
    evidence: randomUUID(),
    audit: randomUUID(),
    finding: randomUUID(),
    dataFlow: randomUUID(),
  };
}

export interface CaseRequest {
  params?: Record<string, string>;
  query?: Record<string, string>;
  body?: unknown;
  headers?: Record<string, string>;
}

/**
 * Query parameters of the contract that carry a tenant-owned id, and which id a sweep puts in them. A new
 * uuid query parameter that is not listed here fails the T02 gate, so it cannot go unchecked.
 */
export const QUERY_IDS: Record<string, (ids: Ids) => string> = {
  assessment_id: (i) => i.assessment,
  owner_user_id: (i) => i.user,
  assignee_user_id: (i) => i.user,
  control_id: (i) => i.control,
  purpose_id: (i) => i.purpose,
  assignee: (i) => i.user,
  asset_id: (i) => i.dataAsset,
  recipient_id: (i) => i.recipient,
  audit_id: (i) => i.audit,
};

/** Which id a list's `cursor` is set to (keyset pagination by id within the caller's own tenant). */
export const CURSOR_IDS: Record<string, (ids: Ids) => string> = {
  'GET /tenant/members': (i) => i.membership,
  'GET /tenant/invitations': (i) => i.invitation,
  'GET /tenant/support-access': (i) => i.grant,
  'GET /tenant/notifications': (i) => i.notification,
  'GET /assessments': (i) => i.assessment,
  'GET /controls': (i) => i.control,
  'GET /tasks': (i) => i.task,
  'GET /readiness/snapshots': (i) => i.readinessSnapshot,
  'GET /documents': (i) => i.document,
  'GET /reports': (i) => i.report,
  'GET /admin/tenants': (i) => i.tenant,
  'GET /applications': (i) => i.application,
  'GET /applications/{id}/cookie-categories': (i) => i.cookieCategory,
  'GET /cookie-categories/{id}/trackers': (i) => i.tracker,
  'GET /data-elements': (i) => i.dataElement,
  'GET /purposes': (i) => i.purpose,
  'GET /notices': (i) => i.notice,
  'GET /consent/subjects/{subject_id}/events': (i) => i.receipt,
  'GET /consent/states': (i) => i.subject,
  'GET /privacy-requests': (i) => i.privacyRequest,
  'GET /grievances': (i) => i.grievance,
  'GET /webhooks': (i) => i.webhook,
  'GET /webhooks/{id}/deliveries': (i) => i.delivery,
  'GET /data-assets': (i) => i.dataAsset,
  'GET /classifications': (i) => i.classification,
  'GET /ropa': (i) => i.ropa,
  'GET /recipients': (i) => i.recipient,
  'GET /retention': (i) => i.retentionRule,
  'GET /legal-holds': (i) => i.legalHold,
  'GET /vendors': (i) => i.vendor,
  'GET /risks': (i) => i.risk,
  'GET /dpias': (i) => i.dpia,
  'GET /erasure': (i) => i.erasure,
  'GET /incidents': (i) => i.incident,
  'GET /evidence': (i) => i.evidence,
  'GET /audits': (i) => i.audit,
  'GET /findings': (i) => i.finding,
  'GET /data-flows': (i) => i.dataFlow,
};

/** The legacy-import CSV and the notice version body, as the D2 routes validate them. */
const IMPORT_CSV =
  'subject_ref,ref_type,purpose_key,purpose_version,decision,occurred_at\nlegacy-1,CLIENT_REF,gate_purpose,1,GRANTED,2026-01-01T00:00:00Z\n';
const noticeVersionBody = (i: Ids) => ({
  locale: 'en-IN',
  title: 'TEST gate notice version',
  content: {
    sections: [
      {
        heading: 'How we use your data',
        paragraphs: ['Synthetic notice text for the gate.'],
        links: [
          { label: 'Withdraw consent', href: '/privacy/withdraw', kind: 'WITHDRAWAL' },
          { label: 'Your rights', href: 'https://www.example.test/rights', kind: 'RIGHTS' },
        ],
      },
    ],
  },
  purposes: [{ purpose_version_id: i.liveVersion, is_optional: true, display_order: 0 }],
});

const unique = () => `TEST ${randomUUID().slice(0, 8)}`;
/** Governance creates need their own Idempotency-Key, or the handler answers 400 before anything else. */
const once = () => ({ 'idempotency-key': `gate-${randomUUID()}` });
const future = () => new Date(Date.now() + 30 * 86_400_000).toISOString();

/** One request per implemented operation. Path parameters by name; `ids` decides whose objects they name. */
export const REQUESTS: Record<string, (ids: Ids) => CaseRequest> = {
  // ---- session (no workspace) ----
  'GET /me': () => ({}),
  'PUT /session/tenant': (i) => ({ body: { tenant_id: i.tenant } }),
  'GET /terms/current': () => ({}),
  'GET /terms/{id}': () => ({ params: { id: randomUUID() } }),
  'POST /terms/accept': () => ({ body: { agreement_document_ids: [randomUUID()] } }),
  'POST /tenants': () => ({
    body: {
      name: 'Synthetic Org',
      slug: `org-${randomUUID().slice(0, 8)}`,
      provisioning_key: randomUUID(),
      accept_dpa_document_id: randomUUID(),
    },
  }),
  'POST /invitations/accept': () => ({ body: { token: 'a'.repeat(43) } }),

  // ---- tenant administration ----
  'GET /tenant/members': () => ({}),
  'POST /tenant/members/{membershipId}/revoke': (i) => ({
    params: { membershipId: i.membership },
    body: {},
  }),
  'POST /users/invite': (i) => ({
    body: {
      email: `gate-${randomUUID().slice(0, 8)}@example.test`,
      role: 'DEPARTMENT_OWNER',
      scopes: [{ scope_type: 'DEPARTMENT', scope_value: i.department }],
    },
  }),
  'GET /tenant/invitations': () => ({}),
  'POST /tenant/invitations/{invitationId}/revoke': (i) => ({
    params: { invitationId: i.invitation },
    body: {},
  }),
  'GET /tenant/subscription': () => ({}),
  'GET /tenant/support-access': () => ({}),
  'POST /tenant/support-access/{grantId}/approve': (i) => ({
    params: { grantId: i.grant },
    body: {},
  }),
  'POST /tenant/support-access/{grantId}/deny': (i) => ({ params: { grantId: i.grant } }),
  'POST /tenant/support-access/{grantId}/revoke': (i) => ({ params: { grantId: i.grant } }),
  'GET /tenant/notifications': () => ({}),
  'POST /tenant/notifications/{id}/read': (i) => ({ params: { id: i.notification } }),
  'GET /tenant/languages': () => ({}),
  'PUT /tenant/languages/{locale}': () => ({ params: { locale: 'en-IN' } }),
  'DELETE /tenant/languages/{locale}': () => ({ params: { locale: 'en-IN' } }),
  'GET /dashboard': () => ({}),

  // ---- compliance (M27, M36, M37, M40) ----
  'GET /compliance/catalogue': () => ({}),
  'GET /assessments': () => ({}),
  'POST /assessments': () => ({ body: { title: 'TEST gate assessment' } }),
  'GET /assessments/{id}': (i) => ({ params: { id: i.assessment } }),
  'PUT /assessments/{id}/answers': (i) => ({
    params: { id: i.assessment },
    body: { answers: [{ question_key: 'TEST-Q-1', answer: true }] },
  }),
  'POST /assessments/{id}/archive': (i) => ({ params: { id: i.assessment } }),
  'POST /assessments/{id}/tasks/generate': (i) => ({ params: { id: i.assessment } }),
  'GET /controls': () => ({}),
  'GET /controls/{id}': (i) => ({ params: { id: i.control } }),
  'PATCH /controls/{id}': (i) => ({
    params: { id: i.control },
    body: { status: 'GAP', reason: 'TEST gate reason' },
  }),
  'PUT /controls/{id}/not-applicable': (i) => ({
    params: { id: i.control },
    body: { rationale: 'TEST gate rationale' },
  }),
  'DELETE /controls/{id}/not-applicable': (i) => ({ params: { id: i.control } }),
  'GET /tasks': () => ({}),
  'POST /tasks': (i) => ({
    body: { title: 'TEST gate task', control_id: i.control, assignee_user_id: i.user },
  }),
  'GET /tasks/{id}': (i) => ({ params: { id: i.task } }),
  'PATCH /tasks/{id}': (i) => ({ params: { id: i.task }, body: { status: 'DONE' } }),
  'DELETE /tasks/{id}': (i) => ({ params: { id: i.task } }),
  'GET /readiness': () => ({}),
  'POST /readiness/snapshot': () => ({}),
  'GET /readiness/snapshots': () => ({}),

  // ---- documents (M28) ----
  'GET /document-templates': () => ({}),
  'GET /documents': () => ({}),
  'POST /documents': (i) => ({ body: { template_id: randomUUID(), owner_user_id: i.user } }),
  'POST /documents/uploads': (i) => ({
    body: {
      title: 'TEST gate upload',
      document_type: 'TEST_TYPE',
      owner_user_id: i.user,
      file: { file_name: 'gate.pdf', content_type: 'application/pdf', size_bytes: 10 },
    },
  }),
  'GET /documents/{id}': (i) => ({ params: { id: i.document } }),
  'PATCH /documents/{id}': (i) => ({ params: { id: i.document }, body: { title: 'TEST gate' } }),
  'PUT /documents/{id}/draft': (i) => ({ params: { id: i.document }, body: { body: 'TEST' } }),
  'POST /documents/{id}/versions': (i) => ({ params: { id: i.document }, body: {} }),
  'POST /documents/{id}/versions/{version}/upload-url': (i) => ({
    params: { id: i.fileDocument, version: '1' },
  }),
  'POST /documents/{id}/versions/{version}/upload-complete': (i) => ({
    params: { id: i.fileDocument, version: '1' },
  }),
  'GET /documents/{id}/versions/{version}/file': (i) => ({
    params: { id: i.fileDocument, version: '1' },
  }),
  'POST /documents/{id}/submit': (i) => ({ params: { id: i.document } }),
  'POST /documents/{id}/return': (i) => ({ params: { id: i.document }, body: { note: 'TEST' } }),
  'POST /documents/{id}/approve': (i) => ({ params: { id: i.document }, body: {} }),
  'POST /documents/{id}/publish': (i) => ({ params: { id: i.document } }),
  'POST /documents/{id}/archive': (i) => ({ params: { id: i.document } }),
  'PUT /documents/{id}/controls': (i) => ({
    params: { id: i.document },
    body: { control_ids: [i.control] },
  }),
  'POST /documents/{id}/exports': (i) => ({ params: { id: i.document }, body: { format: 'PDF' } }),
  'GET /documents/{id}/exports/{exportId}': (i) => ({
    params: { id: i.document, exportId: i.documentExport },
  }),

  // ---- reports (M34) ----
  'GET /reports': () => ({}),
  'POST /reports': (i) => ({ body: { type: 'READINESS', assessment_id: i.assessment } }),
  'GET /reports/{id}': (i) => ({ params: { id: i.report } }),

  // ---- platform console (the tenant is a path parameter here: staff act on tenants) ----
  'GET /admin/tenants': () => ({}),
  'GET /admin/tenants/{id}': (i) => ({ params: { id: i.tenant } }),
  'POST /admin/tenants/{id}/suspend': (i) => ({
    params: { id: i.tenant },
    body: { reason: 'TEST gate suspension reason' },
  }),
  'POST /admin/tenants/{id}/reactivate': (i) => ({ params: { id: i.tenant } }),
  'GET /admin/plans': () => ({}),
  'PUT /admin/tenants/{id}/subscription': (i) => ({
    params: { id: i.tenant },
    body: { mode: 'activate', plan_code: 'TEST-GATE', current_period_end: future() },
  }),
  'POST /admin/tenants/{id}/entitlement-overrides': (i) => ({
    params: { id: i.tenant },
    body: { feature_key: 'module.compliance', enabled: false, reason: 'TEST gate' },
  }),
  'DELETE /admin/tenants/{id}/entitlement-overrides/{featureKey}': (i) => ({
    params: { id: i.tenant, featureKey: 'module.compliance' },
    body: { reason: 'TEST gate' },
  }),
  'POST /admin/tenants/{id}/support-access': (i) => ({
    params: { id: i.tenant },
    body: { reason: 'TEST gate support reason', duration_minutes: 30 },
  }),
  'GET /admin/audit/verify': () => ({}),
  'GET /admin/catalogue/versions': () => ({}),
  'POST /admin/catalogue/versions': () => ({ body: { format: 'json', content: '{}' } }),
  'GET /admin/catalogue/versions/{id}': () => ({ params: { id: randomUUID() } }),
  'GET /admin/catalogue/versions/{id}/content': () => ({ params: { id: randomUUID() } }),
  'DELETE /admin/catalogue/versions/{id}': () => ({ params: { id: randomUUID() } }),
  'POST /admin/catalogue/versions/{id}/publish': () => ({
    params: { id: randomUUID() },
    body: { confirm_grc_approval: true },
  }),
  'POST /admin/catalogue/versions/{id}/retire': () => ({ params: { id: randomUUID() } }),
  'GET /admin/templates': () => ({}),
  'POST /admin/templates': () => ({ body: {} }),
  'PUT /admin/templates/{id}/controls': () => ({
    params: { id: randomUUID() },
    body: { control_codes: [] },
  }),
  'GET /admin/templates/versions/{id}': () => ({ params: { id: randomUUID() } }),
  'DELETE /admin/templates/versions/{id}': () => ({ params: { id: randomUUID() } }),
  'POST /admin/templates/versions/{id}/approve': () => ({
    params: { id: randomUUID() },
    body: { confirm_grc_approval: true },
  }),
  'POST /admin/templates/versions/{id}/retire': () => ({ params: { id: randomUUID() } }),

  // ---- D2: applications, keys, domains (M07) ----
  'GET /applications': () => ({}),
  'POST /applications': () => ({ body: { name: 'TEST gate app', environment: 'DEVELOPMENT' } }),
  'POST /applications/{id}/domains': (i) => ({
    params: { id: i.application },
    body: { hostname: `gate-${randomUUID().slice(0, 8)}.example.test`, method: 'DNS_TXT' },
  }),
  'POST /applications/{id}/domains/{domainId}/verify': (i) => ({
    params: { id: i.application, domainId: i.domain },
  }),
  'POST /applications/{id}/api-keys': (i) => ({
    params: { id: i.application },
    body: { name: 'TEST gate key', scopes: ['consent:read'] },
  }),
  'GET /applications/{id}/subject-signing-secrets': (i) => ({ params: { id: i.application } }),
  'POST /applications/{id}/subject-signing-secrets': (i) => ({
    params: { id: i.application },
    body: {},
  }),
  'POST /subject-signing-secrets/{id}/rotate': (i) => ({ params: { id: i.signingSecret } }),
  'POST /subject-signing-secrets/{id}/revoke': (i) => ({ params: { id: i.signingSecret } }),
  'POST /api-keys/{id}/rotate': (i) => ({ params: { id: i.apiKey } }),
  'POST /api-keys/{id}/revoke': (i) => ({ params: { id: i.apiKey } }),

  // ---- D2: purposes (M08) ----
  'GET /data-elements': () => ({}),
  'POST /data-elements': () => ({
    body: { name: `TEST gate element ${randomUUID().slice(0, 8)}` },
  }),
  'GET /purposes': () => ({}),
  'POST /purposes': (i) => ({
    body: {
      key: `gate_${randomUUID().slice(0, 8)}`,
      name: 'TEST gate purpose',
      description: 'Synthetic purpose for the release gate.',
      lawful_ground: 'CONSENT',
      data_element_ids: [i.dataElement],
    },
  }),
  'POST /purposes/{id}/versions': (i) => ({
    params: { id: i.purpose },
    body: { description: 'Synthetic revised description for the release gate.' },
  }),
  'POST /purpose-versions/{id}/submit': (i) => ({ params: { id: i.purposeVersion } }),
  'POST /purpose-versions/{id}/approve': (i) => ({ params: { id: i.purposeVersion } }),
  'POST /purposes/{id}/retire': (i) => ({ params: { id: i.purpose } }),

  // ---- D2: cookie categories and trackers (M11) ----
  'GET /applications/{id}/cookie-categories': (i) => ({ params: { id: i.application } }),
  'POST /applications/{id}/cookie-categories': (i) => ({
    params: { id: i.application },
    body: {
      key: `gate_${randomUUID().slice(0, 8)}`,
      name: 'TEST gate category',
      description: 'Synthetic category for the release gate.',
      essential: false,
      purpose_id: i.purpose,
    },
  }),
  'PATCH /cookie-categories/{id}': (i) => ({
    params: { id: i.cookieCategory },
    body: { name: 'TEST gate category renamed' },
  }),
  'GET /cookie-categories/{id}/trackers': (i) => ({ params: { id: i.cookieCategory } }),
  'POST /cookie-categories/{id}/trackers': (i) => ({
    params: { id: i.cookieCategory },
    body: {
      name: 'TEST gate tracker',
      type: 'COOKIE',
      pattern: `gate_${randomUUID().slice(0, 8)}`,
    },
  }),
  'PATCH /trackers/{id}': (i) => ({
    params: { id: i.tracker },
    body: { name: 'TEST gate tracker renamed' },
  }),

  // ---- D2: notices (M09) ----
  'GET /notices': () => ({}),
  'POST /notices': (i) => ({
    body: { name: 'TEST gate notice', channel: 'WEB', application_id: i.application },
  }),
  'POST /notices/{id}/versions': (i) => ({
    params: { id: i.notice },
    body: noticeVersionBody(i),
  }),
  'GET /notices/{id}/versions/{versionId}': (i) => ({
    params: { id: i.notice, versionId: i.noticeVersion },
  }),
  'POST /notice-versions/{id}/approve': (i) => ({ params: { id: i.noticeVersion } }),
  'POST /notices/{id}/publish': (i) => ({
    params: { id: i.notice },
    body: { notice_version_id: i.noticeVersion },
  }),

  // ---- D2: consent capture and ledger (M10): site key, API key and workspace routes ----
  'GET /sdk/config': () => ({}),
  'POST /consent/events': (i) => ({
    body: {
      subject_ref: i.subjectRef,
      notice_version_id: i.noticeVersion,
      occurred_at: new Date().toISOString(),
      nonce: `n_${randomUUID().replaceAll('-', '')}`,
      decisions: [{ purpose_version_id: i.liveVersion, decision: 'GRANTED' }],
    },
  }),
  'POST /consent/withdraw': (i) => ({ body: { purpose_id: i.purpose, subject_ref: i.subjectRef } }),
  'POST /processing/validate': (i) => ({
    body: { application_id: i.application, subject_ref: i.subjectRef, purpose_id: i.purpose },
  }),
  'POST /consent/imports': (i) => ({
    body: {
      application_id: i.application,
      provenance: 'Synthetic legacy export for the release gate.',
      csv: IMPORT_CSV,
    },
  }),
  'GET /consent/imports/{id}': (i) => ({ params: { id: i.consentImport } }),
  'POST /consent/imports/{id}/validate': (i) => ({ params: { id: i.consentImport } }),
  'POST /consent/imports/{id}/approve': (i) => ({ params: { id: i.consentImport } }),
  'GET /consent/subjects/{subject_id}/events': (i) => ({ params: { subject_id: i.subject } }),
  'GET /consent/subjects/{subject_id}/chain': (i) => ({ params: { subject_id: i.subject } }),
  'POST /consent/subjects/lookup': (i) => ({ body: { subject_ref: i.subjectRef } }),
  'GET /consent/receipts/{id}': (i) => ({ params: { id: i.receipt } }),
  'GET /consent/states': () => ({}),

  // ---- D2: privacy centre settings (M14) ----
  'GET /privacy-centre': () => ({}),
  'PUT /privacy-centre': () => ({
    body: { slug: `gate-${randomUUID().slice(0, 8)}`, display_name: 'TEST gate centre' },
  }),
  'GET /privacy-centre/settings': () => ({}),
  'PUT /privacy-centre/settings': () => ({
    body: {
      // Keeps a contact: later steps of the sweeps publish this workspace's centre again.
      privacy_contact: {
        name: 'TEST gate contact',
        email: 'gate-contact@example.test',
        postal_address: null,
      },
      grievance_officer: { name: null, email: null },
      rights_response_days: null,
    },
  }),
  'POST /privacy-centre/publish': () => ({}),
  'POST /privacy-centre/unpublish': () => ({}),

  // ---- D2: the public privacy centre and the portal session (M14, M15, M16) ----
  'GET /public/privacy-centres/{slug}': (i) => ({ params: { slug: i.centreSlug } }),
  'GET /public/privacy-centres/{slug}/notices/{noticeVersionId}': (i) => ({
    params: { slug: i.centreSlug, noticeVersionId: i.noticeVersion },
  }),
  'POST /public/privacy-centres/{slug}/verify/start': (i) => ({
    params: { slug: i.centreSlug },
    body: { email: `gate-${randomUUID().slice(0, 8)}@example.test`, purpose: 'privacy_request' },
  }),
  'POST /public/privacy-centres/{slug}/verify/complete': (i) => ({
    params: { slug: i.centreSlug },
    body: { verification_id: randomUUID(), code: '123456' },
  }),
  'GET /public/privacy-centres/{slug}/me/consents': (i) => ({ params: { slug: i.centreSlug } }),
  'POST /public/privacy-centres/{slug}/me/consents/{purposeId}/withdraw': (i) => ({
    params: { slug: i.centreSlug, purposeId: i.purpose },
  }),
  'POST /public/privacy-centres/{slug}/me/requests': (i) => ({
    params: { slug: i.centreSlug },
    body: { type: 'ACCESS', details: 'TEST gate request' },
  }),
  'GET /public/privacy-centres/{slug}/me/requests': (i) => ({ params: { slug: i.centreSlug } }),
  'GET /public/privacy-centres/{slug}/me/requests/{id}': (i) => ({
    params: { slug: i.centreSlug, id: i.privacyRequest },
  }),
  'GET /public/privacy-centres/{slug}/me/nominations': (i) => ({ params: { slug: i.centreSlug } }),
  'POST /public/privacy-centres/{slug}/me/nominations/{id}/revoke': (i) => ({
    params: { slug: i.centreSlug, id: i.nomination },
  }),
  'POST /public/privacy-centres/{slug}/me/grievances': (i) => ({
    params: { slug: i.centreSlug },
    body: { category: 'OTHER', description: 'TEST gate grievance' },
  }),
  'GET /public/privacy-centres/{slug}/me/grievances': (i) => ({ params: { slug: i.centreSlug } }),
  'GET /public/privacy-centres/{slug}/me/grievances/{id}': (i) => ({
    params: { slug: i.centreSlug, id: i.grievance },
  }),

  // ---- D2: rights requests and grievances, staff side (M15, M16) ----
  'POST /privacy-requests': () => ({
    body: {
      type: 'ACCESS',
      channel: 'EMAIL',
      requester_name: 'Synthetic Requester',
      requester_email: `gate-req-${randomUUID().slice(0, 8)}@example.test`,
      details: 'TEST gate intake',
    },
  }),
  'GET /privacy-requests': () => ({}),
  'GET /privacy-requests/{id}': (i) => ({ params: { id: i.privacyRequest } }),
  'PATCH /privacy-requests/{id}': (i) => ({
    params: { id: i.privacyRequest },
    body: { action: 'assign', assignee_user_id: i.user },
  }),
  'POST /grievances': () => ({
    body: { channel: 'EMAIL', category: 'OTHER', description: 'TEST gate grievance intake' },
  }),
  'GET /grievances': () => ({}),
  'GET /grievances/{id}': (i) => ({ params: { id: i.grievance } }),
  'PATCH /grievances/{id}': (i) => ({
    params: { id: i.grievance },
    body: { action: 'assign', assignee_user_id: i.user },
  }),

  // ---- D2: webhooks (M32) ----
  'POST /webhooks': (i) => ({
    body: {
      url: 'https://hooks.example.test/gate',
      event_types: ['consent.granted'],
      application_id: i.application,
    },
  }),
  'GET /webhooks': () => ({}),
  'GET /webhooks/{id}': (i) => ({ params: { id: i.webhook } }),
  'PATCH /webhooks/{id}': (i) => ({
    params: { id: i.webhook },
    body: { description: 'TEST gate' },
  }),
  'POST /webhooks/{id}/rotate-secret': (i) => ({ params: { id: i.webhook } }),
  'POST /webhooks/{id}/test': (i) => ({ params: { id: i.webhook } }),
  'GET /webhooks/{id}/deliveries': (i) => ({ params: { id: i.webhook } }),
  'POST /webhooks/deliveries/{id}/redeliver': (i) => ({ params: { id: i.delivery } }),
  // ---- governance (M17, M20 to M26, M29, M30, M38) ----
  'GET /data-assets': () => ({}),
  'POST /data-assets': (i) => ({
    headers: once(),
    body: { name: unique(), asset_type: 'APPLICATION', classification_id: i.classification },
  }),
  'POST /data-assets/import': () => ({
    headers: once(),
    body: { csv: `name,asset_type\n${unique()},APPLICATION\n` },
  }),
  'GET /data-assets/{id}': (i) => ({ params: { id: i.dataAsset } }),
  'PATCH /data-assets/{id}': (i) => ({ params: { id: i.dataAsset }, body: { name: unique() } }),
  'GET /classifications': () => ({}),
  'POST /classifications': () => ({
    headers: once(),
    body: { name: unique(), risk_level: 'LOW' },
  }),
  'GET /classifications/{id}': (i) => ({ params: { id: i.classification } }),
  'PATCH /classifications/{id}': (i) => ({
    params: { id: i.classification },
    body: { risk_level: 'LOW' },
  }),
  'GET /ropa': () => ({}),
  'GET /ropa/export': () => ({}),
  'POST /ropa': (i) => ({
    headers: once(),
    body: {
      name: unique(),
      purpose_id: i.purpose,
      lawful_ground: 'CONSENT',
      data_asset_ids: [i.dataAsset],
    },
  }),
  'GET /ropa/{id}': (i) => ({ params: { id: i.ropa } }),
  'PATCH /ropa/{id}': (i) => ({ params: { id: i.ropa }, body: { name: unique() } }),
  'POST /ropa/{id}/transitions': (i) => ({
    params: { id: i.ropa },
    body: { to_status: 'IN_REVIEW' },
  }),
  'GET /recipients': () => ({}),
  'POST /recipients': (i) => ({
    headers: once(),
    body: { name: unique(), recipient_type: 'DATA_PROCESSOR', vendor_id: i.vendor },
  }),
  'GET /retention': () => ({}),
  'POST /retention': () => ({
    headers: once(),
    body: {
      name: unique(),
      trigger: 'FROM_COLLECTION',
      retention_period_days: 30,
      legal_basis: 'TEST basis',
    },
  }),
  'GET /retention/{id}': (i) => ({ params: { id: i.retentionRule } }),
  'PATCH /retention/{id}': (i) => ({ params: { id: i.retentionRule }, body: { name: unique() } }),
  'POST /retention/{id}/approve': (i) => ({ params: { id: i.retentionRule } }),
  'POST /retention/{id}/review': (i) => ({ params: { id: i.retentionRule } }),
  'GET /legal-holds': () => ({}),
  'POST /legal-holds': (i) => ({
    headers: once(),
    body: { name: unique(), reason: 'TEST reason', data_asset_id: i.dataAsset },
  }),
  'GET /legal-holds/{id}': (i) => ({ params: { id: i.legalHold } }),
  'POST /legal-holds/{id}/release': (i) => ({ params: { id: i.legalHold } }),
  'GET /vendors': () => ({}),
  'POST /vendors': (i) => ({
    headers: once(),
    body: { name: unique(), role: 'DATA_PROCESSOR', owner_user_id: i.user },
  }),
  'GET /vendors/{id}': (i) => ({ params: { id: i.vendor } }),
  'PATCH /vendors/{id}': (i) => ({ params: { id: i.vendor }, body: { name: unique() } }),
  'POST /vendors/{id}/transitions': (i) => ({
    params: { id: i.vendor },
    body: { to_status: 'ACTIVE' },
  }),
  'GET /vendors/{id}/contracts': (i) => ({ params: { id: i.vendor } }),
  'POST /vendors/{id}/contracts': (i) => ({
    params: { id: i.vendor },
    body: { contract_type: 'DATA_PROCESSING_AGREEMENT', title: 'TEST contract' },
  }),
  'GET /vendors/{id}/assessments': (i) => ({ params: { id: i.vendor } }),
  'POST /vendors/{id}/assessments': (i) => ({
    params: { id: i.vendor },
    body: { result: 'NOT_STARTED' },
  }),
  'GET /risks': () => ({}),
  'POST /risks': (i) => ({
    headers: once(),
    body: { title: unique(), likelihood: 1, impact: 1, data_asset_id: i.dataAsset },
  }),
  'GET /risks/{id}': (i) => ({ params: { id: i.risk } }),
  'PATCH /risks/{id}': (i) => ({ params: { id: i.risk }, body: { title: unique() } }),
  'POST /risks/{id}/transitions': (i) => ({
    params: { id: i.risk },
    body: { to_status: 'IDENTIFIED' },
  }),
  'GET /dpias': () => ({}),
  'POST /dpias': (i) => ({
    headers: once(),
    body: { title: unique(), processing_activity_id: i.ropa },
  }),
  'GET /dpias/{id}': (i) => ({ params: { id: i.dpia } }),
  'PATCH /dpias/{id}': (i) => ({ params: { id: i.dpia }, body: { title: unique() } }),
  'POST /dpias/{id}/transitions': (i) => ({
    params: { id: i.dpia },
    body: { to_status: 'SCHEDULED' },
  }),
  'GET /erasure': () => ({}),
  'POST /erasure': (i) => ({
    headers: once(),
    body: {
      source: 'RETENTION_REVIEW',
      scope_description: 'TEST scope',
      retention_rule_id: i.retentionRule,
    },
  }),
  'GET /erasure/{id}': (i) => ({ params: { id: i.erasure } }),
  'POST /erasure/{id}/recheck-holds': (i) => ({ params: { id: i.erasure } }),
  'POST /erasure/{id}/advance-notice': (i) => ({ params: { id: i.erasure } }),
  'POST /erasure/{id}/approve': (i) => ({ params: { id: i.erasure } }),
  'POST /erasure/{id}/start': (i) => ({ params: { id: i.erasure } }),
  'POST /erasure/{id}/complete': (i) => ({
    params: { id: i.erasure },
    body: { records_deleted: 0, confirmation_evidence_id: i.evidence },
  }),
  'POST /erasure/{id}/fail': (i) => ({
    params: { id: i.erasure },
    body: { reason: 'TEST reason' },
  }),
  'POST /erasure/{id}/cancel': (i) => ({
    params: { id: i.erasure },
    body: { reason: 'TEST reason' },
  }),
  'POST /erasure/{id}/reopen': (i) => ({
    params: { id: i.erasure },
    body: { reason: 'TEST reason' },
  }),
  'POST /erasure/{id}/processor-tasks': (i) => ({
    params: { id: i.erasure },
    body: { vendor_ids: [i.vendor] },
  }),
  'GET /incidents': () => ({}),
  'POST /incidents': (i) => ({
    headers: once(),
    body: {
      title: unique(),
      severity: 'LOW',
      detected_at: new Date().toISOString(),
      aware_at: new Date().toISOString(),
      lead_user_id: i.user,
    },
  }),
  'GET /incidents/{id}': (i) => ({ params: { id: i.incident } }),
  'PATCH /incidents/{id}': (i) => ({ params: { id: i.incident }, body: { title: unique() } }),
  'POST /incidents/{id}/transitions': (i) => ({
    params: { id: i.incident },
    body: { to_status: 'TRIAGE' },
  }),
  'POST /incidents/{id}/extension': (i) => ({
    params: { id: i.incident },
    body: {
      board_extension_until: future(),
      board_extension_reference: 'TEST-REF',
      reason: 'TEST reason',
    },
  }),
  'GET /incidents/{id}/actions': (i) => ({ params: { id: i.incident } }),
  'POST /incidents/{id}/actions': (i) => ({
    params: { id: i.incident },
    body: { action_type: 'CONTAINMENT', description: 'TEST action' },
  }),
  'GET /incidents/{id}/notifications': (i) => ({ params: { id: i.incident } }),
  'POST /incidents/{id}/notifications': (i) => ({
    params: { id: i.incident },
    body: { audience: 'DATA_PRINCIPALS', kind: 'INTIMATION' },
  }),
  'POST /incidents/{id}/notifications/{notificationId}/transitions': (i) => ({
    params: { id: i.incident, notificationId: i.incidentNotification },
    body: { to_status: 'APPROVED' },
  }),
  'GET /evidence': () => ({}),
  'POST /evidence/uploads': () => ({
    body: { file_name: 'gate.pdf', size_bytes: 10, sha256: 'a'.repeat(64) },
  }),
  'POST /evidence': (i) => ({
    headers: once(),
    body: {
      title: unique(),
      evidence_type: 'URL',
      url: 'https://evidence.example.test/x',
      source: 'TEST',
      collected_at: new Date().toISOString(),
      links: [{ control_id: i.control }],
    },
  }),
  'GET /evidence/{id}': (i) => ({ params: { id: i.evidence } }),
  'GET /evidence/{id}/download': (i) => ({ params: { id: i.evidence } }),
  'POST /evidence/{id}/links': (i) => ({
    params: { id: i.evidence },
    body: { control_id: i.control },
  }),
  'POST /evidence/{id}/review': (i) => ({
    params: { id: i.evidence },
    body: { decision: 'APPROVED', rationale: 'TEST rationale' },
  }),
  'GET /audits': () => ({}),
  'POST /audits': () => ({ headers: once(), body: { title: unique(), audit_type: 'INTERNAL' } }),
  'GET /audits/{id}': (i) => ({ params: { id: i.audit } }),
  'PATCH /audits/{id}': (i) => ({ params: { id: i.audit }, body: { title: unique() } }),
  'POST /audits/{id}/transitions': (i) => ({
    params: { id: i.audit },
    body: { to_status: 'FIELDWORK' },
  }),
  'GET /findings': () => ({}),
  'POST /findings': (i) => ({
    headers: once(),
    body: { title: unique(), description: 'TEST', severity: 'LOW', audit_id: i.audit },
  }),
  'GET /findings/{id}': (i) => ({ params: { id: i.finding } }),
  'PATCH /findings/{id}': (i) => ({ params: { id: i.finding }, body: { title: unique() } }),
  'POST /findings/{id}/transitions': (i) => ({
    params: { id: i.finding },
    body: { to_status: 'REMEDIATION' },
  }),
  'POST /findings/{id}/retest': (i) => ({ params: { id: i.finding }, body: { result: 'PASSED' } }),
  'GET /data-flows': () => ({}),
  'GET /data-flows/export': () => ({}),
  'POST /data-flows': (i) => ({
    headers: once(),
    body: {
      source_asset_id: i.dataAsset,
      recipient_id: i.recipient,
      data_description: 'TEST data',
    },
  }),
  'GET /data-flows/{id}': (i) => ({ params: { id: i.dataFlow } }),
  'PATCH /data-flows/{id}': (i) => ({ params: { id: i.dataFlow }, body: { frequency: 'daily' } }),
  'DELETE /data-flows/{id}': (i) => ({ params: { id: i.dataFlow } }),
};

/** Builds the /api/v1 URL for an operation and a request from the table. */
export function urlFor(op: ContractOperation, req: CaseRequest): string {
  let path = op.path;
  for (const name of op.pathParams) {
    const value = req.params?.[name];
    if (value === undefined) throw new Error(`${op.key}: no value for path parameter {${name}}`);
    path = path.replace(`{${name}}`, encodeURIComponent(value));
  }
  const query = new URLSearchParams(req.query ?? {}).toString();
  return `/api/v1${path}${query ? `?${query}` : ''}`;
}
