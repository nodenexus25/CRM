/**
 * Provisions the three database roles TalentFlow runs with, idempotently.
 *
 *   pnpm --filter @talentflow/api db:roles
 *
 * | role                 | owns schema | RLS                         | used by                          |
 * |----------------------|-------------|-----------------------------|----------------------------------|
 * | talentflow_migrator  | yes         | bypassed as owner (NO FORCE)| migrations, rls.sql, seed        |
 * | talentflow_app       | no          | bound by `tenant_isolation` | API + worker (DATABASE_URL)      |
 * | talentflow_system    | no          | `system_access` policy      | `prisma.asSystem()` only         |
 *
 * Neither runtime role is a superuser, BYPASSRLS, or an owner; both get DML on
 * tables and USAGE/SELECT on sequences, nothing else. `talentflow_system` sees
 * every tenant through an explicit policy in `rls.sql` instead of BYPASSRLS,
 * which managed Postgres (RDS) restricts and which would be invisible in the
 * policy file.
 *
 * Needs a connection that may create roles and change ownership:
 * `DATABASE_ADMIN_URL` (the Docker bootstrap superuser locally, the RDS master
 * user in the cloud). Role names and passwords come from the three runtime URLs
 * (`DATABASE_MIGRATION_URL`, `DATABASE_URL`, `DATABASE_SYSTEM_URL`), so there is
 * one source of truth per environment. Pass `--database <name>` to provision an
 * additional database (the e2e harness does this for `talentflow_test`).
 */
import { resolve } from 'node:path';

import { PrismaClient } from '@prisma/client';
import { config as loadEnv } from 'dotenv';

for (const file of ['../../.env', '.env.local', '.env']) {
  loadEnv({ path: resolve(process.cwd(), file), quiet: true });
}

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;

export interface RoleSpec {
  migrator: { name: string; password: string };
  app: { name: string; password: string };
  system: { name: string; password: string };
}

function credentialsFrom(envName: string): { name: string; password: string } {
  const raw = process.env[envName];
  if (!raw) throw new Error(`${envName} is not set — see .env.example`);
  const url = new URL(raw);
  const name = decodeURIComponent(url.username);
  if (!IDENTIFIER.test(name)) throw new Error(`${envName}: role "${name}" must be a bare lowercase identifier`);
  return { name, password: decodeURIComponent(url.password) };
}

export function roleSpecFromEnv(): RoleSpec {
  return {
    migrator: credentialsFrom('DATABASE_MIGRATION_URL'),
    app: credentialsFrom('DATABASE_URL'),
    system: credentialsFrom('DATABASE_SYSTEM_URL'),
  };
}

