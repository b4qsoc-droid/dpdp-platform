/**
 * M26 breach routes (docs/openapi.yaml, tag governance, x-owner D3).
 *
 * Any member who may contribute can report an incident. Ruling on it (confirmed or not a breach),
 * closing it, recording a Board extension and approving a notification need the `approve` action.
 * Object routes check `can()` again with the incident lead as owner.
 */
import { HttpError, can, defineRoute, forbidden, notFound, type RouteDefinition } from '@dpdp/auth';
import { isUuid, withTenant } from '@dpdp/database';
import { withIdempotency } from '../idempotency.js';
import { idParam, idempotencyKey, pageParams, problemResult, toHttp } from '../route-helpers.js';
import {
  INCIDENT_STATUSES,
  extensionSchema,
  incidentActionSchema,
  incidentCreateSchema,
  incidentTransitionSchema,
  incidentUpdateSchema,
  notificationCreateSchema,
  notificationTransitionSchema,
  type IncidentStatus,
} from './schemas.js';
import {
  addIncidentAction,
  createIncident,
  createNotification,
  getIncident,
  getIncidentAccessFacts,
  listIncidentActions,
  listIncidents,
  listNotifications,
  recordExtension,
  transitionIncident,
  transitionNotification,
  updateIncident,
} from './service.js';

const MODULE = 'incidents' as const;
/** Moves that are a decision, not routine work. */
const APPROVAL_TARGETS: readonly IncidentStatus[] = ['CONFIRMED_BREACH', 'NOT_A_BREACH', 'CLOSED'];

type Ctx = Parameters<typeof can>[0] & { db: Parameters<typeof withTenant>[0] };
type Db = Parameters<Parameters<typeof withTenant>[1]>[0];

/** Loads the incident's lead and runs the object-level check before `fn`. */
function guarded<T>(
  ctx: Ctx,
  id: string,
  action: 'read' | 'update' | 'approve',
  fn: (db: Db) => Promise<T>,
) {
  return withTenant(ctx.db, async (db) => {
    const facts = await getIncidentAccessFacts(db, id);
    const decision = can(ctx, action, { module: MODULE, ...facts });
    if (!decision.allowed) throw forbidden(decision.reason);
    return fn(db);
  });
}

export function createBreachRoutes(): RouteDefinition[] {
  const create = defineRoute({
    method: 'POST',
    path: '/api/v1/incidents',
    auth: 'tenant',
    permission: { action: 'create', module: MODULE },
    body: incidentCreateSchema,
    handler: async ({ ctx, body, request }) => {
      const key = idempotencyKey(request);
      try {
        const result = await withTenant(ctx.db, (db) =>
          withIdempotency(db, ctx.db, { scope: 'POST /api/v1/incidents', key, body }, async () => ({
            status: 201,
            body: await createIncident(db, ctx.db, { userId: ctx.userId }, body),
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
    path: '/api/v1/incidents',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, query }) => {
      const status = query.get('status');
      if (status !== null && !(INCIDENT_STATUSES as readonly string[]).includes(status)) {
        throw new HttpError(
          400,
          'invalid_query',
          `status must be one of ${INCIDENT_STATUSES.join(', ')}`,
        );
      }
      const opts = {
        ...pageParams(query),
        status: (status ?? undefined) as IncidentStatus | undefined,
      };
      return { body: await withTenant(ctx.db, (db) => listIncidents(db, opts)) };
    },
  });

  const read = defineRoute({
    method: 'GET',
    path: '/api/v1/incidents/:id',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, params }) => {
      const id = idParam(params);
      try {
        return { body: await guarded(ctx, id, 'read', (db) => getIncident(db, id)) };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const update = defineRoute({
    method: 'PATCH',
    path: '/api/v1/incidents/:id',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    body: incidentUpdateSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        return {
          body: await guarded(ctx, id, 'update', (db) =>
            updateIncident(db, ctx.db, { userId: ctx.userId }, id, body),
          ),
        };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const transition = defineRoute({
    method: 'POST',
    path: '/api/v1/incidents/:id/transitions',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    body: incidentTransitionSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        const action = APPROVAL_TARGETS.includes(body.to_status) ? 'approve' : 'update';
        return {
          body: await guarded(ctx, id, action, (db) =>
            transitionIncident(db, ctx.db, { userId: ctx.userId }, id, body.to_status, body.reason),
          ),
        };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const extension = defineRoute({
    method: 'POST',
    path: '/api/v1/incidents/:id/extension',
    auth: 'tenant',
    permission: { action: 'approve', module: MODULE },
    body: extensionSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        return {
          body: await guarded(ctx, id, 'approve', (db) =>
            recordExtension(db, ctx.db, { userId: ctx.userId }, id, body),
          ),
        };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const addAction = defineRoute({
    method: 'POST',
    path: '/api/v1/incidents/:id/actions',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    body: incidentActionSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        const view = await guarded(ctx, id, 'update', (db) =>
          addIncidentAction(db, ctx.db, { userId: ctx.userId }, id, body),
        );
        return { status: 201, body: view };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const listActions = defineRoute({
    method: 'GET',
    path: '/api/v1/incidents/:id/actions',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, params }) => {
      const id = idParam(params);
      try {
        return {
          body: { data: await guarded(ctx, id, 'read', (db) => listIncidentActions(db, id)) },
        };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const draftNotification = defineRoute({
    method: 'POST',
    path: '/api/v1/incidents/:id/notifications',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    body: notificationCreateSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      try {
        const view = await guarded(ctx, id, 'update', (db) =>
          createNotification(db, ctx.db, id, body),
        );
        return { status: 201, body: view };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  const listNotificationsRoute = defineRoute({
    method: 'GET',
    path: '/api/v1/incidents/:id/notifications',
    auth: 'tenant',
    permission: { action: 'read', module: MODULE },
    handler: async ({ ctx, params }) => {
      const id = idParam(params);
      try {
        return {
          body: { data: await guarded(ctx, id, 'read', (db) => listNotifications(db, id)) },
        };
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const notificationTransitionRoute = defineRoute({
    method: 'POST',
    path: '/api/v1/incidents/:id/notifications/:notificationId/transitions',
    auth: 'tenant',
    permission: { action: 'update', module: MODULE },
    body: notificationTransitionSchema,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params);
      const notificationId = params.notificationId;
      if (!notificationId || !isUuid(notificationId)) throw notFound();
      try {
        const action = body.to_status === 'APPROVED' ? 'approve' : 'update';
        return {
          body: await guarded(ctx, id, action, (db) =>
            transitionNotification(db, ctx.db, { userId: ctx.userId }, id, notificationId, body),
          ),
        };
      } catch (error) {
        return problemResult(error, ctx.requestId);
      }
    },
  });

  return [
    create,
    list,
    read,
    update,
    transition,
    extension,
    addAction,
    listActions,
    draftNotification,
    listNotificationsRoute,
    notificationTransitionRoute,
  ];
}
