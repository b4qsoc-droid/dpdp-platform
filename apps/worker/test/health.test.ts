/** The worker's /health (liveness, no dependencies) and /ready (database, Redis, object store). */
import { pingDatabase } from '@dpdp/database';
import { Redis } from 'ioredis';
import { inject } from 'vitest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkWorkerReadiness, startHealthServer } from '../src/health.js';

let redis: Redis;
let health: Awaited<ReturnType<typeof startHealthServer>>;
let failing = false;

beforeAll(async () => {
  redis = new Redis(inject('redisUrl'), { maxRetriesPerRequest: 1 });
  health = await startHealthServer({
    port: 0,
    host: '127.0.0.1',
    probes: {
      database: () => pingDatabase(),
      redis: () => redis.ping(),
      object_store: () =>
        failing
          ? Promise.reject(new Error('endpoint s3.internal.example.test refused'))
          : Promise.resolve(),
    },
  });
});
afterAll(async () => {
  await health.close();
  redis.disconnect();
});

const get = async (path: string, method = 'GET') => {
  const res = await fetch(`http://127.0.0.1:${health.port}${path}`, { method });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

describe('worker health endpoints', () => {
  it('/health answers ok without touching any dependency', async () => {
    failing = true;
    expect(await get('/health')).toEqual({ status: 200, body: { status: 'ok' } });
    failing = false;
  });

  it('/ready is 200 when the database, Redis and the object store answer', async () => {
    const { status, body } = await get('/ready');
    expect(status).toBe(200);
    expect(body).toEqual({
      status: 'ready',
      checks: { database: 'ok', redis: 'ok', object_store: 'ok' },
      failed: [],
    });
  });

  it('/ready is 503 and names the failed dependency, with no detail', async () => {
    failing = true;
    const { status, body } = await get('/ready');
    failing = false;
    expect(status).toBe(503);
    expect(body).toMatchObject({ status: 'unavailable', failed: ['object_store'] });
    expect(JSON.stringify(body)).not.toMatch(/internal|refused|endpoint|s3\./i);
  });

  it('serves nothing else and takes no other method', async () => {
    expect((await get('/metrics')).status).toBe(404);
    expect((await get('/health', 'POST')).status).toBe(405);
  });

  it('a probe that never answers fails within the time limit', async () => {
    const started = Date.now();
    const report = await checkWorkerReadiness({ redis: () => new Promise(() => undefined) }, 80);
    expect(report).toMatchObject({ status: 'unavailable', failed: ['redis'] });
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
