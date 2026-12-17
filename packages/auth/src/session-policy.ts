/**
 * Session lifetime policy, shared by the Better Auth before-hook (/api/auth/*) and the
 * /api/v1 resolver, so both layers apply the same rules.
 *
 * - Absolute: Better Auth sets expiresAt = createdAt + SESSION_MAX_AGE_SECONDS and never
 *   extends it (disableSessionRefresh). We re-check createdAt as defence in depth.
 * - Idle: last activity is sessions.updated_at, touched at most once a minute while the
 *   session is used. More than SESSION_IDLE_TIMEOUT_SECONDS without activity ends it.
 */
import type { AuthEnv } from './env.js';

export const ACTIVITY_TOUCH_INTERVAL_MS = 60_000;

export type SessionActivity = 'active' | 'touch' | 'idle_expired' | 'absolute_expired';

export interface SessionTimes {
  createdAt: Date | string;
  updatedAt: Date | string;
  expiresAt: Date | string;
}

export function sessionActivity(
  session: SessionTimes,
  env: Pick<AuthEnv, 'SESSION_MAX_AGE_SECONDS' | 'SESSION_IDLE_TIMEOUT_SECONDS'>,
  now = Date.now(),
): SessionActivity {
  const created = new Date(session.createdAt).getTime();
  const updated = new Date(session.updatedAt).getTime();
  const expires = new Date(session.expiresAt).getTime();
  if (expires <= now || now - created > env.SESSION_MAX_AGE_SECONDS * 1000)
    return 'absolute_expired';
  if (now - updated > env.SESSION_IDLE_TIMEOUT_SECONDS * 1000) return 'idle_expired';
  if (now - updated > ACTIVITY_TOUCH_INTERVAL_MS) return 'touch';
  return 'active';
}
