/**
 * Reference data loader: plans, their entitlements and agreement versions, read from a set of files in
 * templates/reference/<set>/ (see templates/reference/README.md).
 *
 *   pnpm db:seed-reference -- --set staging          (or --dir <path to a set>)
 *
 * - Reads everything from files. A missing, empty or malformed file stops the run: no text is invented.
 * - Plans and entitlements are UPSERTED: a plan listed in the set is created, or brought back to the
 *   values in the file. Plans and entitlements the set does not list are never touched or deleted.
 * - Agreement versions are INSERTED ONLY: one that already exists with the same text, title and effective
 *   date is left alone; one that exists with anything different stops the run (published agreement
 *   versions are immutable; add a new version instead).
 * - Creates no users, tenants, memberships or demo data.
 * - Everything is applied in one transaction: a failure leaves the database unchanged.
 * - Allowed with NODE_ENV=production (the staging `migrate` service runs it after `prisma migrate
 *   deploy`). It differs from `pnpm db:seed`, which writes built-in PLACEHOLDER data and refuses production.
 *
 * Connects with REFERENCE_DATABASE_URL, else DATABASE_MIGRATION_URL (the schema owner / dpdp_migrator).
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PrismaPg } from '@prisma/adapter-pg';
import { config as loadEnv } from 'dotenv';
import { auditStringProblem } from '../src/audit.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import type { AgreementType } from '../src/generated/prisma/enums.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, '../../..');

export class ReferenceDataError extends Error {
  override name = 'ReferenceDataError';
}

const AGREEMENT_TYPES: readonly AgreementType[] = [
  'TERMS_OF_SERVICE',
  'DATA_PROCESSING_AGREEMENT',
  'PLATFORM_PRIVACY_NOTICE',
  'ACCEPTABLE_USE_POLICY',
];

export interface ReferencePlan {
  code: string;
  name: string;
  description: string | null;
  isTrial: boolean;
  trialDays: number | null;
  isActive: boolean;
  entitlements: { featureKey: string; enabled: boolean; limitValue: number | null }[];
}

export interface ReferenceAgreement {
  type: AgreementType;
  version: string;
  title: string;
  effectiveAt: Date;
  body: string;
  contentHash: string;
  file: string;
}

export interface ReferenceSet {
  dir: string;
  plans: ReferencePlan[];
  agreements: ReferenceAgreement[];
}

export interface ReferenceSummary {
  plans: { created: number; updated: number; unchanged: number };
  entitlements: { created: number; updated: number; unchanged: number };
  agreements: { created: number; unchanged: number };
}

// ---- reading and validating the files -------------------------------------------------------------

function fail(dir: string, message: string): never {
  throw new ReferenceDataError(`reference set ${path.basename(dir)}: ${message}`);
}

/**
 * Plan codes and agreement versions are written to audit metadata (tenant.created, subscription and
 * agreement events). One the audit guard would refuse makes every sign-up fail with a 500, so it is
 * refused here, at load time. The value is not echoed: the rule exists to keep phone/ID-like numbers
 * out of logs.
 */
function requireAuditSafe(dir: string, field: string, value: string): void {
  const problem = auditStringProblem(value);
  if (problem) fail(dir, `${field} fails the audit metadata rules: ${problem}`);
}

function readJson(dir: string, name: string): unknown {
  const file = path.join(dir, name);
  if (!existsSync(file)) fail(dir, `${name} is missing`);
  const text = readFileSync(file, 'utf8');
  if (text.trim() === '') fail(dir, `${name} is empty`);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return fail(dir, `${name} is not valid JSON`);
  }
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown, min: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min;

