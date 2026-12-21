/**
 * Compliance routes (M27 assessment, M36 controls, M37 tasks, M40 readiness) and the catalogue import
 * console. Thin: validate, authorise, then call @dpdp/compliance inside the request's transaction.
 *
 * Authorisation layers (all of them still apply; none is replaced by the UI):
 *   - defineRoute permission (role grants, MFA, `module.compliance` entitlement, tenant status, subscription);
 *   - scope-level routes (assessment, answers, readiness) refuse owner-scoped roles (department owner);
 *   - object routes (`objectScoped`) let a department owner reach only controls they own and tasks assigned
 *     to them; anything else is 404;
 *   - approvals (VERIFIED/FAILED/EXPIRED, not-applicable, archive) need the `approve` action.
 */
import {
  ComplianceError,
  CatalogueFormatError,
  approveNotApplicable,
  archiveAssessment,
  createEvidenceLinksPort,
  createSnapshot,
  createTask,
  deleteDraftCatalogue,
  deleteTask,
  generateTasks,
  getAdminCatalogueVersion,
  getAssessmentDetail,
  getCatalogueContent,
  getControlDetail,
  getReadiness,
  getTask,
  importCatalogue,
  listApprovedCatalogues,
  listAdminCatalogueVersions,
  listAssessments,
  listControls,
  listSnapshots,
  listTasks,
  parseCatalogueText,
  publishCatalogue,
  retireCatalogue,
  saveAnswers,
  startAssessment,
  updateControl,
  updateTask,
  withdrawNotApplicable,
  CONTROL_STATUSES,
  type ComplianceEffects,
  type EvidencePort,
  type Scope,
} from '@dpdp/compliance';
import {
  isUuid,
  withPlatform,
  withTenant,
  writeAuditEvent,
  writePlatformAuditEvent,
  type TenantDb,
} from '@dpdp/database';
import { z } from 'zod';
import type { TenantRequestContext } from './context.js';
import { HttpError, forbidden, notFound } from './errors.js';
import { defineRoute, parsePage, type RouteDefinition } from './http.js';
import { writeOutboxEvent } from './outbox.js';
import { can } from './rbac.js';

export interface ComplianceDeps {
  /** D3 owns evidence; see @dpdp/compliance evidence.ts. */
  evidence?: EvidencePort;
  now?: () => Date;
}

const KIND_STATUS = {
  not_found: 404,
  conflict: 409,
  validation: 400,
  unprocessable: 422,
  forbidden: 403,
} as const;

function toHttp(error: unknown): never {
  if (error instanceof ComplianceError) {
    if (error.kind === 'not_found') throw notFound();
    throw new HttpError(KIND_STATUS[error.kind], error.code, error.message);
  }
  throw error;
}

const text = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .regex(/^(?:[^\p{Cc}]|[\n\r\t])*$/u, 'control characters are not allowed');
const line = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .regex(/^[^\p{C}]+$/u, 'control characters are not allowed');
const dateTime = z.iso.datetime({ offset: true }).transform((v) => new Date(v));

const importBody = z.strictObject({
  format: z.enum(['json', 'yaml']),
  content: z.string().min(1).max(2_000_000),
});
const publishBody = z.strictObject({ confirm_grc_approval: z.literal(true) });
const startBody = z.strictObject({
  catalogue_version_id: z.uuid().optional(),
  title: line(1, 200).optional(),
});
const answersBody = z.strictObject({
  answers: z
    .array(
      z.strictObject({
        question_key: z.string().min(1).max(80),
        answer: z.json(),
        rationale: line(1, 1000).optional(),
      }),
    )
    .min(1)
    .max(200),
});
const updateControlBody = z
  .strictObject({
    status: z.enum(CONTROL_STATUSES as [string, ...string[]]).optional(),
    reason: line(1, 500).optional(),
    owner_user_id: z.uuid().nullable().optional(),
    gap_description: text(1, 2000).nullable().optional(),
    due_at: dateTime.nullable().optional(),
    confirm_self_verification: z.boolean().optional(),
  })
  .refine((b) => Object.keys(b).length > 0, 'nothing to change')
  .refine(
    (b) => b.confirm_self_verification === undefined || b.status === 'VERIFIED',
    'confirm_self_verification goes only with status VERIFIED',
  );
