/**
 * Governance, denied access. Tenant A owns an asset, a RoPA record and evidence. A department owner
 * of tenant A, and a client admin of tenant B, try to read or change them. The API is the control:
 * every refusal is checked at the API, and the screens are checked to show nothing of tenant A.
 * Synthetic @example.test identities and TEST-* content only.
 */
import { BASE_URL } from './env';
import { expect, test } from '@playwright/test';
import { addMember, seedPurpose, type Member } from './governance-helpers';
import { ownerDb } from './helpers';

const json = { origin: BASE_URL };
const tag = Math.random().toString(16).slice(2, 8).toUpperCase();

test.describe.serial('governance denied access', () => {
  let tenantA = '';
  let adminA: Member;
  let ownerOfDept: Member;
  let adminB: Member;
  let assetId = '';
  let ropaId = '';
  let evidenceId = '';

  test.beforeAll(async ({ browser }) => {
    const a = await addMember(browser, null, 'deny-admin-a', 'CLIENT_ADMIN', true);
    adminA = a;
    tenantA = a.tenantId;
    ownerOfDept = await addMember(browser, tenantA, 'deny-dept-owner', 'DEPARTMENT_OWNER');
    adminB = await addMember(browser, null, 'deny-admin-b', 'CLIENT_ADMIN', true);
    const purpose = await seedPurpose(tenantA);

    const asset = await a.context.request.post('/api/v1/data-assets', {
      headers: { ...json, 'idempotency-key': crypto.randomUUID() },
      data: { name: `TEST-Secret-Asset-${tag}`, asset_type: 'DATABASE' },
    });
    expect(asset.status()).toBe(201);
    assetId = ((await asset.json()) as { id: string }).id;
    const ropa = await a.context.request.post('/api/v1/ropa', {
      headers: { ...json, 'idempotency-key': crypto.randomUUID() },
      data: {
        name: `TEST-Secret-Ropa-${tag}`,
        purpose_id: purpose.id,
        lawful_ground: 'CONSENT',
        data_asset_ids: [assetId],
      },
    });
    expect(ropa.status()).toBe(201);
    ropaId = ((await ropa.json()) as { id: string }).id;
    const evidence = await a.context.request.post('/api/v1/evidence', {
      headers: { ...json, 'idempotency-key': crypto.randomUUID() },
      data: {
        title: `TEST-Secret-Evidence-${tag}`,
        evidence_type: 'ATTESTATION',
        source: 'Synthetic',
        collected_at: new Date().toISOString(),
      },
    });
    expect(evidence.status()).toBe(201);
    evidenceId = ((await evidence.json()) as { id: string }).id;
  });
  test.afterAll(async () => {
    await adminA.context.close();
    await ownerOfDept.context.close();
    await adminB.context.close();
  });

  test('a client admin of another workspace gets 404 for every object and sees none in lists', async () => {
    const b = adminB.context.request;
    for (const path of [
      `/api/v1/data-assets/${assetId}`,
      `/api/v1/ropa/${ropaId}`,
      `/api/v1/evidence/${evidenceId}`,
      `/api/v1/evidence/${evidenceId}/download`,
    ]) {
      expect((await b.get(path)).status(), path).toBe(404);
    }
    expect(
      (
        await b.patch(`/api/v1/data-assets/${assetId}`, {
          headers: json,
          data: { name: 'Hijacked' },
        })
      ).status(),
    ).toBe(404);
    expect(
      (
        await b.patch(`/api/v1/ropa/${ropaId}`, { headers: json, data: { name: 'Hijacked' } })
      ).status(),
    ).toBe(404);
    const review = await b.post(`/api/v1/evidence/${evidenceId}/review`, {
      headers: json,
      data: { decision: 'APPROVED', rationale: 'Synthetic: cross-tenant attempt.' },
    });
    expect(review.status()).toBe(404);
    for (const path of ['/api/v1/data-assets', '/api/v1/ropa', '/api/v1/evidence']) {
      const list = (await (await b.get(path)).json()) as { data: unknown[] };
      expect(list.data, path).toHaveLength(0);
    }
    // A tenant id in the request body or query is never used: the session decides.
    const asB = await b.get(`/api/v1/data-assets?tenant_id=${tenantA}`);
    expect(((await asB.json()) as { data: unknown[] }).data).toHaveLength(0);
    // Nothing of A was changed.
    const stored = await ownerDb().dataAsset.findUniqueOrThrow({ where: { id: assetId } });
    expect(stored.name).toBe(`TEST-Secret-Asset-${tag}`);
  });

  test("the other workspace's screens show nothing of tenant A", async () => {
    const page = await adminB.context.newPage();
    for (const path of [
      '/governance/inventory',
      '/governance/ropa',
      '/governance/evidence',
      '/governance/evidence/review',
    ]) {
      await page.goto(path);
      await expect(page.getByText(/TEST-Secret/)).toHaveCount(0);
    }
    await page.goto(`/governance/inventory/${assetId}`);
    await expect(page.getByText(/TEST-Secret/)).toHaveCount(0);
    await expect(page.getByText(/could not be found|not found|404/i).first()).toBeVisible();
    await page.close();
  });

  test("a department owner cannot list, read, change or approve tenant A's objects", async () => {
    const d = ownerOfDept.context.request;
    // Lists carry no owner/department filter, so the router refuses them for this role.
    for (const path of [
      '/api/v1/data-assets',
      '/api/v1/ropa',
      '/api/v1/evidence',
      '/api/v1/ropa/export',
    ]) {
      expect((await d.get(path)).status(), path).toBe(403);
    }
    const review = await d.post(`/api/v1/evidence/${evidenceId}/review`, {
      headers: json,
      data: { decision: 'APPROVED', rationale: 'Synthetic: department owners cannot approve.' },
    });
    expect(review.status()).toBe(403);
    expect((await d.get(`/api/v1/data-assets/${assetId}`)).status()).toBe(403);
    const patch = await d.patch(`/api/v1/data-assets/${assetId}`, {
      headers: json,
      data: { name: 'Hijacked' },
    });
    expect(patch.status()).toBe(403);
    const stored = await ownerDb().dataAsset.findUniqueOrThrow({ where: { id: assetId } });
    expect(stored.name).toBe(`TEST-Secret-Asset-${tag}`);
    const evidence = await ownerDb().evidence.findUniqueOrThrow({ where: { id: evidenceId } });
    expect(evidence.status).toBe('SUBMITTED');
  });

  test('a department owner has no Governance menu item, and the pages say access is denied', async () => {
    const page = await ownerOfDept.context.newPage();
    await page.goto('/workspace');
    await expect(
      page.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: 'Governance' }),
    ).toHaveCount(0);
    for (const path of [
      '/governance/inventory',
      '/governance/ropa',
      '/governance/evidence',
      '/governance/evidence/review',
    ]) {
      await page.goto(path);
      await expect(page.getByTestId('access-denied')).toBeVisible();
      await expect(page.getByText(/TEST-Secret/)).toHaveCount(0);
    }
    await page.close();
  });

  test('without a session the API answers 401 and the pages send you to sign in', async ({
    browser,
  }) => {
    const anon = await browser.newContext({ baseURL: BASE_URL });
    expect((await anon.request.get('/api/v1/data-assets')).status()).toBe(401);
    expect((await anon.request.get(`/api/v1/evidence/${evidenceId}`)).status()).toBe(401);
    const page = await anon.newPage();
    await page.goto('/governance/inventory');
    await expect(page).toHaveURL(/\/sign-in/);
    await anon.close();
  });
});
