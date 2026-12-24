import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnvConfig } from '@next/env';
import type { NextConfig } from 'next';
import { REQUEST_LOG_IGNORE } from './src/lib/request-log';

// One .env for the whole repository (the same file the worker and the tests read). Next only loads
// the one in apps/web by default. Values already in the environment (CI, the e2e runner) win.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
loadEnvConfig(repoRoot, process.env.NODE_ENV !== 'production', undefined, true);

// The container image sets NEXT_OUTPUT=standalone (apps/web/Dockerfile): a self-contained server in
// .next/standalone with only the files the build traced. Local `next start` and the e2e run are unchanged.
const standalone = process.env.NEXT_OUTPUT === 'standalone';

const config: NextConfig = {
  ...(standalone ? { output: 'standalone' as const, outputFileTracingRoot: repoRoot } : {}),
  // The workspace packages ship TypeScript source.
  transpilePackages: [
    '@dpdp/auth',
    '@dpdp/consent',
    '@dpdp/crypto',
    '@dpdp/database',
    '@dpdp/governance',
    '@dpdp/privacy',
    '@dpdp/webhooks',
    '@dpdp/i18n',
    '@dpdp/shared-types',
    '@dpdp/ui',
  ],
  // Native / Node-only libraries stay outside the bundle and are required at runtime.
  serverExternalPackages: ['pg', 'ioredis', 'nodemailer', '@prisma/client', '@prisma/adapter-pg'],
  poweredByHeader: false,
  reactStrictMode: true,
  // `next dev` prints each request's URL, query string included, and can only drop a line, not edit it:
  // lines whose URL may carry a password, token, code, otp, secret or email are not printed at all
  // (src/lib/request-log.ts). Server function arguments are never printed (the app has none today).
  logging: { incomingRequests: { ignore: REQUEST_LOG_IGNORE }, serverFunctions: false },
  experimental: {
    // forbidden() and forbidden.tsx: a page the member's role does not include answers HTTP 403.
    authInterrupts: true,
  },
  // The workspace packages import their own files as './x.js' (TypeScript NodeNext style) and ship
  // .ts source. Turbopack cannot map .js to .ts, webpack can: scripts pass --webpack.
  webpack(webpackConfig) {
    webpackConfig.resolve = webpackConfig.resolve ?? {};
    webpackConfig.resolve.extensionAlias = {
      ...webpackConfig.resolve.extensionAlias,
      '.js': ['.ts', '.tsx', '.js'],
      '.mjs': ['.mts', '.mjs'],
    };
    return webpackConfig;
  },
  // Never expose a secret by accident: the app has no NEXT_PUBLIC_ variable.
  env: {},
};

export default config;
