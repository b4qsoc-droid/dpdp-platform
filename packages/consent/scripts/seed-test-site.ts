/**
 * Seeds SYNTHETIC data for examples/test-site into the LOCAL development database:
 * tenant, application (DEVELOPMENT, fixed public site key), verified domain "localhost", two
 * consent purposes, a published notice, cookie categories with trackers, and a server API key.
 *
 *   pnpm --filter @dpdp/consent seed:test-site
 *
 * Writes through the owner role (local Docker only; refuses a non-local database host). Safe to run
 * again: an existing seeded application is reused and only a fresh server key is issued.
 * Names use reserved example.test domains; nothing here is real data.
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { EnvelopeCipher, LocalKeyProvider, LookupHasher, generateApiKey } from '@dpdp/crypto';
import {
  createOwnerClient,
  loadRootEnv,
  seedMembership,
  seedSubscription,
  seedTenant,
  seedUser,
  type OwnerClient,
} from '@dpdp/database/test-support';
import { noticeContentHash } from '../src/notice-content.js';
import { SUBJECT_SECRET_CONTEXT } from '../src/subject-token.js';

/** Public identifier, not a secret. Fixed so examples/test-site/index.html can hard-code it. */
const TEST_SITE_KEY = 'sk_testsite_example_0001';
const HOSTNAME = 'localhost';
const SITE_PORT = Number(process.env.TEST_SITE_PORT ?? 4010); // same variable as test-site-server.ts
const SEED_FILE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../examples/test-site/.seed.json',
);

const NOTICE_CONTENT = {
  sections: [
    {
      heading: 'About this synthetic test site',
      paragraphs: [
        'This notice belongs to a synthetic site used to test the consent SDK. It is not a legal notice.',
        'Statistics cookies count visits. Marketing scripts measure a fake advertising pixel.',
      ],
      links: [
        { label: 'Withdraw consent', href: '/privacy/withdraw', kind: 'WITHDRAWAL' },
        { label: 'Your rights', href: 'https://www.example.test/rights', kind: 'RIGHTS' },
      ],
    },
  ],
};

async function main() {
  loadRootEnv();
  const ownerUrl = process.env.DATABASE_MIGRATION_URL;
  if (!ownerUrl) throw new Error('DATABASE_MIGRATION_URL is not set (run pnpm setup:env)');
  const host = new URL(ownerUrl).hostname;
  if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) {
    throw new Error(`Refusing to seed a non-local database (${host})`);
  }
  const owner = createOwnerClient(ownerUrl);
  try {
    const app = await owner.application.findUnique({ where: { siteKey: TEST_SITE_KEY } });
    // One transaction: a failure leaves nothing half-seeded.
    const target =
      app ??
      (await owner.$transaction((tx) => createAll(tx as unknown as OwnerClient), {
        timeout: 60_000,
      }));
    // A reused site may have been seeded on another TEST_SITE_PORT: keep the script patterns in step.
    for (const [name, file] of [
      ['Fake analytics script', 'fake-analytics.js'],
      ['Fake marketing pixel', 'fake-pixel.js'],
    ] as const) {
      await owner.tracker.updateMany({
        where: { applicationId: target.id, name },
        data: { pattern: `localhost:${SITE_PORT}/${file}` },
      });
    }
    const apiKey = await issueApiKey(owner, target.tenantId, target.id, target.createdById);
    const signing = await issueSigningSecret(owner, target.tenantId, target.id, target.createdById);
    const purposes = await owner.purpose.findMany({
      where: { tenantId: target.tenantId, key: { in: ['site_statistics', 'site_marketing'] } },
      select: { id: true, key: true },
    });
    const seed = {
      note: 'Synthetic local-development data. Gitignored. Contains a local-only server key.',
      site_key: TEST_SITE_KEY,
      application_id: target.id,
      tenant_id: target.tenantId,
      api_base: `http://localhost:${SITE_PORT + 1}`,
      site_origin: `http://localhost:${SITE_PORT}`,
      purposes: Object.fromEntries(purposes.map((p) => [p.key, p.id])),
      api_key: apiKey,
      // Held by the test site's own tiny backend (/subject-token), never by the browser page.
      signing_secret: signing,
    };
    writeFileSync(SEED_FILE, `${JSON.stringify(seed, null, 2)}\n`);
    console.log(
      app ? 'Reused the existing synthetic test site.' : 'Created the synthetic test site.',
    );
    console.log(`site key:        ${TEST_SITE_KEY}`);
    console.log(`application id:  ${target.id}`);
    console.log(`server API key:  written to examples/test-site/.seed.json (not printed)`);
  } finally {
    await owner.$disconnect();
  }
}

