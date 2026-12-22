import 'server-only';
import { SDK_INTEGRITY } from './sdk-asset';
import { sdkUrl } from './sdk-delivery';

/**
 * The install snippet is code, not UI text. `src` is PUBLIC_BASE_URL until the CDN hostname is decided.
 * `integrity` pins the exact file served at that path; the browser needs `crossorigin="anonymous"` to
 * check it on another site.
 */
export const sdkSnippet = (siteKey: string, apiBase: string) => `<script
  src="${sdkUrl({ PUBLIC_BASE_URL: process.env.PUBLIC_BASE_URL, APP_BASE_URL: apiBase })}"
  integrity="${SDK_INTEGRITY}"
  crossorigin="anonymous"
  data-site-key="${siteKey}"
  data-api-base="${apiBase}"
  defer
></script>`;
