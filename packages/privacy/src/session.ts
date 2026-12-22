/**
 * Portal session: a 30 minute, signed token bound to tenant, privacy centre, purpose and the verified
 * subject. Format base64url(JSON claims) "." HMAC (LookupHasher, domain "portal-session"), the same
 * scheme as the SDK token: no JWT library, no second secret. It is NOT a login and grants nothing
 * outside /public/privacy-centres/{slug}/me/*; the router never accepts it on any other route.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { safeEqual, type LookupHasher } from '@dpdp/crypto';
import { z } from 'zod';

export const PORTAL_SESSION_TTL_SECONDS = 30 * 60;
export const PORTAL_COOKIE = 'dpdp_portal';

const hex64 = z.string().regex(/^[0-9a-f]{64}$/);
const claimsSchema = z
  .object({
    tenant_id: z.uuid(),
    centre_id: z.uuid(),
    purpose: z.enum(['manage_consent', 'privacy_request', 'grievance']),
    /** HMAC("email:" + normalised email). Never the email. */
    sub: hex64,
    /** subjects.(ref_type, ref_hash) this identity maps to in the consent ledger. */
    refs: z.array(z.object({ t: z.string().max(40), h: hex64 }).strict()).max(4),
    vid: z.uuid(),
    csrf: z.string().min(32).max(64),
    exp: z.number().int(),
    jti: z.uuid(),
  })
  .strict();
export type PortalClaims = z.infer<typeof claimsSchema>;

export function signPortalSession(
  hasher: LookupHasher,
  input: Omit<PortalClaims, 'exp' | 'jti' | 'csrf'>,
  nowMs = Date.now(),
): { token: string; csrf: string } {
  const csrf = randomBytes(24).toString('base64url');
  const claims: PortalClaims = {
    ...input,
    csrf,
    exp: Math.floor(nowMs / 1000) + PORTAL_SESSION_TTL_SECONDS,
    jti: randomUUID(),
  };
  const body = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  return { token: `${body}.${hasher.hash('portal-session', body)}`, csrf };
}

/** Claims, or null for anything malformed, tampered with or expired. */
export function verifyPortalSession(
  hasher: LookupHasher,
  token: string,
  nowMs = Date.now(),
): PortalClaims | null {
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  if (!safeEqual(hasher.hash('portal-session', parts[0]), parts[1])) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const parsed = claimsSchema.safeParse(raw);
  if (!parsed.success) return null;
  const { exp } = parsed.data;
  if (exp * 1000 <= nowMs || exp * 1000 > nowMs + PORTAL_SESSION_TTL_SECONDS * 1000) return null;
  return parsed.data;
}

export function sessionCookie(token: string, slug: string): string {
  return `${PORTAL_COOKIE}=${token}; HttpOnly; Secure; SameSite=Strict; Path=/api/v1/public/privacy-centres/${slug}; Max-Age=${PORTAL_SESSION_TTL_SECONDS}`;
}

export function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}
