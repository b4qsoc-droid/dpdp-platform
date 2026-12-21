/**
 * Contract test: the M17 routes served by createGovernanceRoutes({ storage: () => createMemoryStorage() }) match the data-assets
 * operations in docs/openapi.yaml (method, path, permission), in both directions.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createGovernanceRoutes } from '../src/routes.js';
import { createMemoryStorage } from './support/memory-storage.js';

interface Op {
  operationId: string;
  'x-owner'?: string;
  'x-permission'?: { action: string; module: string };
  parameters?: { $ref?: string }[];
  responses: Record<string, unknown>;
}
const spec = parse(
  readFileSync(fileURLToPath(new URL('../../../docs/openapi.yaml', import.meta.url)), 'utf8'),
) as { paths: Record<string, Record<string, Op>> };

const PREFIXES = [
  '/data-assets',
  '/classifications',
  '/ropa',
  '/recipients',
  '/evidence',
  '/retention',
  '/legal-holds',
  '/vendors',
  '/risks',
  '/dpias',
  '/erasure',
  '/incidents',
  '/audits',
  '/findings',
  '/data-flows',
];
// Starting an upload only reserves a quarantine slot: a retry is harmless and a replayed signed URL would be stale.
const NO_IDEMPOTENCY = new Set(['POST /api/v1/evidence/uploads']);
const METHODS = ['get', 'post', 'patch', 'put', 'delete'];
const documented = new Map<string, Op>();
for (const [path, item] of Object.entries(spec.paths)) {
  if (!PREFIXES.some((p) => path === p || path.startsWith(`${p}/`))) continue;
  for (const m of METHODS) {
    const op = item[m];
    if (op) documented.set(`${m.toUpperCase()} /api/v1${path.replace(/\{(\w+)\}/g, ':$1')}`, op);
  }
}

describe('docs/openapi.yaml vs governance routes', () => {
  const routes = createGovernanceRoutes({ storage: () => createMemoryStorage() });

  it('documents exactly the routes that are served', () => {
    expect([...documented.keys()].sort()).toEqual(
      routes.map((r) => `${r.method} ${r.path}`).sort(),
    );
  });

  it('matches the declared permission on every operation', () => {
    for (const r of routes) {
      const op = documented.get(`${r.method} ${r.path}`);
      expect(op?.['x-owner'], r.path).toBe('D3');
      expect(op?.['x-permission'], `${r.method} ${r.path}`).toEqual(
        'permission' in r ? r.permission : undefined,
      );
    }
  });

  it('requires an Idempotency-Key on every create and import', () => {
    for (const [key, op] of documented) {
      // Creations only. A transition (POST /x/{id}/transitions) is a guarded state change.
      if (!key.startsWith('POST') || key.includes(':id') || NO_IDEMPOTENCY.has(key)) continue;
      const refs = (op.parameters ?? []).map((p) => p.$ref);
      expect(refs, key).toContain('#/components/parameters/IdempotencyKey');
    }
  });

  it('documents the denied and not-found answers', () => {
    for (const [key, op] of documented) {
      expect(Object.keys(op.responses), key).toEqual(expect.arrayContaining(['401', '403']));
      if (key.includes(':id')) expect(Object.keys(op.responses), key).toContain('404');
    }
  });
});
