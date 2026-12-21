/**
 * Audits and findings through the real router (session cookie, MFA, tenant resolution, route permission,
 * handler). No screens: this proves the access rules at HTTP level.
 *   - a scoped AUDITOR reads their own audit and its findings, gets 404 for an audit outside their scope,
 *     and cannot write;
 *   - a DEPARTMENT_OWNER updates a finding they own and is refused (403 out_of_scope) another owner's finding
 *     and a finding with no owner, and cannot read or list audits or findings.
 * Synthetic @example.test identities and TEST-* content only.
 */
import { expect, test } from '@playwright/test';
import { BASE_URL } from './env';
import { addMember, type Member } from './governance-helpers';

const json = () => ({ origin: BASE_URL, 'idempotency-key': crypto.randomUUID() });
const tag = Math.random().toString(16).slice(2, 8).toUpperCase();

test.describe.serial('audits and findings: auditor and department owner', () => {
  let admin: Member & { tenantId: string };
  let auditor: Member;
  let dept: Member;
  const ids = { a1: '', a2: '', f1: '', f2: '', owned: '', other: '', unowned: '' };

  async function post(path: string, data: unknown): Promise<string> {
    const r = await admin.context.request.post(path, { headers: json(), data });
    expect(r.status(), path).toBe(201);
    return ((await r.json()) as { id: string }).id;
  }
  const finding = (title: string, audit: string, owner?: string) =>
    post('/api/v1/findings', {
      title: `TEST-${title}-${tag}`,
      description: 'Synthetic finding',
      severity: 'MEDIUM',
      audit_id: audit,
      ...(owner ? { owner_user_id: owner } : {}),
    });

  test.beforeAll(async ({ browser }) => {
    admin = await addMember(browser, null, 'aud-admin', 'CLIENT_ADMIN', true);
    ids.a1 = await post('/api/v1/audits', {
      title: `TEST-Audit-One-${tag}`,
      audit_type: 'INTERNAL',
    });
    ids.a2 = await post('/api/v1/audits', {
      title: `TEST-Audit-Two-${tag}`,
      audit_type: 'INTERNAL',
    });
    auditor = await addMember(browser, admin.tenantId, 'aud-auditor', 'AUDITOR', false, {
      auditScope: ids.a1,
    });
    dept = await addMember(browser, admin.tenantId, 'aud-dept', 'DEPARTMENT_OWNER');
    ids.f1 = await finding('F1', ids.a1);
    ids.f2 = await finding('F2', ids.a2);
    ids.owned = await finding('Owned', ids.a1, dept.userId);
    ids.other = await finding('Other', ids.a1, admin.userId);
    ids.unowned = await finding('Unowned', ids.a1);
  });
  test.afterAll(async () => {
    await admin.context.close();
    await auditor.context.close();
    await dept.context.close();
  });

  test('a scoped auditor reads their own audit and its findings', async () => {
    const r = auditor.context.request;
    expect((await r.get(`/api/v1/audits/${ids.a1}`)).status()).toBe(200);
    expect((await r.get(`/api/v1/findings/${ids.f1}`)).status()).toBe(200);
    const audits = (await (await r.get('/api/v1/audits')).json()) as { data: { id: string }[] };
    expect(audits.data.map((a) => a.id)).toEqual([ids.a1]);
    const findings = (await (await r.get('/api/v1/findings')).json()) as { data: { id: string }[] };
    expect(findings.data.map((f) => f.id).sort()).toEqual(
      [ids.f1, ids.owned, ids.other, ids.unowned].sort(),
    );
    expect(findings.data.map((f) => f.id)).not.toContain(ids.f2);
  });

  test('an audit outside their scope is 404, and so is its finding', async () => {
    const r = auditor.context.request;
    for (const path of [`/api/v1/audits/${ids.a2}`, `/api/v1/findings/${ids.f2}`]) {
      const res = await r.get(path);
      expect(res.status(), path).toBe(404);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('not_found');
    }
  });

  test('an auditor cannot write anything', async () => {
    const r = auditor.context.request;
    const refused = async (res: Awaited<ReturnType<typeof r.get>>, label: string) => {
      expect(res.status(), label).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code, label).toBe(
        'role_not_permitted',
      );
    };
    await refused(
      await r.patch(`/api/v1/findings/${ids.f1}`, { headers: json(), data: { title: 'TEST-x' } }),
      'patch finding',
    );
    await refused(
      await r.post(`/api/v1/findings/${ids.f1}/retest`, {
        headers: json(),
        data: { result: 'PASSED' },
      }),
      'retest',
    );
    await refused(
      await r.post('/api/v1/findings', {
        headers: json(),
        data: { title: 'TEST-y', description: 'd', severity: 'LOW', audit_id: ids.a1 },
      }),
      'create finding',
    );
    await refused(
      await r.patch(`/api/v1/audits/${ids.a1}`, { headers: json(), data: { title: 'TEST-z' } }),
      'patch audit',
    );
  });

  test('a department owner updates a finding they own', async () => {
    const res = await dept.context.request.patch(`/api/v1/findings/${ids.owned}`, {
      headers: json(),
      data: { remediation_plan: 'TEST remediation by the owner' },
    });
    expect(res.status()).toBe(200);
  });

  test("a department owner is refused another owner's finding and a finding with no owner", async () => {
    for (const id of [ids.other, ids.unowned]) {
      const res = await dept.context.request.patch(`/api/v1/findings/${id}`, {
        headers: json(),
        data: { remediation_plan: 'TEST not mine' },
      });
      expect(res.status(), id).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('out_of_scope');
    }
  });

  test('a department owner cannot read or list audits or findings', async () => {
    const r = dept.context.request;
    for (const path of [
      '/api/v1/audits',
      `/api/v1/audits/${ids.a1}`,
      '/api/v1/findings',
      `/api/v1/findings/${ids.owned}`,
    ]) {
      const res = await r.get(path);
      expect(res.status(), path).toBe(403);
    }
  });
});
