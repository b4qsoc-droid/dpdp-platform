/** Browser-side helpers shared by the governance forms. */
import { describeError, type ClientResult } from './client-api';

/**
 * One sentence for every refusal the API can give, from the error envelope's own message: 401 the
 * session ended, 403 not allowed (or separation of duties), 404 gone or not yours, 409 the state
 * changed, 422 the input was refused, 429 slow down.
 */
export function governanceError(result: ClientResult<unknown>, fallback: string): string {
  const says = result.message ? ` ${result.message}` : '';
  switch (result.status) {
    case 401:
      return 'Your session has ended. Sign in again to continue.';
    case 403:
      return result.code === 'separation_of_duties' || result.code === 'tenant_suspended'
        ? describeError(result, fallback)
        : `You are not allowed to do this.${says}`;
    case 404:
      return 'This item no longer exists, or it is not in your workspace.';
    case 409:
      return `The item changed or is not in a state that allows this.${says}`;
    case 422:
      return `The request was refused.${says}${fieldHint(result.details)}`;
    default:
      return describeError(result, fallback);
  }
}

/** Names the fields a 422 points at (`details.errors[].field`), never the values that were submitted. */
function fieldHint(details: unknown): string {
  const errors = (details as { errors?: { field?: unknown }[] } | null)?.errors;
  if (!Array.isArray(errors)) return '';
  const names = [
    ...new Set(
      errors.flatMap((e) => (typeof e.field === 'string' ? [e.field.replace(/_/g, ' ')] : [])),
    ),
  ];
  return names.length > 0 ? ` Check: ${names.join(', ')}.` : '';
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

/** `2026-12-19T09:30` from a datetime-local input (read as UTC, as the screens show UTC) to an ISO instant. */
export const utcDateTimeToIso = (value: string) => `${value}:00.000Z`;
