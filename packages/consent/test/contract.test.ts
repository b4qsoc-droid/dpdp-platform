/**
 * Contract test: the routes @dpdp/consent serves are exactly the operations docs/openapi.yaml marks
 * `x-status: implemented` and `x-owner: D2`, with matching method, path, auth scheme and permission.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LookupHasher } from '@dpdp/crypto';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createConsentRoutes } from '../src/index.js';

interface Operation {
  'x-status': string;
  'x-owner'?: string;
  'x-permission'?: { action: string; module: string };
  security?: Record<string, string[]>[];
}
const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
const spec = parse(
  readFileSync(fileURLToPath(new URL('../../../docs/openapi.yaml', import.meta.url)), 'utf8'),
) as { paths: Record<string, Partial<Record<(typeof METHODS)[number], Operation>>> };

describe('OpenAPI contract (D2 routes)', () => {
  it('serves exactly the implemented D2 operations, with matching auth and permissions', () => {
    const documented = new Map<string, Operation>();
    for (const [path, item] of Object.entries(spec.paths)) {
      for (const method of METHODS) {
        const op = item[method];
        if (op?.['x-status'] === 'implemented' && op['x-owner'] === 'D2') {
          documented.set(`${method.toUpperCase()} ${path}`, op);
        }
      }
    }
    const served = createConsentRoutes({ hasher: new LookupHasher(randomBytes(32)) });
    const keys = served.map(
      (r) => `${r.method} ${r.path.replace(/^\/api\/v1/, '').replace(/:([A-Za-z]+)/g, '{$1}')}`,
    );
    expect([...keys].sort()).toEqual([...documented.keys()].sort());
    for (const [i, route] of served.entries()) {
      const op = documented.get(keys[i]!)!;
      expect(route.auth, keys[i]).toBe('tenant');
      expect(
        op.security?.flatMap((s) => Object.keys(s)),
        keys[i],
      ).toEqual(['session']);
      expect(op['x-permission'], keys[i]).toEqual('permission' in route ? route.permission : null);
    }
  });
});
