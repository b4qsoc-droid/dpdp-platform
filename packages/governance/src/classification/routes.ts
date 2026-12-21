/** M19 classification routes. Module key `ropa` is reused (see docs/M17-DATA-INVENTORY.md). */
import { defineRoute, type RouteDefinition } from '@dpdp/auth';
import { withTenant } from '@dpdp/database';
import { withIdempotency } from '../idempotency.js';
import { idParam, idempotencyKey, pageParams, toHttp } from '../route-helpers.js';
import { classificationCreateSchema, classificationUpdateSchema } from './schemas.js';
import {
  createClassification,
  getClassification,
  listClassifications,
  updateClassification,
} from './service.js';

const MODULE = 'ropa' as const;

export function createClassificationRoutes(): RouteDefinition[] {
  const create = defineRoute({
    method: 'POST',
    path: '/api/v1/classifications',
    auth: 'tenant',
    // `update`, not `create`: categories are workspace configuration, not a record a department
    // owner may contribute (a department owner holds `create` at module level only).
    permission: { action: 'update', module: MODULE },
    body: classificationCreateSchema,
    handler: async ({ ctx, body, request }) => {
      const key = idempotencyKey(request);
      try {
        const result = await withTenant(ctx.db, (db) =>
          withIdempotency(
            db,
            ctx.db,
            { scope: 'POST /api/v1/classifications', key, body },
            async () => ({ status: 201, body: await createClassification(db, ctx.db, body) }),
          ),
        );
        return { status: result.status, body: result.body };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const list = defineRoute({
    method: 'GET',
    path: '/api/v1/classifications',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, query }) => {
      const page = pageParams(query);
      return { body: await withTenant(ctx.db, (db) => listClassifications(db, page)) };
    },
  });

  const read = defineRoute({
    method: 'GET',
    path: '/api/v1/classifications/:id',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, params }) => {
      const id = idParam(params);
      try {
        return { body: await withTenant(ctx.db, (db) => getClassification(db, id)) };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const update = defineRoute({
    method: 'PATCH',
    path: '/api/v1/classifications/:id',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    body: classificationUpdateSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        return {
          body: await withTenant(ctx.db, (db) => updateClassification(db, ctx.db, id, body)),
        };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  return [create, list, read, update];
}
