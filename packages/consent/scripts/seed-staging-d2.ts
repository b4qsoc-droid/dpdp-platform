/**
 * D2 synthetic data for STAGING, written into a workspace the tester already created by signing up:
 * one application on a reserved test domain, one purpose, one notice (text says it is not legal text),
 * a published privacy centre and one DISABLED webhook endpoint that points at nothing reachable.
 *
 *   pnpm db:seed-d2-staging -- --tenant <workspace slug> --confirm-synthetic
 *
 * What it does NOT do (CLAUDE.md rules 1, 2, 8): no users, no names or emails, no legal text, no approvals
 * (the purpose and the notice stay DRAFT so UAT approves and publishes them with two different people),
 * and the domain stays PENDING (a *.example.test name cannot be verified; the client verifies its own).
 * Safe to run again: whatever exists is left alone. Connects as the schema owner, like seed-reference.
 */
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { EnvelopeCipher, LocalKeyProvider, envelopeKeyId, sha256Hex } from '@dpdp/crypto';
import { createOwnerClient, loadRootEnv, type OwnerClient } from '@dpdp/database/test-support';

export const STAGING_NOTICE_TEXT = 'STAGING ONLY – synthetic notice, not legal text';
export const STAGING_DOMAIN = 'staging-site.example.test';
const APP_NAME = 'D2 staging synthetic site';

const NOTICE_CONTENT = {
  sections: [
    {
      heading: STAGING_NOTICE_TEXT,
      paragraphs: [STAGING_NOTICE_TEXT],
      links: [
        { label: 'Withdraw consent', href: '/privacy/withdraw', kind: 'WITHDRAWAL' },
        { label: 'Your rights', href: 'https://www.example.test/rights', kind: 'RIGHTS' },
      ],
    },
  ],
};

export interface SeedD2Result {
  applicationId: string;
  siteKey: string;
  privacyCentreSlug: string;
  created: string[];
  kept: string[];
}

