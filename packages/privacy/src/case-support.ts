/** Shared plumbing for rights requests (M15) and grievances (M16): sealed text, references, SLA, events. */
import { randomInt, randomUUID } from 'node:crypto';
import {
  HttpError,
  can,
  forbidden,
  notFound,
  type Action,
  type Decision,
  type ModuleKey,
  type TenantRequestContext,
} from '@dpdp/auth';
import type { EnvelopeCipher } from '@dpdp/crypto';
import {
  assertSafeAuditMetadata,
  type TenantContext,
  type TenantDb,
  type AuditMetadata,
} from '@dpdp/database';
import { EVENT_VERSIONS, type EventType } from '@dpdp/shared-types';
import { prismaCode } from './util.js';

// ---- Encrypted text ------------------------------------------------------------------------

/** Binary column (`*_enc`): envelope bytes, context `<tenantId>:<table>.<column>`. */
export const encBytes = async (
  cipher: EnvelopeCipher,
  tenantId: string,
  col: string,
  text: string,
): Promise<Uint8Array<ArrayBuffer>> =>
  new Uint8Array(await cipher.encrypt(text, `${tenantId}:${col}`));

export async function decBytes(
  cipher: EnvelopeCipher,
  tenantId: string,
  col: string,
  value: Uint8Array | null | undefined,
): Promise<string | null> {
  return value ? (await cipher.decrypt(value, `${tenantId}:${col}`)).toString('utf8') : null;
}

const SEALED = 'enc1:';

/**
 * Free staff text (refusal reasons, notes, summaries) lives in plain `text` columns that the schema
 * does not mark `_enc`. It can still mention the requester, so it is sealed with the same envelope
 * cipher and stored as `enc1:<base64>`. Audit rows and events never carry it.
 */
export async function seal(
  cipher: EnvelopeCipher,
  tenantId: string,
  col: string,
  text: string | null | undefined,
): Promise<string | null> {
  if (!text) return null;
  return SEALED + Buffer.from(await encBytes(cipher, tenantId, col, text)).toString('base64');
}

export async function unseal(
  cipher: EnvelopeCipher,
  tenantId: string,
  col: string,
  stored: string | null | undefined,
): Promise<string | null> {
  if (!stored) return null;
  if (!stored.startsWith(SEALED)) return null; // never serve an unrecognised plain value
  return decBytes(cipher, tenantId, col, Buffer.from(stored.slice(SEALED.length), 'base64'));
}

// ---- References ----------------------------------------------------------------------------

/** "PR-2026-004217". Unique per tenant (database constraint); a collision retries with a new number. */
export const newReference = (prefix: 'PR' | 'GR', now = new Date()) =>
  `${prefix}-${now.getUTCFullYear()}-${String(randomInt(0, 1_000_000)).padStart(6, '0')}`;

/** A failed INSERT aborts a Postgres transaction, so a reference clash is retried as a whole. */
export async function withReference<T>(
  prefix: 'PR' | 'GR',
  run: (reference: string) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run(newReference(prefix));
    } catch (error) {
      if (prismaCode(error) !== 'P2002' || attempt >= 5) throw error;
    }
  }
}

// ---- SLA -----------------------------------------------------------------------------------

const DAY_MS = 24 * 3600 * 1000;
export const addDays = (from: Date, days: number) => new Date(from.getTime() + days * DAY_MS);

/**
 * Rights due date from the tenant setting. No statutory period is assumed: while the GRC owner has
 * not set `rights_response_days` the request has no due date and the API says so.
 */
export async function rightsDueAt(
  db: TenantDb,
  tenantId: string,
  from: Date,
): Promise<Date | null> {
  const profile = await db.tenantProfile.findUnique({
    where: { tenantId },
    select: { rightsResponseDays: true },
  });
  const days = profile?.rightsResponseDays;
  return days && days > 0 ? addDays(from, days) : null;
}

export const GRIEVANCE_SLA_MAX_DAYS = 90;
export const validGrievanceSla = (days: number | null | undefined): days is number =>
  Number.isInteger(days) && days! >= 1 && days! <= GRIEVANCE_SLA_MAX_DAYS;

export const isOverdue = (
  dueAt: Date | null,
  status: string,
  done: readonly string[],
  now = new Date(),
) => dueAt !== null && dueAt.getTime() < now.getTime() && !done.includes(status);

// ---- Outbox --------------------------------------------------------------------------------

/**
 * Writes one outbox row in the caller's transaction (docs/events.md section 3). `data` is ids, enums
 * and ISO timestamps; assertSafeAuditMetadata is the same backstop the audit writer uses.
 */
