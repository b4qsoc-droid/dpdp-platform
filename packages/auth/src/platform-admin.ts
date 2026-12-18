/**
 * Super Admin console (M01): tenant lifecycle, manual subscriptions and entitlement overrides.
 * Runs as the dpdp_platform role, which has no access to tenant business data. Every function
 * writes its PlatformAuditEvent in the SAME transaction as the change (or read), so an action
 * without an audit row cannot exist. Audit metadata holds ids, enums and counts only: free text
 * (reasons, notes) lives on the row it describes, never in the hash-chained ledger.
 */
import {
  TenantStatus,
  effectiveSubscriptionStatus,
  isUuid,
  loadTenantBilling,
  verifyPlatformAuditChain,
  withPlatform,
  writePlatformAuditEvent,
  type PlatformDb,
} from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import { z } from 'zod';
import type { PlatformRequestContext } from './context.js';
import { FEATURE_KEYS, isLimitKey } from './entitlements.js';
import { HttpError, notFound } from './errors.js';
import { writePlatformOutboxEvent } from './outbox.js';
import type { PageRequest } from './http.js';
import { toPage } from './http.js';
import { effectiveGrantStatus } from './support-access.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

/** Reason and note text: single line of printable characters, no control characters. */
const freeText = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .regex(/^[^\p{C}]+$/u, 'control characters are not allowed');
const dateTime = z.iso.datetime({ offset: true });

function tenantIdOf(id: string | undefined): string {
  if (!id || !isUuid(id)) throw notFound();
  return id.toLowerCase();
}

/** Serialises changes to one tenant's billing rows for the rest of the transaction. */
const lock = (db: PlatformDb, key: string) =>
  db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;

// ---- Tenant list and detail --------------------------------------------------------------

export const tenantStatusFilter = z.enum(TenantStatus);

export async function listPlatformPlans(
  ctx: PlatformRequestContext,
): Promise<Schemas['PlatformPlanList']> {
  return withPlatform(ctx.platform, async (db) => {
    const plans = await db.plan.findMany({
      select: {
        code: true,
        name: true,
        description: true,
        isTrial: true,
        trialDays: true,
        isActive: true,
      },
      orderBy: [{ isTrial: 'desc' }, { code: 'asc' }],
    });
    await writePlatformAuditEvent(db, ctx.platform, {
      action: 'plan.list_viewed',
      metadata: { count: plans.length },
    });
    return {
      data: plans.map((p) => ({
        code: p.code,
        name: p.name,
        description: p.description,
        is_trial: p.isTrial,
        trial_days: p.trialDays,
        is_active: p.isActive,
      })),
    };
  });
}

export async function listPlatformTenants(
  ctx: PlatformRequestContext,
  page: PageRequest,
  status: TenantStatus | null,
): Promise<Schemas['PlatformTenantPage']> {
  return withPlatform(ctx.platform, async (db) => {
    const rows = await db.tenant.findMany({
      where: {
        ...(status ? { status } : {}),
        ...(page.cursor ? { id: { gt: page.cursor } } : {}),
      },
      select: { id: true, slug: true, name: true, status: true, createdAt: true },
      orderBy: { id: 'asc' },
      take: page.limit + 1,
    });
    // Counts only, via SECURITY DEFINER: the operator never reads tenant business rows.
    const stats = await db.$queryRaw<
      { tenant_id: string; active_members: bigint; applications: bigint }[]
    >`SELECT tenant_id, active_members, applications FROM app_platform_tenant_stats()`;
    const byId = new Map(stats.map((s) => [s.tenant_id, s]));
    const { data, next_cursor } = toPage(rows, page.limit, (r) => r.id);
    await writePlatformAuditEvent(db, ctx.platform, {
      action: 'tenant.list_viewed',
      metadata: { count: data.length, statusFilter: status ?? 'ALL', paged: page.cursor !== null },
    });
    return {
      data: data.map((t) => ({
        id: t.id,
        slug: t.slug,
        name: t.name,
        status: t.status,
        created_at: t.createdAt.toISOString(),
        active_members: Number(byId.get(t.id)?.active_members ?? 0),
        applications: Number(byId.get(t.id)?.applications ?? 0),
      })),
      next_cursor,
    };
  });
}

