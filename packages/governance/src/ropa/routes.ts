/**
 * M20 RoPA routes (docs/openapi.yaml, tag governance, x-owner D3). Same authorisation model as
 * the inventory routes: the router checks the declared permission, object routes check `can()`
 * again with the record's owner and department. APPROVED needs the `approve` action.
 */
import { HttpError, can, defineRoute, forbidden, type RouteDefinition } from '@dpdp/auth';
import { withTenant } from '@dpdp/database';
import { withIdempotency } from '../idempotency.js';
import { idParam, idempotencyKey, pageParams, problemResult, toHttp } from '../route-helpers.js';
import {
  ROPA_STATUSES,
  recipientCreateSchema,
  ropaCreateSchema,
  ropaTransitionSchema,
  ropaUpdateSchema,
  type RopaStatus,
} from './schemas.js';
import {
  createRecipient,
  createRopa,
  exportRopaCsv,
  getRopa,
  getRopaAccessFacts,
  listRecipients,
  listRopa,
  transitionRopa,
  updateRopa,
} from './service.js';

const MODULE = 'ropa' as const;

function statusFilter(query: URLSearchParams): RopaStatus | undefined {
  const status = query.get('status');
  if (status === null) return undefined;
  if (!(ROPA_STATUSES as readonly string[]).includes(status)) {
    throw new HttpError(400, 'invalid_query', `status must be one of ${ROPA_STATUSES.join(', ')}`);
  }
  return status as RopaStatus;
}

export function createRopaRoutes(): RouteDefinition[] {
  const create = defineRoute({
    method: 'POST',
    path: '/api/v1/ropa',
    auth: 'tenant',
    permission: { action: 'create', module: MODULE },
    body: ropaCreateSchema,
    handler: async ({ ctx, body, request }) => {
      const key = idempotencyKey(request);
      try {
        const result = await withTenant(ctx.db, (db) =>
          withIdempotency(db, ctx.db, { scope: 'POST /api/v1/ropa', key, body }, async () => ({
            status: 201,
            body: await createRopa(db, ctx.db, { userId: ctx.userId }, body),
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
    path: '/api/v1/ropa',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, query }) => {
      const page = { ...pageParams(query), status: statusFilter(query) };
      return { body: await withTenant(ctx.db, (db) => listRopa(db, page)) };
    },
  });

  // Registered before /:id so "export" is never read as an id.
  const exportCsv = defineRoute({
    method: 'GET',
    path: '/api/v1/ropa/export',
    auth: 'tenant',
    permission: { action: 'export', module: MODULE },
    handler: async ({ ctx }) => {
      try {
        return { body: await withTenant(ctx.db, (db) => exportRopaCsv(db, ctx.db)) };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const read = defineRoute({
    method: 'GET',
    path: '/api/v1/ropa/:id',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, params }) => {
      const id = idParam(params);
      try {
        const body = await withTenant(ctx.db, async (db) => {
          const facts = await getRopaAccessFacts(db, id);
          const decision = can(ctx, 'read', { module: MODULE, ...facts });
          if (!decision.allowed) throw forbidden(decision.reason);
          return getRopa(db, id);
        });
        return { body };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const update = defineRoute({
    method: 'PATCH',
    path: '/api/v1/ropa/:id',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    body: ropaUpdateSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        const view = await withTenant(ctx.db, async (db) => {
          const facts = await getRopaAccessFacts(db, id);
          const decision = can(ctx, 'update', { module: MODULE, ...facts });
          if (!decision.allowed) throw forbidden(decision.reason);
          return updateRopa(db, ctx.db, { userId: ctx.userId }, id, body);
        });
        return { body: view };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const transition = defineRoute({
    method: 'POST',
    path: '/api/v1/ropa/:id/transitions',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    body: ropaTransitionSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        const view = await withTenant(ctx.db, async (db) => {
          const facts = await getRopaAccessFacts(db, id);
          const action = body.to_status === 'APPROVED' ? 'approve' : 'update';
          const decision = can(ctx, action, { module: MODULE, ...facts });
          if (!decision.allowed) throw forbidden(decision.reason);
          return transitionRopa(db, ctx.db, { userId: ctx.userId }, id, body.to_status);
        });
        return { body: view };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const createRecipientRoute = defineRoute({
    method: 'POST',
    path: '/api/v1/recipients',
    auth: 'tenant',
    permission: { action: 'create', module: MODULE },
    body: recipientCreateSchema,
    handler: async ({ ctx, body, request }) => {
      const key = idempotencyKey(request);
      try {
        const result = await withTenant(ctx.db, (db) =>
          withIdempotency(
            db,
            ctx.db,
            { scope: 'POST /api/v1/recipients', key, body },
            async () => ({
              status: 201,
              body: await createRecipient(db, ctx.db, body),
            }),
          ),
        );
        return { status: result.status, body: result.body };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const listRecipientsRoute = defineRoute({
    method: 'GET',
    path: '/api/v1/recipients',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, query }) => {
      const page = pageParams(query);
      return { body: await withTenant(ctx.db, (db) => listRecipients(db, page)) };
    },
  });

  return [
    create,
    list,
    exportCsv,
    read,
    update,
    transition,
    createRecipientRoute,
    listRecipientsRoute,
  ];
}
