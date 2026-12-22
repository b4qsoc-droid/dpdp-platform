import 'server-only';
import { sdkIntegrity } from './sdk-delivery';

/** Replaced at build time with the contents of packages/web-sdk/dist/sdk.js (next.config.ts, DefinePlugin). */
declare const __DPDP_SDK_SOURCE__: string;

export const SDK_SOURCE: string = __DPDP_SDK_SOURCE__;
export const SDK_INTEGRITY = sdkIntegrity(SDK_SOURCE);
