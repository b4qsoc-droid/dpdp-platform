/**
 * M23 erasure routes (docs/openapi.yaml, tag governance, x-owner D3).
 *
 * Every mutating route declares `update`, so a department owner (who holds `create` at module
 * level only) is refused. Approval needs `approve`. Erasure is manual and approval-gated and is
 * blocked by active legal holds: see erasure/service.ts.
 */
import { HttpError, defineRoute, type RouteDefinition } from '@dpdp/auth';
import { withTenant } from '@dpdp/database';
import { withIdempotency } from '../idempotency.js';
import { idParam, idempotencyKey, pageParams, problemResult, toHttp } from '../route-helpers.js';
import {
  DELETION_STATUSES,
  erasureCompleteSchema,
  erasureCreateSchema,
  erasureReasonSchema,
  processorTasksSchema,
  type DeletionStatus,
} from './schemas.js';
import {
  approveErasure,
  cancelErasure,
  completeErasure,
  createErasure,
  createProcessorTasks,
  failErasure,
  getErasure,
  listErasure,
  recheckHolds,
  recordAdvanceNotice,
  reopenErasure,
  startErasure,
} from './service.js';

const MODULE = 'retention' as const;

export function createErasureRoutes(): RouteDefinition[] {
  const create = defineRoute({
    method: 'POST',
    path: '/api/v1/erasure',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    body: erasureCreateSchema,
    handler: async ({ ctx, body, request }) => {
      const key = idempotencyKey(request);
      try {
        const result = await withTenant(ctx.db, (db) =>
          withIdempotency(db, ctx.db, { scope: 'POST /api/v1/erasure', key, body }, async () => ({
            status: 201,
            body: await createErasure(db, ctx.db, { userId: ctx.userId }, body),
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
    path: '/api/v1/erasure',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, query }) => {
      const status = query.get('status');
      if (status !== null && !(DELETION_STATUSES as readonly string[]).includes(status)) {
        throw new HttpError(
          400,
          'invalid_query',
          `status must be one of ${DELETION_STATUSES.join(', ')}`,
        );
      }
      const opts = {
        ...pageParams(query),
        status: (status ?? undefined) as DeletionStatus | undefined,
      };
      return { body: await withTenant(ctx.db, (db) => listErasure(db, opts)) };
    },
  });

  const read = defineRoute({
    method: 'GET',
    path: '/api/v1/erasure/:id',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, params }) => {
      const id = idParam(params);
      try {
        return { body: await withTenant(ctx.db, (db) => getErasure(db, id)) };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  /** A POST action on one task, run inside its own transaction. */
  const action = (
    path: string,
    permissionAction: 'update' | 'approve',
    run: (
      db: Parameters<Parameters<typeof withTenant>[1]>[0],
      ctx: { db: Parameters<typeof withTenant>[0]; userId: string },
      id: string,
    ) => Promise<unknown>,
  ) =>
    defineRoute({
      method: 'POST',
      path,
      auth: 'tenant',
      permission: { action: permissionAction, module: MODULE },
      handler: async ({ ctx, params }) => {
        const id = idParam(params);
        try {
          return { body: await withTenant(ctx.db, (db) => run(db, ctx, id)) };
        } catch (error) {
          return problemResult(error, ctx.requestId);
        }
      },
    });

  const recheck = action('/api/v1/erasure/:id/recheck-holds', 'update', (db, ctx, id) =>
    recheckHolds(db, ctx.db, { userId: ctx.userId }, id),
  );
  const advanceNotice = action('/api/v1/erasure/:id/advance-notice', 'update', (db, ctx, id) =>
    recordAdvanceNotice(db, ctx.db, id),
  );
  const approve = action('/api/v1/erasure/:id/approve', 'approve', (db, ctx, id) =>
    approveErasure(db, ctx.db, { userId: ctx.userId }, id),
  );
  const start = action('/api/v1/erasure/:id/start', 'update', (db, ctx, id) =>
    startErasure(db, ctx.db, { userId: ctx.userId }, id),
  );

  const complete = defineRoute({
    method: 'POST',
    path: '/api/v1/erasure/:id/complete',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    body: erasureCompleteSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        return {
          body: await withTenant(ctx.db, (db) =>
            completeErasure(db, ctx.db, { userId: ctx.userId }, id, body),
          ),
        };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const withReason = (path: string, run: typeof failErasure) =>
    defineRoute({
      method: 'POST',
      path,
      auth: 'tenant',
      permission: { action: 'update', module: MODULE },
      body: erasureReasonSchema,
      handler: async ({ ctx, params, body }) => {
        const id = idParam(params);
        try {
          return {
            body: await withTenant(ctx.db, (db) =>
              run(db, ctx.db, { userId: ctx.userId }, id, body.reason),
            ),
          };
        } catch (error) {
          return problemResult(error, ctx.requestId);
        }
      },
    });

  const fail = withReason('/api/v1/erasure/:id/fail', failErasure);
  const cancel = withReason('/api/v1/erasure/:id/cancel', cancelErasure);
  const reopen = withReason('/api/v1/erasure/:id/reopen', reopenErasure);

  const processorTasks = defineRoute({
    method: 'POST',
    path: '/api/v1/erasure/:id/processor-tasks',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    body: processorTasksSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        const view = await withTenant(ctx.db, (db) =>
          createProcessorTasks(db, ctx.db, { userId: ctx.userId }, id, body.vendor_ids),
        );
        return { status: 201, body: view };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  return [
    create,
    list,
    read,
    recheck,
    advanceNotice,
    approve,
    start,
    complete,
    fail,
    cancel,
    reopen,
    processorTasks,
  ];
}
