/** Shared plumbing for the public (no session) privacy-centre routes. */
import {
  HttpError,
  clientIp,
  notFound,
  resolvePrivacyCentreContext,
  unauthenticated,
  forbidden,
  type Mailer,
  type PrivacyCentreRequestContext,
  type RateLimitRule,
  type RedisRateLimiter,
  type ResolverDeps,
} from '@dpdp/auth';
import { safeEqual, type EnvelopeCipher, type LookupHasher } from '@dpdp/crypto';
import type { TenantDb } from '@dpdp/database';
import { PORTAL_COOKIE, readCookie, verifyPortalSession, type PortalClaims } from './session.js';

export interface PrivacyRuntime {
  hasher: LookupHasher;
  limiter: RedisRateLimiter;
  mailer: Mailer;
  /** Lazy: the key provider is only built when something is encrypted. */
  cipher: () => EnvelopeCipher;
}

const SLUG = /^[a-z0-9-]{3,40}$/;
const resolverDeps = (rt: PrivacyRuntime) => ({ hasher: rt.hasher }) as unknown as ResolverDeps;

export async function limit(rt: PrivacyRuntime, key: string, rule: RateLimitRule): Promise<void> {
  const r = await rt.limiter.consume(`privacy:${key}`, rule);
  if (!r.allowed) {
    throw new HttpError(
      429,
      'rate_limited',
      `Too many requests. Retry in ${r.retryAfter}s`,
      r.retryAfter ?? undefined,
    );
  }
}

/** Per client-IP-hash and per-slug limits, applied before the slug is even looked up. */
export async function limitPublic(
  rt: PrivacyRuntime,
  scope: string,
  slug: string,
  request: Request,
  rules: { ip: RateLimitRule; slug: RateLimitRule },
): Promise<void> {
  const ip = clientIp(request);
  await limit(rt, `${scope}:ip:${ip ? rt.hasher.hash('ip', ip) : 'unknown'}`, rules.ip);
  await limit(rt, `${scope}:slug:${slug}`, rules.slug);
}

/** The published centre for a slug. Unknown, unpublished and closed-tenant slugs are one identical 404. */
export async function publishedCentre(
  rt: PrivacyRuntime,
  slug: string,
  request: Request,
  requestId: string,
): Promise<PrivacyCentreRequestContext> {
  const ctx = SLUG.test(slug)
    ? await resolvePrivacyCentreContext(resolverDeps(rt), slug, request, requestId)
    : null;
  if (!ctx || !ctx.isPublished) throw notFound();
  return ctx;
}

/**
 * The verified portal session for this centre. 401 when absent, tampered, expired or issued for
 * another tenant or centre (a token from tenant A is useless on tenant B's slug). State-changing
 * calls must also send X-CSRF-Token equal to the token's csrf claim (constant-time compare).
 */
export function portalSession(
  rt: PrivacyRuntime,
  ctx: PrivacyCentreRequestContext,
  request: Request,
  opts: { csrf: boolean },
): PortalClaims {
  const raw = readCookie(request, PORTAL_COOKIE);
  const claims = raw ? verifyPortalSession(rt.hasher, raw) : null;
  if (!claims || claims.tenant_id !== ctx.tenantId || claims.centre_id !== ctx.privacyCentreId) {
    throw unauthenticated('Verify your email to continue');
  }
  if (opts.csrf) {
    const sent = request.headers.get('x-csrf-token');
    if (!sent || !safeEqual(sent, claims.csrf))
      throw forbidden('csrf_invalid', 'CSRF token missing or invalid');
  }
  return claims;
}

export function requirePurpose(claims: PortalClaims, purpose: PortalClaims['purpose']) {
  if (claims.purpose !== purpose) {
    throw forbidden('wrong_purpose', 'This session was not verified for this action');
  }
}

/**
 * The address this session verified, decrypted from the verification row (only PRIVACY_REQUEST and
 * GRIEVANCE verifications keep it). Never read from the cookie, which holds hashes only. A session
 * without a stored address (verified before it was kept) must verify again.
 */
export async function verifiedEmail(
  rt: PrivacyRuntime,
  db: TenantDb,
  tenantId: string,
  claims: PortalClaims,
): Promise<{ email: string; verifiedAt: Date }> {
  const row = await db.portalVerification.findFirst({
    where: { id: claims.vid, tenantId, status: 'VERIFIED' },
    select: { emailEnc: true, verifiedAt: true },
  });
  if (!row?.emailEnc) throw unauthenticated('Verify your email to continue');
  const email = await rt
    .cipher()
    .decrypt(row.emailEnc, `${tenantId}:portal_verifications.email_enc`);
  return { email: email.toString('utf8'), verifiedAt: row.verifiedAt ?? new Date() };
}

/** The consent subjects this identity maps to (may be none: a person who never gave consent). */
export async function subjectIdsOf(db: TenantDb, tenantId: string, claims: PortalClaims) {
  const rows = await db.subject.findMany({
    where: { tenantId, OR: claims.refs.map((r) => ({ refType: r.t, refHash: r.h })) },
    select: { id: true, refType: true },
    orderBy: { createdAt: 'asc' },
  });
  return rows.map((r) => r.id);
}
