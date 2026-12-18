export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Seconds for a `Retry-After` header (429 responses). */
    readonly retryAfter?: number,
    /** Extra top-level fields of the error response (for example the issues of a rejected document). */
    readonly extra?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export const unauthenticated = (message = 'Authentication required') =>
  new HttpError(401, 'unauthenticated', message);
export const forbidden = (
  code = 'forbidden',
  message = 'You do not have access to this resource',
) => new HttpError(403, code, message);
export const notFound = (message = 'Not found') => new HttpError(404, 'not_found', message);
