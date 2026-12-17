/**
 * Workspace provisioning (M02 / T01): one verified user creates a tenant atomically, and a repeat
 * of the same request never creates a second one.
 *
 * Tenant isolation during provisioning: the new tenant id is generated on the server (never taken
 * from the request) and set as the transaction's RLS context, which is what the `tenants` insert
 * policy requires (`id = app_current_tenant()`). Every row below is written under that context.
 */
import {
  withTenant,
  withUser,
  writeAuditEvent,
  type TenantContext,
  type TenantDb,
} from '@dpdp/database';
import { mintTenantContext, mintUserContext } from '@dpdp/database/internal';
import type { Schemas } from '@dpdp/shared-types';
import { z } from 'zod';
import type { SeedDefaultControls } from './default-controls.js';
import { HttpError, forbidden } from './errors.js';
import { writeOutboxEvent } from './outbox.js';
import type { RedisRateLimiter } from './rate-limit.js';
import { requireCurrentTermsAccepted } from './terms.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Slugs that must not be claimed by a client: they collide with platform routes, hostnames or
 * ambiguous operator-looking names. The list is an engineering guess pending the product owner.
 */
const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'admin',
  'api',
  'app',
  'auth',
  'dashboard',
  'docs',
  'dpdp',
  'help',
  'login',
  'logout',
  'null',
  'p',
  'platform',
  'privacy',
  'root',
  'settings',
  'signup',
  'static',
  'status',
  'support',
  'system',
  'undefined',
  'www',
]);

export const createTenantBody = z
  .object({
    name: z
      .string()
      .trim()
      .min(2)
      .max(120)
      .regex(/^[^\p{C}]+$/u, 'control characters are not allowed'),
    slug: z
      .string()
      .min(3)
      .max(40)
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
    provisioning_key: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
    /**
     * The current DPA's id. Optional in the parser ONLY so that a missing value is the documented
     * 422 (dpa_acceptance_required) rather than a generic 400; OpenAPI marks it required.
     */
    accept_dpa_document_id: z.string().max(64).optional(),
  })
  .strict();
export type CreateTenantBody = z.infer<typeof createTenantBody>;

export interface ProvisionRequest {
  userId: string;
  emailVerified: boolean;
  requestId: string;
  ipHash: string | null;
  userAgentHash: string | null;
  body: CreateTenantBody;
}

export interface ProvisionResult {
  /** True for the request that created the workspace, false for an idempotent replay. */
  created: boolean;
  response: Schemas['CreateTenantResponse'];
}

export interface OnboardingDeps {
  seedDefaultControls: SeedDefaultControls;
  limiter: Pick<RedisRateLimiter, 'consume'>;
}

/** Workspace creation attempts allowed per user per window (product decision: 3 per 24 h). */
export const TENANT_CREATE_LIMIT = { window: 24 * 60 * 60, max: 3 } as const;

/**
 * The caller must name the CURRENT effective DPA. The workspace's agreement is recorded from this
 * explicit acceptance only, never assumed.
 */
function requireDpaAcceptance(dpa: { id: string }, accepted: string | undefined): void {
  if (accepted === undefined) {
    throw new HttpError(
      422,
      'dpa_acceptance_required',
      'Accept the current data processing agreement: send its id as accept_dpa_document_id',
    );
  }
  if (accepted.toLowerCase() !== dpa.id) {
    throw new HttpError(
      422,
      'dpa_not_current',
      'accept_dpa_document_id is not the current data processing agreement (GET /api/v1/terms/current)',
    );
  }
}

/**
 * Prisma unique-constraint failure (P2002), classified by the index it names. Only the structured
 * constraint fields are read: the error MESSAGE embeds the failing statement (including the
 * `provisioningKey` field of every create) and would misclassify a slug clash.
 */
function uniqueViolation(error: unknown): 'provisioning_key' | 'slug' | 'unknown' | null {
  if (typeof error !== 'object' || error === null) return null;
  if ((error as { code?: unknown }).code !== 'P2002') return null;
  const meta = (error as { meta?: Record<string, unknown> }).meta ?? {};
  const constraint = (
    meta.driverAdapterError as { cause?: { constraint?: Record<string, unknown> } }
  )?.cause?.constraint;
  const named = [constraint?.index, ...asArray(constraint?.fields), ...asArray(meta.target)]
    .filter((n): n is string => typeof n === 'string')
    .join(' ');
  if (/provisioning_?key/i.test(named)) return 'provisioning_key';
  if (/(^|[^a-z])slug([^a-z]|$)/i.test(named)) return 'slug';
  return 'unknown';
}

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

type ExistingLookup =
  | { kind: 'none'; newTenantId: string }
  | { kind: 'conflict' }
  | { kind: 'mine'; response: Schemas['CreateTenantResponse'] };

