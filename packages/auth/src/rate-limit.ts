import type { Redis } from 'ioredis';

export interface RateLimitRule {
  /** Window length in seconds. */
  window: number;
  max: number;
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfter: number | null;
}

/** Atomic fixed-window counter: INCR + EXPIRE in one Lua call, so concurrent requests cannot all pass. */
const CONSUME = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
local ttl = redis.call('TTL', KEYS[1])
if ttl < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}
`;

/**
 * Redis-backed limiter shared by every app instance. Implements Better Auth's
 * BetterAuthRateLimitStorage (`consume`) and is reused for per-email limits.
 */
export class RedisRateLimiter {
  constructor(
    private readonly redis: Redis,
    private readonly prefix = 'dpdp:rl:',
  ) {}

  async consume(key: string, rule: RateLimitRule): Promise<RateLimitResult> {
    const [count, ttl] = (await this.redis.eval(
      CONSUME,
      1,
      this.prefix + key,
      String(rule.window),
    )) as [number, number];
    return count <= rule.max
      ? { allowed: true, retryAfter: null }
      : { allowed: false, retryAfter: Math.max(1, ttl) };
  }
}
