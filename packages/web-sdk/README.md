# @dpdp/web-sdk

Browser consent SDK (v1): banner, preference panel, consent capture and script blocking.
Zero runtime dependencies, ES2019, no `eval`, no `innerHTML`. About 7 KB gzip.

## Install

```html
<script
  src="https://<app-host>/sdk/v1/sdk.js"
  integrity="sha384-<hash>"
  crossorigin="anonymous"
  data-site-key="PUBLIC_SITE_KEY"
  data-api-base="https://<api-host>"
  defer
></script>
```

| Attribute       | Required | Meaning                                                                                   |
| --------------- | -------- | ----------------------------------------------------------------------------------------- |
| `data-site-key` | yes      | The application's public site key (not a secret).                                         |
| `data-api-base` | yes      | API origin. Must be `https:` (`http:` only for `localhost`). The SDK adds `/api/v1`.      |
| `data-locale`   | no       | Preferred notice locale; the server falls back to the notice's earliest published locale. |
| `nonce`         | no       | Your CSP nonce. Reused for the stylesheet fallback and for scripts the SDK activates.     |

`/sdk/v1/` is the **major version** of the path. `window.dpdp.version` is the exact version. Breaking
changes get `/sdk/v2/`; v1 keeps working.

The web app builds this package and serves the bundle at `/sdk/v1/sdk.js`: `Cache-Control: public,
max-age=31536000, immutable`, `Content-Type: text/javascript`, `Access-Control-Allow-Origin: *` and
`Cross-Origin-Resource-Policy: cross-origin`. The **Developer centre** and **Applications** screens show the
snippet with the `integrity` hash of the exact bytes served (also `sha384` of `dist/sdk.js`:
`openssl dgst -sha384 -binary dist/sdk.js | openssl base64 -A`). `crossorigin="anonymous"` is required for the
browser to check the hash on another site. The host is `PUBLIC_BASE_URL` until the CDN hostname is decided.
Because the file is cached for a year, bytes published under `/sdk/v1/` never change: anything that changes the
bundle ships under a new path.

The page's host must be a **VERIFIED domain** of the application (M07), otherwise `GET /sdk/config`
returns 403 and the SDK shows nothing (optional scripts stay blocked).

## Tag optional scripts (this is what makes blocking work)

```html
<!-- external -->
<script
  type="text/plain"
  data-dpdp-category="analytics"
  data-src="https://cdn.example.test/stats.js"
></script>
<!-- inline -->
<script type="text/plain" data-dpdp-category="marketing">
  /* code */
</script>
```

`data-dpdp-category` is the category `key` from M11. The SDK creates a real script element (copying
attributes, the `nonce`, and `data-type` as `type` if you need `module`) **only after that category's
purpose is GRANTED**. A category key the config does not know is never activated.

### What is and is not blocked

Only things you explicitly configured:

- scripts you tagged as above;
- scripts whose URL matches a configured **SCRIPT tracker** of a category that is not granted, when page
  code adds them (`el.src = …`, `setAttribute('src', …)`, or a `MutationObserver` fallback);
- first-party cookies matching a configured **COOKIE tracker** (exact name or `prefix*`) of a category that
  is not granted, on the current host and its parent domains (down to two labels), path `/`.

Limits, stated plainly:

- **Scripts that run before the SDK loads cannot be blocked.** Tag them, or load the SDK first and
  early.
- Cookies are deleted by name on host and parent domains at path `/`. A cookie set with another path or
  on a public-suffix domain is not touched. HttpOnly and third-party cookies cannot be seen or removed.
- Scripts that already executed stay in memory when consent is withdrawn; the SDK stops future loads and
  removes the configured cookies, it cannot unload code. Reload the page if that matters to you.
- PIXEL, LOCAL_STORAGE and OTHER trackers are not enforceable and are not accepted by the M11 API.
- Cookies listed in the `essential` category's COOKIE trackers are protected from deletion, as is anything
  starting with `dpdp_`.

## Behaviour

- **Subject.** If the page does not call `identify`, the SDK creates a random 128-bit reference
  (`anon_<32 hex>`) in the first-party cookie `dpdp_sid` (SameSite=Lax, Secure, 1 year). It is
  **pseudonymous and per browser**: another browser, a cleared cookie or private mode is a new subject. It is
  sent as `X-Subject-Ref` and `subject_ref`; the server stores only an HMAC. The API has no `ref_type`
  field, so the `anon_` prefix is how anonymous refs are told apart. The server treats exactly
  `anon_` + 32 lower-case hex characters as anonymous, and **refuses every other `anon_…` reference**
  (`identify()` refuses it too, `422 reserved_subject_ref`), so a known id can never pass as anonymous.
- **identify(ref).** Pass an opaque id you control, never an email or phone number (an email-shaped value
  is refused). Before the script loads, use the queue:
  `window.dpdpQueue = window.dpdpQueue || []; window.dpdpQueue.push(['identify', ref]);`
  The first config request then already carries it. Calling `identify` later re-binds the token and
  discards the saved choice of the previous subject. The subject is still self-declared by the page; this is
  not Data Principal authentication.