function parsePlans(dir: string, raw: unknown): ReferencePlan[] {
  if (!isObject(raw) || !Array.isArray(raw.plans) || raw.plans.length === 0)
    fail(dir, 'plans.json must be an object with a non-empty "plans" array');
  const seen = new Set<string>();
  return raw.plans.map((p: unknown, i: number) => {
    const at = `plans.json plans[${i}]`;
    if (!isObject(p)) fail(dir, `${at} must be an object`);
    if (typeof p.code !== 'string' || !/^[A-Z][A-Z0-9_]{1,31}$/.test(p.code))
      fail(dir, `${at}.code must be UPPER_CASE (2 to 32 characters)`);
    requireAuditSafe(dir, `${at}.code`, p.code);
    if (seen.has(p.code)) fail(dir, `${at}.code ${p.code} is listed twice`);
    seen.add(p.code);
    if (typeof p.name !== 'string' || p.name.trim() === '') fail(dir, `${at}.name is required`);
    if (p.description !== null && typeof p.description !== 'string')
      fail(dir, `${at}.description must be a string or null`);
    if (typeof p.is_trial !== 'boolean') fail(dir, `${at}.is_trial must be true or false`);
    if (typeof p.is_active !== 'boolean') fail(dir, `${at}.is_active must be true or false`);
    if (p.is_trial ? !isInt(p.trial_days, 1) : p.trial_days !== null)
      fail(dir, `${at}.trial_days must be a whole number of days for a trial plan, else null`);
    if (!Array.isArray(p.entitlements) || p.entitlements.length === 0)
      fail(dir, `${at}.entitlements must be a non-empty array`);
    const keys = new Set<string>();
    const entitlements = p.entitlements.map((e: unknown, j: number) => {
      const eat = `${at}.entitlements[${j}]`;
      if (!isObject(e)) fail(dir, `${eat} must be an object`);
      if (
        typeof e.feature_key !== 'string' ||
        !/^(module|limit)\.[a-z][a-z_]*$/.test(e.feature_key)
      )
        fail(dir, `${eat}.feature_key must look like module.<name> or limit.<name>`);
      if (keys.has(e.feature_key)) fail(dir, `${eat}.feature_key ${e.feature_key} is listed twice`);
      keys.add(e.feature_key);
      if (typeof e.enabled !== 'boolean') fail(dir, `${eat}.enabled must be true or false`);
      const isLimit = e.feature_key.startsWith('limit.');
      if (isLimit ? !isInt(e.limit_value, 0) : e.limit_value !== null)
        fail(dir, `${eat}.limit_value must be a whole number for limit.* and null for module.*`);
      return {
        featureKey: e.feature_key,
        enabled: e.enabled,
        limitValue: e.limit_value as number | null,
      };
    });
    return {
      code: p.code,
      name: p.name,
      description: p.description as string | null,
      isTrial: p.is_trial,
      trialDays: p.trial_days as number | null,
      isActive: p.is_active,
      entitlements,
    };
  });
}

function parseAgreements(dir: string, raw: unknown): ReferenceAgreement[] {
  if (!isObject(raw) || !Array.isArray(raw.agreements) || raw.agreements.length === 0)
    fail(dir, 'agreements.json must be an object with a non-empty "agreements" array');
  const seen = new Set<string>();
  return raw.agreements.map((a: unknown, i: number) => {
    const at = `agreements.json agreements[${i}]`;
    if (!isObject(a)) fail(dir, `${at} must be an object`);
    if (typeof a.type !== 'string' || !AGREEMENT_TYPES.includes(a.type as AgreementType))
      fail(dir, `${at}.type must be one of ${AGREEMENT_TYPES.join(', ')}`);
    if (typeof a.version !== 'string' || !/^[A-Za-z0-9._-]{1,40}$/.test(a.version))
      fail(dir, `${at}.version must be 1 to 40 characters of letters, digits, . _ -`);
    requireAuditSafe(dir, `${at}.version`, a.version);
    const key = `${a.type}/${a.version}`;
    if (seen.has(key)) fail(dir, `${at}: ${key} is listed twice`);
    seen.add(key);
    if (typeof a.title !== 'string' || a.title.trim() === '') fail(dir, `${at}.title is required`);
    const effectiveAt = typeof a.effective_at === 'string' ? new Date(a.effective_at) : null;
    if (!effectiveAt || Number.isNaN(effectiveAt.getTime()) || !/Z$/.test(String(a.effective_at)))
      fail(dir, `${at}.effective_at must be an ISO 8601 UTC timestamp (ending in Z)`);
    if (
      typeof a.file !== 'string' ||
      path.isAbsolute(a.file) ||
      a.file.split(/[\\/]/).includes('..')
    )
      fail(dir, `${at}.file must be a path inside the set`);
    const file = path.join(dir, a.file);
    if (!existsSync(file) || !statSync(file).isFile()) fail(dir, `${a.file} is missing`);
    // Line endings are normalised so the stored text and its hash do not depend on the checkout.
    const body = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    if (body.trim() === '') fail(dir, `${a.file} is empty`);
    return {
      type: a.type as AgreementType,
      version: a.version,
      title: a.title,
      effectiveAt,
      body,
      contentHash: createHash('sha256').update(body, 'utf8').digest('hex'),
      file: a.file,
    };
  });
}

/** Reads and validates a reference set. Throws ReferenceDataError naming the first problem. */
export function loadReferenceSet(dir: string): ReferenceSet {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) fail(dir, `directory ${dir} not found`);
  const plans = parsePlans(dir, readJson(dir, 'plans.json'));
  const activeTrials = plans.filter((p) => p.isTrial && p.isActive);
  if (activeTrials.length !== 1)
    fail(dir, `exactly one active trial plan is required, found ${activeTrials.length}`);
  const agreements = parseAgreements(dir, readJson(dir, 'agreements.json'));
  return { dir, plans, agreements };
}

/** templates/reference/<name>, for a set name made of lower-case letters, digits and dashes. */
export function referenceSetDir(name: string): string {
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) {
    throw new ReferenceDataError('the set name must be lower-case letters, digits and dashes');
  }
  return path.join(REPO_ROOT, 'templates', 'reference', name);
}

// ---- writing --------------------------------------------------------------------------------------

