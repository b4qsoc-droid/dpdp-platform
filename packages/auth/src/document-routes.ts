/**
 * M28 routes: the platform template library (staff console) and tenant documents. Thin: validate,
 * authorise, call @dpdp/compliance inside the request's transaction, map the answer.
 *
 * Authorisation layers (none replaced by the UI):
 *   - defineRoute permission on the `compliance` module (role grants, MFA, entitlement, tenant status,
 *     subscription); template routes are platform routes (`catalogue.read` / `catalogue.manage`, the
 *     latter SUPER_ADMIN only);
 *   - object routes are `objectScoped`: a department owner reaches only documents they own, anything else
 *     is 404 (as is another tenant's document, through RLS);
 *   - approve / return / publish / archive need `approve` (CLIENT_ADMIN, PRIVACY_OFFICER); the service adds
 *     the four-eyes rule and the explicit self-approval of a one-approver workspace;
 *   - files sit in private buckets and are reachable only through short-lived URLs issued here.
 */
import {
  TemplateFormatError,
  UPLOAD_TYPES,
  approveDocument,
  approveTemplateVersion,
  archiveDocument,
  completeUpload,
  createNextVersion,
  createUploadedDocument,
  deleteDraftTemplateVersion,
  generateDocument,
  getDocument,
  getDocumentExport,
  getTemplateVersion,
  importTemplateVersion,
  listApprovedTemplates,
  listDocuments,
  listTemplates,
  parseTemplateImport,
  pendingUpload,
  publishDocument,
  requestDocumentExport,
  retireTemplateVersion,
  returnDocument,
  saveDraft,
  setDocumentControls,
  setTemplateControls,
  submitDocument,
  updateDocument,
  versionFile,
  type EvidencePort,
  type Scope,
  type UploadTicket,
} from '@dpdp/compliance';
import {
  isUuid,
  withPlatform,
  withTenant,
  writePlatformAuditEvent,
  type TenantDb,
} from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import type { ObjectStorage } from '@dpdp/storage';
import { z } from 'zod';
import type { TenantRequestContext } from './context.js';
import { HttpError, notFound } from './errors.js';
import { defineRoute, parsePage, type RouteDefinition } from './http.js';
import { complianceToHttp, makeScope } from './report-routes.js';

export interface DocumentRouteDeps {
  evidence: EvidencePort;
  /** Resolved on first use, so a server without object storage still serves everything else. */
  storage: () => ObjectStorage;
  now: () => Date;
}

const line = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .regex(/^[^\p{C}]+$/u, 'control characters are not allowed');
const text = (min: number, max: number) =>
  z
    .string()
    .min(min)
    .max(max)
    .regex(/^(?:[^\p{Cc}]|[\n\r\t])*$/u, 'control characters are not allowed');
const dateTime = z.iso.datetime({ offset: true }).transform((v) => new Date(v));

const uploadSpec = z.strictObject({
  file_name: line(1, 255),
  content_type: z.enum(Object.keys(UPLOAD_TYPES) as [keyof typeof UPLOAD_TYPES]),
  size_bytes: z
    .number()
    .int()
    .min(1)
    .max(20 * 1024 * 1024),
});
const generateBody = z.strictObject({
  template_id: z.uuid(),
  title: line(1, 200).optional(),
  owner_user_id: z.uuid().nullable().optional(),
  responsible_owner: line(1, 200).optional(),
  scope: text(1, 4000).optional(),
  references: text(1, 4000).optional(),
  effective_at: dateTime.nullable().optional(),
  review_due_at: dateTime.nullable().optional(),
});
const uploadBody = z.strictObject({
  title: line(1, 200),
  document_type: line(1, 80),
  owner_user_id: z.uuid().nullable().optional(),
  effective_at: dateTime.nullable().optional(),
  review_due_at: dateTime.nullable().optional(),
  file: uploadSpec,
});
const updateBody = z
  .strictObject({
    title: line(1, 200).optional(),
    owner_user_id: z.uuid().nullable().optional(),
    review_due_at: dateTime.nullable().optional(),
  })
  .refine((b) => Object.keys(b).length > 0, 'nothing to change');