const naBody = z.strictObject({ rationale: line(1, 1000) });
const priority = z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);
const createTaskBody = z.strictObject({
  title: line(1, 200),
  description: text(1, 2000).nullable().optional(),
  priority: priority.optional(),
  assignee_user_id: z.uuid().nullable().optional(),
  due_at: dateTime.nullable().optional(),
  control_id: z.uuid().nullable().optional(),
});
const updateTaskBody = z
  .strictObject({
    title: line(1, 200).optional(),
    description: text(1, 2000).nullable().optional(),
    priority: priority.optional(),
    assignee_user_id: z.uuid().nullable().optional(),
    due_at: dateTime.nullable().optional(),
    status: z.enum(['OPEN', 'IN_PROGRESS', 'BLOCKED', 'DONE', 'CANCELLED']).optional(),
  })
  .refine((b) => Object.keys(b).length > 0, 'nothing to change');

const optionalUuid = (query: URLSearchParams, name: string): string | undefined => {
  const raw = query.get(name);
  if (raw === null) return undefined;
  if (!isUuid(raw)) throw new HttpError(400, 'invalid_query', `${name} must be a UUID`);
  return raw.toLowerCase();
};
const optionalBool = (query: URLSearchParams, name: string): boolean | undefined => {
  const raw = query.get(name);
  if (raw === null) return undefined;
  if (raw !== 'true' && raw !== 'false')
    throw new HttpError(400, 'invalid_query', `${name} must be true or false`);
  return raw === 'true';
};
const optionalEnum = <T extends string>(
  query: URLSearchParams,
  name: string,
  values: readonly T[],
): T | undefined => {
  const raw = query.get(name);
  if (raw === null) return undefined;
  if (!(values as readonly string[]).includes(raw)) {
    throw new HttpError(400, 'invalid_query', `${name} is not a valid value`);
  }
  return raw as T;
};
const idParam = (id: string | undefined): string => {
  if (!id || !isUuid(id)) throw notFound();
  return id.toLowerCase();
};

