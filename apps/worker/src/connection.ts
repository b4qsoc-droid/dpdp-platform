import type { ConnectionOptions } from 'bullmq';

/** BullMQ gets connection OPTIONS (not a client), so it owns and closes its own Redis connections. */
export function redisConnection(redisUrl: string): ConnectionOptions {
  const url = new URL(redisUrl);
  const db = url.pathname.length > 1 ? Number(url.pathname.slice(1)) : 0;
  return {
    host: url.hostname,
    port: url.port ? Number(url.port) : 6379,
    ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
    ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
    db: Number.isInteger(db) ? db : 0,
    maxRetriesPerRequest: null,
  };
}
