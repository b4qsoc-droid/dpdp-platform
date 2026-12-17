import { z } from 'zod';

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');

const AuthEnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    APP_BASE_URL: z.url(),
    BETTER_AUTH_URL: z.url(),
    BETTER_AUTH_SECRET: z.string().min(32, 'BETTER_AUTH_SECRET must be at least 32 characters'),
    /** Absolute session lifetime (blueprint: 8 h). */
    SESSION_MAX_AGE_SECONDS: z.coerce.number().int().min(300).default(28_800),
    /** Idle timeout: a session expires after this much inactivity (30 min); see session-policy.ts. */
    SESSION_IDLE_TIMEOUT_SECONDS: z.coerce.number().int().min(60).default(1_800),
    REDIS_URL: z.string().min(1),
    RATE_LIMIT_AUTH_PER_MINUTE: z.coerce.number().int().min(1).default(10),
    SMTP_HOST: z.string().min(1),
    SMTP_PORT: z.coerce.number().int().min(1),
    SMTP_SECURE: bool.default(false),
    SMTP_FROM: z.string().min(3),
    SMTP_USER: z.string().optional(),
    SMTP_PASSWORD: z.string().optional(),
    LOOKUP_HMAC_KEY: z.string().min(1),
  })
  .refine((v) => v.SESSION_IDLE_TIMEOUT_SECONDS <= v.SESSION_MAX_AGE_SECONDS, {
    path: ['SESSION_IDLE_TIMEOUT_SECONDS'],
    message: 'idle timeout must not exceed the absolute session lifetime',
  });

export type AuthEnv = z.infer<typeof AuthEnvSchema>;

export function loadAuthEnv(source: NodeJS.ProcessEnv = process.env): AuthEnv {
  const parsed = AuthEnvSchema.safeParse(source);
  if (!parsed.success) {
    // Report names only, never values.
    const fields = parsed.error.issues.map((i) => i.path.join('.')).join(', ');
    throw new Error(`Invalid auth environment: ${fields}`);
  }
  return parsed.data;
}
