import type { AuthServerOptions } from '@dpdp/auth';
import { createConsentRoutes } from '@dpdp/consent';
import { createPrivacyRoutes } from '@dpdp/privacy';
import { createWebhookRoutes } from '@dpdp/webhooks';

/**
 * The routes of the packages that depend on @dpdp/auth, in one place. server.ts passes this to
 * createAuthServer, and the release gates (test/release-gates) build their server from it too, so
 * the T02/T03 sweeps run against exactly the production route composition.
 */
export const composeRoutes: NonNullable<AuthServerOptions['extraRoutes']> = ({
  mailer,
  hasher,
  redis,
}) => [
  ...createConsentRoutes({ hasher, redis, publicBaseUrl: process.env.PUBLIC_BASE_URL }),
  ...createPrivacyRoutes({ hasher, mailer, redis }),
  ...createWebhookRoutes(),
];
