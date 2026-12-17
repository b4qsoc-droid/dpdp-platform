/**
 * Short-lived SDK token minted by GET /sdk/config. Format: base64url(JSON claims) "." HMAC.
 * The HMAC is the shared LookupHasher (HMAC-SHA-256 over LOOKUP_HMAC_KEY, domain "sdk-token"),
 * so there is no JWT library and no second secret. The token is not a login: it only proves the
 * caller fetched the config for this site key, origin and notice version in the last 15 minutes.
 */
import { randomUUID } from 'node:crypto';
import { safeEqual, type LookupHasher } from '@dpdp/crypto';
import { z } from 'zod';

export const SDK_TOKEN_TTL_SECONDS = 15 * 60;

const claimsSchema = z
  .object({
    application_id: z.uuid(),
    tenant_id: z.uuid(),
    origin: z.string().min(1).max(300),
    notice_version_id: z.uuid(),
    /** HMAC of the subject reference (never the reference itself). Null when not bound. */
    sub: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .nullable(),
    /** Seconds since epoch. */
    exp: z.number().int(),
    jti: z.uuid(),
  })
  .strict();
export type SdkTokenClaims = z.infer<typeof claimsSchema>;

export function signSdkToken(
  hasher: LookupHasher,
  input: Omit<SdkTokenClaims, 'exp' | 'jti'>,
  nowMs = Date.now(),
): { token: string; expiresAt: Date } {
  const exp = Math.floor(nowMs / 1000) + SDK_TOKEN_TTL_SECONDS;
  const claims: SdkTokenClaims = { ...input, exp, jti: randomUUID() };
  const body = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  return { token: `${body}.${hasher.hash('sdk-token', body)}`, expiresAt: new Date(exp * 1000) };
}

/** Returns the claims, or null for anything malformed, tampered with or expired. */
export function verifySdkToken(
  hasher: LookupHasher,
  token: string,
  nowMs = Date.now(),
): SdkTokenClaims | null {
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  if (!safeEqual(hasher.hash('sdk-token', parts[0]), parts[1])) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const parsed = claimsSchema.safeParse(raw);
  if (!parsed.success) return null;
  const { exp } = parsed.data;
  // Also refuse a token that claims a lifetime longer than we ever issue.
  if (exp * 1000 <= nowMs || exp * 1000 > nowMs + SDK_TOKEN_TTL_SECONDS * 1000) return null;
  return parsed.data;
}
