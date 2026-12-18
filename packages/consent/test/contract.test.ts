/**
 * Contract test: the routes @dpdp/consent serves are exactly the operations docs/openapi.yaml marks
 * `x-status: implemented` and `x-owner: D2`, with matching method, path, auth scheme and permission.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LookupHasher } from '@dpdp/crypto';
import { Redis } from 'ioredis';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createConsentRoutes } from '../src/index.js';

interface Operation {
  'x-status': string;
  'x-owner'?: string;
  tags?: string[];
  'x-permission'?: { action: string; module: string };
  security?: Record<string, string[]>[];
}
const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
const AUTH_BY_SCHEME: Record<string, string> = {
  session: 'tenant',
  apiKey: 'api_key',
  siteKey: 'site_key',
};
const spec = parse(
  readFileSync(fileURLToPath(new URL('../../../docs/openapi.yaml', import.meta.url)), 'utf8'),
) as { paths: Record<string, Partial<Record<(typeof METHODS)[number], Operation>>> };

describe('OpenAPI contract (D2 routes)', () => {
  it('serves exactly the implemented D2 operations, with matching auth and permissions', () => {
    const documented = new Map<string, Operation>();
    for (const [path, item] of Object.entries(spec.paths)) {
      for (const method of METHODS) {
        const op = item[method];
        if (
          op?.['x-status'] === 'implemented' &&
          op['x-owner'] === 'D2' &&
          !op.tags?.includes('privacy')
        ) {
          documented.set(`${method.toUpperCase()} ${path}`, op);
        }
      }
    }
    const redis = new Redis('redis://127.0.0.1:6379', { lazyConnect: true });
    const served = createConsentRoutes({ hasher: new LookupHasher(randomBytes(32)), redis });
    const keys = served.map(
      (r) => `${r.method} ${r.path.replace(/^\/api\/v1/, '').replace(/:([A-Za-z_]+)/g, '{$1}')}`,
    );
    expect([...keys].sort()).toEqual([...documented.keys()].sort());
    for (const [i, route] of served.entries()) {
      const op = documented.get(keys[i]!)!;
      const schemes = op.security?.flatMap((s) => Object.keys(s)) ?? [];
      // A route callable with a site key OR a server key is registered as 'public' and authenticates itself.
      const expectedAuth = schemes.length === 2 ? 'public' : AUTH_BY_SCHEME[schemes[0]!];
      expect(route.auth, keys[i]).toBe(expectedAuth);
      if (route.auth === 'public') expect(schemes.sort(), keys[i]).toEqual(['apiKey', 'siteKey']);
      expect(op['x-permission'], keys[i]).toEqual('permission' in route ? route.permission : null);
    }
    redis.disconnect();
  });
});
