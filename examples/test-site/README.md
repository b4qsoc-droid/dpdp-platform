# Synthetic consent test site

A static page for exercising `@dpdp/web-sdk` against a local API. **Everything is synthetic**:
the "analytics" script and "marketing pixel" are local files that set a cookie
(`_test_analytics`, `_test_marketing`) and a window flag (`__analyticsLoaded`, `__pixelLoaded`).
No real personal data is used or collected. Not a production setup.

## Run it

Repository root, PowerShell. Needs Docker (Postgres, Redis, Mailpit) and a `.env` from
`pnpm setup:env`.

```powershell
pnpm infra:up
pnpm db:deploy
pnpm --filter @dpdp/web build                  # builds the SDK (packages/web-sdk/dist/sdk.js) and the web app
pnpm --filter @dpdp/consent seed:test-site     # synthetic tenant, application, notice, categories
pnpm --filter @dpdp/web exec next start --port 4012   # the app serves the SDK at /sdk/v1/sdk.js
pnpm --filter @dpdp/consent dev:test-site      # site on :4010, API on :4011 (TEST_SITE_PORT=4110 moves them to :4110/:4111)
```

Open <http://localhost:4010/>.

`seed:test-site` creates, in the **local development database** (it refuses a non-local host):

| What            | Value                                                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Application     | "Synthetic test site", `DEVELOPMENT`, public site key `sk_testsite_example_0001` (fixed, not a secret)                   |
| Verified domain | `localhost` (allowed for `DEVELOPMENT` applications only)                                                                |
| Purposes        | `site_statistics`, `site_marketing` (both CONSENT, APPROVED, optional)                                                   |
| Notice          | published WEB notice `en-IN` listing both purposes                                                                       |
| Categories      | `strictly_necessary` (essential), `analytics` -> `site_statistics`, `marketing` -> `site_marketing`                      |
| Trackers        | cookies `_test_analytics`, `_test_marketing`; scripts `localhost:4010/fake-analytics.js`, `localhost:4010/fake-pixel.js` |
| Server API key  | written to `examples/test-site/.seed.json` (gitignored), used by the Playwright test to call `/processing/validate`      |

Running it again reuses the application and issues a new server key. To start from nothing:
`pnpm infra:reset`, then the commands above.

## What to try

1. Before any choice: both state lines say `no`, no `_test_*` cookie, banner at the bottom.
2. **Accept all**: both scripts run, both cookies appear.
3. **Reject all** (or _Customise_, tick one box, _Save my choices_): only what you ticked runs.
4. Withdrawing from code needs a subject token signed by the site's backend (docs/integration/subject-token.md).
   This site's tiny backend is `/subject-token?subject=<ref>` (synthetic, signs for any subject; a real site
   signs for the logged-in user only): `dpdp.withdraw('site_statistics', { subjectToken: () =>
fetch('/subject-token?subject=' + ref).then((r) => r.text()) })`.
5. _Add the analytics script from page code_ injects `<script src="/fake-analytics.js">` the way a tag
   manager would. Without consent the SDK holds it back (it becomes an inert `text/plain` script).

## How it is wired

- The two optional scripts are written as `<script type="text/plain" data-dpdp-category="..."
data-src="...">`. The SDK turns them into real scripts only after that category's purpose is GRANTED.
- The SDK is loaded last, from the web app (`http://localhost:4012/sdk/v1/sdk.js`, another origin), with `integrity`,
  `crossorigin="anonymous"`, `data-site-key` and `data-api-base`. The dev server fills in the address and the hash it reads
  from the app. Add `?bad_sri=1` to send a wrong hash and watch the browser refuse the script.
- The dev server sends `Content-Security-Policy: default-src 'none'; script-src 'self' http://localhost:4012; style-src
'self'; img-src 'self'; connect-src http://localhost:4011`. The page has no inline script or style,
  so it also demonstrates that the SDK works under a strict CSP. Add `?csp=off` to compare.
- The API on :4011 is the real `/api/v1` router, composed like `apps/web` (`createAuthServer` plus the consent
  routes). Its CORS handling is D1's (`packages/auth/src/cors.ts`): only an Origin that is a verified domain of
  the site key's application is answered. The seed verifies `localhost`; open the site as
  <http://127.0.0.1:4010/> (not verified) and the browser blocks the SDK, so no banner appears.

To point the page at another stack, change `data-site-key` and `data-api-base` in `index.html`, make
sure the page's host is a VERIFIED domain of that application, and allow the API in the CSP.
