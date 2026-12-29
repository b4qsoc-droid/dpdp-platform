/**
 * Better Auth configuration (ADR 0001). No homemade password, token or session code:
 * hashing, reset tokens, verification tokens, session tokens and TOTP all come from Better Auth.
 *
 * What we add on top:
 * - fixed 8 h session lifetime (Better Auth) plus a 30 min idle timeout (session-policy.ts);
 * - Redis rate limiting (per IP via Better Auth, per email via a before-hook);
 * - trusted devices disabled, so MFA is asked at every sign-in;
 * - sessions.mfa_verified_at, set only after a successful TOTP/backup-code check, which
 *   admin authorisation requires (enrolment alone is not enough);
 * - additional session fields that clients cannot write (input: false);
 * - an audit event for a completed password reset (password-reset.ts).
 */
import type { LookupHasher } from '@dpdp/crypto';
import { getClient } from '@dpdp/database/internal';
import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { twoFactor } from 'better-auth/plugins/two-factor';
import type { AuthEnv } from './env.js';
import { logger } from './log.js';
import type { Mailer } from './mailer.js';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from './password-policy.js';
import { recordPasswordReset } from './password-reset.js';
import type { RedisRateLimiter } from './rate-limit.js';
import { sessionActivity } from './session-policy.js';

export interface CreateAuthDeps {
  env: AuthEnv;
  mailer: Mailer;
  limiter: RedisRateLimiter;
  hasher: LookupHasher;
}

/** Endpoints that complete a second-factor check and so mark the resulting session MFA-verified. */
const MFA_VERIFY_PATHS = new Set(['/two-factor/verify-totp', '/two-factor/verify-backup-code']);
const TRUST_DEVICE_PATHS = new Set([
  '/two-factor/verify-totp',
  '/two-factor/verify-backup-code',
  '/two-factor/verify-otp',
]);

/** Per-email limits, on top of Better Auth's per-IP limits. */
const PER_EMAIL_RULES: Record<string, { window: number; max: number }> = {
  '/sign-in/email': { window: 15 * 60, max: 10 },
  '/request-password-reset': { window: 60 * 60, max: 3 },
  '/send-verification-email': { window: 60 * 60, max: 3 },
  '/sign-up/email': { window: 60 * 60, max: 3 },
};

