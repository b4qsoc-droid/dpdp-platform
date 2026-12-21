/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are dynamic JSON checked field by field */
/**
 * A scoped auditor and the audit id in the path: with scopes on audits A and B, both are readable and
 * audit C does not exist for them. Synthetic data only.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OwnerClient } from '@dpdp/database/test-support';
import type { AuthServer } from '../src/server.js';
import { createTestServer, ownerClient } from './support/helpers.js';
import { code, harness, type Actor, type Workspace } from './support/tenants.js';

let server: AuthServer;
let owner: OwnerClient;
const h = harness(
  () => server,
  () => owner,
);
let ws: Workspace;
let auditor: Actor;
const audits: Record<'a' | 'b' | 'c', { id: string; finding: string }> = {} as never;

async function post(path: string, body: unknown): Promise<string> {
  const res = await ws.admin.browser.json<{ id: string }>(path, {
    method: 'POST',
    body,
    headers: { 'idempotency-key': `auditor-test-${crypto.randomUUID()}` },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id;
}

beforeAll(async () => {
  owner = ownerClient();
  server = createTestServer();
  ws = await h.workspace((await h.plan(h.allModules())).id);
  for (const name of ['a', 'b', 'c'] as const) {
    const id = await post('/api/v1/audits', {
      title: `TEST audit ${name}`,
      audit_type: 'INTERNAL',
    });
    const finding = await post('/api/v1/findings', {
      title: `TEST finding ${name}`,
      description: 'Synthetic.',
      severity: 'LOW',
      audit_id: id,
    });
    audits[name] = { id, finding };
  }
  auditor = await ws.as('AUDITOR', { auditScope: audits.a.id });
  const membership = await owner.membership.findFirstOrThrow({
    where: { tenantId: ws.tenantId, userId: auditor.userId },
  });
  await owner.membershipScope.create({
    data: {
      tenantId: ws.tenantId,
      membershipId: membership.id,
      scopeType: 'AUDIT',
      scopeValue: audits.b.id,
    },
  });
});

afterAll(async () => {
  await server.close();
  await owner.$disconnect();
});

const get = async (path: string) => {
  const res = await auditor.browser.json(path);
  return { status: res.status, body: res.body as any };
};

describe('an auditor scoped to audits A and B', () => {
  it('reads both audits and their findings', async () => {
    for (const { id, finding } of [audits.a, audits.b]) {
      expect((await get(`/api/v1/audits/${id}`)).status).toBe(200);
      expect((await get(`/api/v1/findings/${finding}`)).status).toBe(200);
    }
    const list = await get('/api/v1/audits');
    expect(list.body.data.map((x: { id: string }) => x.id).sort()).toEqual(
      [audits.a.id, audits.b.id].sort(),
    );
  });

  it('gets 404 for audit C and its finding', async () => {
    for (const path of [`/api/v1/audits/${audits.c.id}`, `/api/v1/findings/${audits.c.finding}`]) {
      const res = await get(path);
      expect([res.status, code(res)], path).toEqual([404, 'not_found']);
    }
  });
});
