/**
 * Readiness (GET /api/ready): real Postgres (as dpdp_app) and real Redis, with the object store as a
 * fake whose probe we control. A failing dependency is named; nothing else is disclosed.
 */
import { createMemoryStorage } from '@dpdp/storage';
import { Redis } from 'ioredis';
import { inject } from 'vitest';
import { afterAll, describe, expect, it } from 'vitest';
import { loadAuthEnv } from '../src/env.js';
import { checkReadiness } from '../src/health.js';
import { createAuthServer, type AuthServer } from '../src/server.js';

const env = () => loadAuthEnv({ ...process.env, NODE_ENV: 'test', REDIS_URL: inject('redisUrl') });
const servers: AuthServer[] = [];
const extraClients: Redis[] = [];

afterAll(async () => {
  await Promise.all(servers.map((s) => s.close()));
  extraClients.forEach((r) => r.disconnect());
});

const SENSITIVE =
  /secret|password|postgres|redis:\/\/|s3\.internal|\.internal|127\.0\.0\.1|localhost|ECONN|stack|version/i;

describe('readiness', () => {
  it('is ready when the database, Redis and the object store answer', async () => {
    const server = createAuthServer({ env: env(), storage: createMemoryStorage() });
    servers.push(server);
    const report = await server.ready();
    expect(report).toEqual({
      status: 'ready',
      checks: { database: 'ok', redis: 'ok', object_store: 'ok' },
      failed: [],
    });
  });

  it('names the object store when only it fails, and discloses nothing about why', async () => {
    const storage = createMemoryStorage();
    storage.ping = () =>
      Promise.reject(
        new Error('getaddrinfo ENOTFOUND s3.internal.example.test (access key AKIA-synthetic)'),
      );
    const server = createAuthServer({ env: env(), storage });
    servers.push(server);
    const report = await server.ready();
    expect(report.status).toBe('unavailable');
    expect(report.checks).toEqual({ database: 'ok', redis: 'ok', object_store: 'fail' });
    expect(report.failed).toEqual(['object_store']);
    expect(JSON.stringify(report)).not.toMatch(SENSITIVE);
  });

  it('names Redis when it is unreachable', async () => {
    const dead = new Redis('redis://127.0.0.1:1', {
      lazyConnect: true,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
    });
    extraClients.push(dead);
    const server = createAuthServer({ env: env(), redis: dead, storage: createMemoryStorage() });
    servers.push(server);
    const report = await server.ready();
    expect(report.checks).toEqual({ database: 'ok', redis: 'fail', object_store: 'ok' });
    expect(report.failed).toEqual(['redis']);
    expect(JSON.stringify(report)).not.toMatch(SENSITIVE);
  });
});

describe('checkReadiness', () => {
  const ok = () => Promise.resolve();

  it('names the database when its probe throws', async () => {
    const report = await checkReadiness({
      database: () =>
        Promise.reject(new Error('password authentication failed for user "dpdp_app"')),
      redis: ok,
      object_store: ok,
    });
    expect(report.failed).toEqual(['database']);
    expect(JSON.stringify(report)).not.toMatch(SENSITIVE);
  });

  it('fails a probe that never answers, within the time limit', async () => {
    const started = Date.now();
    const report = await checkReadiness(
      { database: ok, redis: () => new Promise(() => undefined), object_store: ok },
      { timeoutMs: 80 },
    );
    expect(report.failed).toEqual(['redis']);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('reports every failed dependency', async () => {
    const fail = () => Promise.reject(new Error('x'));
    const report = await checkReadiness({ database: fail, redis: fail, object_store: fail });
    expect(report).toEqual({
      status: 'unavailable',
      checks: { database: 'fail', redis: 'fail', object_store: 'fail' },
      failed: ['database', 'redis', 'object_store'],
    });
  });
});