/**
 * Looks for a workspace with this provisioning key that the user can see. RLS shows a tenant to a
 * user without tenant context only while they hold an ACTIVE membership, so another user's
 * workspace is invisible here and shows up later as a unique-key conflict instead.
 */
async function findExisting(
  userId: string,
  key: string,
  requestId: string,
): Promise<ExistingLookup> {
  const found = await withUser(mintUserContext(userId), async (db) => {
    const tenant = await db.tenant.findUnique({
      where: { provisioningKey: key },
      select: {
        id: true,
        slug: true,
        name: true,
        status: true,
        createdAt: true,
        createdById: true,
      },
    });
    if (!tenant) {
      // Ids are UUIDv7 (D-12). Postgres 18 generates them; the tenant needs its id before insert.
      const [row] = await db.$queryRaw<{ id: string }[]>`SELECT uuidv7()::text AS id`;
      return { tenant: null, newTenantId: row!.id, membership: null };
    }
    const membership = await db.membership.findUnique({
      where: { tenantId_userId: { tenantId: tenant.id, userId } },
      select: { id: true, role: true },
    });
    return { tenant, newTenantId: null, membership };
  });
  if (!found.tenant) return { kind: 'none', newTenantId: found.newTenantId! };
  if (found.tenant.createdById !== userId || !found.membership) return { kind: 'conflict' };

  // The subscription is tenant data: read it under the tenant's own context. The tenant id came
  // from the database for a tenant this user holds an ACTIVE membership in, not from the request.
  const ctx = mintTenantContext({
    tenantId: found.tenant.id,
    userId,
    actorType: 'USER',
    actorId: userId,
    source: 'session',
    requestId,
    ipHash: null,
    userAgentHash: null,
  });
  const subscription = await withTenant(ctx, (db) =>
    db.subscription.findFirst({
      where: { tenantId: found.tenant!.id },
      orderBy: { startsAt: 'desc' },
      select: {
        id: true,
        status: true,
        trialEndsAt: true,
        plan: { select: { code: true } },
      },
    }),
  );
  if (!subscription) return { kind: 'conflict' };
  return {
    kind: 'mine',
    response: buildResponse(
      found.tenant,
      found.membership,
      subscription.id,
      subscription.status,
      subscription.plan.code,
      subscription.trialEndsAt,
    ),
  };
}

function buildResponse(
  tenant: {
    id: string;
    slug: string;
    name: string;
    status: Schemas['TenantStatus'];
    createdAt: Date;
  },
  membership: { id: string; role: Schemas['MembershipRole'] },
  subscriptionId: string,
  subscriptionStatus: Schemas['SubscriptionStatus'],
  planCode: string,
  trialEndsAt: Date | null,
): Schemas['CreateTenantResponse'] {
  return {
    tenant: {
      id: tenant.id,
      slug: tenant.slug,
      name: tenant.name,
      status: tenant.status,
      created_at: tenant.createdAt.toISOString(),
    },
    membership: { id: membership.id, role: membership.role },
    subscription: {
      id: subscriptionId,
      status: subscriptionStatus,
      plan_code: planCode,
      trial_ends_at: trialEndsAt ? trialEndsAt.toISOString() : null,
    },
  };
}

async function selectTrialPlan(db: TenantDb) {
  const plans = await db.plan.findMany({
    where: { isTrial: true, isActive: true },
    select: { id: true, code: true, trialDays: true },
    take: 2,
  });
  const plan = plans.length === 1 ? plans[0]! : null;
  if (!plan || plan.trialDays === null || plan.trialDays < 1) {
    throw new HttpError(
      503,
      'trial_plan_unavailable',
      'The trial plan is not configured. Contact support.',
    );
  }
  return { id: plan.id, code: plan.code, trialDays: plan.trialDays };
}