const draftBody = z
  .strictObject({
    body: text(1, 200_000).optional(),
    change_note: line(1, 1000).nullable().optional(),
    effective_at: dateTime.nullable().optional(),
  })
  .refine((b) => Object.keys(b).length > 0, 'nothing to change');
const versionBody = z.strictObject({
  change_note: line(1, 1000).nullable().optional(),
  file: uploadSpec.optional(),
});
const returnBody = z.strictObject({ note: line(1, 1000) });
const approveBody = z.strictObject({ confirm_self_approval: z.boolean().optional() });
const controlsBody = z.strictObject({ control_ids: z.array(z.uuid()).max(200) });
const exportBody = z.strictObject({
  format: z.enum(['PDF', 'MARKDOWN']),
  version: z.number().int().min(1).optional(),
});
const approveTemplateBody = z.strictObject({ confirm_grc_approval: z.literal(true) });
const templateControlsBody = z.strictObject({
  control_codes: z.array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)).max(100),
});

const idParam = (id: string | undefined): string => {
  if (!id || !isUuid(id)) throw notFound();
  return id.toLowerCase();
};
const versionParam = (raw: string | undefined): number => {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 100_000) throw notFound();
  return n;
};

export function createDocumentRoutes(deps: DocumentRouteDeps): RouteDefinition[] {
  const run = async <T>(
    ctx: TenantRequestContext,
    fn: (db: TenantDb, scope: Scope) => Promise<T>,
  ): Promise<T> => {
    try {
      const scope = makeScope(ctx, deps.evidence, deps.now());
      return await withTenant(ctx.db, (db) => fn(db, scope));
    } catch (error) {
      return complianceToHttp(error);
    }
  };
  const storage = (): ObjectStorage => {
    try {
      return deps.storage();
    } catch {
      throw new HttpError(503, 'storage_unavailable', 'File storage is not available');
    }
  };
  /** Department owners are restricted to the documents they own. */
  const ownerScope = (ctx: TenantRequestContext): string | null =>
    ctx.role === 'DEPARTMENT_OWNER' ? ctx.userId : null;

  const signUpload = async (store: ObjectStorage, ticket: UploadTicket, now: Date) => {
    const signed = await store.presignUpload(
      { bucket: ticket.bucket, key: ticket.objectKey },
      { contentType: ticket.contentType, sizeBytes: ticket.sizeBytes },
    );
    return {
      url: signed.url,
      headers: signed.headers,
      expires_at: new Date(now.getTime() + store.signedUrlTtlSeconds * 1000).toISOString(),
    };
  };

  // ---- Platform: the template library -----------------------------------------------------------

  const platform = <T>(fn: () => Promise<T>): Promise<T> =>
    fn().catch((error: unknown) => complianceToHttp(error));

  const templatesList = defineRoute({
    method: 'GET',
    path: '/api/v1/admin/templates',
    auth: 'platform',
    platformPermission: 'catalogue.read',
    handler: async ({ ctx }) =>
      withPlatform(ctx.platform, async (db) => {
        const body = await listTemplates(db);
        await writePlatformAuditEvent(db, ctx.platform, {
          action: 'template.list_viewed',
          metadata: { count: body.data.length },
        });
        return { body };
      }),
  });

  const templateImport = defineRoute({
    method: 'POST',
    path: '/api/v1/admin/templates',
    auth: 'platform',
    platformPermission: 'catalogue.manage',
    handler: async ({ ctx, request }) => {
      let raw: unknown;
      try {
        raw = await request.json();
      } catch {
        throw new HttpError(400, 'invalid_body', 'Request body must be JSON');
      }
      let doc;
      try {
        doc = parseTemplateImport(raw);
      } catch (error) {
        if (error instanceof TemplateFormatError) {
          throw new HttpError(422, 'invalid_template', error.message, undefined, {
            issues: error.issues.slice(0, 200),
          });
        }
        throw error;
      }
      return platform(() =>
        withPlatform(ctx.platform, async (db) => {
          const body = await importTemplateVersion(db, doc);
          await writePlatformAuditEvent(db, ctx.platform, {
            action: 'template.imported',
            targetType: 'template_version',
            targetId: body.version.id,
            metadata: {
              templateId: body.template.id,
              version: body.version.version,
              placeholderCount: body.version.placeholders.length,
            },
          });
          return { status: 201, body };
        }),
      );
    },
  });

  const templateControls = defineRoute({
    method: 'PUT',
    path: '/api/v1/admin/templates/:id/controls',
    auth: 'platform',
    platformPermission: 'catalogue.manage',
    body: templateControlsBody,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params.id);
      return platform(() =>
        withPlatform(ctx.platform, async (db) => {
          const result = await setTemplateControls(db, id, body.control_codes);
          await writePlatformAuditEvent(db, ctx.platform, {
            action: 'template.controls_mapped',
            targetType: 'template',
            targetId: id,
            metadata: {
              count: result.template.control_codes.length,
              unknownCount: result.unknown_codes.length,
            },
          });
          return { body: result };
        }),
      );
    },
  });

  const templateVersionGet = defineRoute({
    method: 'GET',
    path: '/api/v1/admin/templates/versions/:id',
    auth: 'platform',
    platformPermission: 'catalogue.read',
    handler: async ({ ctx, params }) => {
      const id = idParam(params.id);
      return platform(() =>
        withPlatform(ctx.platform, async (db) => {
          const body = await getTemplateVersion(db, id);
          await writePlatformAuditEvent(db, ctx.platform, {
            action: 'template.viewed',
            targetType: 'template_version',
            targetId: id,
          });
          return { body };
        }),
      );
    },
  });

  const templateVersionDelete = defineRoute({
    method: 'DELETE',
    path: '/api/v1/admin/templates/versions/:id',
    auth: 'platform',
    platformPermission: 'catalogue.manage',
    handler: async ({ ctx, params }) => {
      const id = idParam(params.id);
      return platform(() =>
        withPlatform(ctx.platform, async (db) => {
          await deleteDraftTemplateVersion(db, id);
          await writePlatformAuditEvent(db, ctx.platform, {
            action: 'template.draft_deleted',
            targetType: 'template_version',
            targetId: id,
          });
          return { status: 204, body: null };
        }),
      );
    },
  });

  const templateVersionApprove = defineRoute({
    method: 'POST',
    path: '/api/v1/admin/templates/versions/:id/approve',
    auth: 'platform',
    platformPermission: 'catalogue.manage',
    body: approveTemplateBody,
    handler: async ({ ctx, params }) => {
      const id = idParam(params.id);
      return platform(() =>
        withPlatform(ctx.platform, async (db) => {
          const body = await approveTemplateVersion(db, id, ctx.platform.userId, deps.now());
          await writePlatformAuditEvent(db, ctx.platform, {
            action: 'template.approved',
            targetType: 'template_version',
            targetId: id,
            metadata: { grcApprovalConfirmed: true, version: body.version },
          });
          return { body };
        }),
      );
    },
  });

  const templateVersionRetire = defineRoute({
    method: 'POST',
    path: '/api/v1/admin/templates/versions/:id/retire',
    auth: 'platform',
    platformPermission: 'catalogue.manage',
    handler: async ({ ctx, params }) => {
      const id = idParam(params.id);
      return platform(() =>
        withPlatform(ctx.platform, async (db) => {
          const body = await retireTemplateVersion(db, id);
          await writePlatformAuditEvent(db, ctx.platform, {
            action: 'template.retired',
            targetType: 'template_version',
            targetId: id,
          });
          return { body };
        }),
      );
    },
  });

  // ---- Tenant: documents --------------------------------------------------------------------------

  const approvedTemplates = defineRoute({
    method: 'GET',
    path: '/api/v1/document-templates',
    auth: 'tenant',
    permission: { action: 'read', module: 'compliance' },
    handler: async ({ ctx }) => ({ body: await run(ctx, (db) => listApprovedTemplates(db)) }),
  });

  const documentsList = defineRoute({
    method: 'GET',
    path: '/api/v1/documents',
    auth: 'tenant',
    permission: { action: 'read', module: 'compliance' },
    objectScoped: true,
    handler: async ({ ctx, query }) => {
      const page = parsePage(query);
      const raw = query.get('status');
      const statuses = ['DRAFT', 'IN_REVIEW', 'APPROVED', 'PUBLISHED', 'ARCHIVED'] as const;
      if (raw !== null && !(statuses as readonly string[]).includes(raw)) {
        throw new HttpError(400, 'invalid_query', 'status is not a valid value');
      }
      const filters = {
        status: (raw ?? undefined) as (typeof statuses)[number] | undefined,
        restrictToUserId: ownerScope(ctx),
      };
      return { body: await run(ctx, (db, scope) => listDocuments(db, scope, filters, page)) };
    },
  });

  const documentGenerate = defineRoute({
    method: 'POST',
    path: '/api/v1/documents',
    auth: 'tenant',
    permission: { action: 'create', module: 'compliance' },
    objectScoped: true,
    body: generateBody,
    handler: async ({ ctx, body }) => {
      const input = {
        templateId: body.template_id,
        title: body.title,
        ownerUserId: body.owner_user_id,
        responsibleOwner: body.responsible_owner,
        scope: body.scope,
        references: body.references,
        effectiveAt: body.effective_at,
        reviewDueAt: body.review_due_at,
      };
      return {
        status: 201,
        body: await run(ctx, (db, scope) => generateDocument(db, scope, input, ownerScope(ctx))),
      };
    },
  });

  const documentUpload = defineRoute({
    method: 'POST',
    path: '/api/v1/documents/uploads',
    auth: 'tenant',
    permission: { action: 'create', module: 'compliance' },
    objectScoped: true,
    body: uploadBody,
    handler: async ({ ctx, body }) => {
      const store = storage();
      const restrict = ownerScope(ctx);
      const result = await run(ctx, async (db, scope): Promise<Schemas['DocumentWithUpload']> => {
        const { documentId, ticket } = await createUploadedDocument(
          db,
          scope,
          {
            title: body.title,
            documentType: body.document_type,
            ownerUserId: body.owner_user_id,
            effectiveAt: body.effective_at,
            reviewDueAt: body.review_due_at,
            file: {
              fileName: body.file.file_name,
              contentType: body.file.content_type,
              sizeBytes: body.file.size_bytes,
            },
          },
          store.buckets,
          restrict,
        );
        // Signed inside the transaction: if signing fails, no row is left behind.
        const upload = await signUpload(store, ticket, scope.now);
        return { document: await getDocument(db, scope, documentId, restrict), upload };
      });
      return { status: 201, body: result };
    },
  });

  const documentGet = defineRoute({
    method: 'GET',
    path: '/api/v1/documents/:id',
    auth: 'tenant',
    permission: { action: 'read', module: 'compliance' },
    objectScoped: true,
    handler: async ({ ctx, params }) => {
      const id = idParam(params.id);
      return { body: await run(ctx, (db, scope) => getDocument(db, scope, id, ownerScope(ctx))) };
    },
  });

  const documentUpdate = defineRoute({
    method: 'PATCH',
    path: '/api/v1/documents/:id',
    auth: 'tenant',
    permission: { action: 'update', module: 'compliance' },
    objectScoped: true,
    body: updateBody,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params.id);
      const patch = {
        title: body.title,
        ownerUserId: body.owner_user_id,
        reviewDueAt: body.review_due_at,
      };
      return {
        body: await run(ctx, (db, scope) => updateDocument(db, scope, id, patch, ownerScope(ctx))),
      };
    },
  });

  const documentDraft = defineRoute({
    method: 'PUT',
    path: '/api/v1/documents/:id/draft',
    auth: 'tenant',
    permission: { action: 'update', module: 'compliance' },
    objectScoped: true,
    body: draftBody,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params.id);
      const patch = {
        body: body.body,
        changeNote: body.change_note,
        effectiveAt: body.effective_at,
      };
      return {
        body: await run(ctx, (db, scope) => saveDraft(db, scope, id, patch, ownerScope(ctx))),
      };
    },
  });

  const documentNewVersion = defineRoute({
    method: 'POST',
    path: '/api/v1/documents/:id/versions',
    auth: 'tenant',
    permission: { action: 'update', module: 'compliance' },
    objectScoped: true,
    body: versionBody,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params.id);
      const store = body.file ? storage() : null;
      const restrict = ownerScope(ctx);
      const result = await run(ctx, async (db, scope): Promise<Schemas['DocumentWithUpload']> => {
        const { ticket } = await createNextVersion(
          db,
          scope,
          id,
          {
            changeNote: body.change_note,
            file: body.file
              ? {
                  fileName: body.file.file_name,
                  contentType: body.file.content_type,
                  sizeBytes: body.file.size_bytes,
                }
              : undefined,
          },
          store?.buckets ?? { quarantine: '' },
          restrict,
        );
        const upload = ticket && store ? await signUpload(store, ticket, scope.now) : null;
        return { document: await getDocument(db, scope, id, restrict), upload };
      });
      return { status: 201, body: result };
    },
  });

  const documentUploadUrl = defineRoute({
    method: 'POST',
    path: '/api/v1/documents/:id/versions/:version/upload-url',
    auth: 'tenant',
    permission: { action: 'update', module: 'compliance' },
    objectScoped: true,
    handler: async ({ ctx, params }) => {
      const id = idParam(params.id);
      const version = versionParam(params.version);
      const store = storage();
      return {
        body: await run(ctx, async (db, scope) =>
          signUpload(
            store,
            await pendingUpload(db, scope, id, version, ownerScope(ctx)),
            scope.now,
          ),
        ),
      };
    },
  });

  const documentUploadComplete = defineRoute({
    method: 'POST',
    path: '/api/v1/documents/:id/versions/:version/upload-complete',
    auth: 'tenant',
    permission: { action: 'update', module: 'compliance' },
    objectScoped: true,
    handler: async ({ ctx, params }) => {
      const id = idParam(params.id);
      const version = versionParam(params.version);
      const store = storage();
      const inspect = async (bucket: string, key: string) => {
        const head = await store.head({ bucket, key });
        if (!head) return null;
        return {
          sizeBytes: head.sizeBytes,
          head: await store.readHead({ bucket, key }, 4096),
          sha256: await store.sha256({ bucket, key }),
        };
      };
      const discard = (bucket: string, key: string) => store.delete({ bucket, key });
      // A mismatch deletes the object and answers 422; the deletion happens before the transaction rolls
      // back, which is what we want: the bad bytes must not stay, and the version stays awaiting upload.
      return {
        body: await run(ctx, (db, scope) =>
          completeUpload(db, scope, id, version, inspect, discard, ownerScope(ctx)),
        ),
      };
    },
  });

  const documentFile = defineRoute({
    method: 'GET',
    path: '/api/v1/documents/:id/versions/:version/file',
    auth: 'tenant',
    permission: { action: 'read', module: 'compliance' },
    objectScoped: true,
    handler: async ({ ctx, params }) => {
      const id = idParam(params.id);
      const version = versionParam(params.version);
      const body = await run(ctx, async (db, scope): Promise<Schemas['FileDownload']> => {
        const file = await versionFile(db, scope, id, version, ownerScope(ctx));
        const store = storage();
        const url = await store.presignDownload(
          { bucket: file.bucket, key: file.objectKey },
          { fileName: file.fileName },
        );
        await scope.effects.audit(db, {
          action: 'document.file_link_issued',
          targetType: 'document',
          targetId: id,
          metadata: { version: file.version },
        });
        return {
          url,
          expires_at: new Date(
            scope.now.getTime() + store.signedUrlTtlSeconds * 1000,
          ).toISOString(),
          file_name: file.fileName,
        };
      });
      return { body };
    },
  });

  const workflow = (
    path: string,
    action: 'update' | 'approve',
    fn: (db: TenantDb, scope: Scope, id: string, ctx: TenantRequestContext) => Promise<unknown>,
  ) =>
    defineRoute({
      method: 'POST',
      path,
      auth: 'tenant',
      permission: { action, module: 'compliance' },
      ...(action === 'update' ? { objectScoped: true } : {}),
      handler: async ({ ctx, params }) => {
        const id = idParam(params.id);
        return { body: await run(ctx, (db, scope) => fn(db, scope, id, ctx)) };
      },
    });

  const documentSubmit = workflow('/api/v1/documents/:id/submit', 'update', (db, scope, id, ctx) =>
    submitDocument(db, scope, id, ownerScope(ctx)),
  );
  const documentPublish = workflow('/api/v1/documents/:id/publish', 'approve', (db, scope, id) =>
    publishDocument(db, scope, id),
  );
  const documentArchive = workflow('/api/v1/documents/:id/archive', 'approve', (db, scope, id) =>
    archiveDocument(db, scope, id),
  );

  const documentReturn = defineRoute({
    method: 'POST',
    path: '/api/v1/documents/:id/return',
    auth: 'tenant',
    permission: { action: 'approve', module: 'compliance' },
    body: returnBody,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params.id);
      return { body: await run(ctx, (db, scope) => returnDocument(db, scope, id, body.note)) };
    },
  });

  const documentApprove = defineRoute({
    method: 'POST',
    path: '/api/v1/documents/:id/approve',
    auth: 'tenant',
    permission: { action: 'approve', module: 'compliance' },
    body: approveBody,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params.id);
      const opts = { confirmSelfApproval: body.confirm_self_approval === true };
      return { body: await run(ctx, (db, scope) => approveDocument(db, scope, id, opts)) };
    },
  });

  const documentControls = defineRoute({
    method: 'PUT',
    path: '/api/v1/documents/:id/controls',
    auth: 'tenant',
    permission: { action: 'update', module: 'compliance' },
    objectScoped: true,
    body: controlsBody,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params.id);
      return {
        body: await run(ctx, (db, scope) =>
          setDocumentControls(db, scope, id, body.control_ids, ownerScope(ctx)),
        ),
      };
    },
  });

  const documentExport = defineRoute({
    method: 'POST',
    path: '/api/v1/documents/:id/exports',
    auth: 'tenant',
    permission: { action: 'export', module: 'compliance' },
    objectScoped: true,
    body: exportBody,
    handler: async ({ ctx, params, body }) => {
      const id = idParam(params.id);
      return {
        status: 202,
        body: await run(ctx, (db, scope) =>
          requestDocumentExport(db, scope, id, body, ownerScope(ctx)),
        ),
      };
    },
  });

  const documentExportGet = defineRoute({
    method: 'GET',
    path: '/api/v1/documents/:id/exports/:exportId',
    auth: 'tenant',
    permission: { action: 'export', module: 'compliance' },
    objectScoped: true,
    handler: async ({ ctx, params }) => {
      const id = idParam(params.id);
      const exportId = idParam(params.exportId);
      const body = await run(ctx, async (db, scope): Promise<Schemas['DocumentExportDetail']> => {
        const { view, file } = await getDocumentExport(db, scope, id, exportId, ownerScope(ctx));
        if (!file) return { ...view, download: null };
        const store = storage();
        const url = await store.presignDownload(
          { bucket: file.bucket, key: file.objectKey },
          { fileName: file.fileName },
        );
        await scope.effects.audit(db, {
          action: 'document.download_link_issued',
          targetType: 'document',
          targetId: id,
          metadata: { reportId: exportId, format: view.format },
        });
        return {
          ...view,
          download: {
            url,
            expires_at: new Date(
              scope.now.getTime() + store.signedUrlTtlSeconds * 1000,
            ).toISOString(),
            file_name: file.fileName,
          },
        };
      });
      return { body };
    },
  });

  return [
    templatesList,
    templateImport,
    templateControls,
    templateVersionGet,
    templateVersionDelete,
    templateVersionApprove,
    templateVersionRetire,
    approvedTemplates,
    documentsList,
    documentGenerate,
    documentUpload,
    documentGet,
    documentUpdate,
    documentDraft,
    documentNewVersion,
    documentUploadUrl,
    documentUploadComplete,
    documentFile,
    documentSubmit,
    documentReturn,
    documentApprove,
    documentPublish,
    documentArchive,
    documentControls,
    documentExport,
    documentExportGet,
  ];
}
