/**
 * Contract test: every operation docs/openapi.yaml marks `x-status: implemented` is served by the
 * router with the same method, path, authentication scheme and permission, and nothing the router
 * serves is missing from the contract.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import type { AuthServer } from '../src/server.js';
import { createTestServer } from './support/helpers.js';

interface Operation {
  operationId: string;
  'x-status': 'implemented' | 'planned';
  'x-owner'?: string;
  /** `web-route`: a Next.js route handler outside the REST router (health and readiness). */
  'x-served-by'?: 'web-route';
  'x-permission'?: { action: string; module: string };
  'x-platform-permission'?: string;
  security?: Record<string, string[]>[];
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
const SCHEME_BY_AUTH: Record<string, string | null> = {
  public: null,
  session: 'session',
  tenant: 'session',
  platform: 'session',
  api_key: 'apiKey',
  site_key: 'siteKey',
};

const spec = parse(
  readFileSync(fileURLToPath(new URL('../../../docs/openapi.yaml', import.meta.url)), 'utf8'),
) as { paths: Record<string, Partial<Record<(typeof METHODS)[number], Operation>>> };

function implementedOperations() {
  const out = new Map<string, Operation>();
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const method of METHODS) {
      const op = item[method];
      // Routes owned by D2 are served by @dpdp/consent and checked by its own contract test.
      if (
        op?.['x-status'] === 'implemented' &&
        op['x-owner'] !== 'D2' &&
        op['x-served-by'] === undefined
      )
        out.set(`${method.toUpperCase()} ${path}`, op);
    }
  }
  return out;
}

let server: AuthServer;

beforeAll(() => {
  server = createTestServer();
});

afterAll(async () => {
  await server.close();
});

describe('OpenAPI contract', () => {
  it('lists exactly the routes the router serves, with matching auth and permissions', () => {
    const documented = implementedOperations();
    const served = server.routes;
    const servedKeys = served.map(
      (r) => `${r.method} ${r.path.replace(/^\/api\/v1/, '').replace(/:([A-Za-z]+)/g, '{$1}')}`,
    );
    expect([...servedKeys].sort()).toEqual([...documented.keys()].sort());

    for (const [i, route] of served.entries()) {
      const op = documented.get(servedKeys[i]!)!;
      const scheme = SCHEME_BY_AUTH[route.auth];
      const schemes = (op.security ?? []).flatMap((s) => Object.keys(s));
      if (scheme === null) expect(schemes, servedKeys[i]).toEqual([]);
      else expect(schemes, servedKeys[i]).toEqual([scheme]);

      expect(op['x-permission'], servedKeys[i]).toEqual(
        'permission' in route ? route.permission : undefined,
      );
      expect(op['x-platform-permission'], servedKeys[i]).toEqual(
        'platformPermission' in route ? route.platformPermission : undefined,
      );
    }
  });

  it('every operation served by a Next.js route handler has its route file, and needs no authentication', () => {
    const spec = parse(
      readFileSync(fileURLToPath(new URL('../../../docs/openapi.yaml', import.meta.url)), 'utf8'),
    ) as { paths: Record<string, Partial<Record<(typeof METHODS)[number], Operation>>> };
    const webRoutes: string[] = [];
    for (const [path, item] of Object.entries(spec.paths)) {
      for (const method of METHODS) {
        const op = item[method];
        if (op?.['x-served-by'] !== 'web-route') continue;
        webRoutes.push(`${method.toUpperCase()} ${path}`);
        expect(op['x-status'], path).toBe('implemented');
        expect(op.security, path).toEqual([]);
        const file = fileURLToPath(
          new URL(`../../../apps/web/src/app/api${path}/route.ts`, import.meta.url),
        );
        expect(existsSync(file), `missing route file for ${path}`).toBe(true);
        expect(readFileSync(file, 'utf8')).toMatch(
          new RegExp(`export (async )?function ${method.toUpperCase()}\\b`),
        );
      }
    }
    expect(webRoutes.sort()).toEqual(['GET /health', 'GET /ready']);
  });
});