async function provisionInTransaction(
  deps: OnboardingDeps,
  req: ProvisionRequest,
  ctx: TenantContext,
): Promise<ProvisionResult> {
  return withTenant(ctx, async (db) => {
    const now = new Date();
    // Refuse before writing anything. These reads share the transaction with the writes below.
    const { dpa } = await requireCurrentTermsAccepted(db, req.userId, now);
    requireDpaAcceptance(dpa, req.body.accept_dpa_document_id);
    const plan = await selectTrialPlan(db);

    // Tenant first: the unique indexes on slug and provisioning_key then reject duplicates before
    // any other row is written (the whole transaction is rolled back in any case).
    const tenant = await db.tenant.create({
      data: {
        id: ctx.tenantId,
        slug: req.body.slug,
        name: req.body.name,
        status: 'PROVISIONED',
        provisioningKey: req.body.provisioning_key,
        createdById: req.userId,
      },
      select: { id: true, slug: true, name: true, status: true, createdAt: true },
    });
    const membership = await db.membership.create({
      data: { tenantId: tenant.id, userId: req.userId, role: 'CLIENT_ADMIN', status: 'ACTIVE' },
      select: { id: true, role: true },
    });
    const agreement = await db.tenantAgreement.create({
      data: { tenantId: tenant.id, agreementDocumentId: dpa.id, acceptedById: req.userId },
      select: { id: true },
    });
    const trialEndsAt = new Date(now.getTime() + plan.trialDays * DAY_MS);
    const subscription = await db.subscription.create({
      data: {
        tenantId: tenant.id,
        planId: plan.id,
        status: 'TRIALING',
        startsAt: now,
        trialEndsAt,
      },
      select: { id: true, status: true },
    });
    // Inside the same transaction: if it throws, the tenant is not created.
    const controlsSeeded = await deps.seedDefaultControls(db, { id: tenant.id });

    await writeAuditEvent(db, ctx, {
      action: 'tenant.created',
      targetType: 'tenant',
      targetId: tenant.id,
      metadata: {
        status: tenant.status,
        planCode: plan.code,
        defaultControlsSeeded: controlsSeeded,
      },
    });
    await writeAuditEvent(db, ctx, {
      action: 'membership.created',
      targetType: 'membership',
      targetId: membership.id,
      metadata: { role: membership.role, reactivated: false },
    });
    await writeAuditEvent(db, ctx, {
      action: 'agreement.accepted_by_workspace',
      targetType: 'tenant_agreement',
      targetId: agreement.id,
      metadata: { agreementType: dpa.type, version: dpa.version },
    });
    await writeAuditEvent(db, ctx, {
      action: 'subscription.started',
      targetType: 'subscription',
      targetId: subscription.id,
      metadata: { status: subscription.status, planCode: plan.code },
    });
    await writeOutboxEvent(db, ctx, {
      type: 'tenant.created',
      aggregateType: 'tenant',
      aggregateId: tenant.id,
      data: {
        tenant_id: tenant.id,
        membership_id: membership.id,
        subscription_id: subscription.id,
        plan_id: plan.id,
        default_controls_seeded: controlsSeeded,
      },
    });

    return {
      created: true,
      response: buildResponse(
        tenant,
        membership,
        subscription.id,
        subscription.status,
        plan.code,
        trialEndsAt,
      ),
    };
  });
}

export async function provisionTenant(
  deps: OnboardingDeps,
  req: ProvisionRequest,
): Promise<ProvisionResult> {
  if (!req.emailVerified) {
    throw forbidden('email_not_verified', 'Verify your email address before creating a workspace');
  }
  if (RESERVED_SLUGS.has(req.body.slug)) {
    throw new HttpError(422, 'slug_reserved', 'This workspace address is reserved');
  }

  const existing = await findExisting(req.userId, req.body.provisioning_key, req.requestId);
  if (existing.kind === 'mine') return { created: false, response: existing.response };
  if (existing.kind === 'conflict') throw keyConflict();

  // Refuse what can be refused WITHOUT writing before it uses up the user's creation quota: a
  // missing terms acceptance or a wrong DPA id is the caller's to fix, not an attempt. The
  // transaction below re-checks everything, so a change between the two cannot slip through.
  await withUser(mintUserContext(req.userId), async (db) => {
    const { dpa } = await requireCurrentTermsAccepted(db, req.userId);
    requireDpaAcceptance(dpa, req.body.accept_dpa_document_id);
  });

  const limit = await deps.limiter.consume(`tenant_create:${req.userId}`, TENANT_CREATE_LIMIT);
  if (!limit.allowed) {
    throw new HttpError(
      429,
      'rate_limited',
      'Too many workspace creation attempts. Try again later.',
      limit.retryAfter ?? undefined,
    );
  }

  const ctx = mintTenantContext({
    tenantId: existing.newTenantId,
    userId: req.userId,
    actorType: 'USER',
    actorId: req.userId,
    source: 'session',
    requestId: req.requestId,
    ipHash: req.ipHash,
    userAgentHash: req.userAgentHash,
  });
  try {
    return await provisionInTransaction(deps, req, ctx);
  } catch (error) {
    const violation = uniqueViolation(error);
    if (!violation) throw error;
    // A parallel request with the same key may have committed first. If the workspace is the
    // caller's own, this is a replay (200), whichever index reported the clash.
    const replay = await findExisting(req.userId, req.body.provisioning_key, req.requestId);
    if (replay.kind === 'mine') return { created: false, response: replay.response };
    if (replay.kind === 'conflict' || violation === 'provisioning_key') throw keyConflict();
    if (violation === 'slug') {
      throw new HttpError(409, 'slug_taken', 'This workspace address is already taken');
    }
    throw error;
  }
}

const keyConflict = () =>
  new HttpError(
    409,
    'provisioning_key_conflict',
    'This provisioning key is already used by another account. Generate a new one.',
  );