- **Banner and panel.** Notice title, purposes and cookie categories come from the config and are rendered
  with `textContent`. Required purposes are shown as required; optional purposes and non-essential
  categories are **never pre-ticked**. Accept all and Reject all are identical buttons. "Reject all" still
  grants _required_ purposes, which the API does not allow declining. A link to `notice_url` appears only
  when the config has one (it is `null` until the privacy centre, M14, serves notices).
- **Submit.** One `POST /consent/events` per submission with `sdk_token`, a random `nonce`,
  `Idempotency-Key`, `occurred_at` and one decision per purpose. Network errors and 5xx are retried up to
  3 times with backoff, **with the same key and nonce**. A 401 refreshes the token and retries with the
  same key and nonce. A grant takes effect only after the receipt comes back; a decline takes effect
  immediately. If the notice version changed meanwhile, the SDK asks again instead of recording.
- **Storage.** `localStorage.dpdp_consent` = `{ v, receipt_id, notice_version_id, fp, saved_at, decisions }`.
  `fp` is a 32-bit fingerprint that only tells "same subject" from "another user on this browser"; no ref or
  personal data is stored. A choice is reused only for the same notice version.
- **Failure.** If the config cannot be loaded there is no banner and optional scripts stay blocked.

## Public API

```js
window.dpdp.version; // "1.0.0"
await dpdp.identify(ref); // see above
await dpdp.open(); // re-open the panel (also: any element with data-dpdp-open)
dpdp.getConsent(); // { purpose_key: 'GRANTED' | 'DECLINED' | 'WITHDRAWN' }
await dpdp.withdraw('purpose_key'); // anonymous visitor: no token needed
await dpdp.withdraw('purpose_key', { subjectToken }); // identified subject: token from your backend
dpdp.setSubjectToken(() => fetch('/my-backend/subject-token').then((r) => r.text())); // used by the banner too
// withdraw() POSTs /consent/withdraw; it blocks at once, records, and rejects on failure
const off = dpdp.on('change', (consent) => {});
document.addEventListener('dpdp:consent-change', (e) => e.detail.consent);
```

## Withdrawing: anonymous visitors versus identified subjects

**Anonymous visitors** (the SDK's own random id, no `identify()`) withdraw, or untick a purpose they
granted and save, with one click: the request carries the `sdk_token` bound to that random id, which
nobody else can guess. No token is needed.

**Identified subjects** (after `identify(ref)`) must prove who they are. Un-ticking a purpose that was
granted, in the banner or panel, is a withdrawal and is sent through `withdraw()`. Give the SDK a token
source (`subjectToken` option, `dpdp.setSubjectToken(fn)` or `window.dpdpQueue.push(['setSubjectToken', fn])`);
without one the banner shows "please sign in" and records nothing (the page still stops the purpose).

A site key is public, so it cannot prove who is withdrawing. For identified subjects `withdraw()` sends an
`X-Subject-Token` that **your own backend** signs for the logged-in subject with a per-application
subject-signing secret (created under the application in the workspace; shown once). The secret must never
reach a browser or app, and the signing helper is **not** part of this SDK.

```js
// subjectToken: a string (one purpose) or a function that fetches a new token from your backend each call.
await dpdp.withdraw('analytics_use', {
  subjectToken: await (await fetch('/my-backend/subject-token')).text(),
});
await dpdp.withdraw(['analytics_use', 'offers'], {
  subjectToken: () => fetch('/my-backend/subject-token').then((r) => r.text()),
});
```

A token is single use and lives at most 10 minutes. Format, signing example and error codes:
`docs/integration/subject-token.md`.

## Subject reference and the privacy centre

To let a Data Principal manage consent in the privacy centre, identify them to the SDK and your backend
with their **normalised email** (trimmed, lower-case) as the subject reference. The privacy centre
verifies the email by one-time code and matches consent recorded under that exact value (stored as an
HMAC, never the address). Other identifiers are not found by the portal. `identify()` stays self-declared
by the page; only the portal's email verification proves control of the address.

## Content Security Policy

No inline style attributes and no `eval`. The stylesheet is a constructed stylesheet (not subject to
`style-src`); if the browser lacks them, a `<style nonce>` with the script tag's nonce is used. A policy
that works (the test site runs under it):

```
script-src 'self' https://<app-host>;
style-src  'self';
connect-src https://<api-host>;
```

Scripts the SDK activates need your own `script-src` allowance (or the `nonce`, which it copies).

## Build and test

```powershell
pnpm --filter @dpdp/web-sdk build   # dist/sdk.js (IIFE), dist/index.js (ESM), dist/types
pnpm --filter @dpdp/web-sdk test    # vitest + happy-dom, also checks bundle size and source rules
```

Not yet done: translated UI labels (English only), a CDN host, publishing to npm, Shadow DOM isolation
from host-page CSS.
