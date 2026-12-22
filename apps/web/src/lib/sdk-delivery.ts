import { createHash } from 'node:crypto';

/**
 * The browser SDK as a public, versioned, immutable file. The bytes come from packages/web-sdk at build
 * time (see sdk-asset.ts); nothing is copied by hand. The major version is part of the path: bytes that
 * ship under /sdk/v1/ must never change again (customers pin them with an integrity hash and browsers
 * cache them for a year), so a change that alters the file ships under a new path.
 */
export const SDK_PATH = '/sdk/v1/sdk.js';

/** Subresource Integrity value for a script tag (`integrity="..."`). */
export const sdkIntegrity = (source: string) =>
  `sha384-${createHash('sha384').update(source).digest('base64')}`;

/**
 * Script loading from another site needs: a JavaScript content type, CORS (`crossorigin="anonymous"` is
 * required for integrity on a cross-origin script, so the response must allow any origin, without
 * credentials) and a cross-origin resource policy (the app's own pages use same-origin).
 */
export const SDK_HEADERS = {
  'content-type': 'text/javascript; charset=utf-8',
  'cache-control': 'public, max-age=31536000, immutable',
  'access-control-allow-origin': '*',
  'cross-origin-resource-policy': 'cross-origin',
  'x-content-type-options': 'nosniff',
} as const;

export const sdkResponse = (source: string) => new Response(source, { headers: SDK_HEADERS });

/** Where the install snippet loads the SDK from: PUBLIC_BASE_URL until the CDN hostname is decided. */
export function sdkUrl(env: { PUBLIC_BASE_URL?: string; APP_BASE_URL: string }) {
  return `${new URL(env.PUBLIC_BASE_URL || env.APP_BASE_URL).origin}${SDK_PATH}`;
}
