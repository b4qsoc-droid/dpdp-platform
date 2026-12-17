# ADR 0001: Self-hosted Better Auth instead of a managed auth service

| Field    | Value                                                               |
| -------- | ------------------------------------------------------------------- |
| Status   | **Accepted** (product owner approval, 17 Dec 2026)                  |
| Date     | 17 Dec 2026                                                         |
| Deciders | Principal architect (proposed), product owner (approved)            |
| Affects  | M04 Authentication, M05 RBAC, T03 acceptance tests, `packages/auth` |

## Context

Blueprint module M04 asks for "Managed login/reset, admin MFA, logout/revocation; no homemade
password flow". The "Non-negotiable security gates" add session expiry, admin MFA and rate
limits, and T03 requires "Admin MFA, reset, session expiry/revocation; public portal cannot
access admin routes".

"Managed" can mean a hosted identity provider (a third-party SaaS that stores our users), or
simply "not homemade". The blueprint's own reasoning ("no homemade password flow") points to the
second meaning. Its intent is to avoid custom password, token and MFA code.

## Decision

Use **Better Auth 1.7.30**, an open-source authentication library, running in-process in our
application and storing identity data in our own PostgreSQL (India region). It **replaces the
blueprint's "managed auth"** wording. We write no password hashing, reset-token, verification-token,
session-token or TOTP code ourselves.

Configured in `packages/auth/src/auth.ts`:

- email + password with mandatory email verification, minimum 12 characters, no auto sign-in;
- password reset by emailed single-use token (1 h), which revokes all existing sessions;
- sessions: 30 min idle timeout (sliding), 8 h absolute lifetime, no cookie cache (revocation
  takes effect on the next request), sign-out and "revoke other sessions";
- TOTP MFA (Better Auth two-factor plugin) with backup codes and account lockout. "Trust this
  device" is disabled. Client admins and all platform staff need a session that passed a second
  factor (`sessions.mfa_verified_at`); enrolment alone does not count;
- rate limits in Redis: per IP (Better Auth) and per email (our before-hook);
- a separate database role (`dpdp_auth`) that can reach only the identity tables.

## Why

1. **Not homemade.** It meets the blueprint's actual constraint. The library is widely used and
   maintained, and we pin and review its versions.
2. **Data stays in our database and region.** No identity data or session metadata goes to
   another processor. That keeps our own data map, subprocessor list and DPA simpler. This is a
   product choice. We do not claim it is a statutory requirement: the DPDP Act, 2023 permits
   cross-border transfer except to countries the Government restricts.
3. **Tenant model fit.** Memberships, roles, tenant selection and MFA enforcement live next to
   the RLS-protected data. We do not have to sync them with an external directory.
4. **Cost and lock-in.** No per-user fees, and no migration project if we change hosting.
5. **Timeline.** It runs entirely in local Docker (Mailpit for email), so all three developers
   can test T03 end to end without external accounts before 26 Dec.

## Consequences and risks we accept

- **We operate it.** Patching Better Auth, monitoring for credential stuffing and email
  deliverability are our responsibility. Mitigations: exact version pins, dependency scanning in
  CI (Step 11) and Redis rate limits.
- **Not included today:** breached-password screening, SSO/SAML/OIDC for client staff, WebAuthn
  passkeys, risk-based sign-in. Better Auth has plugins for several of these. They can be enabled
  later without a schema redesign.
- **Raw IP and user agent in `sessions`.** Better Auth stores them for session management. They
  sit only in identity tables (role `dpdp_auth`) and are deleted with the session. Audit rows
  store HMACs instead.
- **Proxy trust.** Rate limiting uses `X-Forwarded-For`. Production must sit behind a proxy or
  load balancer that overwrites this header.

## Alternatives considered

| Option                                      | Why not chosen now                                                                                      |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Hosted identity provider (managed SaaS IdP) | Adds a processor holding staff identities, per-user cost, external setup needed for local and CI tests. |
| Custom auth on Node `crypto`                | Explicitly prohibited ("no homemade password flow").                                                    |
| Auth.js / NextAuth credentials provider     | Discourages credentials auth and has no built-in TOTP, so we would write MFA ourselves.                 |

## Reversibility

If the product owner requires a hosted IdP, only `packages/auth` and the five identity tables
(`users`, `sessions`, `accounts`, `verifications`, `two_factors`) change. Tenancy, RBAC (`can`),
`withTenant`, RLS and every module are independent of the identity provider: they consume a
verified user id and an MFA flag.

## Sign-off

- [x] Product owner approves "Better Auth, self-hosted" as meeting M04 "managed auth"
      (17 Dec 2026).
- [ ] ~~Or: the product owner names a hosted IdP.~~ Not applicable.

## Follow-up decisions (product owner, 17 Dec 2026)

- **MFA roles.** An MFA-verified session is required for client admins, privacy officers,
  consultants, auditors and all platform staff. MFA is optional for department owners.
  Enforced in `packages/auth/src/rbac.ts` (`MFA_REQUIRED_ROLES`, `canPlatform`).
- **Session lifetime.** Better Auth's own session expiry is the same 8-hour absolute limit
  (`expiresIn` = `SESSION_MAX_AGE_SECONDS`, `disableSessionRefresh: true`), so `/api/auth/*`
  enforces it natively. The 30-minute idle timeout is enforced on `sessions.updated_at` by a
  Better Auth before-hook and by the `/api/v1` session resolver (`session-policy.ts`).