async function issueApiKey(
  owner: OwnerClient,
  tenantId: string,
  applicationId: string,
  createdById: string,
) {
  const hasher = LookupHasher.fromEnv();
  await owner.apiKey.updateMany({
    where: { tenantId, applicationId, name: 'test-site seed', revokedAt: null },
    data: { revokedAt: new Date(), revokedById: createdById },
  });
  const key = generateApiKey('test', hasher);
  await owner.apiKey.create({
    data: {
      tenantId,
      applicationId,
      name: 'test-site seed',
      prefix: key.prefix,
      secretHash: key.secretHash,
      scopes: ['consent:read', 'consent:write'],
      createdById,
    },
  });
  return key.plaintext;
}

/** B5: a synthetic per-application subject-signing secret, encrypted the way the API stores it. */
async function issueSigningSecret(
  owner: OwnerClient,
  tenantId: string,
  applicationId: string,
  createdById: string,
) {
  await owner.subjectSigningSecret.updateMany({
    where: { tenantId, applicationId, revokedAt: null },
    data: { revokedAt: new Date(), revokedById: createdById },
  });
  const secret = randomBytes(32).toString('hex');
  const kid = randomBytes(8).toString('hex');
  const cipher = new EnvelopeCipher(LocalKeyProvider.fromEnv());
  await owner.subjectSigningSecret.create({
    data: {
      tenantId,
      applicationId,
      kid,
      prefix: `sss_${kid.slice(0, 8)}`,
      secretEnc: new Uint8Array(await cipher.encrypt(secret, SUBJECT_SECRET_CONTEXT(tenantId))),
      createdById,
    },
  });
  return { kid, secret };
}

