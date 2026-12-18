/**
 * Errors the compliance service raises. The route layer (packages/auth) maps `kind` to an HTTP status:
 * not_found -> 404, conflict -> 409, validation -> 400, unprocessable -> 422, forbidden -> 403.
 */
export type ComplianceErrorKind =
  'not_found' | 'conflict' | 'validation' | 'unprocessable' | 'forbidden';

export class ComplianceError extends Error {
  constructor(
    readonly kind: ComplianceErrorKind,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ComplianceError';
  }
}

export const notFound = (what = 'Not found') => new ComplianceError('not_found', 'not_found', what);
export const conflict = (code: string, message: string) =>
  new ComplianceError('conflict', code, message);
export const invalid = (code: string, message: string) =>
  new ComplianceError('validation', code, message);
export const unprocessable = (code: string, message: string) =>
  new ComplianceError('unprocessable', code, message);
export const forbiddenError = (code: string, message: string) =>
  new ComplianceError('forbidden', code, message);
