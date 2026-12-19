/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are dynamic JSON checked field by field */
/**
 * T11 release gate, the parts the existing suites did not already prove (see docs/RELEASE_GATES.md):
 *
 * - log redaction end to end: the one `http_request` line the web writes per request names the route
 *   TEMPLATE, never the raw path, query, body, cookies or headers, so ids, tokens, emails and passwords
 *   sent to the API never reach the log (the field-level redaction is unit-tested in packages/logging);
 * - upload validation at the edges: a type that is not allowed, a size over the limit, and stored bytes
 *   whose size differs from the declared size are all refused, and a refused object is deleted.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { OwnerClient } from '@dpdp/database/test-support';
import { createMemoryStorage, type MemoryStorage } from '@dpdp/storage';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';

// The suite runs with LOG_LEVEL=warn (vitest.config.ts) to keep output short. This file needs the info
// lines it inspects, so it raises the level before the server's logger is created on import.
vi.hoisted(() => {
  process.env.LOG_LEVEL = 'info';
});

const { loadAuthEnv } = await import('../src/env.js');
const { createAuthServer } = await import('../src/server.js');
const { Browser, PASSWORD, ownerClient, uniqueEmail } = await import('./support/helpers.js');
const { call, harness } = await import('./support/tenants.js');
type AuthServer = Awaited<ReturnType<typeof createAuthServer>>;

let server: AuthServer;
let owner: OwnerClient;
let storage: MemoryStorage;
const h = harness(
  () => server,
  () => owner,
);
let planId: string;

beforeAll(async () => {
  owner = ownerClient();
  storage = createMemoryStorage();
  const env = loadAuthEnv({ ...process.env, NODE_ENV: 'test', REDIS_URL: inject('redisUrl') });
  server = createAuthServer({ env, storage });
  planId = (await h.plan(h.allModules())).id;
});

afterAll(async () => {
  await server.close();
  await owner.$disconnect();
});

/** Captures what the process writes to stdout while `fn` runs. */
async function stdoutDuring(fn: () => Promise<void>): Promise<string[]> {
  const lines: string[] = [];
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: any) => {
    lines.push(...String(chunk).split('\n').filter(Boolean));
    return true;
  });
  try {
    await fn();
  } finally {
    spy.mockRestore();
  }
  return lines;
}

describe('T11: request logs carry the route template, never what was sent', () => {
  it('ids in the path, tokens and emails in the query and body, passwords, cookies and keys stay out of the log', async () => {
    const ws = await h.workspace(planId);
    const email = uniqueEmail('t11-log');
    const objectId = randomUUID();
    const token = randomBytes(32).toString('base64url');
    const apiKey = `dpdp_live_${'a'.repeat(16)}_${'b'.repeat(64)}`;
    const cookie = [...ws.admin.browser.cookies.values()][0]!;
    const fresh = new Browser(server);

    const lines = await stdoutDuring(async () => {
      await call(ws.admin, 'GET', `/api/v1/documents/${objectId}?email=${email}&token=${token}`);
      await call(ws.admin, 'POST', '/api/v1/invitations/accept', { token });
      await call(ws.admin, 'POST', '/api/v1/users/invite', { email, role: 'AUDITOR' });
      await fresh.json('/api/auth/sign-in/email', { body: { email, password: PASSWORD } });
      await new Browser(server).json('/api/v1/me', {
        headers: { authorization: `Bearer ${apiKey}`, 'x-site-key': `sk_${'c'.repeat(24)}` },
      });
    });

    const requests = lines.filter((l) => l.includes('"event":"http_request"'));
    expect(requests.length).toBeGreaterThanOrEqual(5);
    const parsed = requests.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(parsed.map((p) => p.route)).toEqual(
      expect.arrayContaining([
        '/api/v1/documents/:id',
        '/api/v1/invitations/accept',
        '/api/v1/users/invite',
        '/api/auth/*',
        '/api/v1/me',
      ]),
    );
    for (const p of parsed) {
      expect(Object.keys(p).sort()).toEqual(
        expect.arrayContaining(['duration_ms', 'method', 'request_id', 'route', 'status']),
      );
    }
    const everything = lines.join('\n');
    for (const secret of [
      objectId,
      email,
      email.split('@')[0]!,
      token,
      PASSWORD,
      apiKey,
      cookie,
      decodeURIComponent(cookie),
      'sk_ccccc',
      ws.tenantId,
    ]) {
      expect(everything, `log contains ${secret.slice(0, 12)}…`).not.toContain(secret);
    }
  });
});

describe('T11: upload validation at the edges', () => {
  const upload = (ws: Awaited<ReturnType<typeof h.workspace>>, file: Record<string, unknown>) =>
    call(ws.admin, 'POST', '/api/v1/documents/uploads', {
      title: 'TEST upload validation',
      document_type: 'TEST_TYPE',
      file: {
        file_name: 'test-file.pdf',
        content_type: 'application/pdf',
        size_bytes: 10,
        ...file,
      },
    });

  it('a type that is not on the allow list, and a size over 20 MiB, are refused before anything is stored', async () => {
    const ws = await h.workspace(planId);
    for (const file of [
      { content_type: 'text/html', file_name: 'page.html' },
      { content_type: 'application/x-msdownload', file_name: 'tool.exe' },
      { content_type: 'image/svg+xml', file_name: 'image.svg' },
      { size_bytes: 20 * 1024 * 1024 + 1 },
      { size_bytes: 0 },
    ]) {
      const r = await upload(ws, file);
      expect([r.status, r.body.error?.code], JSON.stringify(file)).toEqual([400, 'invalid_body']);
    }
    expect(await owner.document.count({ where: { tenantId: ws.tenantId } })).toBe(0);
    expect(await owner.fileObject.count({ where: { tenantId: ws.tenantId } })).toBe(0);
  });

  it('stored bytes whose size differs from the declared size are refused (422) and deleted', async () => {
    const ws = await h.workspace(planId);
    const pdf = new TextEncoder().encode('%PDF-1.7\n% synthetic test file\n%%EOF\n');
    const r = await upload(ws, { size_bytes: pdf.byteLength + 5 });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const version = await owner.documentVersion.findFirstOrThrow({
      where: { documentId: r.body.document.id, version: 1 },
      include: { fileObject: true },
    });
    const ref = { bucket: version.fileObject!.bucket, key: version.fileObject!.objectKey };
    storage.seed(ref, pdf);
    const done = await call(
      ws.admin,
      'POST',
      `/api/v1/documents/${r.body.document.id}/versions/1/upload-complete`,
    );
    expect([done.status, done.body.error?.code]).toEqual([422, 'file_type_mismatch']);
    expect(storage.read(ref)).toBeNull();
    expect(
      (await owner.fileObject.findUniqueOrThrow({ where: { id: version.fileObject!.id } }))
        .scanStatus,
    ).toBe('PENDING');
  });
});
