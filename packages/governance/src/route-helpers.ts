/** Helpers shared by every governance route file. */
import { HttpError, forbidden, notFound, type JsonResult } from '@dpdp/auth';
import { isUuid } from '@dpdp/database';
import { PAGINATION } from '@dpdp/shared-types';
import { GovernanceError } from './errors.js';
import { IDEMPOTENCY_KEY } from './idempotency.js';

/** Maps a domain error to the API error envelope (400/404/409/422). Unknown errors rethrow. */
export function toHttp(error: unknown): never {
  if (error instanceof GovernanceError) {
    switch (error.code) {
      case 'not_found':
        throw notFound();
      case 'separation_of_duties':
        throw forbidden(error.code, error.message);
      case 'conflict':
      case 'idempotency_key_reused':
      case 'invalid_state':
      case 'file_not_ready':
      case 'blocked_by_hold':
        throw new HttpError(409, error.code, error.message);
      case 'invalid_reference':
      case 'validation_failed':
      case 'file_rejected':
      case 'import_rejected':
        throw new HttpError(422, error.code, error.message);
    }
  }
  throw error;
}

export function idempotencyKey(request: Request): string {
  const key = request.headers.get('idempotency-key');
  if (!key || !IDEMPOTENCY_KEY.test(key)) {
    throw new HttpError(
      400,
      'invalid_idempotency_key',
      'A valid Idempotency-Key header is required',
    );
  }
  return key;
}

/** `?cursor=&limit=` (blueprint section 15). Invalid values are a 400, never a silent default. */
export function pageParams(query: URLSearchParams) {
  const rawLimit = query.get('limit');
  const limit = rawLimit === null ? PAGINATION.defaultLimit : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > PAGINATION.maxLimit) {
    throw new HttpError(
      400,
      'invalid_query',
      `limit must be an integer from 1 to ${PAGINATION.maxLimit}`,
    );
  }
  const cursor = query.get('cursor');
  if (cursor !== null && !isUuid(cursor))
    throw new HttpError(400, 'invalid_query', 'cursor is invalid');
  return { cursor, limit };
}

/** An id that is not a UUID cannot exist: 404, the same answer as an unknown id. */
export function idParam(params: Readonly<Record<string, string>>): string {
  const id = params.id;
  if (!id || !isUuid(id)) throw notFound();
  return id;
}

/**
 * Like toHttp, but for rule violations and rejected imports it returns a 422 body that carries
 * `details` (field names, row numbers and codes only, never submitted values).
 */
export function problemResult(error: unknown, requestId: string): JsonResult {
  if (
    error instanceof GovernanceError &&
    (error.code === 'validation_failed' || error.code === 'import_rejected')
  ) {
    return {
      status: 422,
      body: {
        error: {
          code: error.code,
          message: error.message,
          request_id: requestId,
          details: error.details,
        },
      },
    };
  }
  return toHttp(error);
}
