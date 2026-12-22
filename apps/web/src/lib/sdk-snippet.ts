/** The install snippet is code, not UI text. `<sdk-host>` stays a placeholder: no SDK host is configured yet. */
export const sdkSnippet = (siteKey: string, apiBase: string) => `<script
  src="https://<sdk-host>/dpdp/v1/sdk.js"
  data-site-key="${siteKey}"
  data-api-base="${apiBase}"
  defer
></script>`;