type SubscriptionRow = {
  id: string;
  status: Schemas['SubscriptionStatus'];
  startsAt: Date;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
  plan: { code: string; name: string };
};

function subscriptionView(sub: SubscriptionRow, now: Date): Schemas['PlatformSubscription'] {
  return {
    id: sub.id,
    plan_code: sub.plan.code,
    plan_name: sub.plan.name,
    status: effectiveSubscriptionStatus(sub, now),
    stored_status: sub.status,
    starts_at: sub.startsAt.toISOString(),
    trial_ends_at: iso(sub.trialEndsAt),
    current_period_end: iso(sub.currentPeriodEnd),
  };
}

const SUBSCRIPTION_SELECT = {
  id: true,
  status: true,
  startsAt: true,
  trialEndsAt: true,
  currentPeriodEnd: true,
  plan: { select: { code: true, name: true } },
} as const;

/** Lifecycle + subscription metadata. Reads only tables the operator role may read. */
async function buildDetail(
  db: PlatformDb,
  tenantId: string,
): Promise<Schemas['PlatformTenantDetail']> {
  const now = new Date();
  const tenant = await db.tenant.findUnique({
    where: { id: tenantId },
    select: {
      id: true,
      slug: true,
      name: true,
      status: true,
      createdAt: true,
      suspendedAt: true,
      suspendedReason: true,
      offboardingAt: true,
      closedAt: true,
    },
  });
  if (!tenant) throw notFound();
  const billing = await loadTenantBilling(db, tenantId, now);
  const [overrides, grants] = await Promise.all([
    db.entitlementOverride.findMany({
      where: { tenantId },
      orderBy: { featureKey: 'asc' },
      select: {
        id: true,
        featureKey: true,
        enabled: true,
        limitValue: true,
        reason: true,
        expiresAt: true,
        createdAt: true,
      },
    }),
    db.supportAccessGrant.findMany({
      where: { tenantId },
      orderBy: { id: 'desc' },
      take: 20,
      select: {
        id: true,
        status: true,
        allowWrite: true,
        requestedDurationMinutes: true,
        requestedAt: true,
        decidedAt: true,
        startsAt: true,
        expiresAt: true,
      },
    }),
  ]);
  const sub = billing.subscription;
  return {
    id: tenant.id,
    slug: tenant.slug,
    name: tenant.name,
    status: tenant.status,
    created_at: tenant.createdAt.toISOString(),
    suspended_at: iso(tenant.suspendedAt),
    suspended_reason: tenant.suspendedReason,
    offboarding_at: iso(tenant.offboardingAt),
    closed_at: iso(tenant.closedAt),
    subscription: sub
      ? {
          id: sub.id,
          plan_code: sub.planCode,
          plan_name: sub.planName,
          status: sub.status,
          stored_status: sub.storedStatus,
          starts_at: sub.startsAt.toISOString(),
          trial_ends_at: iso(sub.trialEndsAt),
          current_period_end: iso(sub.currentPeriodEnd),
        }
      : null,
    entitlement_overrides: overrides.map((o) => ({
      id: o.id,
      feature_key: o.featureKey as Schemas['FeatureKey'],
      enabled: o.enabled,
      limit_value: o.limitValue,
      reason: o.reason,
      expires_at: iso(o.expiresAt),
      created_at: o.createdAt.toISOString(),
    })),
    support_access: grants.map((g) => ({
      id: g.id,
      status: effectiveGrantStatus(g, now),
      allow_write: g.allowWrite,
      requested_duration_minutes: g.requestedDurationMinutes,
      requested_at: g.requestedAt.toISOString(),
      decided_at: iso(g.decidedAt),
      starts_at: iso(g.startsAt),
      expires_at: iso(g.expiresAt),
    })),
  };
}

export async function getPlatformTenant(
  ctx: PlatformRequestContext,
  id: string | undefined,
): Promise<Schemas['PlatformTenantDetail']> {
  const tenantId = tenantIdOf(id);
  return withPlatform(ctx.platform, async (db) => {
    const detail = await buildDetail(db, tenantId);
    await writePlatformAuditEvent(db, ctx.platform, {
      action: 'tenant.viewed',
      targetType: 'tenant',
      targetId: tenantId,
      tenantRef: tenantId,
    });
    return detail;
  });
}

