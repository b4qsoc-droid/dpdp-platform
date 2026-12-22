import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnvConfig } from '@next/env';
import type { NextConfig } from 'next';

// One .env for the whole repository (the same file the worker and the tests read). Next only loads
// the one in apps/web by default. Values already in the environment (CI, the e2e runner) win.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
loadEnvConfig(repoRoot, process.env.NODE_ENV !== 'production', undefined, true);

// The container image sets NEXT_OUTPUT=standalone (apps/web/Dockerfile): a self-contained server in
// .next/standalone with only the files the build traced. Local `next start` and the e2e run are unchanged.
const standalone = process.env.NEXT_OUTPUT === 'standalone';

function readSdk(): string {
  const file = path.join(repoRoot, 'packages/web-sdk/dist/sdk.js');
  if (!existsSync(file))
    throw new Error('Build the SDK first: pnpm --filter @dpdp/web-sdk run build');
  return readFileSync(file, 'utf8');
}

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
  // The workspace packages import their own files as './x.js' (TypeScript NodeNext style) and ship
  // .ts source. Turbopack cannot map .js to .ts, webpack can: scripts pass --webpack.
  webpack(webpackConfig, { webpack }) {
    webpackConfig.resolve = webpackConfig.resolve ?? {};
    webpackConfig.resolve.extensionAlias = {
      ...webpackConfig.resolve.extensionAlias,
      '.js': ['.ts', '.tsx', '.js'],
      '.mjs': ['.mts', '.mjs'],
    };
    // The built browser SDK, inlined as a string (lib/sdk-asset.ts). `pnpm --filter @dpdp/web-sdk build`
    // runs before `next build` / `next dev` (package.json); it is not a loader so it is never re-transpiled.
    webpackConfig.plugins.push(
      new webpack.DefinePlugin({ __DPDP_SDK_SOURCE__: JSON.stringify(readSdk()) }),
    );
    return webpackConfig;
  },
  // Never expose a secret by accident: the app has no NEXT_PUBLIC_ variable.
  env: {},
};

export default config;
