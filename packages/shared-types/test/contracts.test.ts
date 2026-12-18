import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  CASE_CREATABLE_TYPES,
  CASE_STATUSES,
  CASE_TYPES,
  EVENT_TYPES,
  EVENT_VERSIONS,
} from '../src/index.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const spec = parse(readFileSync(path.join(root, 'docs/openapi.yaml'), 'utf8')) as {
  openapi: string;
  paths: Record<string, Record<string, { operationId?: string; 'x-status'?: string }>>;
  webhooks: Record<string, unknown>;
  components: { schemas: Record<string, { enum?: string[] }> };
};
const eventsDoc = readFileSync(path.join(root, 'docs/events.md'), 'utf8');

const operations = Object.entries(spec.paths).flatMap(([p, item]) =>
  Object.entries(item).map(([method, op]) => ({ path: p, method, ...op })),
);

describe('docs/openapi.yaml', () => {
  it('is OpenAPI 3.1 and every operation has a unique operationId and an x-status', () => {
    expect(spec.openapi).toBe('3.1.0');
    const ids = operations.map((o) => o.operationId);
    expect(new Set(ids).size).toBe(ids.length);
    for (const op of operations) {
      expect(['implemented', 'planned'], `${op.method} ${op.path}`).toContain(op['x-status']);
    }
  });

  it('never takes a tenant id in a path', () => {
    for (const p of Object.keys(spec.paths)) expect(p).not.toMatch(/\{tenant(_?id)?\}/i);
  });
});

describe('event catalogue', () => {
  it('EVENT_TYPES, the EventType enum and the webhooks section list the same events', () => {
    const sorted = [...EVENT_TYPES].sort();
    expect([...(spec.components.schemas.EventType?.enum ?? [])].sort()).toEqual(sorted);
    expect(Object.keys(spec.webhooks).sort()).toEqual(sorted);
    expect(Object.keys(EVENT_VERSIONS).sort()).toEqual(sorted);
  });

  it('docs/events.md documents every event type', () => {
    for (const type of EVENT_TYPES) expect(eventsDoc, type).toContain(`\`${type}\``);
  });
});

describe('case engine contract', () => {
  const schemas = spec.components.schemas as Record<string, { enum?: string[] }>;

  it('CASE_TYPES and CASE_CREATABLE_TYPES match the OpenAPI enums', () => {
    expect([...CASE_TYPES].sort()).toEqual([...(schemas.CaseType?.enum ?? [])].sort());
    expect([...CASE_CREATABLE_TYPES].sort()).toEqual(
      [...(schemas.CaseCreatableType?.enum ?? [])].sort(),
    );
  });

  it('has a state list for every case type, and no empty or duplicate states', () => {
    expect(Object.keys(CASE_STATUSES).sort()).toEqual([...CASE_TYPES].sort());
    for (const [type, list] of Object.entries(CASE_STATUSES)) {
      expect(list.length, type).toBeGreaterThan(0);
      expect(new Set(list).size, type).toBe(list.length);
    }
  });

  it('the case migration CHECK mentions every state of every case type', () => {
    const sql = readFileSync(
      path.join(
        root,
        'packages/database/prisma/migrations/20261218130000_case_engine/migration.sql',
      ),
      'utf8',
    );
    const check = sql.slice(sql.indexOf('ck_case_status'), sql.indexOf('ck_case_counters'));
    for (const [type, list] of Object.entries(CASE_STATUSES)) {
      for (const status of list) expect(check, `${type}:${status}`).toContain(`'${status}'`);
    }
  });
});
