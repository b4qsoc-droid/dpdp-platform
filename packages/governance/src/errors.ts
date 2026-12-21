/** Domain errors raised by governance services. Routes map them to the API error envelope. */
export type GovernanceErrorCode =
  | 'not_found'
  | 'conflict'
  | 'invalid_reference'
  | 'import_rejected'
  | 'idempotency_key_reused'
  | 'validation_failed'
  | 'invalid_state'
  | 'separation_of_duties'
  | 'file_rejected'
  | 'file_not_ready'
  | 'blocked_by_hold';

export class GovernanceError extends Error {
  constructor(
    readonly code: GovernanceErrorCode,
    message: string,
    /** Safe to return to the client: codes, row numbers and column names only. */
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'GovernanceError';
  }
}

/** Prisma error code (P2002 unique, P2003 foreign key) without importing generated code. */
export function prismaCode(error: unknown): string | null {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : null;
  }
  return null;
}
