# Withdrawing consent from your website: the subject token

A site key is public (it sits in your page). It can record a visitor's choices, but it cannot prove **who**
is withdrawing. How a withdrawal is proven depends on the **subject reference**:

| subject reference                                                 | withdraw, or decline a purpose already granted                                       |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| **Anonymous**: exactly `anon_` + 32 lower-case hex (SDK's cookie) | the `sdk_token` bound to that subject is enough. One click, no token. Nothing to do. |
| **Identified**: anything else (your user ids)                     | an `X-Subject-Token` that **your own backend** signs for the logged-in subject.      |

The anonymous id is 128 random bits in a first-party cookie, so it cannot be guessed. Because of that, the
prefix `anon_` is **reserved**: an identified reference that starts with `anon_` is refused (`422
reserved_subject_ref`) by the SDK's `identify()`, by API keys and by the legacy import, so a known id can never
pass as anonymous. A first-time decline (nothing granted before) never needs a token. If an
`X-Subject-Token` is sent it is always verified.

Un-ticking a purpose that was granted and saving is a withdrawal: the SDK sends it through `withdraw()`, so for
identified subjects configure a token source once: `dpdp.setSubjectToken(() => fetch('/my-backend/subject-token').then(r => r.text()))`
(or the `subjectToken` option, or `window.dpdpQueue.push(['setSubjectToken', fn])` before the script loads). Without
one the banner tells the visitor to sign in and records nothing. A decline sent straight to
`POST /consent/events` over an existing grant of an identified subject without a valid token is refused
(`401 subject_token_required`) and no row is written.

- The secret that signs the token never leaves your server. Never put it in a browser, a mobile app or a
  public repository. The browser SDK does not contain a signer.
- Calls with an API key (server to server) and withdrawals from the privacy centre are unchanged.
- The lifetime limit of 10 minutes is a default we chose and may become configurable.

## 1. Create a signing secret

Workspace → Consent → Applications → _Subject-signing secrets_ → **Create**, or
`POST /api/v1/applications/{id}/subject-signing-secrets` (same permission as API keys: workspace admins).
The 64-hex-character `secret` is shown **once**. You also get a non-secret `kid` (key id) and a display
`prefix`. Rotate with `POST /api/v1/subject-signing-secrets/{id}/rotate` (the old secret keeps working until
you revoke it with `.../revoke`; at most two are active at a time).

## 2. Token format

The token is a standard JWS compact serialisation with **HS256**. Any JWT library that supports HS256 can sign
it, as can the `node:crypto` example below. The server accepts only `alg` = `HS256` (anything else is refused;
there is no `none` and no algorithm negotiation).

```
base64url(header) "." base64url(claims) "." base64url(signature)
```

- `header` = `{"alg":"HS256","kid":"<kid>"}` (JSON)
- `claims` = JSON with exactly these keys:

| claim | meaning                                                                                      |
| ----- | -------------------------------------------------------------------------------------------- |
| `tid` | your workspace id                                                                            |
| `aid` | the application id the site key belongs to                                                   |
| `sub` | the subject reference, exactly as your page passes it to the SDK (`identify`)                |
| `iat` | issued at, seconds since the epoch                                                           |
| `exp` | expiry, seconds since the epoch; **at most 10 minutes after `iat`** (a default, may change)  |
| `jti` | unique id, at least 128 bits of randomness (16 random bytes, base64url or 32 hex characters) |

- `signature` = HMAC-SHA-256 over the ASCII string `base64url(header) + "." + base64url(claims)`, keyed with
  the secret string **as UTF-8** (the 64 hex characters, not decoded), base64url without padding.
- A token is **single use** (`jti`). Sign a fresh one per withdrawal, on request, for the logged-in user only.

## 3. Sign it in your backend (Node, `node:crypto` only)

```js
import { createHmac, randomBytes } from 'node:crypto';

const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');

export function subjectToken({ secret, kid, tenantId, applicationId, subject }) {
  const iat = Math.floor(Date.now() / 1000);
  const header = b64({ alg: 'HS256', kid });
  const claims = b64({
    tid: tenantId,
    aid: applicationId,
    sub: subject, // the authenticated user's id in YOUR system
    iat,
    exp: iat + 300,
    jti: randomBytes(16).toString('base64url'),
  });
  const signature = createHmac('sha256', secret).update(`${header}.${claims}`).digest('base64url');
  return `${header}.${claims}.${signature}`;
}
```

Expose it behind your own login, e.g. `GET /my-backend/subject-token` returning the token for the current
user only, then in the page:

```js
await dpdp.withdraw('purpose_key', {
  subjectToken: () => fetch('/my-backend/subject-token').then((r) => r.text()),
});
```

## 4. What the server checks

Missing header, bad signature, unknown or revoked key, another application or workspace, expired,
issued in the future (more than 60 s), reused `jti`, or a `subject_ref` in the body that is not `sub`: the
request is refused and nothing is withdrawn. The single-use check is held in Redis; if it is unavailable the
request is refused (`503`), never allowed.

| status | `error.code`                                                                                                                                                                                                                                                                                   |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 401    | `subject_token_required`, `subject_token_invalid` (malformed or lives > 10 min), `subject_token_bad_signature`, `subject_token_unknown_key`, `subject_token_wrong_tenant`, `subject_token_wrong_application`, `subject_token_expired`, `subject_token_not_yet_valid`, `subject_token_replayed` |
| 403    | `subject_mismatch`                                                                                                                                                                                                                                                                             |
| 503    | `subject_token_check_unavailable`                                                                                                                                                                                                                                                              |

Management routes also return `409 max_active_secrets`, `secret_not_active`, `already_revoked`.

The browser must also send the usual `sdk_token` (it binds the request to the application and origin).
