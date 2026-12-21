import type { AuthServerOptions } from '@dpdp/auth';
import { createConsentRoutes, type DomainVerifier } from '@dpdp/consent';
import { createPrivacyRoutes } from '@dpdp/privacy';
import { createWebhookRoutes, type Resolver } from '@dpdp/webhooks';

/** Test seams for the two lookups that need the public internet. Production passes nothing. */
export interface ComposeSeams {
  /** Domain-ownership proof (DNS TXT by default). */
  verifier?: DomainVerifier;
  /** DNS resolver of the webhook SSRF guard. */
  resolver?: Resolver;
}

type ExtraRoutes = NonNullable<AuthServerOptions['extraRoutes']>;

/**
 * The routes of the packages that depend on @dpdp/auth, in one place. server.ts passes this to
 * createAuthServer, and the release gates (test/release-gates) build their server from it too, so
 * the T02/T03 sweeps run against exactly the production route composition.
 */
export const composeRoutes = (
  { mailer, hasher, redis }: Parameters<ExtraRoutes>[0],
  seams: ComposeSeams = {},
): ReturnType<ExtraRoutes> => [
  ...createConsentRoutes({
    hasher,
    redis,
    publicBaseUrl: process.env.PUBLIC_BASE_URL,
    ...(seams.verifier ? { verifier: seams.verifier } : {}),
  }),
  ...createPrivacyRoutes({ hasher, mailer, redis }),
  ...createWebhookRoutes(seams.resolver ? { resolver: seams.resolver } : {}),
];