async function createAll(owner: OwnerClient) {
  const maker = await seedUser(owner);
  const approver = await seedUser(owner);
  const tenant = await seedTenant(owner, maker.id);
  await seedSubscription(owner, tenant.id, ['module.consent', 'module.notices']);
  await seedMembership(owner, tenant.id, maker.id, 'CLIENT_ADMIN');
  await seedMembership(owner, tenant.id, approver.id, 'PRIVACY_OFFICER');
  const tenantId = tenant.id;

  const app = await owner.application.create({
    data: {
      tenantId,
      name: 'Synthetic test site',
      environment: 'DEVELOPMENT',
      siteKey: TEST_SITE_KEY,
      createdById: maker.id,
    },
  });
  await owner.applicationDomain.create({
    data: {
      tenantId,
      applicationId: app.id,
      hostname: HOSTNAME,
      method: 'DNS_TXT',
      verificationTokenHash: 'seeded-local-development-only',
      status: 'VERIFIED',
      verifiedAt: new Date(),
    },
  });

  const element = await owner.dataElement.create({
    data: { tenantId, name: 'Browsing statistics', description: 'Synthetic data element.' },
  });
  const purposeVersions: { id: string; purposeId: string; key: string }[] = [];
  for (const [key, name, description] of [
    ['site_statistics', 'Statistics', 'Count visits to this synthetic site.'],
    ['site_marketing', 'Marketing measurement', 'Measure a synthetic advertising pixel.'],
  ] as const) {
    const purpose = await owner.purpose.create({ data: { tenantId, key } });
    const version = await owner.purposeVersion.create({
      data: {
        tenantId,
        purposeId: purpose.id,
        version: 1,
        name,
        description,
        lawfulGround: 'CONSENT',
        createdById: maker.id,
      },
    });
    await owner.purposeVersionDataElement.create({
      data: { tenantId, purposeVersionId: version.id, dataElementId: element.id },
    });
    await owner.purposeVersion.update({
      where: { id: version.id },
      data: { status: 'APPROVED', approvedById: approver.id, approvedAt: new Date() },
    });
    purposeVersions.push({ id: version.id, purposeId: purpose.id, key });
  }

  const notice = await owner.notice.create({
    data: { tenantId, applicationId: app.id, name: 'Synthetic site notice', channel: 'WEB' },
  });
  const links = purposeVersions.map((p, i) => ({
    purposeVersionId: p.id,
    isOptional: true,
    displayOrder: i,
  }));
  const hashInput = {
    locale: 'en-IN',
    title: 'Synthetic test site: privacy choices',
    content: NOTICE_CONTENT,
    purposes: links,
  };
  const nv = await owner.noticeVersion.create({
    data: {
      tenantId,
      noticeId: notice.id,
      version: 1,
      locale: hashInput.locale,
      title: hashInput.title,
      content: NOTICE_CONTENT,
      createdById: maker.id,
    },
  });
  await owner.noticeVersionPurpose.createMany({
    data: links.map((l) => ({ ...l, tenantId, noticeVersionId: nv.id })),
  });
  const now = new Date();
  await owner.noticeVersion.update({
    where: { id: nv.id },
    data: {
      status: 'APPROVED',
      contentHash: noticeContentHash(hashInput),
      approvedById: approver.id,
      approvedAt: now,
    },
  });
  await owner.noticeVersion.update({
    where: { id: nv.id },
    data: { status: 'PUBLISHED', publishedById: approver.id, publishedAt: now },
  });

  const categories = [
    {
      key: 'strictly_necessary',
      name: 'Strictly necessary',
      description: 'Keeps the synthetic site working. Always active.',
      essential: true,
      purpose: null,
      order: 0,
      trackers: [] as { name: string; type: 'COOKIE' | 'SCRIPT'; pattern: string }[],
    },
    {
      key: 'analytics',
      name: 'Analytics',
      description: 'A fake analytics script that sets the _test_analytics cookie.',
      essential: false,
      purpose: purposeVersions[0]!.purposeId,
      order: 1,
      trackers: [
        { name: 'Fake analytics cookie', type: 'COOKIE', pattern: '_test_analytics' },
        {
          name: 'Fake analytics script',
          type: 'SCRIPT',
          pattern: `localhost:${SITE_PORT}/fake-analytics.js`,
        },
      ],
    },
    {
      key: 'marketing',
      name: 'Marketing',
      description: 'A fake marketing pixel that sets the _test_marketing cookie.',
      essential: false,
      purpose: purposeVersions[1]!.purposeId,
      order: 2,
      trackers: [
        { name: 'Fake marketing cookie', type: 'COOKIE', pattern: '_test_marketing' },
        {
          name: 'Fake marketing pixel',
          type: 'SCRIPT',
          pattern: `localhost:${SITE_PORT}/fake-pixel.js`,
        },
      ],
    },
  ];
  for (const c of categories) {
    const category = await owner.cookieCategory.create({
      data: {
        tenantId,
        applicationId: app.id,
        key: c.key,
        name: c.name,
        description: c.description,
        isEssential: c.essential,
        purposeId: c.purpose,
        displayOrder: c.order,
      },
    });
    for (const t of c.trackers) {
      await owner.tracker.create({
        data: { tenantId, applicationId: app.id, categoryId: category.id, ...t },
      });
    }
  }
  return app;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