/** Applies a validated set in one transaction. */
export async function applyReferenceSet(
  db: PrismaClient,
  set: ReferenceSet,
): Promise<ReferenceSummary> {
  const summary: ReferenceSummary = {
    plans: { created: 0, updated: 0, unchanged: 0 },
    entitlements: { created: 0, updated: 0, unchanged: 0 },
    agreements: { created: 0, unchanged: 0 },
  };
  await db.$transaction(
    async (tx) => {
      for (const plan of set.plans) {
        const fields = {
          name: plan.name,
          description: plan.description,
          isTrial: plan.isTrial,
          trialDays: plan.trialDays,
          isActive: plan.isActive,
        };
        const existing = await tx.plan.findUnique({ where: { code: plan.code } });
        let planId: string;
        if (!existing) {
          planId = (await tx.plan.create({ data: { code: plan.code, ...fields } })).id;
          summary.plans.created += 1;
        } else {
          planId = existing.id;
          const same = (Object.keys(fields) as (keyof typeof fields)[]).every(
            (k) => existing[k] === fields[k],
          );
          if (same) summary.plans.unchanged += 1;
          else {
            await tx.plan.update({ where: { id: planId }, data: fields });
            summary.plans.updated += 1;
          }
        }
        for (const e of plan.entitlements) {
          const row = await tx.planEntitlement.findUnique({
            where: { planId_featureKey: { planId, featureKey: e.featureKey } },
          });
          if (!row) {
            await tx.planEntitlement.create({ data: { planId, ...e } });
            summary.entitlements.created += 1;
          } else if (row.enabled === e.enabled && row.limitValue === e.limitValue) {
            summary.entitlements.unchanged += 1;
          } else {
            await tx.planEntitlement.update({
              where: { id: row.id },
              data: { enabled: e.enabled, limitValue: e.limitValue },
            });
            summary.entitlements.updated += 1;
          }
        }
      }

      for (const a of set.agreements) {
        const existing = await tx.agreementDocument.findUnique({
          where: { type_version: { type: a.type, version: a.version } },
        });
        if (!existing) {
          await tx.agreementDocument.create({
            data: {
              type: a.type,
              version: a.version,
              title: a.title,
              body: a.body,
              contentHash: a.contentHash,
              objectKey: null,
              effectiveAt: a.effectiveAt,
              approvedById: null,
            },
          });
          summary.agreements.created += 1;
        } else if (
          existing.contentHash === a.contentHash &&
          existing.title === a.title &&
          existing.effectiveAt.getTime() === a.effectiveAt.getTime()
        ) {
          summary.agreements.unchanged += 1;
        } else {
          throw new ReferenceDataError(
            `agreement ${a.type} version ${a.version} already exists with different content: ` +
              'published agreement versions are immutable, add a new version instead',
          );
        }
      }

      // The app needs exactly one active trial plan to provision a workspace.
      const trials = await tx.plan.count({ where: { isTrial: true, isActive: true } });
      if (trials !== 1) {
        throw new ReferenceDataError(
          `after loading, the database has ${trials} active trial plans; sign-up needs exactly one`,
        );
      }
    },
    { timeout: 60_000 },
  );
  return summary;
}

// ---- command line ---------------------------------------------------------------------------------

function argValue(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main(): Promise<void> {
  loadEnv({ path: path.join(REPO_ROOT, '.env'), quiet: true });
  const args = process.argv.slice(2);
  const setName = argValue(args, '--set') ?? process.env.REFERENCE_DATA_SET;
  const dirArg = argValue(args, '--dir');
  if (!setName && !dirArg) {
    throw new ReferenceDataError('name the reference set: --set <name> (or --dir <path>)');
  }
  const dir = dirArg ? path.resolve(dirArg) : referenceSetDir(setName!);
  const set = loadReferenceSet(dir);

  const url = process.env.REFERENCE_DATABASE_URL ?? process.env.DATABASE_MIGRATION_URL;
  if (!url) throw new ReferenceDataError('set REFERENCE_DATABASE_URL or DATABASE_MIGRATION_URL');
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  try {
    const s = await applyReferenceSet(db, set);
    console.log(
      `reference set ${path.basename(dir)}: plans ${s.plans.created} created, ${s.plans.updated} updated, ` +
        `${s.plans.unchanged} unchanged; entitlements ${s.entitlements.created} created, ` +
        `${s.entitlements.updated} updated, ${s.entitlements.unchanged} unchanged; agreement versions ` +
        `${s.agreements.created} created, ${s.agreements.unchanged} unchanged`,
    );
  } finally {
    await db.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    // A ReferenceDataError names the file and field; anything else: the class only (no connection strings).
    console.error(
      error instanceof ReferenceDataError
        ? error.message
        : `reference data load failed: ${error instanceof Error ? error.name : typeof error}${
            typeof (error as { code?: unknown }).code === 'string'
              ? ` (${(error as { code: string }).code})`
              : ''
          }`,
    );
    process.exit(1);
  });
}