// ---- Suspend / reactivate ------------------------------------------------------------------

/**
 * The only part of a suspension that leaves the platform console: members are told the category,
 * never the operator's free text (which stays on the tenant row and in the staff view).
 */
export const SUSPENSION_CATEGORIES = [
  'BILLING',
  'SECURITY',
  'COMPLIANCE',
  'CUSTOMER_REQUEST',
  'OTHER',
] as const;

export const suspendTenantBody = z
  .object({
    reason: freeText(5, 500),
    reason_category: z.enum(SUSPENSION_CATEGORIES).default('OTHER'),
  })
  .strict();

/** Statuses a tenant can be suspended from. OFFBOARDING and CLOSED are handled by their own flow. */
const SUSPENDABLE: ReadonlySet<TenantStatus> = new Set([
  'PENDING_VERIFICATION',
  'PROVISIONED',
  'CONFIGURING',
  'ACTIVE',
]);
/** Status restored when a suspension did not record where it came from (never claims ACTIVE). */
const SAFE_RESTORE: TenantStatus = 'CONFIGURING';

export async function suspendTenant(
  ctx: PlatformRequestContext,
  id: string | undefined,
  body: z.infer<typeof suspendTenantBody>,
): Promise<Schemas['PlatformTenantDetail']> {
  const tenantId = tenantIdOf(id);
  return withPlatform(ctx.platform, async (db) => {
    const tenant = await db.tenant.findUnique({
      where: { id: tenantId },
      select: { status: true },
    });
    if (!tenant) throw notFound();
    if (tenant.status === 'SUSPENDED') {
      throw new HttpError(409, 'already_suspended', 'This tenant is already suspended');
    }
    if (!SUSPENDABLE.has(tenant.status)) {
      throw new HttpError(
        409,
        'invalid_transition',
        `A ${tenant.status} tenant cannot be suspended`,
      );
    }
    const updated = await db.tenant.updateMany({
      where: { id: tenantId, status: tenant.status },
      data: {
        status: 'SUSPENDED',
        suspendedAt: new Date(),
        suspendedReason: body.reason,
        suspendedFromStatus: tenant.status,
      },
    });
    if (updated.count !== 1) {
      throw new HttpError(409, 'conflict', 'The tenant changed while suspending it; retry');
    }
    await writePlatformAuditEvent(db, ctx.platform, {
      action: 'tenant.suspended',
      targetType: 'tenant',
      targetId: tenantId,
      tenantRef: tenantId,
      metadata: {
        previousStatus: tenant.status,
        reasonCategory: body.reason_category,
        reasonLength: body.reason.length,
      },
    });
    await writePlatformOutboxEvent(db, ctx.platform, tenantId, {
      type: 'tenant.suspended',
      aggregateType: 'tenant',
      aggregateId: tenantId,
      data: {
        tenant_id: tenantId,
        previous_status: tenant.status,
        reason_category: body.reason_category,
      },
    });
    return buildDetail(db, tenantId);
  });
}

export async function reactivateTenant(
  ctx: PlatformRequestContext,
  id: string | undefined,
): Promise<Schemas['PlatformTenantDetail']> {
  const tenantId = tenantIdOf(id);
  return withPlatform(ctx.platform, async (db) => {
    const tenant = await db.tenant.findUnique({
      where: { id: tenantId },
      select: { status: true, suspendedFromStatus: true },
    });
    if (!tenant) throw notFound();
    if (tenant.status !== 'SUSPENDED') {
      throw new HttpError(409, 'not_suspended', 'Only a suspended tenant can be reactivated');
    }
    const restored =
      tenant.suspendedFromStatus && SUSPENDABLE.has(tenant.suspendedFromStatus)
        ? tenant.suspendedFromStatus
        : SAFE_RESTORE;
    const updated = await db.tenant.updateMany({
      where: { id: tenantId, status: 'SUSPENDED' },
      data: {
        status: restored,
        suspendedAt: null,
        suspendedReason: null,
        suspendedFromStatus: null,
      },
    });
    if (updated.count !== 1) {
      throw new HttpError(409, 'conflict', 'The tenant changed while reactivating it; retry');
    }
    await writePlatformAuditEvent(db, ctx.platform, {
      action: 'tenant.reactivated',
      targetType: 'tenant',
      targetId: tenantId,
      tenantRef: tenantId,
      metadata: { restoredStatus: restored, recordedPrevious: tenant.suspendedFromStatus !== null },
    });
    await writePlatformOutboxEvent(db, ctx.platform, tenantId, {
      type: 'tenant.reactivated',
      aggregateType: 'tenant',
      aggregateId: tenantId,
      data: { tenant_id: tenantId, restored_status: restored },
    });
    return buildDetail(db, tenantId);
  });
}

