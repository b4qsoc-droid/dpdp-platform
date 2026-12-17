import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import { defineConfig, env } from 'prisma/config';

// Prisma 7 does not load .env automatically. The single .env lives at the repo root.
const here = path.dirname(fileURLToPath(import.meta.url));
loadEnv({ path: path.resolve(here, '../../.env'), quiet: true });

export default defineConfig({
  // Multi-file schema: one file per domain to reduce merge conflicts between developers.
  schema: 'prisma/schema',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    // Migrations run as the owner role. The application never uses this URL.
    url: env('DATABASE_MIGRATION_URL'),
  },
});