function literal(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/** Creates or updates a login role with exactly the attributes we want. */
async function ensureLoginRole(
  admin: PrismaClient,
  name: string,
  password: string,
  createDb = false,
): Promise<void> {
  const exists = await admin.$queryRawUnsafe<{ n: number }[]>(
    `SELECT count(*)::int AS n FROM pg_roles WHERE rolname = $1`,
    name,
  );
  const verb = exists[0]?.n ? 'ALTER' : 'CREATE';
  await admin.$executeRawUnsafe(
    `${verb} ROLE "${name}" LOGIN NOSUPERUSER NOBYPASSRLS ${createDb ? 'CREATEDB' : 'NOCREATEDB'} NOCREATEROLE NOREPLICATION PASSWORD ${literal(password)}`,
  );
  console.log(`  ${verb === 'CREATE' ? 'created' : 'updated'} role ${name}`);
}

/**
 * Gives the migrator ownership of everything in `public` (tables, sequences,
 * views, types, functions) plus the schema itself. Done object by object: the
 * Docker bootstrap user owns the system catalogs, so `REASSIGN OWNED` from it
 * is refused.
 */
async function transferOwnership(db: PrismaClient, migrator: string): Promise<void> {
  await db.$executeRawUnsafe(`
    DO $own$
    DECLARE r record;
    BEGIN
      EXECUTE format('ALTER SCHEMA public OWNER TO %I', '${migrator}');
      FOR r IN
        SELECT c.relname, c.relkind FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','S','f')
           AND pg_get_userbyid(c.relowner) <> '${migrator}'
           -- sequences owned by a column follow their table
           AND NOT (c.relkind = 'S' AND EXISTS (
             SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype IN ('a','i')))
      LOOP
        EXECUTE format(
          'ALTER %s public.%I OWNER TO %I',
          CASE r.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW'
                         WHEN 'S' THEN 'SEQUENCE' WHEN 'f' THEN 'FOREIGN TABLE' ELSE 'TABLE' END,
          r.relname, '${migrator}');
      END LOOP;
      FOR r IN
        SELECT t.typname FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
         WHERE n.nspname = 'public' AND t.typtype IN ('e','d','c') AND t.typrelid = 0
           AND pg_get_userbyid(t.typowner) <> '${migrator}'
      LOOP
        EXECUTE format('ALTER TYPE public.%I OWNER TO %I', r.typname, '${migrator}');
      END LOOP;
    END
    $own$;
  `);
}

/** DML-only grants for a runtime role, now and for tables the migrator creates later. */
async function grantRuntime(db: PrismaClient, database: string, role: string, migrator: string): Promise<void> {
  const statements = [
    `GRANT CONNECT ON DATABASE "${database}" TO "${role}"`,
    `GRANT USAGE ON SCHEMA public TO "${role}"`,
    `REVOKE CREATE ON SCHEMA public FROM "${role}"`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${role}"`,
    `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${role}"`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE "${migrator}" IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "${role}"`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE "${migrator}" IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO "${role}"`,
  ];
  for (const sql of statements) await db.$executeRawUnsafe(sql);
}

function withDatabase(base: string, database: string): string {
  const url = new URL(base);
  url.pathname = `/${database}`;
  return url.toString();
}

export async function setupRoles(adminUrl: string, databases: string[], spec: RoleSpec): Promise<void> {
  const admin = new PrismaClient({ datasources: { db: { url: adminUrl } } });
  try {
    // Outside production the migrator may create databases: `prisma migrate dev`
    // needs a throwaway shadow database. Production migrations use `deploy`.
    await ensureLoginRole(
      admin,
      spec.migrator.name,
      spec.migrator.password,
      (process.env.NODE_ENV ?? 'development') !== 'production',
    );
    await ensureLoginRole(admin, spec.app.name, spec.app.password);
    await ensureLoginRole(admin, spec.system.name, spec.system.password);
    // The system role is the audited one: Postgres logs every write it makes
    // (INSERT/UPDATE/DELETE/DDL), so cross-tenant work leaves a server-side trail
    // independent of the application's own audit log.
    await admin.$executeRawUnsafe(`ALTER ROLE "${spec.system.name}" SET log_statement = 'mod'`);

  
  } finally {
    await admin.$disconnect();
  }

  for (const database of databases) {
    const db = new PrismaClient({ datasources: { db: { url: withDatabase(adminUrl, database) } } });
    try {
      await db.$executeRawUnsafe(`GRANT CONNECT, TEMPORARY ON DATABASE "${database}" TO "${spec.migrator.name}"`);
      await db.$executeRawUnsafe('CREATE EXTENSION IF NOT EXISTS vector');
      await transferOwnership(db, spec.migrator.name);
      await grantRuntime(db, database, spec.app.name, spec.migrator.name);
      await grantRuntime(db, database, spec.system.name, spec.migrator.name);
      console.log(`  ${database}: owner ${spec.migrator.name}; DML for ${spec.app.name}, ${spec.system.name}`);
    } finally {
      await db.$disconnect();
    }
  }
}

async function main(): Promise<void> {
  const adminUrl = process.env.DATABASE_ADMIN_URL;
  if (!adminUrl) {
    console.error('\n  DATABASE_ADMIN_URL is not set: it must be a role that can CREATE ROLE and change ownership.\n');
    process.exit(1);
  }
  const extra = process.argv.flatMap((arg, i, all) => (arg === '--database' && all[i + 1] ? [all[i + 1] as string] : []));
  const primary = new URL(process.env.DATABASE_MIGRATION_URL ?? adminUrl).pathname.slice(1);
  console.log('\n  Provisioning database roles');
  await setupRoles(adminUrl, [primary, ...extra], roleSpecFromEnv());
  console.log('  done\n');
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
