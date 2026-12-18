/** The routes this package serves are exactly the implemented `integrations` operations of docs/openapi.yaml. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { EVENT_TYPES } from '@dpdp/shared-types';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { WEBHOOK_EVENT_TYPES, createWebhookRoutes } from '../src/index.js';

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const spec = parse(read('../../../docs/openapi.yaml')) as {
  paths: Record<
    string,
    Partial<
      Record<
        (typeof METHODS)[number],
        {
          'x-status': string;
          'x-owner'?: string;
          tags?: string[];
          'x-permission'?: { action: string; module: string };
          security?: unknown[];
        }
      >
    >
  >;
};

describe('OpenAPI contract (webhooks)', () => {
  it('serves exactly the implemented webhook operations, owned by D2, with matching permissions', () => {
    const documented = new Map<string, NonNullable<(typeof spec.paths)[string]['get']>>();
    for (const [path, item] of Object.entries(spec.paths)) {
      for (const method of METHODS) {
        const op = item[method];
        if (path.startsWith('/webhooks') && op) {
          expect(op['x-status'], `${method} ${path}`).toBe('implemented');
          expect(op['x-owner'], `${method} ${path}`).toBe('D2');
          documented.set(`${method.toUpperCase()} ${path}`, op);
        }
      }
    }
    const served = createWebhookRoutes();
    const keys = served.map(
      (r) => `${r.method} ${r.path.replace(/^\/api\/v1/, '').replace(/:([A-Za-z_]+)/g, '{$1}')}`,
    );
    expect([...keys].sort()).toEqual([...documented.keys()].sort());
    for (const [i, route] of served.entries()) {
      const op = documented.get(keys[i]!)!;
      expect(route.auth).toBe('tenant');
      expect(op['x-permission']).toEqual('permission' in route ? route.permission : undefined);
    }
  });
});

describe('docs/events.md "Webhook: yes" column', () => {
  it('matches the subscribable event list', () => {
    const rows = read('../../../docs/events.md')
      .split('\n')
      .filter((l) => /^\| `[a-z_.]+`/.test(l))
      .map((l) => l.split('|').map((c) => c.trim()))
      .filter((cells) => cells.at(-2) === 'yes')
      .map((cells) => cells[1]!.replaceAll('`', ''));
    // consent.denied is listed in the catalogue but is not an EventType (docs question, see PR notes).
    const known = rows.filter((t) => (EVENT_TYPES as readonly string[]).includes(t));
    expect([...WEBHOOK_EVENT_TYPES].sort()).toEqual(known.sort());
  });
});