export async function seedD2Staging(owner: OwnerClient, tenantSlug: string): Promise<SeedD2Result> {
  const tenant = await owner.tenant.findUnique({ where: { slug: tenantSlug } });
  if (!tenant) throw new Error('no workspace has that slug: sign up first, then pass its slug');
  const admin = await owner.membership.findFirst({
    where: { tenantId: tenant.id, role: 'CLIENT_ADMIN', status: 'ACTIVE' },
    orderBy: { createdAt: 'asc' },
  });
  if (!admin) throw new Error('the workspace has no active CLIENT_ADMIN to attribute the data to');
  const tenantId = tenant.id;
  const by = admin.userId;
  const created: string[] = [];
  const kept: string[] = [];
  const note = (made: boolean, what: string) => (made ? created : kept).push(what);

  let app = await owner.application.findFirst({ where: { tenantId, name: APP_NAME } });
  note(!app, 'application');
  app ??= await owner.application.create({
    data: {
      tenantId,
      name: APP_NAME,
      environment: 'STAGING',
      siteKey: `sk_stg_d2_${tenantId.replaceAll('-', '').slice(0, 16)}`,
      createdById: by,
    },
  });
  const domain = await owner.applicationDomain.findFirst({
    where: { tenantId, applicationId: app.id, hostname: STAGING_DOMAIN },
  });
  note(!domain, 'domain (PENDING)');
  if (!domain) {
    await owner.applicationDomain.create({
      data: {
        tenantId,
        applicationId: app.id,
        hostname: STAGING_DOMAIN,
        method: 'DNS_TXT',
        // The token is never shown: this name cannot be verified. Add the client's own domain in the UI.
        verificationTokenHash: sha256Hex(randomBytes(32).toString('hex')),
        status: 'PENDING',
      },
    });
  }

  let purpose = await owner.purpose.findFirst({ where: { tenantId, key: 'staging_synthetic' } });
  note(!purpose, 'purpose');
  let version = purpose
    ? await owner.purposeVersion.findFirst({ where: { tenantId, purposeId: purpose.id } })
    : null;
  if (!purpose) {
    purpose = await owner.purpose.create({ data: { tenantId, key: 'staging_synthetic' } });
    version = await owner.purposeVersion.create({
      data: {
        tenantId,
        purposeId: purpose.id,
        version: 1,
        name: 'Staging synthetic purpose',
        description: STAGING_NOTICE_TEXT,
        lawfulGround: 'CONSENT',
        createdById: by,
      },
    });
  }

  let notice = await owner.notice.findFirst({
    where: { tenantId, applicationId: app.id, name: 'Staging synthetic notice' },
  });
  note(!notice, 'notice (DRAFT)');
  if (!notice) {
    notice = await owner.notice.create({
      data: { tenantId, applicationId: app.id, name: 'Staging synthetic notice', channel: 'WEB' },
    });
    const nv = await owner.noticeVersion.create({
      data: {
        tenantId,
        noticeId: notice.id,
        version: 1,
        locale: 'en-IN',
        title: STAGING_NOTICE_TEXT,
        content: NOTICE_CONTENT,
        createdById: by,
      },
    });
    await owner.noticeVersionPurpose.create({
      data: {
        tenantId,
        noticeVersionId: nv.id,
        purposeVersionId: version!.id,
        isOptional: true,
        displayOrder: 0,
      },
    });
  }

  let centre = await owner.privacyCentre.findUnique({ where: { tenantId } });
  note(!centre, 'privacy centre (published)');
  centre ??= await owner.privacyCentre.create({
    data: {
      tenantId,
      slug: `stg-d2-${tenantId.replaceAll('-', '').slice(0, 12)}`,
      displayName: 'Staging synthetic privacy centre',
      isPublished: true,
      publishedAt: new Date(),
    },
  });

  const endpoint = await owner.webhookEndpoint.findFirst({
    where: { tenantId, applicationId: app.id, url: { contains: '.example.test' } },
  });
  note(!endpoint, 'webhook endpoint (DISABLED)');
  if (!endpoint) {
    // Same envelope as packages/webhooks/src/secrets.ts. The plaintext is discarded: nothing can
    // verify against this endpoint; rotate its secret in the UI to get one.
    const cipher = new EnvelopeCipher(LocalKeyProvider.fromEnv());
    const sealed = await cipher.encrypt(
      randomBytes(32).toString('hex'),
      `${tenantId}:encrypted_credentials.ciphertext`,
    );
    const credential = await owner.encryptedCredential.create({
      data: {
        tenantId,
        purpose: 'WEBHOOK_SIGNING_SECRET',
        ciphertext: new Uint8Array(sealed),
        keyVersion: Number(/(\d+)$/.exec(envelopeKeyId(sealed))?.[1] ?? 1),
        createdById: by,
      },
    });
    await owner.webhookEndpoint.create({
      data: {
        tenantId,
        applicationId: app.id,
        url: 'https://receiver.example.test/dpdp-staging-unreachable',
        description: 'STAGING ONLY – points at nothing reachable; disabled',
        eventTypes: ['consent.withdrawn'],
        status: 'DISABLED',
        signingSecretId: credential.id,
        createdById: by,
      },
    });
  }
  return {
    applicationId: app.id,
    siteKey: app.siteKey,
    privacyCentreSlug: centre.slug,
    created,
    kept,
  };
}

async function main() {
  loadRootEnv();
  const args = process.argv.slice(2);
  const slug = args[args.indexOf('--tenant') + 1];
  if (
    !args.includes('--tenant') ||
    !slug ||
    slug.startsWith('--') ||
    !args.includes('--confirm-synthetic')
  ) {
    throw new Error(
      'usage: --tenant <workspace slug> --confirm-synthetic (writes synthetic data only)',
    );
  }
  const url = process.env.REFERENCE_DATABASE_URL ?? process.env.DATABASE_MIGRATION_URL;
  if (!url) throw new Error('set REFERENCE_DATABASE_URL or DATABASE_MIGRATION_URL');
  const owner = createOwnerClient(url);
  try {
    const r = await seedD2Staging(owner, slug);
    console.log(
      `created: ${r.created.join(', ') || 'nothing'}; kept: ${r.kept.join(', ') || 'nothing'}`,
    );
    console.log(`site key ${r.siteKey}; privacy centre slug ${r.privacyCentreSlug}`);
  } finally {
    await owner.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'seed failed');
    process.exit(1);
  });
}
