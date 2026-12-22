/**
 * Subject token of POST /consent/withdraw with a site key (B5). The client's OWN BACKEND signs it with a
 * per-application subject-signing secret, so that holding the public site key is not enough to withdraw
 * a known subject's consent. Format (docs/openapi.yaml, POST /consent/withdraw):
 *
 *   base64url(JSON header) "." base64url(JSON claims) "." base64url(HMAC-SHA-256(secret, first "." second))
 *   header = { alg: "HS256", kid }   claims = { tid, aid, sub, iat, exp, jti }
 *
 * No JWT library: Node crypto through @dpdp/crypto (hmacSha256, safeEqual). The secret is stored
 * encrypted because the server must recompute the HMAC. Every refusal is a 401 with its own code.
 */
import { HttpError, type SiteKeyRequestContext } from '@dpdp/auth';
import { hmacSha256, safeEqual, type EnvelopeCipher } from '@dpdp/crypto';
import { withTenant } from '@dpdp/database';
import type { Redis } from 'ioredis';
import { z } from 'zod';

/** At most 10 minutes between iat and exp. A default we chose; it may become configurable. */
export const SUBJECT_TOKEN_MAX_LIFETIME_SECONDS = 600;
/** An iat further than this in the future is refused (client clock skew). */
export const SUBJECT_TOKEN_SKEW_SECONDS = 60;
export const SUBJECT_SECRET_CONTEXT = (tenantId: string) =>
  `${tenantId}:subject_signing_secrets.secret_enc`;

const headerSchema = z
  .object({ alg: z.literal('HS256'), kid: z.string().regex(/^[0-9a-f]{16}$/) })
  .strict();
/** At least 128 bits of randomness: 32 hex characters, or 22 base64url characters (16 bytes). */
const jti = z
  .string()
  .regex(/^[A-Za-z0-9_-]{22,64}$/)
  .refine((v) => !/^[0-9a-f]+$/.test(v) || v.length >= 32);
const claimsSchema = z
  .object({
    tid: z.uuid(),
    aid: z.uuid(),
    sub: z.string().min(1).max(256),
    iat: z.number().int(),
    exp: z.number().int(),
    jti,
  })
  .strict();
export type SubjectTokenClaims = z.infer<typeof claimsSchema>;

const refuse = (code: string, message: string) => new HttpError(401, code, message);

function decodeJson(part: string): unknown {
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    return undefined;
  }
}

export interface SubjectTokenDeps {
  cipher: () => EnvelopeCipher;
  redis: Redis;
}

/**
 * Checks the token for this site key's application: signature, key, claims, lifetime. It does not use
 * the jti (see consumeSubjectTokenJti, called once the request is otherwise accepted).
 */
export async function verifySubjectToken(
  deps: SubjectTokenDeps,
  ctx: SiteKeyRequestContext,
  token: string | null,
  nowMs = Date.now(),
): Promise<SubjectTokenClaims> {
  if (!token) throw refuse('subject_token_required', 'X-Subject-Token is required');
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((p) => !p)) {
    throw refuse('subject_token_invalid', 'The subject token is malformed');
  }
  const [p0, p1, p2] = parts as [string, string, string];
  const header = headerSchema.safeParse(decodeJson(p0));
  const claims = claimsSchema.safeParse(decodeJson(p1));
  if (!header.success || !claims.success) {
    throw refuse('subject_token_invalid', 'The subject token is malformed');
  }

  // The key is looked up inside the caller's own tenant: a kid of another tenant is simply unknown.
  const secret = await withTenant(ctx.db, (db) =>
    db.subjectSigningSecret.findFirst({
      where: { tenantId: ctx.tenantId, kid: header.data.kid, revokedAt: null },
      select: { applicationId: true, secretEnc: true },
    }),
  );
  if (!secret) throw refuse('subject_token_unknown_key', 'Unknown or revoked signing key');
  const key = await deps
    .cipher()
    .decryptToString(secret.secretEnc, SUBJECT_SECRET_CONTEXT(ctx.tenantId));
  const expected = hmacSha256(key, `${p0}.${p1}`).toString('base64url');
  if (!safeEqual(expected, p2)) throw refuse('subject_token_bad_signature', 'Bad signature');

  const c = claims.data;
  if (c.tid !== ctx.tenantId) {
    throw refuse('subject_token_wrong_tenant', 'The token was issued for another workspace');
  }
  if (c.aid !== ctx.applicationId || secret.applicationId !== ctx.applicationId) {
    throw refuse('subject_token_wrong_application', 'The token was issued for another application');
  }
  if (c.exp <= c.iat || c.exp - c.iat > SUBJECT_TOKEN_MAX_LIFETIME_SECONDS) {
    throw refuse(
      'subject_token_invalid',
      `The token may live at most ${SUBJECT_TOKEN_MAX_LIFETIME_SECONDS} seconds`,
    );
  }
  const nowSeconds = Math.floor(nowMs / 1000);
  if (c.iat > nowSeconds + SUBJECT_TOKEN_SKEW_SECONDS) {
    throw refuse('subject_token_not_yet_valid', 'The token was issued in the future');
  }
  if (c.exp <= nowSeconds) throw refuse('subject_token_expired', 'The token has expired');
  return c;
}

/**
 * Single use: SET NX on the jti with a TTL of exp + skew. A second use is refused; when Redis cannot
 * answer the request is refused too (fail closed), never allowed.
 */
export async function consumeSubjectTokenJti(
  redis: Redis,
  tenantId: string,
  claims: SubjectTokenClaims,
  nowMs = Date.now(),
): Promise<void> {
  const ttl = Math.max(1, claims.exp - Math.floor(nowMs / 1000) + SUBJECT_TOKEN_SKEW_SECONDS);
  let claimed: string | null;
  try {
    claimed = await redis.set(
      `consent:subject-jti:${tenantId}:${claims.jti}`,
      '1',
      'EX',
      ttl,
      'NX',
    );
  } catch {
    throw new HttpError(
      503,
      'subject_token_check_unavailable',
      'The single-use check is unavailable; try again',
    );
  }
  if (claimed !== 'OK') throw refuse('subject_token_replayed', 'The token was already used');
}
