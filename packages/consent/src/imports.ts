/**
 * M10 legacy consent import. PRIVACY_OFFICER (or CLIENT_ADMIN) uploads, a DIFFERENT CLIENT_ADMIN
 * approves. UPLOADED -> VALIDATED -> APPROVED -> IMPORTED, or REJECTED (validation errors) / FAILED.
 *
 * Staging: there is no file storage service yet and consent_import_batches has no column for the
 * rows, so the uploaded CSV is kept AES-256-GCM encrypted (EnvelopeCipher, context
 * "<tenantId>:consent_import_batches.validation_report") inside the validation_report JSON, and is
 * removed as soon as the batch is IMPORTED or REJECTED. (D1 question: dedicated staging storage.)
 */
import { HttpError, defineRoute, forbidden, notFound } from '@dpdp/auth';
import type { EnvelopeCipher, LookupHasher } from '@dpdp/crypto';
import { withTenant, writeAuditEvent, type TenantDb } from '@dpdp/database';
import { EVENT_VERSIONS, type Schemas } from '@dpdp/shared-types';
import { z } from 'zod';
import {
  CsvError,
  MAX_REPORTED_ERRORS,
  parseImportCsv,
  validateImportRows,
  type PurposeCatalog,
  type ValidRow,
} from './import-csv.js';
import { subjectRefHash, upsertSubject } from './keyed.js';
import { iso, isoOrNull, requireId } from './util.js';

const CHUNK = 500;
const stagingContext = (tenantId: string) => `${tenantId}:consent_import_batches.validation_report`;

const createBody = z
  .object({
    application_id: z.uuid().nullish(),
    provenance: z.string().trim().min(10).max(2000),
    csv: z.string().min(1).max(2_000_000),
  })
  .strict();

interface Stored {
  /** base64 envelope of the CSV data rows; absent once the batch is finished. */
  staged?: string;
  report?: Schemas['ConsentImportReport'];
}

type BatchRow = {
  id: string;
  applicationId: string | null;
  status: Schemas['ConsentImportStatus'];
  provenance: string;
  rowCount: number;
  acceptedCount: number;
  rejectedCount: number;
  uploadedById: string;
  approvedById: string | null;
  createdAt: Date;
  approvedAt: Date | null;
  completedAt: Date | null;
  validationReport: unknown;
};

function view(b: BatchRow): Schemas['ConsentImport'] {
  const stored = (b.validationReport ?? {}) as Stored;
  return {
    id: b.id,
    application_id: b.applicationId,
    status: b.status,
    provenance: b.provenance,
    row_count: b.rowCount,
    accepted_count: b.acceptedCount,
    rejected_count: b.rejectedCount,
    uploaded_by_id: b.uploadedById,
    approved_by_id: b.approvedById,
    created_at: iso(b.createdAt),
    approved_at: isoOrNull(b.approvedAt),
    completed_at: isoOrNull(b.completedAt),
    validation_report: stored.report ?? null,
  };
}

async function loadCatalog(
  db: TenantDb,
  tenantId: string,
  keys: string[],
): Promise<PurposeCatalog> {
  const purposes = await db.purpose.findMany({
    where: { tenantId, key: { in: keys } },
    select: {
      id: true,
      key: true,
      versions: { select: { id: true, version: true, status: true } },
    },
  });
  const map = new Map(
    purposes.map((p) => [
      p.key,
      { id: p.id, versions: new Map(p.versions.map((v) => [v.version, v])) },
    ]),
  );
  return { get: (key) => map.get(key) };
}

