/**
 * PLACEHOLDER reference data for local development and CI, pending the product owner and legal owner.
 *
 *   Plans:      TRIAL (is_trial, 14 days), STARTER, PROFESSIONAL. Names, tiers and trial length are
 *               placeholders. NO entitlements are seeded: the product owner decides which modules
 *               and limits each plan grants (M03), so until then a plan grants only the always-on
 *               workspace administration.
 *   Agreements: TERMS_OF_SERVICE, DATA_PROCESSING_AGREEMENT, PLATFORM_PRIVACY_NOTICE, version v0.1.
 *               The text is "DRAFT - pending legal approval", stored in agreement_documents.body and
 *               served by GET /api/v1/terms/{id}. No legal text is written here, and
 *               approved_by_id stays null because nobody has approved these. A version that was
 *               seeded before the body column existed keeps its NULL body (documents are immutable).
 *
 * Idempotent: a plan or agreement version that already exists is left exactly as it is (agreement
 * documents are immutable anyway). Runs as the dpdp_platform role (DATABASE_PLATFORM_URL).
 * Refuses to run when NODE_ENV=production: draft agreements must never become current there.
 *
 * Run: pnpm db:seed
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { config as loadEnv } from 'dotenv';
import { disconnectDatabase, getClient } from '../src/clients.js';
import type { AgreementType } from '../src/generated/prisma/enums.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export const PLACEHOLDER_NOTICE = 'DRAFT - pending legal approval';

export const PLACEHOLDER_PLANS = [
  { code: 'TRIAL', name: 'Trial', isTrial: true, trialDays: 14 },
  { code: 'STARTER', name: 'Starter', isTrial: false, trialDays: null },
  { code: 'PROFESSIONAL', name: 'Professional', isTrial: false, trialDays: null },
] as const;

const AGREEMENT_VERSION = 'v0.1';
/** Fixed, so a re-run never differs. Today's date at the time of writing (17 Dec 2026). */
const AGREEMENT_EFFECTIVE_AT = new Date('2026-12-17T00:00:00.000Z');

export const PLACEHOLDER_AGREEMENTS: readonly {
  type: AgreementType;
  title: string;
  body: string;
}[] = [
  {
    type: 'TERMS_OF_SERVICE',
    title: 'Terms of Service (DRAFT)',
    body: `${PLACEHOLDER_NOTICE}\n\nTERMS_OF_SERVICE ${AGREEMENT_VERSION}: placeholder, no text written.`,
  },
  {
    type: 'DATA_PROCESSING_AGREEMENT',
    title: 'Data Processing Agreement (DRAFT)',
    body: `${PLACEHOLDER_NOTICE}\n\nDATA_PROCESSING_AGREEMENT ${AGREEMENT_VERSION}: placeholder, no text written.`,
  },
  {
    type: 'PLATFORM_PRIVACY_NOTICE',
    title: 'Platform Privacy Notice (DRAFT)',
    body: `${PLACEHOLDER_NOTICE}\n\nPLATFORM_PRIVACY_NOTICE ${AGREEMENT_VERSION}: placeholder, no text written.`,
  },
];

export interface SeedSummary {
  plansCreated: number;
  agreementsCreated: number;
}

type PlatformClient = ReturnType<typeof getClient>;

export async function seedReferenceData(db: PlatformClient): Promise<SeedSummary> {
  let plansCreated = 0;
  for (const plan of PLACEHOLDER_PLANS) {
    // Never overwrite an existing plan: the product owner may have edited it.
    const existing = await db.plan.findUnique({ where: { code: plan.code }, select: { id: true } });
    if (existing) continue;
    await db.plan.create({
      data: {
        code: plan.code,
        name: plan.name,
        description: `PLACEHOLDER pending product owner. ${PLACEHOLDER_NOTICE}.`,
        isTrial: plan.isTrial,
        trialDays: plan.trialDays,
        isActive: true,
      },
    });
    plansCreated += 1;
  }

  let agreementsCreated = 0;
  for (const doc of PLACEHOLDER_AGREEMENTS) {
    const result = await db.agreementDocument.createMany({
      data: [
        {
          type: doc.type,
          version: AGREEMENT_VERSION,
          title: doc.title,
          // The text is stored (agreement_documents.body); content_hash is its SHA-256, which a
          // CHECK constraint also enforces.
          body: doc.body,
          contentHash: createHash('sha256').update(doc.body, 'utf8').digest('hex'),
          objectKey: null,
          effectiveAt: AGREEMENT_EFFECTIVE_AT,
          approvedById: null,
        },
      ],
      skipDuplicates: true, // (type, version) is unique
    });
    agreementsCreated += result.count;
  }
  return { plansCreated, agreementsCreated };
}

async function main(): Promise<void> {
  loadEnv({ path: path.resolve(here, '../../../.env'), quiet: true });
  if (process.env.NODE_ENV === 'production') {
    throw new Error('seed-reference-data writes PLACEHOLDER data and must not run in production.');
  }
  try {
    const summary = await seedReferenceData(getClient('platform'));
    console.log(
      `Placeholder reference data: ${summary.plansCreated} plan(s) and ${summary.agreementsCreated} agreement document(s) created (existing rows left unchanged).`,
    );
    console.log(
      'Reminder: plans have NO entitlements and the agreements are DRAFT. Product owner and legal owner must replace them.',
    );
  } finally {
    await disconnectDatabase();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
