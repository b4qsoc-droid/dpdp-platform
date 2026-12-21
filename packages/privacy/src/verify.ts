/**
 * M14 Data Principal identity: email one-time code (EMAIL_OTP only in Phase 1).
 * start: always the same 202 whatever the email (no enumeration). The code is 6 digits from
 * crypto.randomInt; only a keyed HMAC of the code and verification id is stored (a bare SHA-256 of a
 * 6-digit code could be brute-forced offline from a leaked row), expires in 10 minutes, 5 attempts.
 * complete: on success a 30 minute portal session cookie plus a CSRF token. Neither the email nor the
 * code is stored, logged or put in an audit row, except that a privacy-request or grievance verification
 * keeps the address encrypted (AES-256-GCM) so the request can be answered; consent management does not.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { HttpError, defineRoute } from '@dpdp/auth';
import { normaliseEmail, safeEqual } from '@dpdp/crypto';
import { withTenant } from '@dpdp/database';
import type { Schemas } from '@dpdp/shared-types';
import { z } from 'zod';
import { encBytes } from './case-support.js';
import { limit, limitPublic, publishedCentre, type PrivacyRuntime } from './runtime.js';
import { PORTAL_SESSION_TTL_SECONDS, sessionCookie, signPortalSession } from './session.js';

export const OTP_TTL_SECONDS = 10 * 60;
export const MAX_ATTEMPTS = 5;

const PURPOSES = {
  manage_consent: 'MANAGE_CONSENT',
  privacy_request: 'PRIVACY_REQUEST',
  grievance: 'GRIEVANCE',
} as const;

const startBody = z
  .object({
    email: z.email().max(254),
    purpose: z.enum(['manage_consent', 'privacy_request', 'grievance']),
    method: z.enum(['EMAIL_OTP', 'PHONE_OTP']).default('EMAIL_OTP'),
  })
  .strict();
const completeBody = z
  .object({ verification_id: z.uuid(), code: z.string().regex(/^[0-9]{6}$/) })
  .strict();

/**
 * Consent subjects this email maps to. A client backend that sends the normalised (trimmed,
 * lower-case) email as `subject_ref` is stored as ref_type CLIENT_REF; a legacy CSV import may use
 * ref_type EMAIL. The identity bound into the session is HMAC("email:" + email).
 */
export function emailSubjectRefs(hasher: PrivacyRuntime['hasher'], email: string) {
  return {
    sub: hasher.hash('subject_ref', `email:${email}`),
    refs: (['CLIENT_REF', 'EMAIL'] as const).map((t) => ({
      t,
      h: hasher.hash('subject_ref', `${t}:${email}`),
    })),
  };
}

const challengeHash = (hasher: PrivacyRuntime['hasher'], code: string, id: string) =>
  hasher.hash('portal-otp', `${code}:${id}`);
const invalid = () =>
  new HttpError(401, 'verification_failed', 'The code is invalid or has expired');

