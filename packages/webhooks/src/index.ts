import type { RouteDefinition } from '@dpdp/auth';
import { webhookRoutes, type WebhookRoutesOptions } from './routes.js';

export type { WebhookRoutesOptions };
export const createWebhookRoutes = (options: WebhookRoutesOptions = {}): RouteDefinition[] =>
  webhookRoutes(options);

export {
  REDELIVERY_EVENT,
  TEST_EVENT,
  WEBHOOK_EVENT_TYPES,
  isSubscribable,
  type WebhookEventType,
} from './event-types.js';
export { PREVIOUS_SECRET_GRACE_MS } from './routes.js';
export { readSigningSecret, secretContext, storeSigningSecret } from './secrets.js';
export {
  SIGNATURE_TOLERANCE_SECONDS,
  generateSigningSecret,
  signBody,
  signatureHeader,
  verifySignature,
} from './signing.js';
export {
  SsrfError,
  dnsResolver,
  isBlockedAddress,
  vetWebhookUrl,
  type ResolvedAddress,
  type Resolver,
  type SsrfCode,
  type VettedTarget,
} from './ssrf.js';