export function createComplianceRoutes(deps: ComplianceDeps = {}): RouteDefinition[] {
  const evidence = deps.evidence ?? createEvidenceLinksPort();
  const clock = deps.now ?? (() => new Date());

  const scopeOf = (ctx: TenantRequestContext): Scope => {
    const effects: ComplianceEffects = {
      audit: async (db, event) => {
        await writeAuditEvent(db, ctx.db, event);
      },
      emit: async (db, event) => {
        await writeOutboxEvent(db, ctx.db, event);
      },
    };
    return {
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      actor: { type: ctx.db.actorType, id: ctx.db.actorId },
      effects,
      evidence,
      now: clock(),
    };
  };

  /** One transaction per request; a refused change rolls back everything it did. */
  const run = async <T>(
    ctx: TenantRequestContext,
    fn: (db: TenantDb, scope: Scope) => Promise<T>,
  ): Promise<T> => {
    try {
      const scope = scopeOf(ctx);
      return await withTenant(ctx.db, (db) => fn(db, scope));
    } catch (error) {
      return toHttp(error);
    }
  };

  /** The user an owner-scoped role (department owner) is restricted to, or null for everyone else. */
  const ownerScope = (ctx: TenantRequestContext): string | null =>
    ctx.role === 'DEPARTMENT_OWNER' ? ctx.userId : null;
  /** Assessment-wide actions and the readiness view are not for owner-scoped roles. */
  const denyOwnerScoped = (ctx: TenantRequestContext) => {
    if (ownerScope(ctx)) throw forbidden('out_of_scope');
  };
  const mayApprove = (ctx: TenantRequestContext) =>
    can(ctx, 'approve', { module: 'compliance' }).allowed;

  // ---- Platform: catalogue import console (M01) ---------------------------------------------

  const catalogueList = defineRoute({
    method: 'GET',
    path: '/api/v1/admin/catalogue/versions',
    auth: 'platform',
    platformPermission: 'catalogue.read',
    handler: async ({ ctx }) =>
      withPlatform(ctx.platform, async (db) => {
        const body = await listAdminCatalogueVersions(db);
        await writePlatformAuditEvent(db, ctx.platform, {
          action: 'catalogue.list_viewed',
          metadata: { count: body.data.length },
        });
        return { body };
      }),
  });

  const catalogueImport = defineRoute({
    method: 'POST',
    path: '/api/v1/admin/catalogue/versions',
    auth: 'platform',
    platformPermission: 'catalogue.manage',
    body: importBody,
    handler: async ({ ctx, body }) => {
      let doc;
      try {
        doc = parseCatalogueText(body.format, body.content);
      } catch (error) {
        if (error instanceof CatalogueFormatError) {
          throw new HttpError(422, 'invalid_catalogue', error.message, undefined, {
            issues: error.issues.slice(0, 200),
          });
        }
        throw error;
      }
      try {
        return await withPlatform(ctx.platform, async (db) => {
          const summary = await importCatalogue(db, doc);
          await writePlatformAuditEvent(db, ctx.platform, {
            action: 'catalogue.imported',
            targetType: 'catalogue_version',
            targetId: summary.id,
            metadata: {
              frameworkCode: doc.framework.code,
              version: doc.version,
              questionCount: summary.counts.questions,
              requirementCount: summary.counts.requirements,
              controlCount: summary.counts.controls,
            },
          });
          return { status: 201, body: summary };
        });
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const catalogueGet = defineRoute({
    method: 'GET',
    path: '/api/v1/admin/catalogue/versions/:id',
    auth: 'platform',
    platformPermission: 'catalogue.read',
    handler: async ({ ctx, params }) => {
      const id = idParam(params.id);
      try {
        return await withPlatform(ctx.platform, async (db) => {
          const body = await getAdminCatalogueVersion(db, id);
          await writePlatformAuditEvent(db, ctx.platform, {
            action: 'catalogue.viewed',
            targetType: 'catalogue_version',
            targetId: id,
          });
          return { body };
        });
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const catalogueContent = defineRoute({
    method: 'GET',
    path: '/api/v1/admin/catalogue/versions/:id/content',
    auth: 'platform',
    platformPermission: 'catalogue.read',
    handler: async ({ ctx, params }) => {
      const id = idParam(params.id);
      try {
        return await withPlatform(ctx.platform, async (db) => {
          const body = await getCatalogueContent(db, id);
          await writePlatformAuditEvent(db, ctx.platform, {
            action: 'catalogue.content_viewed',
            targetType: 'catalogue_version',
            targetId: id,
            metadata: {
              status: body.version.status,
              questionCount: body.questions.length,
              requirementCount: body.requirements.length,
              controlCount: body.controls.length,
            },
          });
          return { body };
        });
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const catalogueDelete = defineRoute({
    method: 'DELETE',
    path: '/api/v1/admin/catalogue/versions/:id',
    auth: 'platform',
    platformPermission: 'catalogue.manage',
    handler: async ({ ctx, params }) => {
      const id = idParam(params.id);
      try {
        return await withPlatform(ctx.platform, async (db) => {
          await deleteDraftCatalogue(db, id);
          await writePlatformAuditEvent(db, ctx.platform, {
            action: 'catalogue.draft_deleted',
            targetType: 'catalogue_version',
            targetId: id,
          });
          return { status: 204, body: null };
        });
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const cataloguePublish = defineRoute({
    method: 'POST',
    path: '/api/v1/admin/catalogue/versions/:id/publish',
    auth: 'platform',
    platformPermission: 'catalogue.manage',
    body: publishBody,
    handler: async ({ ctx, params }) => {
      const id = idParam(params.id);
      try {
        return await withPlatform(ctx.platform, async (db) => {
          const body = await publishCatalogue(db, id, ctx.platform.userId, new Date());
          await writePlatformAuditEvent(db, ctx.platform, {
            action: 'catalogue.published',
            targetType: 'catalogue_version',
            targetId: id,
            metadata: {
              grcApprovalConfirmed: true,
              controlCount: body.counts.controls,
              requirementCount: body.counts.requirements,
            },
          });
          return { body };
        });
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  const catalogueRetire = defineRoute({
    method: 'POST',
    path: '/api/v1/admin/catalogue/versions/:id/retire',
    auth: 'platform',
    platformPermission: 'catalogue.manage',
    handler: async ({ ctx, params }) => {
      const id = idParam(params.id);
      try {
        return await withPlatform(ctx.platform, async (db) => {
          const body = await retireCatalogue(db, id);
          await writePlatformAuditEvent(db, ctx.platform, {
            action: 'catalogue.retired',
            targetType: 'catalogue_version',
            targetId: id,
          });
          return { body };
        });
      } catch (error) {
        return toHttp(error);
      }
    },
  });

  // ---- Tenant: assessment (M27) ------------------------------------------------------------

  const approvedCatalogues = defineRoute({
    method: 'GET',
    path: '/api/v1/compliance/catalogue',
    auth: 'tenant',
    permission: { action: 'read', module: 'compliance' },
    handler: async ({ ctx }) => {
      denyOwnerScoped(ctx);
      return { body: await run(ctx, (db) => listApprovedCatalogues(db)) };
    },
  });

  const assessmentsList = defineRoute({
    method: 'GET',
    path: '/api/v1/assessments',
    auth: 'tenant',
    permission: { action: 'read', module: 'compliance' },
    handler: async ({ ctx, query }) => {
      const page = parsePage(query);
      return { body: await run(ctx, (db, scope) => listAssessments(db, scope, page)) };
    },
  });

  const assessmentCreate = defineRoute({
    method: 'POST',
    path: '/api/v1/assessments',
    auth: 'tenant',
    permission: { action: 'create', module: 'compliance' },
    body: startBody,
    handler: async ({ ctx, body }) => {
      denyOwnerScoped(ctx);
      const input = {
        ...(body.catalogue_version_id ? { catalogueVersionId: body.catalogue_version_id } : {}),
        ...(body.title ? { title: body.title } : {}),
      };
      return {
        status: 201,
        body: await run(ctx, (db, scope) => startAssessment(db, scope, input)),
      };
    },
  });

  const assessmentGet = defineRoute({
    method: 'GET',
    path: '/api/v1/assessments/:id',
    auth: 'tenant',
    permission: { action: 'read', module: 'compliance' },
    handler: async ({ ctx, params }) => {
      const id = idParam(params.id);
      return { body: await run(ctx, (db, scope) => getAssessmentDetail(db, scope, id)) };
    },
  });

  const assessmentAnswers = defineRoute({
    method: 'PUT',
    path: '/api/v1/assessments/:id/answers',
    auth: 'tenant',
    permission: { action: 'update', module: 'compliance' },
    body: answersBody,
    handler: async ({ ctx, params, body }) => {
      denyOwnerScoped(ctx);
      const id = idParam(params.id);
      const answers = body.answers.map((a) => ({
        questionKey: a.question_key,
        answer: a.answer,
        rationale: a.rationale,
      }));
      return { body: await run(ctx, (db, scope) => saveAnswers(db, scope, id, answers)) };
    },
  });

  const assessmentArchive = defineRoute({
    method: 'POST',
    path: '/api/v1/assessments/:id/archive',
    auth: 'tenant',
    permission: { action: 'approve', module: 'compliance' },
    handler: async ({ ctx, params }) => {
      denyOwnerScoped(ctx);
      const id = idParam(params.id);
      return { body: await run(ctx, (db, scope) => archiveAssessment(db, scope, id)) };
    },
  });

  const assessmentTasks = defineRoute({
    method: 'POST',
    path: '/api/v1/assessments/:id/tasks/generate',
    auth: 'tenant',
    permission: { action: 'create', module: 'compliance' },
    handler: async ({ ctx, params }) => {
      denyOwnerScoped(ctx);
      const id = idParam(params.id);
      return { body: await run(ctx, (db, scope) => generateTasks(db, scope, id)) };
    },
  });

  // ---- Tenant: controls (M36) ---------------------------------------------------------------

  const controlsList = defineRoute({
    method: 'GET',
    path: '/api/v1/controls',
    auth: 'tenant',
    permission: { action: 'read', module: 'compliance' },
    objectScoped: true,
    handler: async ({ ctx, query }) => {
      const page = parsePage(query);
      const filters = {
        assessmentId: optionalUuid(query, 'assessment_id') ?? null,
        status: optionalEnum(query, 'status', CONTROL_STATUSES),
        applicability: optionalEnum(query, 'applicability', [
          'UNDETERMINED',
          'APPLICABLE',
          'NOT_APPLICABLE_PROPOSED',
          'NOT_APPLICABLE_APPROVED',
        ] as const),
        mandatory: optionalBool(query, 'mandatory'),
        rule6Clause: optionalEnum(query, 'rule6_clause', [
          'a',
          'b',
          'c',
          'd',
          'e',
          'f',
          'g',
        ] as const),
        category: query.get('category') ?? undefined,
        ownerUserId: optionalUuid(query, 'owner_user_id'),
        restrictToUserId: ownerScope(ctx),
      };
      return { body: await run(ctx, (db, scope) => listControls(db, scope, filters, page)) };
    },
  });

  const controlGet = defineRoute({
    method: 'GET',
    path: '/api/v1/controls/:id',
    auth: 'tenant',
    permission: { action: 'read', module: 'compliance' },
    objectScoped: true,
    handler: async ({ ctx, params }) => {
      const id = idParam(params.id);
      const restrict = ownerScope(ctx);
      return { body: await run(ctx, (db, scope) => getControlDetail(db, scope, id, restrict)) };
    },
  });

  const controlUpdate = defineRoute({
    method: 'PATCH',
    path: '/api/v1/controls/:id',
    auth: 'tenant',
    permission: { action: 'update', module: 'compliance' },
    objectScoped: true,
    body: updateControlBody,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params.id);
      const restrict = ownerScope(ctx);
      const mayReview = mayApprove(ctx);
      const patch = {
        status: body.status as (typeof CONTROL_STATUSES)[number] | undefined,
        reason: body.reason,
        ownerUserId: body.owner_user_id,
        gapDescription: body.gap_description,
        dueAt: body.due_at,
        confirmSelfVerification: body.confirm_self_verification === true,
      };
      return {
        body: await run(ctx, (db, scope) =>
          updateControl(db, scope, id, patch, { mayReview, restrictToUserId: restrict }),
        ),
      };
    },
  });

  const controlApproveNa = defineRoute({
    method: 'PUT',
    path: '/api/v1/controls/:id/not-applicable',
    auth: 'tenant',
    permission: { action: 'approve', module: 'compliance' },
    body: naBody,
    handler: async ({ ctx, params, body }) => {
      denyOwnerScoped(ctx);
      const id = idParam(params.id);
      return {
        body: await run(ctx, (db, scope) => approveNotApplicable(db, scope, id, body.rationale)),
      };
    },
  });

  const controlWithdrawNa = defineRoute({
    method: 'DELETE',
    path: '/api/v1/controls/:id/not-applicable',
    auth: 'tenant',
    permission: { action: 'approve', module: 'compliance' },
    handler: async ({ ctx, params }) => {
      denyOwnerScoped(ctx);
      const id = idParam(params.id);
      return { body: await run(ctx, (db, scope) => withdrawNotApplicable(db, scope, id)) };
    },
  });

  // ---- Tenant: tasks (M37) -------------------------------------------------------------------

  const tasksList = defineRoute({
    method: 'GET',
    path: '/api/v1/tasks',
    auth: 'tenant',
    permission: { action: 'read', module: 'compliance' },
    objectScoped: true,
    handler: async ({ ctx, query }) => {
      const page = parsePage(query);
      const filters = {
        status: optionalEnum(query, 'status', [
          'OPEN',
          'IN_PROGRESS',
          'BLOCKED',
          'DONE',
          'CANCELLED',
        ] as const),
        assigneeUserId: optionalUuid(query, 'assignee_user_id'),
        controlId: optionalUuid(query, 'control_id'),
        overdue: optionalBool(query, 'overdue'),
        restrictToUserId: ownerScope(ctx),
      };
      return { body: await run(ctx, (db, scope) => listTasks(db, scope, filters, page)) };
    },
  });

  const taskCreate = defineRoute({
    method: 'POST',
    path: '/api/v1/tasks',
    auth: 'tenant',
    permission: { action: 'create', module: 'compliance' },
    objectScoped: true,
    body: createTaskBody,
    handler: async ({ ctx, body }) => {
      const restrict = ownerScope(ctx);
      const input = {
        title: body.title,
        description: body.description,
        priority: body.priority,
        assigneeUserId: body.assignee_user_id,
        dueAt: body.due_at,
        controlId: body.control_id,
      };
      return {
        status: 201,
        body: await run(ctx, (db, scope) => createTask(db, scope, input, restrict)),
      };
    },
  });

  const taskGet = defineRoute({
    method: 'GET',
    path: '/api/v1/tasks/:id',
    auth: 'tenant',
    permission: { action: 'read', module: 'compliance' },
    objectScoped: true,
    handler: async ({ ctx, params }) => {
      const id = idParam(params.id);
      const restrict = ownerScope(ctx);
      return { body: await run(ctx, (db, scope) => getTask(db, scope, id, restrict)) };
    },
  });

  const taskUpdate = defineRoute({
    method: 'PATCH',
    path: '/api/v1/tasks/:id',
    auth: 'tenant',
    permission: { action: 'update', module: 'compliance' },
    objectScoped: true,
    body: updateTaskBody,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params.id);
      const restrict = ownerScope(ctx);
      const patch = {
        title: body.title,
        description: body.description,
        priority: body.priority,
        assigneeUserId: body.assignee_user_id,
        dueAt: body.due_at,
        status: body.status,
      };
      return { body: await run(ctx, (db, scope) => updateTask(db, scope, id, patch, restrict)) };
    },
  });

  const taskDelete = defineRoute({
    method: 'DELETE',
    path: '/api/v1/tasks/:id',
    auth: 'tenant',
    permission: { action: 'delete', module: 'compliance' },
    objectScoped: true,
    handler: async ({ ctx, params }) => {
      const id = idParam(params.id);
      const restrict = ownerScope(ctx);
      await run(ctx, (db, scope) => deleteTask(db, scope, id, restrict));
      return { status: 204, body: null };
    },
  });

  // ---- Tenant: readiness (M40) ---------------------------------------------------------------

  const readinessGet = defineRoute({
    method: 'GET',
    path: '/api/v1/readiness',
    auth: 'tenant',
    permission: { action: 'read', module: 'compliance' },
    handler: async ({ ctx, query }) => {
      const assessmentId = optionalUuid(query, 'assessment_id') ?? null;
      return { body: await run(ctx, (db, scope) => getReadiness(db, scope, assessmentId)) };
    },
  });

  const readinessSnapshot = defineRoute({
    method: 'POST',
    path: '/api/v1/readiness/snapshot',
    auth: 'tenant',
    permission: { action: 'create', module: 'compliance' },
    handler: async ({ ctx, query }) => {
      denyOwnerScoped(ctx);
      const assessmentId = optionalUuid(query, 'assessment_id') ?? null;
      return {
        status: 201,
        body: await run(ctx, (db, scope) => createSnapshot(db, scope, assessmentId)),
      };
    },
  });

  const readinessSnapshots = defineRoute({
    method: 'GET',
    path: '/api/v1/readiness/snapshots',
    auth: 'tenant',
    permission: { action: 'read', module: 'compliance' },
    handler: async ({ ctx, query }) => {
      const page = parsePage(query);
      const assessmentId = optionalUuid(query, 'assessment_id') ?? null;
      return { body: await run(ctx, (db, scope) => listSnapshots(db, scope, assessmentId, page)) };
    },
  });

  return [
    catalogueList,
    catalogueImport,
    catalogueGet,
    catalogueContent,
    catalogueDelete,
    cataloguePublish,
    catalogueRetire,
    approvedCatalogues,
    assessmentsList,
    assessmentCreate,
    assessmentGet,
    assessmentAnswers,
    assessmentArchive,
    assessmentTasks,
    controlsList,
    controlGet,
    controlUpdate,
    controlApproveNa,
    controlWithdrawNa,
    tasksList,
    taskCreate,
    taskGet,
    taskUpdate,
    taskDelete,
    readinessGet,
    readinessSnapshot,
    readinessSnapshots,
  ];
}
