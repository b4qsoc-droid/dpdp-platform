/**
 * POST /processing/validate (server key, consent:read). Unknown, declined or withdrawn = DENY.
 * Every call is recorded in processing_decisions and its id is returned as decision_id.
 */
import { defineRoute, forbidden, notFound } from '@dpdp/auth';
import { withTenant } from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import { z } from 'zod';
import { subjectRefHash, type ConsentRuntime } from './keyed.js';

type Reason = Schemas['ProcessingDecision']['reason'];
type Result = 'ALLOW' | 'DENY' | 'REVIEW';

const body = z
  .object({
    application_id: z.uuid(),
    subject_ref: z.string().min(1).max(256),
    purpose_id: z.uuid(),
  })
  .strict();

/** Pure decision table, kept separate so it can be tested without a database. */
export function decide(input: {
  purposeStatus: 'ACTIVE' | 'RETIRED';
  /** Lawful ground of the latest APPROVED purpose version, or null if there is none. */
  approvedGround: 'CONSENT' | 'LEGITIMATE_USE' | null;
  /** Current consent state for the subject and purpose, or null if there is none. */
  state: 'GRANTED' | 'DECLINED' | 'WITHDRAWN' | null;
}): { result: Result; reason: Reason } {
  if (input.purposeStatus === 'RETIRED') return { result: 'DENY', reason: 'PURPOSE_RETIRED' };
  // No approved version: the purpose was never approved for use, so a person must look at it.
  if (input.approvedGround === null) {
    return { result: 'REVIEW', reason: 'NO_APPROVED_PURPOSE_VERSION' };
  }
  if (input.approvedGround === 'LEGITIMATE_USE') {
    return { result: 'ALLOW', reason: 'LEGITIMATE_USE_APPROVED' };
  }
  switch (input.state) {
    case 'GRANTED':
      return { result: 'ALLOW', reason: 'CONSENT_GRANTED' };
    case 'WITHDRAWN':
      return { result: 'DENY', reason: 'CONSENT_WITHDRAWN' };
    case 'DECLINED':
      return { result: 'DENY', reason: 'CONSENT_DECLINED' };
    default:
      return { result: 'DENY', reason: 'NO_CONSENT' };
  }
}

export function validateRoutes({ hasher }: ConsentRuntime) {
  return [
    defineRoute({
      method: 'POST',
      path: '/api/v1/processing/validate',
      auth: 'api_key',
      permission: { action: 'read', module: 'consent' },
      body,
      handler: async ({ ctx, body: input }) => {
        // The key's own application is authoritative; the body can only agree with it.
        if (!ctx.applicationId) {
          throw forbidden(
            'key_not_bound_to_application',
            'This API key is not bound to an application',
          );
        }
        const applicationId = ctx.applicationId;
        if (input.application_id.toLowerCase() !== applicationId) {
          throw forbidden('application_mismatch', 'application_id does not match the API key');
        }
        const refHash = subjectRefHash(hasher, input.subject_ref);

        const out = await withTenant(ctx.db, async (db) => {
          const purpose = await db.purpose.findFirst({
            where: { id: input.purpose_id, tenantId: ctx.tenantId },
            select: {
              id: true,
              status: true,
              versions: {
                where: { status: 'APPROVED' },
                orderBy: { version: 'desc' },
                take: 1,
                select: { lawfulGround: true },
              },
            },
          });
          if (!purpose) throw notFound();
          const subject = await db.subject.findUnique({
            where: {
              tenantId_refType_refHash: { tenantId: ctx.tenantId, refType: 'CLIENT_REF', refHash },
            },
            select: { id: true },
          });
          const state = subject
            ? await db.consentState.findUnique({
                where: {
                  tenantId_subjectId_purposeId: {
                    tenantId: ctx.tenantId,
                    subjectId: subject.id,
                    purposeId: purpose.id,
                  },
                },
                select: { decision: true, lastEventId: true },
              })
            : null;
          const verdict = decide({
            purposeStatus: purpose.status,
            approvedGround: purpose.versions[0]?.lawfulGround ?? null,
            state: state?.decision ?? null,
          });
          const row = await db.processingDecision.create({
            data: {
              tenantId: ctx.tenantId,
              applicationId,
              apiKeyId: ctx.apiKeyId,
              subjectId: subject?.id ?? null,
              purposeId: purpose.id,
              consentEventId: state?.lastEventId ?? null,
              result: verdict.result,
              reasonCode: verdict.reason,
            },
            select: { id: true },
          });
          return { ...verdict, id: row.id };
        });
        const response: Schemas['ProcessingDecision'] = {
          decision: out.result,
          decision_id: out.id,
          reason: out.reason,
        };
        return { body: response };
      },
    }),
  ];
}
