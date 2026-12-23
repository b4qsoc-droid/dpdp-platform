/**
 * PLACEHOLDER reference data for local development and CI, pending the product owner and legal owner.
 *
 *   Plans:      TRIAL (is_trial, 14 days), STARTER, PROFESSIONAL. PLACEHOLDER - pending product owner:
 *               names, tiers, trial length AND the entitlements below. Every plan grants every
 *               module.* key (so no module is held back while the product is built) and differs only
 *               in limits: limit.users 5 / 10 / 50 and limit.applications 1 / 3 / 10 for
 *               TRIAL / STARTER / PROFESSIONAL. Entitlements are only ever ADDED (a missing
 *               (plan, feature) row is inserted); an existing row is never changed, so a value the
 *               product owner edited survives a re-run. To switch something off, set enabled=false
 *               (do not delete the row: a re-run would add it back).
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
import { auditStringProblem } from '../src/audit.js';
import { disconnectDatabase, getClient } from '../src/clients.js';
import type { AgreementType } from '../src/generated/prisma/enums.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export const PLACEHOLDER_NOTICE = 'DRAFT - pending legal approval';

/** PLACEHOLDER marker stored on every seeded plan. */
export const PLACEHOLDER_PLAN_NOTE = 'PLACEHOLDER - pending product owner';

/**
 * Feature keys of the modules in packages/auth (MODULES in modules.ts). Duplicated here because this
 * package cannot import @dpdp/auth; packages/auth/test/entitlements.test.ts fails if the two differ.
 */
export const MODULE_KEYS = [
  'tenant_admin',
  'consent',
  'notices',
  'privacy_requests',
  'grievances',
  'ropa',
  'inventory',
  'retention',
  'vendors',
  'risk',
  'dpia',
  'incidents',
  'compliance',
  'evidence',
  'audits',
  'reports',
  'integrations',
] as const;

export const PLACEHOLDER_PLANS = [
  { code: 'TRIAL', name: 'Trial', isTrial: true, trialDays: 14, users: 5, applications: 1 },
  { code: 'STARTER', name: 'Starter', isTrial: false, trialDays: null, users: 10, applications: 3 },
  {
    code: 'PROFESSIONAL',
    name: 'Professional',
    isTrial: false,
    trialDays: null,
    users: 50,
    applications: 10,
  },
] as const;

/** The placeholder entitlement rows of one plan. */
export function placeholderEntitlements(plan: (typeof PLACEHOLDER_PLANS)[number]) {
  return [
    ...MODULE_KEYS.map((key) => ({ featureKey: `module.${key}`, enabled: true, limitValue: null })),
    { featureKey: 'limit.users', enabled: true, limitValue: plan.users },
    { featureKey: 'limit.applications', enabled: true, limitValue: plan.applications },
  ];
}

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

/**
 * Refuses a plan code or agreement version that the audit guard would reject: they are written to audit
 * metadata on sign-up (planCode, version), so a bad one would make every workspace creation fail with a
 * 500. Takes the values to check so a test can pass bad ones; seedReferenceData checks the built-in ones.
 */
export function assertPlaceholdersAuditSafe(
  plans: readonly { code: string }[] = PLACEHOLDER_PLANS,
  agreementVersion: string = AGREEMENT_VERSION,
): void {
  const check = (field: string, value: string) => {
    const problem = auditStringProblem(value);
    if (problem) {
      throw new Error(`seed-reference-data: ${field} fails the audit metadata rules: ${problem}`);
    }
  };
  plans.forEach((p, i) => check(`PLACEHOLDER_PLANS[${i}].code`, p.code));
  check('AGREEMENT_VERSION', agreementVersion);
}

export interface SeedSummary {
  plansCreated: number;
  entitlementsCreated: number;
  agreementsCreated: number;
}

type PlatformClient = ReturnType<typeof getClient>;

export async function seedReferenceData(db: PlatformClient): Promise<SeedSummary> {
  assertPlaceholdersAuditSafe();
  let plansCreated = 0;
  let entitlementsCreated = 0;
  for (const plan of PLACEHOLDER_PLANS) {
    // Never overwrite an existing plan: the product owner may have edited it.
    let row = await db.plan.findUnique({ where: { code: plan.code }, select: { id: true } });
    if (!row) {
      row = await db.plan.create({
        data: {
          code: plan.code,
          name: plan.name,
          description: PLACEHOLDER_PLAN_NOTE,
          isTrial: plan.isTrial,
          trialDays: plan.trialDays,
          isActive: true,
        },
        select: { id: true },
      });
      plansCreated += 1;
    }
    // Insert only the rows that are missing; (plan_id, feature_key) is unique.
    const result = await db.planEntitlement.createMany({
      data: placeholderEntitlements(plan).map((e) => ({ planId: row.id, ...e })),
      skipDuplicates: true,
    });
    entitlementsCreated += result.count;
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
  return { plansCreated, entitlementsCreated, agreementsCreated };
}

async function main(): Promise<void> {
  loadEnv({ path: path.resolve(here, '../../../.env'), quiet: true });
  if (process.env.NODE_ENV === 'production') {
    throw new Error('seed-reference-data writes PLACEHOLDER data and must not run in production.');
  }
  try {
    const summary = await seedReferenceData(getClient('platform'));
    console.log(
      `Placeholder reference data: ${summary.plansCreated} plan(s), ${summary.entitlementsCreated} entitlement(s) and ${summary.agreementsCreated} agreement document(s) created (existing rows left unchanged).`,
    );
    console.log(
      'Reminder: plans, limits and entitlements are PLACEHOLDER - pending product owner; the agreements are DRAFT - pending legal approval.',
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
