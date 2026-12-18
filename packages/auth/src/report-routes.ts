/**
 * Report routes (M34): request a report job, read its status, get a signed short-lived download URL.
 * The API never builds a report itself: it records the request (report_snapshots + outbox event in one
 * transaction) and the worker generates the file. Authorisation layers:
 *   - route permission on the `reports` module (entitlement, role grant, MFA, tenant status);
 *   - the audit trail export is for CLIENT_ADMIN and AUDITOR only: for any other role it is not
 *     requestable, not listed and not found by id;
 *   - the file sits in a private bucket and is reachable only through a URL issued here after the check.
 */
import {
  AUDIT_ROLES,
  REPORT_KINDS,
  ComplianceError,
  getReport,
  listReports,
  requestReport,
  type ComplianceEffects,
  type EvidencePort,
  type ReportKind,
  type Scope,
} from '@dpdp/compliance';
import { withTenant, writeAuditEvent, type TenantDb } from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import type { ObjectStorage } from '@dpdp/storage';
import { z } from 'zod';
import type { TenantRequestContext } from './context.js';
import { HttpError, notFound } from './errors.js';
import { defineRoute, parsePage, type RouteDefinition } from './http.js';
import { writeOutboxEvent } from './outbox.js';

export interface ReportRouteDeps {
  evidence: EvidencePort;
  /** Resolved on first use, so a server without object storage still serves everything else. */
  storage: () => ObjectStorage;
  now: () => Date;
}

const KIND_STATUS = {
  not_found: 404,
  conflict: 409,
  validation: 400,
  unprocessable: 422,
  forbidden: 403,
} as const;

export function complianceToHttp(error: unknown): never {
  if (error instanceof ComplianceError) {
    if (error.kind === 'not_found') throw notFound();
    throw new HttpError(KIND_STATUS[error.kind], error.code, error.message);
  }
  throw error;
}

export function makeScope(ctx: TenantRequestContext, evidence: EvidencePort, now: Date): Scope {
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
    now,
  };
}

/** Which report kinds this caller may request, list and read. */
export const allowedReportKinds = (ctx: TenantRequestContext): ReportKind[] =>
  REPORT_KINDS.filter(
    (k) => k !== 'AUDIT_TRAIL' || (ctx.role !== null && AUDIT_ROLES.has(ctx.role)),
  );

const createBody = z.strictObject({
  type: z.enum(REPORT_KINDS),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  assessment_id: z.uuid().optional(),
});

export function createReportRoutes(deps: ReportRouteDeps): RouteDefinition[] {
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

  const list = defineRoute({
    method: 'GET',
    path: '/api/v1/reports',
    auth: 'tenant',
    permission: { action: 'read', module: 'reports' },
    handler: async ({ ctx, query }) => {
      const page = parsePage(query);
      const kinds = allowedReportKinds(ctx);
      return { body: await run(ctx, (db, scope) => listReports(db, scope, kinds, page)) };
    },
  });

  const create = defineRoute({
    method: 'POST',
    path: '/api/v1/reports',
    auth: 'tenant',
    permission: { action: 'export', module: 'reports' },
    body: createBody,
    handler: async ({ ctx, body }) => {
      const kinds = allowedReportKinds(ctx);
      const input = {
        kind: body.type,
        from: body.from ? new Date(body.from) : undefined,
        to: body.to ? new Date(body.to) : undefined,
        assessmentId: body.assessment_id,
      };
      return {
        status: 202,
        body: await run(ctx, (db, scope) => requestReport(db, scope, input, kinds)),
      };
    },
  });

  const get = defineRoute({
    method: 'GET',
    path: '/api/v1/reports/:id',
    auth: 'tenant',
    permission: { action: 'read', module: 'reports' },
    handler: async ({ ctx, params }) => {
      const kinds = allowedReportKinds(ctx);
      const body = await run(ctx, async (db, scope): Promise<Schemas['ReportDetail']> => {
        const { report, file } = await getReport(db, scope, params.id ?? '', kinds);
        if (!file || !report.file_name) return { ...report, download: null };
        let storage: ObjectStorage;
        try {
          storage = deps.storage();
        } catch {
          throw new HttpError(503, 'storage_unavailable', 'File storage is not available');
        }
        // The audit row and the URL go together: if signing fails nothing is recorded as issued.
        const url = await storage.presignDownload(
          { bucket: file.bucket, key: file.objectKey },
          { fileName: report.file_name },
        );
        await scope.effects.audit(db, {
          action: 'report.download_link_issued',
          targetType: 'report_snapshot',
          targetId: report.id,
          metadata: { reportType: report.type },
        });
        return {
          ...report,
          download: {
            url,
            expires_at: new Date(
              scope.now.getTime() + storage.signedUrlTtlSeconds * 1000,
            ).toISOString(),
            file_name: report.file_name,
          },
        };
      });
      return { body };
    },
  });

  return [list, create, get];
}