export async function emit(
  db: TenantDb,
  ctx: TenantContext,
  type: EventType,
  aggregateType: string,
  aggregateId: string,
  subjectId: string | null,
  data: AuditMetadata,
) {
  assertSafeAuditMetadata(data);
  await db.outboxEvent.create({
    data: {
      tenantId: ctx.tenantId,
      eventType: type,
      aggregateType,
      aggregateId,
      payload: {
        version: EVENT_VERSIONS[type],
        actor: { type: ctx.actorType, id: ctx.actorId },
        subject_ref: subjectId,
        data,
      },
    },
  });
}

// ---- Staff authorisation -------------------------------------------------------------------

/**
 * Staff routes must let a DEPARTMENT_OWNER reach requests assigned to them, which the route-level
 * check cannot express (it has no object). Those routes therefore pass the router gate with
 * `ownData: true` (read/update for any ACTIVE member, MFA and tenant status still apply) and THIS
 * function is the real decision: module entitlement, role grants, subscription state and, for a
 * department owner, "assigned to me". Question for D1: a first-class owner-scoped route check.
 */
const NO_OWNER = '00000000-0000-0000-0000-000000000000';

function refuse(reason: Extract<Decision, { allowed: false }>['reason']): never {
  if (reason === 'module_not_entitled') {
    throw forbidden('entitlement_required', 'Your plan does not include this module');
  }
  if (reason === 'subscription_expired') {
    throw new HttpError(
      402,
      'subscription_expired',
      'Your subscription has expired: existing data stays readable, but changes are paused',
    );
  }
  throw forbidden(reason);
}

export function authoriseModule(ctx: TenantRequestContext, action: Action, module: ModuleKey) {
  const d = can(
    ctx,
    action,
    ctx.role === 'DEPARTMENT_OWNER' ? { module, ownerUserId: ctx.userId } : { module },
  );
  if (!d.allowed) refuse(d.reason);
  return ctx.role === 'DEPARTMENT_OWNER' ? { assigneeUserId: ctx.userId } : {};
}

/** The object check. Anything outside a department owner's assignments is a plain 404. */
export function authoriseObject(
  ctx: TenantRequestContext,
  action: Action,
  module: ModuleKey,
  assigneeUserId: string | null,
) {
  const d = can(ctx, action, { module, ownerUserId: assigneeUserId ?? NO_OWNER });
  if (d.allowed) return;
  if (d.reason === 'out_of_scope') throw notFound();
  refuse(d.reason);
}

// ---- Responses to the Data Principal -------------------------------------------------------

export interface ResponseInput {
  kind: 'privacy_request' | 'grievance';
  caseId: string;
  reference: string;
  message: string;
  /** The stored, encrypted address of the person and its column (the context it was sealed under). */
  email: { enc: Uint8Array | null; hash: string | null; column: string };
}

/**
 * Stores the response as an OUTBOUND, encrypted communication (shown only in the privacy centre) and,
 * when an address is on file, queues ONE email notification that says an update exists and links to the
 * centre. The email carries no content (no sensitive material by email, blueprint section on rights).
 * The address in the notification row is encrypted under the notification's own context; the worker
 * decrypts it at send time. Everything is in the caller's transaction.
 */
export async function recordResponse(
  db: TenantDb,
  ctx: TenantContext,
  cipher: EnvelopeCipher,
  input: ResponseInput,
): Promise<{ communicationId: string; emailQueued: boolean }> {
  const tenantId = ctx.tenantId;
  const communicationId = randomUUID();
  const centre = await db.privacyCentre.findFirst({ where: { tenantId }, select: { slug: true } });
  const address = await decBytes(cipher, tenantId, input.email.column, input.email.enc);
  let notificationId: string | null = null;
  if (address && centre) {
    const n = await db.notification.create({
      data: {
        tenantId,
        channel: 'EMAIL',
        templateKey: 'portal_update',
        subjectLine: 'You have an update from the privacy centre',
        payload: { link: `/p/${centre.slug}` },
        recipientAddressEnc: await encBytes(
          cipher,
          tenantId,
          'notifications.recipient_address_enc',
          address,
        ),
        recipientAddressHash: input.email.hash,
        status: 'QUEUED',
        relatedType: input.kind,
        relatedId: input.caseId,
        dedupeKey: `portal-update:${communicationId}`,
      },
      select: { id: true },
    });
    notificationId = n.id;
  }
  await db.communication.create({
    data: {
      id: communicationId,
      tenantId,
      ...(input.kind === 'privacy_request'
        ? { privacyRequestId: input.caseId }
        : { grievanceId: input.caseId }),
      direction: 'OUTBOUND',
      channel: 'PRIVACY_CENTRE',
      subjectLine: `Response to ${input.reference}`,
      bodyEnc: await encBytes(cipher, tenantId, 'communications.body_enc', input.message),
      notificationId,
      createdById: ctx.actorId,
    },
  });
  return { communicationId, emailQueued: notificationId !== null };
}
