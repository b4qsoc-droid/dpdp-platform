import { RelayError, TenantJobError } from '@dpdp/database';
import { UnrecoverableError } from 'bullmq';

/**
 * Anything thrown out of a job processor is turned into one of these, so the text BullMQ stores in
 * Redis (failedReason) and the job_runs / notifications error columns are a short machine code.
 * Library errors (Prisma, nodemailer, ioredis) can contain parameter values or addresses.
 */
export class JobError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'JobError';
  }
}

/** Not retried: the same input would fail the same way. */
export class PermanentJobError extends UnrecoverableError {
  constructor(readonly code: string) {
    super(code);
    this.name = 'PermanentJobError';
  }
}

export function errorCode(err: unknown): string {
  if (err instanceof JobError || err instanceof PermanentJobError || err instanceof RelayError) {
    return err.code;
  }
  if (err instanceof TenantJobError) return err.code;
  return 'internal_error';
}

/** The sanitized form of any error; a closed, missing or malformed tenant is permanent. */
export function toSafeError(err: unknown): JobError | PermanentJobError {
  if (err instanceof PermanentJobError || err instanceof JobError) return err;
  if (err instanceof TenantJobError) {
    return err.code === 'tenant_closed' ||
      err.code === 'tenant_not_found' ||
      err.code === 'invalid_payload'
      ? new PermanentJobError(err.code)
      : new JobError(err.code);
  }
  return new JobError('internal_error');
}

/** Maps a mail transport failure to a code. The message is never read. */
export function mailErrorCode(err: unknown): string {
  const e = err as { code?: unknown; responseCode?: unknown } | null;
  const code = typeof e?.code === 'string' ? e.code : '';
  const response = typeof e?.responseCode === 'number' ? e.responseCode : 0;
  if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') return 'smtp_timeout';
  if (code === 'EAUTH') return 'smtp_auth_failed';
  if (
    code === 'ECONNECTION' ||
    code === 'ECONNREFUSED' ||
    code === 'ESOCKET' ||
    code === 'EDNS' ||
    code === 'ENOTFOUND'
  ) {
    return 'smtp_unreachable';
  }
  if (response >= 500) return 'smtp_rejected';
  if (response >= 400) return 'smtp_temporary';
  return 'smtp_failed';
}
