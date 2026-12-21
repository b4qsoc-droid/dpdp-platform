/**
 * M30 audit and finding routes (docs/openapi.yaml, tag governance, x-owner D3).
 *
 * Auditors get scoped, read-only access: a MembershipScope(AUDIT) names the audits they may see.
 * Every object route checks `can()` with the audit id, and list routes narrow an auditor to their
 * scoped audits. Closing an audit and accepting a finding's risk need the `approve` action.
 */
import { HttpError, can, defineRoute, forbidden, notFound, type RouteDefinition } from '@dpdp/auth';
import { isUuid, withTenant } from '@dpdp/database';
import { withIdempotency } from '../idempotency.js';
import { idParam, idempotencyKey, pageParams, problemResult, toHttp } from '../route-helpers.js';
import {
  AUDIT_STATUSES,
  FINDING_STATUSES,
  auditCreateSchema,
  auditTransitionSchema,
  auditUpdateSchema,
  findingCreateSchema,
  findingTransitionSchema,
  findingUpdateSchema,
  retestSchema,
  type AuditStatus,
  type FindingStatus,
} from './schemas.js';
import {
  createAudit,
  createFinding,
  getAudit,
  getFinding,
  getFindingAccessFacts,
  listAudits,
  listFindings,
  recordRetest,
  transitionAudit,
  transitionFinding,
  updateAudit,
  updateFinding,
} from './service.js';

const MODULE = 'audits' as const;

type Ctx = Parameters<typeof can>[0] & {
  db: Parameters<typeof withTenant>[0];
  role: string | null;
  scopes: readonly { type: string; value: string }[];
};

/** An auditor sees only the audits in their scope. Other roles are not narrowed. */
function auditScope(ctx: Ctx): string[] | undefined {
  return ctx.role === 'AUDITOR'
    ? ctx.scopes.filter((s) => s.type === 'AUDIT').map((s) => s.value)
    : undefined;
}

function allow(
  ctx: Ctx,
  action: 'read' | 'update' | 'approve' | 'create',
  facts: Record<string, unknown>,
) {
  const decision = can(ctx, action, { module: MODULE, ...facts });
  if (decision.allowed) return;
  // An audit outside an auditor's scope does not exist as far as they can tell: 404, not 403.
  if (ctx.role === 'AUDITOR' && decision.reason === 'out_of_scope') throw notFound();
  throw forbidden(decision.reason);
}

function statusParam<T extends string>(
  query: URLSearchParams,
  allowed: readonly T[],
): T | undefined {
  const v = query.get('status');
  if (v === null) return undefined;
  if (!(allowed as readonly string[]).includes(v)) {
    throw new HttpError(400, 'invalid_query', `status must be one of ${allowed.join(', ')}`);
  }
  return v as T;
}

