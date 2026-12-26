// Root ESLint flat config. apps/web extends this with eslint-config-next in Step 7.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';
import dpdpWeb from './apps/web/eslint/no-hardcoded-ui-strings.mjs';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.next/**',
      '**/coverage/**',
      'packages/database/src/generated/**',
      'packages/shared-types/src/generated/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      'no-console': ['error', { allow: ['warn', 'error'] }],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  {
    files: ['**/scripts/**', '**/prisma/**'],
    rules: { 'no-console': 'off' },
  },

  // ---- No raw HTML in the web app (notice content and Data Principal text are rendered as text) ----
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "JSXAttribute[name.name='dangerouslySetInnerHTML'], Property[key.name='dangerouslySetInnerHTML'], MemberExpression[property.name='innerHTML']",
          message:
            'Raw HTML is not allowed. Render structured content as React elements (components/notice-body.tsx).',
        },
      ],
    },
  },

  // ---- Database access boundaries (CLAUDE.md rule 5) -------------------------------
  // App code reaches Postgres only through @dpdp/database helpers (withTenant & co).
  {
    files: ['**/*.{ts,tsx,mts,mjs,js}'],
    ignores: ['packages/database/**', 'packages/auth/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        restrictedDbImports({ allowInternal: false, allowTestSupport: false }),
      ],
    },
  },
  // The worker's tests and the web e2e suite seed the database as the owner role through the test-support helpers.
  {
    files: ['apps/worker/test/**', 'apps/web/e2e/**', 'apps/web/test/release-gates/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        restrictedDbImports({ allowInternal: false, allowTestSupport: true }),
      ],
    },
  },
  // Playwright fixtures are destructured from the first argument (`async ({}, testInfo) => …`), and the
  // e2e preparation script reports its progress on stdout.
  {
    files: ['apps/web/e2e/**'],
    rules: { 'no-empty-pattern': 'off' },
  },
  {
    files: ['apps/web/e2e/prepare.ts'],
    rules: { 'no-console': 'off' },
  },
  // ---- Translation-ready UI (M35) ---------------------------------------------------
  // Every word a person reads in apps/web comes from messages/<locale>.json. Server plumbing (API
  // handlers, the session and API clients, the proxy) has no UI text and is not checked.
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    ignores: [
      'apps/web/src/app/api/**',
      'apps/web/src/i18n/**',
      'apps/web/src/lib/api.ts',
      'apps/web/src/lib/handler.ts',
      'apps/web/src/lib/server.ts',
      'apps/web/src/lib/session.ts',
      'apps/web/src/lib/safe-next.ts',
      'apps/web/src/proxy.ts',
    ],
    plugins: { dpdp: dpdpWeb },
    rules: { 'dpdp/no-hardcoded-ui-strings': 'error' },
  },
  {
    // Route tests and the two D2 seed scripts (local test site, staging data) write through the owner client (test-support);
    // contexts are still never minted here.
    files: [
      'packages/consent/test/**',
      'packages/consent/scripts/seed-test-site.ts',
      'packages/consent/scripts/seed-staging-d2.ts',
      'packages/privacy/scripts/reseal-contacts.ts',
      'packages/privacy/test/**',
      'packages/webhooks/test/**',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        restrictedDbImports({ allowInternal: false, allowTestSupport: true }),
      ],
    },
  },
  {
    // Test bootstrap only: points the role-bound clients at the throwaway test database.
    files: [
      'packages/consent/test/support/setup.ts',
      'packages/privacy/test/support/setup.ts',
      'packages/webhooks/test/support/setup.ts',
      'apps/web/test/release-gates/support/setup.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        restrictedDbImports({ allowInternal: true, allowTestSupport: true }),
      ],
    },
  },
  {
    files: ['packages/auth/src/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        restrictedDbImports({ allowInternal: true, allowTestSupport: false }),
      ],
    },
  },
  // D3 governance tests seed synthetic tenants through the owner-role test helpers. Only test
  // files get this; internal minting, raw Prisma clients and pg stay blocked.
  {
    files: ['packages/governance/test/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        restrictedDbImports({ allowInternal: false, allowTestSupport: true }),
      ],
    },
  },
  {
    files: ['packages/database/src/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        restrictedDbImports({ allowInternal: true, allowTestSupport: false, allowPrisma: true }),
      ],
    },
  },
  prettier,
);

/** Builds the no-restricted-imports options for a zone. */
function restrictedDbImports({ allowInternal, allowTestSupport, allowPrisma = false }) {
  const paths = [];
  if (!allowInternal) {
    paths.push({
      name: '@dpdp/database/internal',
      message:
        'Only packages/auth may mint contexts or use role-bound clients. Use withTenant/withUser/withTenantJob.',
    });
  }
  if (!allowTestSupport) {
    paths.push({
      name: '@dpdp/database/test-support',
      message: 'Test helpers are for test files only.',
    });
  }
  if (!allowPrisma) {
    for (const name of ['@prisma/client', '@prisma/adapter-pg', 'pg']) {
      paths.push({
        name,
        message: 'No raw database clients outside packages/database. Use @dpdp/database helpers.',
      });
    }
  }
  return {
    paths,
    patterns: allowPrisma
      ? []
      : [
          {
            group: ['**/generated/prisma', '**/generated/prisma/**'],
            message: 'Import types and enums from @dpdp/database.',
          },
        ],
  };
}
