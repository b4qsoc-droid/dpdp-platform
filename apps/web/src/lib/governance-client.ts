/** Browser-side helpers shared by the governance forms. */
import { SOURCE_LOCALE } from '@/i18n/config';
import { describeError, type ClientResult } from './client-api';

type Translate = Parameters<typeof describeError>[0];

/**
 * One sentence for every refusal the API can give: 401 the session ended, 403 not allowed (or
 * separation of duties), 404 gone or not yours, 409 the state changed, 422 the input was refused,
 * 429 slow down. The API's own English message is appended only while the UI is in English.
 */
export function governanceError(
  t: Translate,
  result: ClientResult<unknown>,
  fallback: string,
): string {
  const says = result.message && t.locale === SOURCE_LOCALE ? ` ${result.message}` : '';
  switch (result.status) {
    case 401:
      return t('governance.errors.sessionEnded');
    case 403:
      return result.code === 'separation_of_duties' || result.code === 'tenant_suspended'
        ? describeError(t, result, fallback)
        : t('governance.errors.notAllowed') + says;
    case 404:
      return t('governance.errors.gone');
    case 409:
      return t('governance.errors.conflict') + says;
    case 422:
      return t('governance.errors.refused') + says + fieldHint(t, result.details);
    default:
      return describeError(t, result, fallback);
  }
}

/** A fresh Idempotency-Key per submit: the same key with a different body would be refused. */
export const newIdempotencyKey = () => crypto.randomUUID();

/** SHA-256 of a file as lower-case hex, computed in the browser (the server checks it again). */
export async function sha256Hex(file: File): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** `2025-01-31` from a date input to an ISO instant at the start of that UTC day. */
export const dateToIso = (value: string) => `${value}T00:00:00.000Z`;

/** Names the fields a 422 points at (`details.errors[].field`), never the values that were submitted. */
function fieldHint(t: Translate, details: unknown): string {
  const errors = (details as { errors?: { field?: unknown }[] } | null)?.errors;
  if (!Array.isArray(errors)) return '';
  const names = [
    ...new Set(
      errors.flatMap((e) => (typeof e.field === 'string' ? [e.field.replace(/_/g, ' ')] : [])),
    ),
  ];
  return names.length > 0 ? ` ${t('governance.errors.check', { fields: names.join(', ') })}` : '';
}

/** `2026-12-19T09:30` from a datetime-local input (read as UTC, as the screens show UTC) to an ISO instant. */
export const utcDateTimeToIso = (value: string) => `${value}:00.000Z`;
