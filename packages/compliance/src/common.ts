import type { ActorType, AuditEventInput, Prisma, TenantDb, PlatformDb } from '@dpdp/database';
import type { EventByType } from '@dpdp/shared-types';
import type { EvidencePort } from './evidence.js';

export type ComplianceEventType =
  | 'assessment.started'
  | 'control.status_changed'
  | 'task.status_changed'
  | 'readiness.snapshot_created'
  | 'report.requested'
  | 'report.ready';

export interface ComplianceEventInput<T extends ComplianceEventType = ComplianceEventType> {
  type: T;
  aggregateType: string;
  aggregateId: string;
  data: EventByType[T]['data'];
}

/** What the service needs from its host: where audit rows and outbox rows go (written in the caller's transaction). */
export interface ComplianceEffects {
  audit(db: TenantDb, event: AuditEventInput): Promise<void>;
  emit<T extends ComplianceEventType>(db: TenantDb, event: ComplianceEventInput<T>): Promise<void>;
}

export interface Scope {
  tenantId: string;
  /** The acting user (a member, or platform staff under a support grant). */
  userId: string;
  actor: { type: ActorType; id: string | null };
  effects: ComplianceEffects;
  evidence: EvidencePort;
  now: Date;
}

/**
 * The acting user of system work (jobs: evidence invalidation, report generation). It never reaches a
 * column: writers that record a person map it to null (see createSnapshot).
 */
export const SYSTEM_USER_ID = '00000000-0000-0000-0000-000000000000';

/**
 * Roles whose members approve documents and verify controls. Their active count decides whether the
 * person who submitted something may approve or verify it themselves (only when they are the only one,
 * and only with an explicit confirmation). The database guard for controls counts the same roles.
 */
export const APPROVER_ROLES = ['CLIENT_ADMIN', 'PRIVACY_OFFICER'] as const;

export async function activeApproverCount(db: TenantDb, tenantId: string): Promise<number> {
  return db.membership.count({
    where: { tenantId, status: 'ACTIVE', role: { in: [...APPROVER_ROLES] } },
  });
}

export type Json = Prisma.InputJsonValue;

/** Serialises writers of one assessment (or any key) for the rest of the transaction. */
export const lockKey = (db: TenantDb | PlatformDb, key: string) =>
  db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;

export interface PageArgs {
  cursor: string | null;
  limit: number;
}

/** Builds a page from `limit + 1` fetched rows (same shape as the router's toPage). */
export function pageOf<T>(rows: T[], limit: number, idOf: (row: T) => string) {
  const data = rows.slice(0, limit);
  return {
    data,
    next_cursor: rows.length > limit && data.length ? idOf(data[data.length - 1]!) : null,
  };
}

export const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
export const DAY_MS = 24 * 60 * 60 * 1000;
