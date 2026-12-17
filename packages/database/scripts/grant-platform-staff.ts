/**
 * Local development helper: makes an existing user platform staff, so the Super Admin console
 * (`/admin`) can be opened. There is no sign-up for staff and no API that grants the role: staff
 * are provisioned out of band, with the database owner connection (DATABASE_MIGRATION_URL).
 *
 *   pnpm db:grant-staff <email> [SUPER_ADMIN|OPERATOR|SUPPORT]     (default SUPER_ADMIN)
 *
 * The user must already exist (sign up and verify the email first). Staff need MFA, which the web
 * app asks for at the next sign-in. Idempotent: an existing row gets the role and is reactivated.
 * Refuses to run when NODE_ENV=production; production staff go through the reviewed onboarding
 * process, not a script.
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { config as loadEnv } from 'dotenv';
import pg from 'pg';

const ROLES = ['SUPER_ADMIN', 'OPERATOR', 'SUPPORT'] as const;
type Role = (typeof ROLES)[number];

export async function grantPlatformStaff(
  connectionString: string,
  email: string,
  role: Role,
): Promise<'granted' | 'updated' | 'no_such_user'> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    const user = await client.query<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [
      email.trim().toLowerCase(),
    ]);
    const userId = user.rows[0]?.id;
    if (!userId) return 'no_such_user';
    const result = await client.query<{ inserted: boolean }>(
      `INSERT INTO platform_staff (id, user_id, role, is_active, created_at, updated_at)
       VALUES (uuidv7(), $1, $2::"PlatformRole", true, now(), now())
       ON CONFLICT (user_id) DO UPDATE SET role = EXCLUDED.role, is_active = true, updated_at = now()
       RETURNING (xmax = 0) AS inserted`,
      [userId, role],
    );
    return result.rows[0]?.inserted ? 'granted' : 'updated';
  } finally {
    await client.end();
  }
}

async function main() {
  if (process.env.NODE_ENV === 'production') {
    console.error('Refusing to run with NODE_ENV=production.');
    process.exit(1);
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  loadEnv({ path: path.resolve(here, '../../../.env'), quiet: true });
  const [email, roleArg = 'SUPER_ADMIN'] = process.argv.slice(2);
  if (!email || !ROLES.includes(roleArg as Role)) {
    console.error(`Usage: pnpm db:grant-staff <email> [${ROLES.join('|')}]`);
    process.exit(2);
  }
  const url = process.env.DATABASE_MIGRATION_URL;
  if (!url) {
    console.error('DATABASE_MIGRATION_URL is not set (run pnpm setup:env).');
    process.exit(1);
  }
  const outcome = await grantPlatformStaff(url, email, roleArg as Role);
  if (outcome === 'no_such_user') {
    console.error('No user with that email. Sign up and verify the email first.');
    process.exit(1);
  }
  console.warn(`Platform staff ${outcome}: role ${roleArg}. Sign in again to see /admin.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
