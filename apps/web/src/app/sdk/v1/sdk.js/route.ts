import { SDK_SOURCE } from '@/lib/sdk-asset';
import { sdkResponse } from '@/lib/sdk-delivery';

/** GET /sdk/v1/sdk.js: the browser consent SDK, built from packages/web-sdk. No session, no cookies. */
export const dynamic = 'force-static';
export const GET = () => sdkResponse(SDK_SOURCE);
