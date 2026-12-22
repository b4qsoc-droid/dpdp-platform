/** The routes @dpdp/privacy serves are exactly the implemented D2 operations tagged `privacy`. */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LookupHasher } from '@dpdp/crypto';
import { Redis } from 'ioredis';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createPrivacyRoutes } from '../src/index.js';

interface Operation {
  'x-status': string;
  'x-owner'?: string;
  tags?: string[];
  'x-permission'?: { action: string; module: string };
  security?: Record<string, string[]>[];
}
const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
const spec = parse(
  readFileSync(fileURLToPath(new URL('../../../docs/openapi.yaml', import.meta.url)), 'utf8'),
) as { paths: Record<string, Partial<Record<(typeof METHODS)[number], Operation>>> };

describe('OpenAPI contract (privacy routes)', () => {
  it('serves exactly the implemented privacy operations, with matching auth and permissions', () => {
    const documented = new Map<string, Operation>();
    for (const [path, item] of Object.entries(spec.paths)) {
      for (const method of METHODS) {
        const op = item[method];
        if (op?.['x-status'] === 'implemented' && op.tags?.includes('privacy')) {
          documented.set(`${method.toUpperCase()} ${path}`, op);
        }
      }
    }
    const redis = new Redis('redis://127.0.0.1:6379', { lazyConnect: true });
    const served = createPrivacyRoutes({
      hasher: new LookupHasher(randomBytes(32)),
      mailer: { send: async () => undefined },
      redis,
    });
    const keys = served.map(
      (r) => `${r.method} ${r.path.replace(/^\/api\/v1/, '').replace(/:([A-Za-z_]+)/g, '{$1}')}`,
    );
    expect([...keys].sort()).toEqual([...documented.keys()].sort());
    for (const [i, route] of served.entries()) {
      const op = documented.get(keys[i]!)!;
      const open = (op.security ?? []).length === 0;
      expect(route.auth, keys[i]).toBe(open ? 'public' : 'tenant');
      expect(op['x-permission'], keys[i]).toEqual(
        'permission' in route ? route.permission : undefined,
      );
    }
    redis.disconnect();
  });
});
