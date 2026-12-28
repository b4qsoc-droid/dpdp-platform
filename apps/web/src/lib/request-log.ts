/**
 * Which request lines `next dev` must not print (next.config.ts, `logging.incomingRequests.ignore`).
 *
 * The dev server prints one line per request with the whole URL, query string included. Next can drop
 * a line but cannot edit it, so a line is dropped when its URL could carry a credential or personal
 * data. `next start` prints no request lines, and our own JSON logger redacts the same parameter names
 * (`@dpdp/logging`, redact.ts). No request body is ever printed by either.
 *
 * Plain module, no `server-only`: next.config.ts loads it outside the Next runtime.
 */

/** Query parameters whose value must never reach a log: credentials, one-time codes, contact details. */
export const SENSITIVE_QUERY_PARAMS = [
  'password',
  'token',
  'code',
  'otp',
  'secret',
  'email',
] as const;

/** A parameter whose name contains one of those words (`password`, `access_token`, `otp_code`, ...). */
const SENSITIVE_PARAM = new RegExp(
  `[?&][^=&#]*(?:${SENSITIVE_QUERY_PARAMS.join('|')})[^=&#]*=`,
  'i',
);

/**
 * The sign-in, sign-up, email confirmation, password reset, MFA, invitation and privacy-centre
 * verification pages and Better Auth's routes, with any query string at all: their URLs carry tokens,
 * addresses and return paths, and nothing about them is worth a log line.
 */
const AUTH_ROUTE_WITH_QUERY =
  /^(?:https?:\/\/[^/]+)?\/(?:sign-in|sign-up|verify-email|forgot-password|reset-password|accept-invitation|mfa\/(?:setup|verify)|p\/[^/?#]+\/verify|api\/auth(?:\/[^?#]*)?)\/?\?/i;

export const REQUEST_LOG_IGNORE: RegExp[] = [SENSITIVE_PARAM, AUTH_ROUTE_WITH_QUERY];

/** Whether `next dev` may print a request line for this URL (path and query, as Node sees it). */
export function mayLogRequestUrl(url: string): boolean {
  return !REQUEST_LOG_IGNORE.some((pattern) => pattern.test(url));
}