export function importRoutes(deps: { hasher: LookupHasher; cipher: () => EnvelopeCipher }) {
  const { hasher } = deps;

  async function readStaged(tenantId: string, stored: Stored): Promise<string[][]> {
    if (!stored.staged)
      throw new HttpError(409, 'staged_data_gone', 'The uploaded rows were already removed');
    const json = await deps
      .cipher()
      .decryptToString(Buffer.from(stored.staged, 'base64'), stagingContext(tenantId));
    return JSON.parse(json) as string[][];
  }

  const create = defineRoute({
    method: 'POST',
    path: '/api/v1/consent/imports',
    auth: 'tenant',
    permission: { action: 'create', module: 'consent' },
    body: createBody,
    handler: async ({ ctx, body }) => {
      let rows: string[][];
      try {
        rows = parseImportCsv(body.csv);
      } catch (error) {
        if (error instanceof CsvError) {
          throw new HttpError(400, `invalid_csv_${error.code}`, 'The CSV could not be accepted');
        }
        throw error;
      }
      const staged = (
        await deps.cipher().encrypt(JSON.stringify(rows), stagingContext(ctx.tenantId))
      ).toString('base64');
      const batch = await withTenant(ctx.db, async (db) => {
        if (body.application_id) {
          const app = await db.application.findFirst({
            where: { id: body.application_id, tenantId: ctx.tenantId },
            select: { id: true },
          });
          if (!app)
            throw new HttpError(
              400,
              'invalid_application',
              'application_id is not an application of this workspace',
            );
        }
        const created = await db.consentImportBatch.create({
          data: {
            tenantId: ctx.tenantId,
            applicationId: body.application_id ?? null,
            provenance: body.provenance,
            rowCount: rows.length,
            uploadedById: ctx.userId,
            validationReport: { staged } satisfies Stored,
          },
        });
        await writeAuditEvent(db, ctx.db, {
          action: 'consent_import.created',
          targetType: 'consent_import_batch',
          targetId: created.id,
          metadata: { rowCount: rows.length },
        });
        return created;
      });
      return { status: 201, body: view(batch) };
    },
  });

  const get = defineRoute({
    method: 'GET',
    path: '/api/v1/consent/imports/:id',
    auth: 'tenant',
    permission: { action: 'read', module: 'consent' },
    handler: async ({ ctx, params }) => {
      const id = requireId(params.id);
      const batch = await withTenant(ctx.db, (db) =>
        db.consentImportBatch.findFirst({ where: { id, tenantId: ctx.tenantId } }),
      );
      if (!batch) throw notFound();
      return { body: view(batch) };
    },
  });

  const validate = defineRoute({
    method: 'POST',
    path: '/api/v1/consent/imports/:id/validate',
    auth: 'tenant',
    permission: { action: 'update', module: 'consent' },
    handler: async ({ ctx, params }) => {
      const id = requireId(params.id);
      const batch = await withTenant(ctx.db, (db) =>
        db.consentImportBatch.findFirst({ where: { id, tenantId: ctx.tenantId } }),
      );
      if (!batch) throw notFound();
      if (batch.status !== 'UPLOADED') {
        throw new HttpError(
          409,
          'invalid_transition',
          `A ${batch.status} batch cannot be validated`,
        );
      }
      const rows = await readStaged(ctx.tenantId, (batch.validationReport ?? {}) as Stored);
      const updated = await withTenant(ctx.db, async (db) => {
        const keys = [...new Set(rows.map((r) => r[2]?.trim() ?? ''))].filter(Boolean);
        const { errors } = validateImportRows(rows, await loadCatalog(db, ctx.tenantId, keys));
        const report: Schemas['ConsentImportReport'] = {
          row_count: rows.length,
          error_count: errors.length,
          errors: errors.slice(0, MAX_REPORTED_ERRORS),
          ...(errors.length > MAX_REPORTED_ERRORS ? { errors_truncated: true } : {}),
        };
        const clean = errors.length === 0;
        // A batch with any error is rejected as a whole: fix the file and upload it again.
        const res = await db.consentImportBatch.updateMany({
          where: { id, tenantId: ctx.tenantId, status: 'UPLOADED' },
          data: {
            status: clean ? 'VALIDATED' : 'REJECTED',
            // Staged rows stay only for a clean batch that is waiting for approval.
            validationReport: clean
              ? ({ staged: (batch.validationReport as Stored).staged, report } satisfies Stored)
              : ({ report } satisfies Stored),
            rejectedCount: errors.length ? new Set(errors.map((e) => e.row)).size : 0,
          },
        });
        if (res.count !== 1)
          throw new HttpError(409, 'invalid_transition', 'Batch changed, reload and retry');
        await writeAuditEvent(db, ctx.db, {
          action: clean ? 'consent_import.validated' : 'consent_import.rejected',
          targetType: 'consent_import_batch',
          targetId: id,
          metadata: { rowCount: rows.length, errorCount: errors.length },
        });
        return db.consentImportBatch.findFirstOrThrow({ where: { id, tenantId: ctx.tenantId } });
      });
      return { body: view(updated) };
    },
  });

  const approve = defineRoute({
    method: 'POST',
    path: '/api/v1/consent/imports/:id/approve',
    auth: 'tenant',
    permission: { action: 'approve', module: 'consent' },
    handler: async ({ ctx, params }) => {
      // Only the client's administrator signs off a legacy import (not the officer who uploaded it).
      if (ctx.role !== 'CLIENT_ADMIN') throw forbidden('role_not_permitted');
      const id = requireId(params.id);
      const batch = await withTenant(ctx.db, (db) =>
        db.consentImportBatch.findFirst({ where: { id, tenantId: ctx.tenantId } }),
      );
      if (!batch) throw notFound();
      if (batch.uploadedById === ctx.userId) {
        throw forbidden('self_approval_refused', 'A different user must approve this import');
      }
      const resumable = batch.status === 'FAILED' && batch.approvedAt !== null;
      if (batch.status !== 'VALIDATED' && !resumable) {
        throw new HttpError(
          409,
          'invalid_transition',
          `A ${batch.status} batch cannot be approved`,
        );
      }
      const rows = await readStaged(ctx.tenantId, (batch.validationReport ?? {}) as Stored);

      await withTenant(ctx.db, async (db) => {
        const res = await db.consentImportBatch.updateMany({
          where: { id, tenantId: ctx.tenantId, status: batch.status },
          data: {
            status: 'APPROVED',
            approvedById: ctx.userId,
            approvedAt: batch.approvedAt ?? new Date(),
          },
        });
        if (res.count !== 1)
          throw new HttpError(409, 'invalid_transition', 'Batch changed, reload and retry');
        await writeAuditEvent(db, ctx.db, {
          action: 'consent_import.approved',
          targetType: 'consent_import_batch',
          targetId: id,
          metadata: { rowCount: batch.rowCount },
        });
      });

      let accepted = 0;
      let skipped = 0;
      try {
        // Re-validate against the current purposes: approval may be days after validation.
        const keys = [...new Set(rows.map((r) => r[2]?.trim() ?? ''))].filter(Boolean);
        const { valid, errors } = await withTenant(ctx.db, async (db) =>
          validateImportRows(rows, await loadCatalog(db, ctx.tenantId, keys)),
        );
        if (errors.length > 0)
          throw new HttpError(
            409,
            'rows_no_longer_valid',
            'The rows no longer match the current purposes',
          );
        // Oldest first, so the final state per purpose is the most recent decision.
        valid.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || a.row - b.row);
        for (let i = 0; i < valid.length; i += CHUNK) {
          const part = valid.slice(i, i + CHUNK);
          const done = await withTenant(ctx.db, (db) => importChunk(db, part), {
            timeoutMs: 60_000,
          });
          accepted += done.accepted;
          skipped += done.skipped;
        }
      } catch (error) {
        await withTenant(ctx.db, async (db) => {
          await db.consentImportBatch.updateMany({
            where: { id, tenantId: ctx.tenantId, status: 'APPROVED' },
            data: { status: 'FAILED', acceptedCount: accepted, rejectedCount: skipped },
          });
          await writeAuditEvent(db, ctx.db, {
            action: 'consent_import.failed',
            targetType: 'consent_import_batch',
            targetId: id,
            metadata: { acceptedCount: accepted },
          });
        });
        throw error;
      }

      const done = await withTenant(ctx.db, async (db) => {
        const stored = (batch.validationReport ?? {}) as Stored;
        await db.consentImportBatch.updateMany({
          where: { id, tenantId: ctx.tenantId, status: 'APPROVED' },
          data: {
            status: 'IMPORTED',
            acceptedCount: accepted,
            rejectedCount: skipped,
            completedAt: new Date(),
            // The uploaded rows are no longer needed: drop them, keep only the report.
            validationReport: {
              ...(stored.report ? { report: stored.report } : {}),
            } satisfies Stored,
          },
        });
        await writeAuditEvent(db, ctx.db, {
          action: 'consent_import.imported',
          targetType: 'consent_import_batch',
          targetId: id,
          metadata: { acceptedCount: accepted, skippedCount: skipped },
        });
        return db.consentImportBatch.findFirstOrThrow({ where: { id, tenantId: ctx.tenantId } });
      });
      return { body: view(done) };

      async function importChunk(db: TenantDb, part: ValidRow[]) {
        const keys = part.map((r) => hasher.hash('consent-import-idem', `${id}:${r.row}`));
        const existing = new Set(
          (
            await db.consentEvent.findMany({
              where: { tenantId: ctx.tenantId, idempotencyKey: { in: keys } },
              select: { idempotencyKey: true },
            })
          ).map((e) => e.idempotencyKey),
        );
        let ok = 0;
        let skip = 0;
        for (const [n, r] of part.entries()) {
          if (existing.has(keys[n]!)) {
            ok++; // written by an earlier, interrupted run of this same batch
            continue;
          }
          const subject = await upsertSubject(
            db,
            ctx.tenantId,
            subjectRefHash(hasher, r.subjectRef, r.refType),
            r.refType,
          );
          // Never let an old legacy decision overwrite a newer one already in the ledger.
          // ponytail: check-then-insert, so a live decision landing in this instant could be
          // overtaken; a per-subject advisory lock would close it if imports run during traffic.
          const state = await db.consentState.findUnique({
            where: {
              tenantId_subjectId_purposeId: {
                tenantId: ctx.tenantId,
                subjectId: subject.id,
                purposeId: r.purposeId,
              },
            },
            select: { lastEvent: { select: { occurredAt: true } } },
          });
          if (state && state.lastEvent.occurredAt.getTime() >= r.occurredAt.getTime()) {
            skip++;
            continue;
          }
          const event = await db.consentEvent.create({
            data: {
              tenantId: ctx.tenantId,
              subjectId: subject.id,
              purposeId: r.purposeId,
              purposeVersionId: r.purposeVersionId,
              applicationId: batch!.applicationId,
              importBatchId: id,
              decision: r.decision,
              source: 'LEGACY_IMPORT',
              actorType: ctx.db.actorType,
              actorId: ctx.db.actorId,
              occurredAt: r.occurredAt,
              idempotencyKey: keys[n]!,
              ipHash: null,
              userAgentHash: null,
            },
            select: { id: true, recordedAt: true },
          });
          const type = `consent.${r.decision.toLowerCase()}` as
            'consent.granted' | 'consent.declined' | 'consent.withdrawn';
          await db.outboxEvent.create({
            data: {
              tenantId: ctx.tenantId,
              eventType: type,
              aggregateType: 'consent_event',
              aggregateId: event.id,
              occurredAt: event.recordedAt,
              payload: {
                version: EVENT_VERSIONS[type],
                actor: { type: ctx.db.actorType, id: ctx.db.actorId },
                subject_ref: subject.id,
                data: {
                  consent_event_id: event.id,
                  purpose_id: r.purposeId,
                  purpose_version_id: r.purposeVersionId,
                  notice_version_id: null,
                  application_id: batch!.applicationId,
                },
              },
            },
          });
          ok++;
        }
        return { accepted: ok, skipped: skip };
      }
    },
  });

  return [create, get, validate, approve];
}
