import { HttpError, notFound } from '@dpdp/auth';
import { isUuid } from '@dpdp/database';

/** Path ids that are not UUIDs are "not found", never a 400 that hints at the id format. */
export function requireId(value: string | undefined): string {
  if (!value || !isUuid(value)) throw notFound();
  return value;
}

/** Prisma error code without importing @prisma/* (blocked outside packages/database). */
export function prismaCode(error: unknown): string | null {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code: unknown }).code)
    : null;
}

/** Maps a unique-constraint violation to a 409 with the given code. */
export async function conflictOnUnique<T>(code: string, message: string, fn: () => Promise<T>) {
  try {
    return await fn();
  } catch (error) {
    if (prismaCode(error) === 'P2002') throw new HttpError(409, code, message);
    throw error;
  }
}

export const iso = (d: Date) => d.toISOString();
export const isoOrNull = (d: Date | null) => (d ? d.toISOString() : null);

/**
 * Canonical JSON: object keys sorted recursively, no whitespace. Postgres jsonb does not keep key
 * order, so hashes must be computed over this form to be reproducible from the stored value.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}