// ---- Manual subscription ------------------------------------------------------------------

/** Sanity bounds (engineering guesses pending the product owner). */
const MAX_PERIOD_DAYS = 5 * 365;
const MAX_TRIAL_EXTENSION_DAYS = 90;

export const setSubscriptionBody = z.discriminatedUnion('mode', [
  z
    .object({
      mode: z.literal('activate'),
      plan_code: z.string().min(1).max(64),
      current_period_end: dateTime,
      note: freeText(1, 500).optional(),
    })
    .strict(),
  z
    .object({
      mode: z.literal('extend_trial'),
      trial_ends_at: dateTime,
      note: freeText(1, 500).optional(),
    })
    .strict(),
]);

export async function setTenantSubscription(
  ctx: PlatformRequestContext,
  id: string | undefined,
  body: z.infer<typeof setSubscriptionBody>,
): Promise<Schemas['PlatformSubscription']> {
  const tenantId = tenantIdOf(id);
  return withPlatform(ctx.platform, async (db) => {
    await lock(db, `subscription:${tenantId}`);
    const now = new Date();
    const tenant = await db.tenant.findUnique({ where: { id: tenantId }, select: { id: true } });
    if (!tenant) throw notFound();
    const current = await db.subscription.findFirst({
      where: { tenantId, status: { not: 'CANCELLED' } },
      orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
      select: {
        ...SUBSCRIPTION_SELECT,
        planId: true,
        plan: { select: { code: true, name: true, isTrial: true } },
      },
    });

    if (body.mode === 'activate') {
      const plan = await db.plan.findUnique({
        where: { code: body.plan_code },
        select: { id: true, code: true, isActive: true, isTrial: true },
      });
      if (!plan || !plan.isActive) {
        throw new HttpError(422, 'unknown_plan', 'No active plan has this code');
      }
      if (plan.isTrial) {
        throw new HttpError(
          422,
          'plan_not_activatable',
          'A trial plan cannot be activated manually',
        );
      }
      const end = new Date(body.current_period_end);
      if (end <= now) {
        throw new HttpError(422, 'period_end_in_past', 'current_period_end must be in the future');
      }
      if (end.getTime() > now.getTime() + MAX_PERIOD_DAYS * DAY_MS) {
        throw new HttpError(
          422,
          'period_end_too_far',
          'current_period_end is more than 5 years away',
        );
      }
      if (current) {
        // Superseded, not deleted: the history stays. Only one live subscription per tenant.
        await db.subscription.update({
          where: { id: current.id },
          data: { status: 'CANCELLED', cancelledAt: now },
        });
      }
      const created = await db.subscription.create({
        data: {
          tenantId,
          planId: plan.id,
          status: 'ACTIVE',
          startsAt: now,
          currentPeriodEnd: end,
          activatedById: ctx.platform.userId,
          notes: body.note ?? null,
        },
        select: SUBSCRIPTION_SELECT,
      });
      await writePlatformAuditEvent(db, ctx.platform, {
        action: 'subscription.activated_by_platform',
        targetType: 'subscription',
        targetId: created.id,
        tenantRef: tenantId,
        metadata: {
          planCode: plan.code,
          currentPeriodEnd: end.toISOString(),
          supersededSubscriptionId: current?.id ?? null,
          hasNote: body.note !== undefined,
        },
      });
      await writePlatformOutboxEvent(db, ctx.platform, tenantId, {
        type: 'subscription.changed',
        aggregateType: 'subscription',
        aggregateId: created.id,
        data: {
          change: 'PLAN_ACTIVATED',
          subscription_id: created.id,
          plan_id: plan.id,
          feature_key: null,
        },
      });
      return subscriptionView(created, now);
    }

    // extend_trial
    if (!current) {
      throw new HttpError(409, 'no_subscription', 'This tenant has no subscription to extend');
    }
    if (!current.plan.isTrial) {
      throw new HttpError(
        409,
        'not_on_trial',
        'Only a tenant on the trial plan can have its trial extended',
      );
    }
    const newEnd = new Date(body.trial_ends_at);
    if (newEnd <= now) {
      throw new HttpError(422, 'trial_end_in_past', 'trial_ends_at must be in the future');
    }
    if (newEnd.getTime() > now.getTime() + MAX_TRIAL_EXTENSION_DAYS * DAY_MS) {
      throw new HttpError(422, 'trial_end_too_far', 'trial_ends_at is more than 90 days away');
    }
    if (current.trialEndsAt && newEnd <= current.trialEndsAt) {
      throw new HttpError(
        422,
        'trial_not_extended',
        'trial_ends_at must be later than the current end',
      );
    }
    const updated = await db.subscription.update({
      where: { id: current.id },
      data: {
        status: 'TRIALING',
        trialEndsAt: newEnd,
        currentPeriodEnd: null,
        ...(body.note !== undefined ? { notes: body.note } : {}),
      },
      select: SUBSCRIPTION_SELECT,
    });
    await writePlatformAuditEvent(db, ctx.platform, {
      action: 'subscription.trial_extended',
      targetType: 'subscription',
      targetId: updated.id,
      tenantRef: tenantId,
      metadata: {
        fromTrialEndsAt: iso(current.trialEndsAt),
        toTrialEndsAt: newEnd.toISOString(),
        hasNote: body.note !== undefined,
      },
    });
    await writePlatformOutboxEvent(db, ctx.platform, tenantId, {
      type: 'subscription.changed',
      aggregateType: 'subscription',
      aggregateId: updated.id,
      data: {
        change: 'TRIAL_EXTENDED',
        subscription_id: updated.id,
        plan_id: current.planId,
        feature_key: null,
      },
    });
    return subscriptionView(updated, now);
  });
}