export function createAuth({ env, mailer, limiter, hasher }: CreateAuthDeps) {
  const appOrigin = new URL(env.APP_BASE_URL).origin;
  const authPerMinute = env.RATE_LIMIT_AUTH_PER_MINUTE;

  return betterAuth({
    appName: 'DPDP Platform',
    baseURL: env.BETTER_AUTH_URL,
    basePath: '/api/auth',
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [appOrigin],
    telemetry: { enabled: false },
    database: prismaAdapter(getClient('auth'), { provider: 'postgresql' }),

    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: PASSWORD_MIN_LENGTH,
      maxPasswordLength: PASSWORD_MAX_LENGTH,
      autoSignIn: false,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 60 * 60,
      // The request for an unknown address answers at once; if this waited for the SMTP server, a
      // known address would answer measurably later and the timing would tell which accounts exist.
      // So the mail goes out in the background. Better Auth swallows a failed send either way (the
      // answer is always the same neutral 200), so only the timing changes; a failure is logged here.
      sendResetPassword: async ({ user, token }) => {
        const link = `${env.APP_BASE_URL}/reset-password?token=${encodeURIComponent(token)}`;
        void mailer
          .send({
            to: user.email,
            subject: 'Reset your DPDP Platform password',
            text: `A password reset was requested for your account.\n\nReset link (valid for 1 hour): ${link}\n\nIf you did not ask for this, ignore this email.`,
          })
          .catch((error: unknown) =>
            logger.failure('password_reset_email_failed', error, { user_id: user.id }),
          );
      },
      // Runs only after a successful reset (password changed, token consumed, sessions deleted).
      // Two-factor settings are untouched, so a user with TOTP is still asked for a code at sign-in.
      onPasswordReset: async ({ user }, request) => {
        await recordPasswordReset(user.id, request, hasher);
      },
    },

    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: false,
      expiresIn: 24 * 60 * 60,
      sendVerificationEmail: async ({ user, url }) => {
        await mailer.send({
          to: user.email,
          subject: 'Verify your email for DPDP Platform',
          text: `Confirm your email address to finish creating your account.\n\nVerification link (valid for 24 hours): ${url}`,
        });
      },
    },

    session: {
      // Absolute lifetime, enforced by Better Auth on every endpoint (including /api/auth/*):
      // expiresAt = sign-in + 8 h and is never extended. The idle timeout is enforced by the
      // before-hook below and by the /api/v1 resolver (session-policy.ts).
      expiresIn: env.SESSION_MAX_AGE_SECONDS,
      disableSessionRefresh: true,
      // No cookie cache: every request reads the session row, so revocation is immediate.
      cookieCache: { enabled: false },
      additionalFields: {
        activeTenantId: { type: 'string', required: false, input: false },
        mfaVerifiedAt: { type: 'date', required: false, input: false },
      },
    },

    advanced: {
      cookiePrefix: 'dpdp',
      useSecureCookies: env.NODE_ENV === 'production',
      defaultCookieAttributes: { httpOnly: true, sameSite: 'lax' },
      database: { generateId: 'uuid' },
      // Production must sit behind a proxy that overwrites this header (see SECURITY.md).
      ipAddress: { ipAddressHeaders: ['x-forwarded-for'] },
    },

    rateLimit: {
      enabled: true,
      window: 60,
      max: 100,
      customStorage: limiter,
      customRules: {
        '/sign-in/email': { window: 60, max: authPerMinute },
        '/sign-up/email': { window: 60, max: 5 },
        '/request-password-reset': { window: 60, max: 5 },
        '/reset-password': { window: 60, max: 5 },
        '/send-verification-email': { window: 60, max: 5 },
        '/two-factor/verify-totp': { window: 60, max: 10 },
        '/two-factor/verify-backup-code': { window: 60, max: 5 },
      },
    },

    plugins: [
      twoFactor({
        issuer: 'DPDP Platform',
        skipVerificationOnEnable: false,
        accountLockout: { enabled: true, maxFailedAttempts: 5, durationSeconds: 15 * 60 },
      }),
    ],

    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // Idle timeout for /api/auth/* requests that carry a session cookie.
        const token = await ctx.getSignedCookie(
          ctx.context.authCookies.sessionToken.name,
          ctx.context.secret,
        );
        if (token) {
          const found = await ctx.context.internalAdapter.findSession(token);
          if (found) {
            const activity = sessionActivity(found.session, env);
            if (activity === 'idle_expired' || activity === 'absolute_expired') {
              // Deleted before the endpoint runs: it then sees no session (401 where required).
              await ctx.context.internalAdapter.deleteSession(token);
            } else if (activity === 'touch') {
              await ctx.context.internalAdapter.updateSession(token, { updatedAt: new Date() });
            }
          }
        }
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        if (TRUST_DEVICE_PATHS.has(ctx.path) && body.trustDevice) {
          throw new APIError('BAD_REQUEST', {
            code: 'TRUST_DEVICE_DISABLED',
            message: 'Trusted devices are disabled: a second factor is required at every sign-in.',
          });
        }
        const rule = PER_EMAIL_RULES[ctx.path];
        if (rule && typeof body.email === 'string') {
          const result = await limiter.consume(
            `email:${ctx.path}:${hasher.hashEmail(body.email)}`,
            rule,
          );
          if (!result.allowed) {
            throw new APIError('TOO_MANY_REQUESTS', {
              code: 'RATE_LIMITED',
              message: 'Too many attempts. Try again later.',
            });
          }
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (!MFA_VERIFY_PATHS.has(ctx.path)) return;
        if (ctx.context.returned instanceof Error) return;
        // Sign-in challenge and enrolment create a new session; a step-up check keeps the current one.
        const token = ctx.context.newSession?.session.token ?? ctx.context.session?.session.token;
        if (token) {
          await ctx.context.internalAdapter.updateSession(token, { mfaVerifiedAt: new Date() });
        }
      }),
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
