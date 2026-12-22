/**
 * Runs a Prisma CLI command as the migrator (schema owner).
 *
 *   tsx prisma/with-migrator.ts migrate deploy
 *   tsx prisma/with-migrator.ts db seed
 *   tsx prisma/with-migrator.ts --tsx prisma/seed-load.ts   (any script, as the owner)
 *
 * The runtime `DATABASE_URL` is the restricted `talentflow_app` role, which may
 * not run DDL. Prisma reads `DATABASE_URL` from `schema.prisma`, so this swaps
 * in `DATABASE_MIGRATION_URL` for the child process only. The seed runs as the
 * owner too: RLS is `NO FORCE`, so the owner can write fixtures for any tenant.
 */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

import { config as loadEnv } from 'dotenv';

for (const file of ['../../.env', '.env.local', '.env']) {
  loadEnv({ path: resolve(process.cwd(), file), quiet: true });
}

const migrationUrl = process.env.DATABASE_MIGRATION_URL;
if (!migrationUrl) {
  console.error('\n  DATABASE_MIGRATION_URL is not set — see .env.example\n');
  process.exit(1);
}

const args = process.argv.slice(2);
const [command, commandArgs] = args[0] === '--tsx' ? ['tsx', args.slice(1)] : ['prisma', args];

/**
 * `migrate dev` / `migrate reset` are development-only and replay every
 * migration into a throwaway shadow database, including `CREATE EXTENSION
 * vector`, which Postgres reserves for superusers. Those two run as
 * DATABASE_ADMIN_URL (pointed at the same database), and ownership is handed
 * back to the migrator straight after. `migrate deploy` (CI, staging,
 * production) always runs as the migrator.
 */
const devOnly = command === 'prisma' && commandArgs[0] === 'migrate' && ['dev', 'reset'].includes(commandArgs[1] ?? '');
let url = migrationUrl;
if (devOnly && process.env.DATABASE_ADMIN_URL) {
  const admin = new URL(process.env.DATABASE_ADMIN_URL);
  admin.pathname = new URL(migrationUrl).pathname;
  admin.search = new URL(migrationUrl).search;
  url = admin.toString();
}

const result = spawnSync(command, commandArgs, {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, DATABASE_URL: url },
});
if (result.status === 0 && url !== migrationUrl) {
  const handBack = spawnSync('tsx', [resolve(__dirname, 'setup-roles.ts')], { stdio: 'inherit', shell: process.platform === 'win32' });
  process.exit(handBack.status ?? 1);
}
process.exit(result.status ?? 1);