// ---- Entitlement overrides ----------------------------------------------------------------

export const setOverrideBody = z
  .object({
    feature_key: z.enum(FEATURE_KEYS as [string, ...string[]]),
    enabled: z.boolean(),
    limit_value: z.number().int().min(0).max(1_000_000).nullable().optional(),
    reason: freeText(3, 500),
    expires_at: dateTime.nullable().optional(),
  })
  .strict();

export const removeOverrideBody = z.object({ reason: freeText(3, 500) }).strict();

export async function setEntitlementOverride(
  ctx: PlatformRequestContext,
  id: string | undefined,
  body: z.infer<typeof setOverrideBody>,
): Promise<{ created: boolean; override: Schemas['PlatformEntitlementOverride'] }> {
  const tenantId = tenantIdOf(id);
  const key = body.feature_key;
  if (key === 'module.tenant_admin') {
    throw new HttpError(422, 'feature_not_overridable', 'module.tenant_admin is always granted');
  }
  const limitKey = isLimitKey(key);
  if (!limitKey && body.limit_value !== undefined && body.limit_value !== null) {
    throw new HttpError(422, 'limit_not_applicable', 'limit_value applies to limit.* keys only');
  }
  if (limitKey && body.enabled && (body.limit_value === undefined || body.limit_value === null)) {
    throw new HttpError(422, 'limit_required', 'An enabled limit.* override needs limit_value');
  }
  const now = new Date();
  const expiresAt = body.expires_at ? new Date(body.expires_at) : null;
  if (expiresAt && expiresAt <= now) {
    throw new HttpError(422, 'expiry_in_past', 'expires_at must be in the future');
  }
  const limitValue = limitKey && body.enabled ? (body.limit_value ?? null) : null;

  return withPlatform(ctx.platform, async (db) => {
    await lock(db, `override:${tenantId}`);
    const tenant = await db.tenant.findUnique({ where: { id: tenantId }, select: { id: true } });
    if (!tenant) throw notFound();
    const existing = await db.entitlementOverride.findUnique({
      where: { tenantId_featureKey: { tenantId, featureKey: key } },
      select: { id: true },
    });
    const data = {
      enabled: body.enabled,
      limitValue,
      reason: body.reason,
      expiresAt,
      createdById: ctx.platform.userId,
    };
    const row = existing
      ? await db.entitlementOverride.update({ where: { id: existing.id }, data })
      : await db.entitlementOverride.create({ data: { tenantId, featureKey: key, ...data } });
    await writePlatformAuditEvent(db, ctx.platform, {
      action: 'entitlement_override.set',
      targetType: 'entitlement_override',
      targetId: row.id,
      tenantRef: tenantId,
      metadata: {
        featureKey: key,
        enabled: row.enabled,
        limitValue: row.limitValue,
        expiresAt: iso(row.expiresAt),
        replaced: existing !== null,
        reasonLength: body.reason.length,
      },
    });
    await writePlatformOutboxEvent(db, ctx.platform, tenantId, {
      type: 'subscription.changed',
      aggregateType: 'entitlement_override',
      aggregateId: row.id,
      data: { change: 'OVERRIDE_SET', subscription_id: null, plan_id: null, feature_key: key },
    });
    return {
      created: existing === null,
      override: {
        id: row.id,
        feature_key: key as Schemas['FeatureKey'],
        enabled: row.enabled,
        limit_value: row.limitValue,
        reason: row.reason,
        expires_at: iso(row.expiresAt),
        created_at: row.createdAt.toISOString(),
      },
    };
  });
}