export function createAuditRoutes(): RouteDefinition[] {
  const create = defineRoute({
    method: 'POST',
    path: '/api/v1/audits',
    auth: 'tenant',
    permission: { action: 'create', module: MODULE },
    body: auditCreateSchema,
    handler: async ({ ctx, body, request }) => {
      const key = idempotencyKey(request);
      try {
        const result = await withTenant(ctx.db, (db) =>
          withIdempotency(db, ctx.db, { scope: 'POST /api/v1/audits', key, body }, async () => ({
            status: 201,
            body: await createAudit(db, ctx.db, { userId: ctx.userId }, body),
          })),
        );
        return { status: result.status, body: result.body };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const list = defineRoute({
    method: 'GET',
    path: '/api/v1/audits',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    auditScoped: true,
    handler: async ({ ctx, query }) => {
      const opts = {
        ...pageParams(query),
        status: statusParam<AuditStatus>(query, AUDIT_STATUSES),
        onlyIds: auditScope(ctx),
      };
      return { body: await withTenant(ctx.db, (db) => listAudits(db, opts)) };
    },
  });

  const read = defineRoute({
    method: 'GET',
    path: '/api/v1/audits/:id',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    auditScoped: true,
    auditIdParam: 'id',
    handler: async ({ ctx, params }) => {
      const id = idParam(params);
      try {
        const body = await withTenant(ctx.db, async (db) => {
          const audit = await getAudit(db, id);
          allow(ctx, 'read', { auditId: id });
          return audit;
        });
        return { body };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const update = defineRoute({
    method: 'PATCH',
    path: '/api/v1/audits/:id',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    body: auditUpdateSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        const view = await withTenant(ctx.db, async (db) => {
          await getAudit(db, id);
          allow(ctx, 'update', { auditId: id });
          return updateAudit(db, ctx.db, id, body);
        });
        return { body: view };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const transition = defineRoute({
    method: 'POST',
    path: '/api/v1/audits/:id/transitions',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    body: auditTransitionSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        const view = await withTenant(ctx.db, async (db) => {
          await getAudit(db, id);
          allow(ctx, body.to_status === 'CLOSED' ? 'approve' : 'update', { auditId: id });
          return transitionAudit(db, ctx.db, id, body.to_status);
        });
        return { body: view };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const createFindingRoute = defineRoute({
    method: 'POST',
    path: '/api/v1/findings',
    auth: 'tenant',
    permission: { action: 'create', module: MODULE },
    body: findingCreateSchema,
    handler: async ({ ctx, body, request }) => {
      const key = idempotencyKey(request);
      try {
        const result = await withTenant(ctx.db, (db) =>
          withIdempotency(db, ctx.db, { scope: 'POST /api/v1/findings', key, body }, async () => {
            if (body.audit_id) allow(ctx, 'create', { auditId: body.audit_id });
            return {
              status: 201,
              body: await createFinding(db, ctx.db, { userId: ctx.userId }, body),
            };
          }),
        );
        return { status: result.status, body: result.body };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const listFindingsRoute = defineRoute({
    method: 'GET',
    path: '/api/v1/findings',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    auditScoped: true,
    handler: async ({ ctx, query }) => {
      const auditId = query.get('audit_id');
      const controlId = query.get('control_id');
      if ((auditId !== null && !isUuid(auditId)) || (controlId !== null && !isUuid(controlId))) {
        throw new HttpError(400, 'invalid_query', 'audit_id and control_id must be UUIDs');
      }
      const scope = auditScope(ctx);
      const opts = {
        ...pageParams(query),
        status: statusParam<FindingStatus>(query, FINDING_STATUSES),
        auditId: auditId ?? undefined,
        controlId: controlId ?? undefined,
        onlyAuditIds: scope,
      };
      return { body: await withTenant(ctx.db, (db) => listFindings(db, opts)) };
    },
  });

  /** Loads the finding's owner and audit, then runs the object-level check before `fn`. */
  const guarded = <T>(
    ctx: Ctx,
    id: string,
    action: 'read' | 'update' | 'approve',
    fn: (db: Parameters<Parameters<typeof withTenant>[1]>[0]) => Promise<T>,
  ) =>
    withTenant(ctx.db, async (db) => {
      const facts = await getFindingAccessFacts(db, id);
      allow(ctx, action, facts);
      return fn(db);
    });

  const readFinding = defineRoute({
    method: 'GET',
    path: '/api/v1/findings/:id',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    auditScoped: true,
    handler: async ({ ctx, params }) => {
      const id = idParam(params);
      try {
        return { body: await guarded(ctx, id, 'read', (db) => getFinding(db, id)) };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const updateFindingRoute = defineRoute({
    method: 'PATCH',
    path: '/api/v1/findings/:id',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    objectScoped: true,
    body: findingUpdateSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        return {
          body: await guarded(ctx, id, 'update', (db) => updateFinding(db, ctx.db, id, body)),
        };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const transitionFindingRoute = defineRoute({
    method: 'POST',
    path: '/api/v1/findings/:id/transitions',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    objectScoped: true,
    body: findingTransitionSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        const action = body.to_status === 'RISK_ACCEPTED' ? 'approve' : 'update';
        return {
          body: await guarded(ctx, id, action, (db) =>
            transitionFinding(db, ctx.db, { userId: ctx.userId }, id, body.to_status),
          ),
        };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const retest = defineRoute({
    method: 'POST',
    path: '/api/v1/findings/:id/retest',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    objectScoped: true,
    body: retestSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        return {
          body: await guarded(ctx, id, 'update', (db) => recordRetest(db, ctx.db, id, body.result)),
        };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  return [
    create,
    list,
    read,
    update,
    transition,
    createFindingRoute,
    listFindingsRoute,
    readFinding,
    updateFindingRoute,
    transitionFindingRoute,
    retest,
  ];
}
