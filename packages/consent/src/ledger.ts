/** Read routes behind the consent ledger UI. Consent module reads; audit-scoped roles are narrowed by can(). */
import { HttpError, defineRoute, notFound, parsePage, toPage } from '@dpdp/auth';
import { withTenant } from '@dpdp/database';
import { isUuid } from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import { iso, requireId } from './util.js';

const READ = { action: 'read', module: 'consent' } as const;

export function ledgerRoutes() {
  const subjectEvents = defineRoute({
    method: 'GET',
    path: '/api/v1/consent/subjects/:subject_id/events',
    auth: 'tenant',
    permission: READ,
    handler: async ({ ctx, params, query }) => {
      const subjectId = requireId(params.subject_id);
      const page = parsePage(query);
      const rows = await withTenant(ctx.db, async (db) => {
        const subject = await db.subject.findFirst({
          where: { id: subjectId, tenantId: ctx.tenantId },
          select: { id: true },
        });
        if (!subject) throw notFound();
        // UUIDv7 ids follow insertion order, which is the chain order for one subject.
        return db.consentEvent.findMany({
          where: {
            tenantId: ctx.tenantId,
            subjectId,
            ...(page.cursor ? { id: { gt: page.cursor } } : {}),
          },
          orderBy: { id: 'asc' },
          take: page.limit + 1,
        });
      });
      const { data, next_cursor } = toPage(rows, page.limit, (r) => r.id);
      const body: Schemas['ConsentLedgerEventPage'] = {
        data: data.map((e) => ({
          id: e.id,
          seq: e.seq.toString(),
          subject_id: e.subjectId,
          purpose_id: e.purposeId,
          purpose_version_id: e.purposeVersionId,
          notice_version_id: e.noticeVersionId,
          application_id: e.applicationId,
          receipt_id: e.receiptId,
          import_batch_id: e.importBatchId,
          decision: e.decision,
          source: e.source,
          actor_type: e.actorType,
          occurred_at: iso(e.occurredAt),
          recorded_at: iso(e.recordedAt),
          hash: e.hash,
        })),
        next_cursor,
      };
      return { body };
    },
  });

  const receipt = defineRoute({
    method: 'GET',
    path: '/api/v1/consent/receipts/:id',
    auth: 'tenant',
    permission: READ,
    handler: async ({ ctx, params }) => {
      const id = requireId(params.id);
      const r = await withTenant(ctx.db, (db) =>
        db.consentReceipt.findFirst({ where: { id, tenantId: ctx.tenantId } }),
      );
      if (!r) throw notFound();
      const body: Schemas['ConsentReceiptDetail'] = {
        receipt_id: r.id,
        subject_id: r.subjectId,
        notice_version_id: r.noticeVersionId,
        recorded_at: iso(r.issuedAt),
        decisions: r.summary as Schemas['ConsentDecisionEcho'][],
        receipt_number: r.receiptNumber,
        application_id: r.applicationId,
        source: r.source,
        receipt_hash: r.receiptHash,
      };
      return { body };
    },
  });

  const states = defineRoute({
    method: 'GET',
    path: '/api/v1/consent/states',
    auth: 'tenant',
    permission: READ,
    handler: async ({ ctx, query }) => {
      const page = parsePage(query);
      const purposeId = query.get('purpose_id');
      if (purposeId !== null && !isUuid(purposeId)) {
        throw new HttpError(400, 'invalid_query', 'purpose_id is invalid');
      }
      const rows = await withTenant(ctx.db, (db) =>
        db.consentState.findMany({
          where: {
            tenantId: ctx.tenantId,
            ...(purposeId ? { purposeId } : {}),
            ...(page.cursor ? { id: { gt: page.cursor } } : {}),
          },
          orderBy: { id: 'asc' },
          take: page.limit + 1,
        }),
      );
      const { data, next_cursor } = toPage(rows, page.limit, (r) => r.id);
      const body: Schemas['ConsentStatePage'] = {
        data: data.map((s) => ({
          subject_id: s.subjectId,
          purpose_id: s.purposeId,
          decision: s.decision,
          last_event_id: s.lastEventId,
          decided_at: iso(s.decidedAt),
        })),
        next_cursor,
      };
      return { body };
    },
  });

  return [subjectEvents, receipt, states];
}