export async function removeEntitlementOverride(
  ctx: PlatformRequestContext,
  id: string | undefined,
  featureKey: string | undefined,
  body: z.infer<typeof removeOverrideBody>,
): Promise<Schemas['RemoveEntitlementOverrideResponse']> {
  const tenantId = tenantIdOf(id);
  if (!featureKey || !(FEATURE_KEYS as readonly string[]).includes(featureKey)) throw notFound();
  return withPlatform(ctx.platform, async (db) => {
    const existing = await db.entitlementOverride.findUnique({
      where: { tenantId_featureKey: { tenantId, featureKey } },
      select: { id: true },
    });
    if (!existing) throw notFound();
    const removed = await db.entitlementOverride.deleteMany({
      where: { id: existing.id, tenantId },
    });
    if (removed.count !== 1) throw notFound();
    await writePlatformAuditEvent(db, ctx.platform, {
      action: 'entitlement_override.removed',
      targetType: 'entitlement_override',
      targetId: existing.id,
      tenantRef: tenantId,
      metadata: { featureKey, reasonLength: body.reason.length },
    });
    await writePlatformOutboxEvent(db, ctx.platform, tenantId, {
      type: 'subscription.changed',
      aggregateType: 'entitlement_override',
      aggregateId: existing.id,
      data: {
        change: 'OVERRIDE_REMOVED',
        subscription_id: null,
        plan_id: null,
        feature_key: featureKey,
      },
    });
    return { feature_key: featureKey as Schemas['FeatureKey'], removed: true };
  });
}

// ---- Ledger verification ---------------------------------------------------------------------

export async function verifyPlatformLedger(
  ctx: PlatformRequestContext,
): Promise<Schemas['PlatformAuditVerification']> {
  return withPlatform(ctx.platform, async (db) => {
    // Verify first, then append: the verification never includes its own audit row.
    const result = await verifyPlatformAuditChain(db, ctx.platform);
    await writePlatformAuditEvent(db, ctx.platform, {
      action: 'audit_chain.verified',
      metadata: { ok: result.ok, checked: result.checked, firstBadSeq: result.firstBadSeq },
    });
    return { ok: result.ok, checked: result.checked, first_bad_seq: result.firstBadSeq };
  });
}
