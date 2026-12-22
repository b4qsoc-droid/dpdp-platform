/**
 * Worker-side access to the cross-tenant parts of M33: claiming undispatched outbox events, finding
 * reminder candidates and resolving a recipient address. Each goes through a narrow SECURITY DEFINER
 * function (migration 0008) that returns ids and dates only. Everything else a worker does with
 * tenant data runs in withTenantJob.
 */
import { getClient } from './clients.js';
import { TenantContextError, isUuid } from './context.js';
import type { TenantDb } from './scoped.js';

export interface ClaimedOutboxEvent {
  id: string;
  tenantId: string;
  eventType: string;
  /** Relay attempts already made (before this one). */
  attempts: number;
  occurredAt: Date;
}

/** A machine code for last_error columns (CHECK '^[a-z0-9_]{1,64}$'). Never a message. */
export class RelayError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'RelayError';
    if (!/^[a-z0-9_]{1,64}$/.test(code)) throw new TenantContextError('invalid error code');
  }
}

export interface RelayOptions {
  /** Events claimed per pass (1-500). */
  batchSize: number;
  /** After this many failed publishes the event is dead-lettered. */
  maxAttempts: number;
  /** Delay before retry n (n = attempts already made) is baseDelayMs * 2^n, capped at maxDelayMs. */
  baseDelayMs: number;
  maxDelayMs: number;
  /** Publishes one claimed event. Throw RelayError(code) to fail it; anything else is publish_failed. */
  publish: (event: ClaimedOutboxEvent) => Promise<void>;
  now?: () => Date;
}

export interface RelayResult {
  claimed: number;
  dispatched: number;
  retried: number;
  deadLettered: number;
}

export function backoffDelayMs(attempts: number, baseDelayMs: number, maxDelayMs: number): number {
  return Math.min(baseDelayMs * 2 ** Math.max(0, attempts), maxDelayMs);
}

/**
 * One relay pass. Claims a batch with FOR UPDATE SKIP LOCKED, publishes each event, and records the
 * outcome in the SAME transaction, so two relays never hold the same event and an event is marked
 * dispatched only if its publish returned. If the process dies after a publish but before the commit,
 * the event is claimed again and published again: the publisher must be idempotent on the event id
 * (the worker uses the event id as the BullMQ job id), which makes delivery effectively once.
 */
export async function runOutboxRelayPass(options: RelayOptions): Promise<RelayResult> {
  const now = options.now ?? (() => new Date());
  const result: RelayResult = { claimed: 0, dispatched: 0, retried: 0, deadLettered: 0 };
  await getClient('app').$transaction(
    async (tx) => {
      const rows = await tx.$queryRaw<
        {
          id: string;
          tenant_id: string;
          event_type: string;
          attempts: number;
          occurred_at: Date;
        }[]
      >`SELECT * FROM app_outbox_claim(${options.batchSize}::integer)`;
      result.claimed = rows.length;
      for (const row of rows) {
        const event: ClaimedOutboxEvent = {
          id: row.id,
          tenantId: row.tenant_id,
          eventType: row.event_type,
          attempts: row.attempts,
          occurredAt: row.occurred_at,
        };
        try {
          await options.publish(event);
          await tx.$executeRaw`SELECT app_outbox_resolve(${event.id}::uuid, 'dispatched', NULL, NULL)`;
          result.dispatched += 1;
        } catch (err) {
          const code = err instanceof RelayError ? err.code : 'publish_failed';
          if (event.attempts + 1 >= options.maxAttempts) {
            await tx.$executeRaw`SELECT app_outbox_resolve(${event.id}::uuid, 'dead', ${code}, NULL)`;
            result.deadLettered += 1;
          } else {
            const retryAt = new Date(
              now().getTime() +
                backoffDelayMs(event.attempts, options.baseDelayMs, options.maxDelayMs),
            ).toISOString();
            await tx.$executeRaw`SELECT app_outbox_resolve(${event.id}::uuid, 'retry', ${code}, ${retryAt}::timestamp)`;
            result.retried += 1;
          }
        }
      }
    },
    { maxWait: 5_000, timeout: 60_000 },
  );
  return result;
}

export type ReminderKind = 'trial_ending' | 'support_request_lapsing' | 'document_review_due';

