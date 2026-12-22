/**
 * Provisions the integration-test database and its roles.
 *
 *   pnpm --filter @talentflow/api test:db:setup
 *
 * Idempotently, mirroring production:
 *
 *  1. `talentflow_test` exists (created from the `postgres` maintenance
 *     database, because `CREATE DATABASE` cannot run inside a transaction).
 *  2. Roles via `setup-roles.ts`: the migrator owns the schema;
 *     `talentflow_app_test` (runtime) and `talentflow_system_test` (asSystem)
 *     get DML only — neither is owner, superuser nor BYPASSRLS.
 *  3. Migrations run as the migrator, then `rls.sql` is applied with the test
 *     roles substituted, and `verifyRls` proves the runtime role is bound.
 *
 * `docker/initdb/10-test-database.sql` + `20-roles.sql` do the same for a
 * brand-new Postgres volume; this script brings an existing volume up to date.
 */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

import { PrismaClient } from '@prisma/client';
import { config as loadEnv } from 'dotenv';

import {
  TEST_DATABASE,
  TEST_ROLE,
  TEST_ROLE_PASSWORD,
  TEST_SYSTEM_ROLE,
  TEST_SYSTEM_ROLE_PASSWORD,
} from '../test/utils/test-env';

import { applyRls, verifyRls } from './apply-rls';
import { setupRoles } from './setup-roles';

for (const file of ['../../.env', '.env.local', '.env']) {
  loadEnv({ path: resolve(process.cwd(), file), quiet: true });
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set — copy .env.example to .env first.`);
  return value;
}

function withDatabase(base: string, database: string, user?: { name: string; password: string }): string {
  const url = new URL(base);
  url.pathname = `/${database}`;
  url.searchParams.set('schema', 'public');
  if (user) {
    url.username = user.name;
    url.password = user.password;
  }
  return url.toString();
}

async function main(): Promise<void> {
  const adminBase = required('DATABASE_ADMIN_URL');
  const migrationBase = required('DATABASE_MIGRATION_URL');
  const migrator = {
    name: decodeURIComponent(new URL(migrationBase).username),
    password: decodeURIComponent(new URL(migrationBase).password),
  };

  const admin = new PrismaClient({ datasources: { db: { url: withDatabase(adminBase, 'postgres') } } });
  try {
    const [row] = await admin.$queryRawUnsafe<{ exists: boolean }[]>(
      'SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = $1) AS exists',
      TEST_DATABASE,
    );
    if (row?.exists) {
      process.stdout.write(`\n  ▸ database ${TEST_DATABASE} already exists\n`);
    } else {
      // `CREATE DATABASE` cannot be parameterised; the name is a constant.
      await admin.$executeRawUnsafe(`CREATE DATABASE "${TEST_DATABASE}"`);
      process.stdout.write(`\n  ▸ created database ${TEST_DATABASE}\n`);
    }
  } finally {
    await admin.$disconnect();
  }

  await setupRoles(withDatabase(adminBase, 'postgres'), [TEST_DATABASE], {
    migrator,
    app: { name: TEST_ROLE, password: TEST_ROLE_PASSWORD },
    system: { name: TEST_SYSTEM_ROLE, password: TEST_SYSTEM_ROLE_PASSWORD },
  });

  const ownerUrl = withDatabase(migrationBase, TEST_DATABASE);
  process.stdout.write('\n  ▸ applying migrations to the test database (as the migrator)\n');
  execFileSync('pnpm exec prisma migrate deploy', {
    cwd: resolve(__dirname, '..'),
    env: { ...process.env, DATABASE_URL: ownerUrl },
    stdio: 'inherit',
    // `pnpm` is a `.cmd` shim on Windows, so the command must go through a shell.
    shell: true,
  });

  const options = {
    ownerUrl,
    appUrl: withDatabase(migrationBase, TEST_DATABASE, { name: TEST_ROLE, password: TEST_ROLE_PASSWORD }),
    appRole: TEST_ROLE,
    systemRole: TEST_SYSTEM_ROLE,
    force: false,
  };
  await applyRls(options);
  const problems = await verifyRls(options);
  if (problems.length > 0) {
    throw new Error(`RLS verification failed on ${TEST_DATABASE}:\n  - ${problems.join('\n  - ')}`);
  }
  process.stdout.write(`\n  ▸ RLS applied and verified: ${TEST_ROLE} is bound\n`);
  process.stdout.write('\n  Test database ready. Run `pnpm --filter @talentflow/api test:e2e`.\n\n');
}

void main().catch((error: unknown) => {
  process.stderr.write(`\n  ${error instanceof Error ? error.message : String(error)}\n\n`);
  process.exit(1);
});