export function verifyRoutes(rt: PrivacyRuntime) {
  const start = defineRoute({
    method: 'POST',
    path: '/api/v1/public/privacy-centres/:slug/verify/start',
    auth: 'public',
    body: startBody,
    handler: async ({ ctx, params, body, request }) => {
      const slug = params.slug!;
      await limitPublic(rt, 'start', slug, request, {
        ip: { window: 900, max: 10 },
        slug: { window: 900, max: 200 },
      });
      const c = await publishedCentre(rt, slug, request, ctx.requestId);
      if (body.method === 'PHONE_OTP') {
        throw new HttpError(
          501,
          'phone_otp_not_implemented',
          'Phone OTP is not available. Use email.',
        );
      }
      const email = normaliseEmail(body.email);
      const emailHash = rt.hasher.hash('portal_email', email);
      await limit(rt, `start:email:${c.tenantId}:${emailHash}`, { window: 900, max: 5 });

      const id = randomUUID();
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      const expiresAt = new Date(Date.now() + OTP_TTL_SECONDS * 1000);
      const { sub, refs } = emailSubjectRefs(rt.hasher, email);
      // Requests and grievances must be answerable, so those verifications keep the address, encrypted.
      // Consent management does not: it needs only the hashes.
      const emailEnc =
        body.purpose === 'manage_consent'
          ? undefined
          : await encBytes(rt.cipher(), c.tenantId, 'portal_verifications.email_enc', email);
      await withTenant(c.db, (db) =>
        db.portalVerification.create({
          data: {
            id,
            tenantId: c.tenantId,
            purpose: PURPOSES[body.purpose],
            emailHash,
            subjectRefHash: sub,
            lookupRefs: refs.map((r) => ({ ref_type: r.t, ref_hash: r.h })),
            challengeHash: challengeHash(rt.hasher, code, id),
            ...(emailEnc ? { emailEnc } : {}),
            expiresAt,
          },
          select: { id: true },
        }),
      );
      try {
        await rt.mailer.send({
          to: email,
          subject: 'Your verification code',
          text: `Hello,\n\nYour verification code is ${code}. It expires in 10 minutes.\nIf you did not ask for it, ignore this email.\n`,
        });
      } catch {
        throw new HttpError(
          503,
          'delivery_unavailable',
          'The code could not be sent. Try again later.',
        );
      }
      const out: Schemas['PortalVerifyStartResponse'] = {
        verification_id: id,
        expires_in_seconds: OTP_TTL_SECONDS,
        expires_at: expiresAt.toISOString(),
        attempts_remaining: MAX_ATTEMPTS,
      };
      return { status: 202, body: out };
    },
  });

  const complete = defineRoute({
    method: 'POST',
    path: '/api/v1/public/privacy-centres/:slug/verify/complete',
    auth: 'public',
    body: completeBody,
    handler: async ({ ctx, params, body, request }) => {
      const slug = params.slug!;
      await limitPublic(rt, 'complete', slug, request, {
        ip: { window: 900, max: 30 },
        slug: { window: 900, max: 600 },
      });
      const c = await publishedCentre(rt, slug, request, ctx.requestId);

      // A wrong code must still persist its attempt, so decide inside the transaction and throw after.
      const outcome = await withTenant(c.db, async (db) => {
        const row = await db.portalVerification.findFirst({
          where: { id: body.verification_id, tenantId: c.tenantId },
        });
        if (!row) return { ok: false as const };
        await limit(rt, `complete:email:${c.tenantId}:${row.emailHash}`, { window: 900, max: 20 });
        if (row.status !== 'PENDING') return { ok: false as const };
        if (row.expiresAt.getTime() <= Date.now()) {
          await db.portalVerification.updateMany({
            where: { id: row.id, status: 'PENDING' },
            data: { status: 'EXPIRED' },
          });
          return { ok: false as const };
        }
        // Count the attempt first and atomically: concurrent guesses cannot exceed the limit.
        const counted = await db.portalVerification.updateMany({
          where: { id: row.id, status: 'PENDING', attempts: { lt: MAX_ATTEMPTS } },
          data: { attempts: { increment: 1 } },
        });
        if (counted.count !== 1) return { ok: false as const };
        const attempts = row.attempts + 1;
        if (!safeEqual(challengeHash(rt.hasher, body.code, row.id), row.challengeHash)) {
          if (attempts >= MAX_ATTEMPTS) {
            await db.portalVerification.updateMany({
              where: { id: row.id, status: 'PENDING' },
              data: { status: 'FAILED' },
            });
          }
          // Only the holder of this verification id gets here; the count is theirs to know.
          return {
            ok: false as const,
            left: MAX_ATTEMPTS - attempts,
            expiresAt: row.expiresAt,
          };
        }
        // Single use: only one request can flip PENDING to VERIFIED.
        const used = await db.portalVerification.updateMany({
          where: { id: row.id, status: 'PENDING' },
          data: { status: 'VERIFIED', verifiedAt: new Date() },
        });
        return used.count === 1 ? { ok: true as const, row } : { ok: false as const };
      });
      if (!outcome.ok) {
        // A wrong code says how many tries remain and until when; every other refusal says nothing more.
        if ('left' in outcome && outcome.left !== undefined) {
          throw new HttpError(
            401,
            'verification_failed',
            'The code is invalid or has expired',
            undefined,
            { attempts_remaining: outcome.left, expires_at: outcome.expiresAt!.toISOString() },
          );
        }
        throw invalid();
      }

      const { row } = outcome;
      const refs = (row.lookupRefs as { ref_type: string; ref_hash: string }[]).map((r) => ({
        t: r.ref_type,
        h: r.ref_hash,
      }));
      const purpose = (Object.keys(PURPOSES) as (keyof typeof PURPOSES)[]).find(
        (k) => PURPOSES[k] === row.purpose,
      )!;
      const { token, csrf } = signPortalSession(rt.hasher, {
        tenant_id: c.tenantId,
        centre_id: c.privacyCentreId,
        purpose,
        sub: row.subjectRefHash,
        refs,
        vid: row.id,
      });
      const out: Schemas['PortalSession'] = {
        csrf_token: csrf,
        purpose,
        expires_in_seconds: PORTAL_SESSION_TTL_SECONDS,
      };
      return { body: out, headers: { 'set-cookie': sessionCookie(token, slug) } };
    },
  });

  return [start, complete];
}