export interface ReminderCandidate {
  tenantId: string;
  kind: ReminderKind;
  itemId: string;
  dueAt: Date;
}

export interface ReminderWindows {
  /** Trials ending within this many hours (default use: 72). */
  trialWindowHours: number;
  /** Hours after which a support request lapses (24, see docs). */
  requestTtlHours: number;
  /** Requests lapsing within this many hours (default use: 6). */
  requestWindowHours: number;
  /**
   * Approved/published documents whose review date is within this many days (M28). Optional for callers
   * written before documents existed; omitted, it is 14.
   */
  documentWindowDays?: number;
}

export async function listReminderCandidates(
  now: Date,
  windows: ReminderWindows,
): Promise<ReminderCandidate[]> {
  const rows = await getClient('app').$queryRaw<
    { tenant_id: string; kind: ReminderKind; item_id: string; due_at: Date }[]
  >`SELECT * FROM app_reminder_candidates(${now.toISOString()}::timestamp, ${windows.trialWindowHours}::integer, ${windows.requestTtlHours}::integer, ${windows.requestWindowHours}::integer, ${windows.documentWindowDays ?? 14}::integer)`;
  return rows.map((r) => ({
    tenantId: r.tenant_id,
    kind: r.kind,
    itemId: r.item_id,
    dueAt: r.due_at,
  }));
}

export type CaseDueKind = 'grievance' | 'privacy_request';

export interface CaseDueCandidate {
  tenantId: string;
  kind: CaseDueKind;
  itemId: string;
  dueAt: Date;
}

/**
 * Open grievances and rights requests (with a due date) that are due within `windowDays` or already
 * overdue and not yet escalated, across all tenants. Ids and dates only: the caller enters each
 * tenant with withTenantJob to read or change anything.
 */
export async function listCaseDueCandidates(
  now: Date,
  windowDays: number,
): Promise<CaseDueCandidate[]> {
  const rows = await getClient('app').$queryRaw<
    { tenant_id: string; kind: CaseDueKind; item_id: string; due_at: Date }[]
  >`SELECT * FROM app_case_due_candidates(${now.toISOString()}::timestamp, ${windowDays}::integer)`;
  return rows.map((r) => ({
    tenantId: r.tenant_id,
    kind: r.kind,
    itemId: r.item_id,
    dueAt: r.due_at,
  }));
}

/**
 * The recipient's address, read at send time and never stored. Only for an ACTIVE member of the
 * current tenant, or a staff member holding a support grant in it. Null otherwise.
 */
export async function resolveNotificationEmail(
  db: TenantDb,
  tenantId: string,
  userId: string,
): Promise<string | null> {
  if (!isUuid(tenantId) || !isUuid(userId)) return null;
  const rows = await db.$queryRaw<
    { email: string | null }[]
  >`SELECT app_notification_email(${tenantId}::uuid, ${userId}::uuid) AS email`;
  return rows[0]?.email ?? null;
}

/** Tenants a scheduled (nightly) job may run in. Ids only. */
export async function listActiveTenantIds(): Promise<string[]> {
  const rows = await getClient('app').$queryRaw<
    { tenant_id: string }[]
  >`SELECT tenant_id FROM app_active_tenant_ids()`;
  return rows.map((r) => r.tenant_id);
}

export type GovernanceReminderKind =
  | 'breach_initial_notice'
  | 'breach_report_due_24h'
  | 'breach_report_due_6h'
  | 'retention_review_due'
  | 'vendor_review_due'
  | 'finding_remediation_overdue';

export interface GovernanceReminderCandidate {
  tenantId: string;
  kind: GovernanceReminderKind;
  /** The incident, retention rule, vendor or finding the reminder is about. */
  itemId: string;
  dueAt: Date;
}

/** Open D3 items that are due or about to be (ids, kind and date only). */
export async function listGovernanceReminderCandidates(
  now: Date,
): Promise<GovernanceReminderCandidate[]> {
  const rows = await getClient('app').$queryRaw<
    { tenant_id: string; kind: GovernanceReminderKind; item_id: string; due_at: Date }[]
  >`SELECT * FROM app_governance_reminder_candidates(${now.toISOString()}::timestamp)`;
  return rows.map((r) => ({
    tenantId: r.tenant_id,
    kind: r.kind,
    itemId: r.item_id,
    dueAt: r.due_at,
  }));
}
