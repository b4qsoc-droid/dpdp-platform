/**
 * `next dev` never prints a request line whose URL may carry a credential or personal data (the rule in
 * src/lib/request-log.ts, wired into next.config.ts). Checked with Next's own filter function, so the
 * shape of the setting is proven too, not only the patterns.
 */
// Next's dev request logger (pinned version); `ignoreLoggingIncomingRequests` decides whether a line is printed.
import { ignoreLoggingIncomingRequests } from 'next/dist/server/dev/log-requests.js';
import { describe, expect, it } from 'vitest';
import {
  REQUEST_LOG_IGNORE,
  SENSITIVE_QUERY_PARAMS,
  mayLogRequestUrl,
} from '../src/lib/request-log';

const logging = { incomingRequests: { ignore: REQUEST_LOG_IGNORE } };
const printed = (url: string) =>
  !ignoreLoggingIncomingRequests({ url } as never, logging as never) && mayLogRequestUrl(url);

describe('next dev request log', () => {
  it('covers exactly the parameters D1 named', () => {
    expect([...SENSITIVE_QUERY_PARAMS].sort()).toEqual(
      ['code', 'email', 'otp', 'password', 'secret', 'token'].sort(),
    );
  });

  it.each([
    // A form that went out as GET (no script): the whole URL would be the password.
    '/sign-in?email=someone%40example.test&password=synthetic-typed-value-1',
    '/sign-up?name=Synthetic&email=someone%40example.test&password=x',
    // Better Auth's confirmation and the invitation link carry tokens.
    '/api/auth/verify-email?token=abc.def.ghi&callbackURL=%2Fsign-in%3Fverified%3D1',
    '/accept-invitation?token=synthetic',
    // The password reset link, and the reset pages with any query at all.
    '/reset-password?token=synthetic-reset-token',
    '/reset-password?t=synthetic',
    '/forgot-password?next=%2Fworkspace',
    // An address after sign-up; a return path on sign-in; a client-side navigation's _rsc query.
    '/verify-email?email=someone%40example.test',
    '/sign-in?next=%2Fworkspace',
    '/mfa/verify?_rsc=1x2y3',
    '/p/synthetic-centre/verify?purpose=grievance',
    // Anywhere else, whatever the parameter is called and however it is cased.
    '/governance/inventory?OTP=123456',
    '/anything?access_token=abc',
    '/anything?a=1&user_email=someone%40example.test',
    '/anything?secret=1',
    '/anything?code=1',
    'http://localhost:3000/sign-in?password=x',
  ])('does not print %s', (url) => {
    expect(printed(url)).toBe(false);
  });

  it.each([
    '/sign-in',
    '/sign-up',
    '/forgot-password',
    '/reset-password',
    '/mfa/setup',
    '/workspace',
    '/governance/inventory?cursor=01900000-0000-7000-8000-000000000000',
    '/api/v1/data-assets?limit=50',
    '/consent/webhooks/01900000-0000-7000-8000-000000000000?_rsc=abc',
  ])('still prints %s', (url) => {
    expect(printed(url)).toBe(true);
  });
});
