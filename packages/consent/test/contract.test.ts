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
          !op.tags?.includes('privacy') &&
          // Served by @dpdp/webhooks (its own contract test).
          !op.tags?.includes('integrations')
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
    // A route callable with a site key OR a server key is served as two routes (site_key + api_key)
    // with the same method and path; the router picks one by the X-Site-Key header.
    expect([...new Set(keys)].sort()).toEqual([...documented.keys()].sort());
    for (const [i, route] of served.entries()) {
      const op = documented.get(keys[i]!)!;
      const schemes = op.security?.flatMap((s) => Object.keys(s)) ?? [];
      const sameKey = served.filter((_, j) => keys[j] === keys[i]);
      const expectedAuths = schemes.map((s) => AUTH_BY_SCHEME[s]!).sort();
      expect(sameKey.map((r) => r.auth).sort(), keys[i]).toEqual(expectedAuths);
      expect(route.auth, keys[i]).not.toBe('public');
      // x-permission documents the server key's permission; a site-key variant may need another
      // router-level one (withdraw: canWithdrawConsent is the real gate).
      if (route.auth !== 'site_key' || schemes.length === 1) {
        // essentialRights is a router flag (stay open while suspended), not part of the documented grant.
        const { action, module } = 'permission' in route ? route.permission : ({} as never);
        expect(op['x-permission'], keys[i]).toEqual({ action, module });
      }
    }
    redis.disconnect();
  });
});
