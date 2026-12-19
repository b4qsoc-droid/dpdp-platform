/**
 * The release-gate sweeps (T02 isolation, T03 credentials) walk every operation that docs/openapi.yaml marks
 * `x-status: implemented`. The route list comes from the contract, so a new operation is picked up on its
 * own; this table supplies what the contract cannot: a request that passes body validation (the router
 * validates the body before it authenticates) and which object ids go into the path, query and body.
 *
 * A new operation with no entry here fails `release-gate-t02-isolation.test.ts`, naming the operation: add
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
        pathParams: [...path.matchAll(/\{([A-Za-z]+)\}/g)].map((m) => m[1]!),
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
  };
}

export interface CaseRequest {
  params?: Record<string, string>;
  query?: Record<string, string>;
  body?: unknown;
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
};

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
