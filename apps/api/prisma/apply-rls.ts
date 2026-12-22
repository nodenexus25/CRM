/**
 * Applies `prisma/rls.sql` and proves it binds the runtime role.
 *
 *   pnpm --filter @talentflow/api prisma:rls          apply, then verify
 *   pnpm --filter @talentflow/api db:check-rls        verify only (CI)
 *
 * Verification fails the process when any of these is false:
 *
 *  1. Every model in `TENANT_MODELS` maps to a table listed in `rls.sql`.
 *  2. Every table with a `tenantId` column is either such a table or the table
 *     of a model in `PLATFORM_MODELS` (no unclassified tenant data).
 *  3. Every tenant table has RLS enabled and both policies (`tenant_isolation`,
 *     `system_access`) live in the database.
 *  4. The runtime role in `DATABASE_URL` is not a superuser, not BYPASSRLS and
 *     owns no table, so the policies actually bind it.
 *  5. As that role, with no `app.tenant_id`, every tenant table returns zero
 *     rows (fail-closed), and with an unknown tenant id it still returns zero.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { Prisma, PrismaClient } from '@prisma/client';
import { config as loadEnv } from 'dotenv';

import { PLATFORM_MODELS, TENANT_MODELS } from '../src/infra/prisma/tenant-models';

for (const file of ['../../.env', '.env.local', '.env']) {
  loadEnv({ path: resolve(process.cwd(), file), quiet: true });
}

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;
const RLS_SQL = resolve(__dirname, 'rls.sql');

export interface RlsOptions {
  /** Owner (migrator) connection: applies the script and reads the catalog. */
  ownerUrl: string;
  /** Runtime connection whose binding is verified. */
  appUrl: string;
  appRole: string;
  systemRole: string;
  force?: boolean;
}

function roleOf(url: string): string {
  return decodeURIComponent(new URL(url).username);
}

/** Table name for every model, from the Prisma DMMF (`@@map` aware). */
function tableOf(model: string): string {
  const entry = Prisma.dmmf.datamodel.models.find((m) => m.name === model);
  if (!entry) throw new Error(`Unknown Prisma model in tenant-models.ts: ${model}`);
  return entry.dbName ?? entry.name;
}

/** The `tenant_tables` array literal inside rls.sql. */
export function tablesListedInRlsSql(): string[] {
  const sql = readFileSync(RLS_SQL, 'utf8');
  const block = /tenant_tables\s+text\[\]\s*:=\s*ARRAY\[([\s\S]*?)\];/.exec(sql);
  if (!block?.[1]) throw new Error('Could not find the tenant_tables array in rls.sql');
  return [...block[1].matchAll(/'([a-z_0-9]+)'/g)].map((m) => m[1] as string);
}

export async function applyRls(options: RlsOptions): Promise<void> {
  for (const role of [options.appRole, options.systemRole]) {
    if (!IDENTIFIER.test(role)) throw new Error(`Role "${role}" must be a bare lowercase identifier`);
  }
  const script = readFileSync(RLS_SQL, 'utf8')
    .replaceAll('__APP_ROLE__', options.appRole)
    .replaceAll('__SYSTEM_ROLE__', options.systemRole)
    .replaceAll('__FORCE_CLAUSE__', options.force ? 'FORCE' : 'NO FORCE');
  const owner = new PrismaClient({ datasources: { db: { url: options.ownerUrl } } });
  try {
    await owner.$executeRawUnsafe(script);
  } finally {
    await owner.$disconnect();
  }
}

export async function verifyRls(options: RlsOptions): Promise<string[]> {
  const problems: string[] = [];
  const listed = new Set(tablesListedInRlsSql());
  const tenantTables = [...TENANT_MODELS].map(tableOf);
  const platformTables = new Set([...PLATFORM_MODELS].map(tableOf));

  for (const table of tenantTables) {
    if (!listed.has(table)) problems.push(`${table}: tenant model table missing from rls.sql`);
  }

  const owner = new PrismaClient({ datasources: { db: { url: options.ownerUrl } } });
  const app = new PrismaClient({ datasources: { db: { url: options.appUrl } } });
  try {
    const withTenantColumn = await owner.$queryRawUnsafe<{ relname: string }[]>(`
      SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r'
         AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid
                      AND a.attname = 'tenantId' AND a.attnum > 0 AND NOT a.attisdropped)`);
    for (const { relname } of withTenantColumn) {
      if (!tenantTables.includes(relname) && !platformTables.has(relname)) {
        problems.push(`${relname}: has a tenantId column but is neither a TENANT_MODELS nor a PLATFORM_MODELS table`);
      }
    }

    const policies = await owner.$queryRawUnsafe<
      { relname: string; rls: boolean; tenant_policy: number; system_policy: number }[]
    >(`
      SELECT c.relname, c.relrowsecurity AS rls,
             (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public'
                AND p.tablename = c.relname AND p.policyname = 'tenant_isolation') AS tenant_policy,
             (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public'
                AND p.tablename = c.relname AND p.policyname = 'system_access'
                AND $1 = ANY (p.roles)) AS system_policy
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r'`, options.systemRole);
    const byTable = new Map(policies.map((row) => [row.relname, row]));
    for (const table of tenantTables) {
      const row = byTable.get(table);
      if (!row) problems.push(`${table}: table does not exist (run migrations)`);
      else if (!row.rls) problems.push(`${table}: row level security is not enabled`);
      else if (row.tenant_policy !== 1) problems.push(`${table}: tenant_isolation policy missing`);
      else if (row.system_policy !== 1) problems.push(`${table}: system_access policy for ${options.systemRole} missing`);
    }

    const [role] = await app.$queryRawUnsafe<{ name: string; superuser: boolean; bypass: boolean; owned: number }[]>(`
      SELECT current_user AS name, r.rolsuper AS superuser, r.rolbypassrls AS bypass,
             (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
               WHERE n.nspname = 'public' AND c.relowner = r.oid) AS owned
        FROM pg_roles r WHERE r.rolname = current_user`);
    if (!role) problems.push('could not read the runtime role');
    else {
      if (role.name !== options.appRole) problems.push(`DATABASE_URL connects as ${role.name}, expected ${options.appRole}`);
      if (role.superuser) problems.push(`${role.name} is a superuser: RLS does not bind it`);
      if (role.bypass) problems.push(`${role.name} has BYPASSRLS`);
      if (role.owned > 0) problems.push(`${role.name} owns ${role.owned} relation(s): owners bypass RLS`);
    }

    // Fail-closed probe: no tenant set, then an unknown tenant, inside one transaction each.
    for (const table of tenantTables) {
      if (!byTable.has(table)) continue;
      const [unset] = await app.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM public."${table}"`);
      if ((unset?.n ?? 0) !== 0) problems.push(`${table}: app role sees ${unset?.n} row(s) with no app.tenant_id`);
      const [, unknown] = await app.$transaction([
        app.$executeRawUnsafe(`SELECT set_config('app.tenant_id', 'no-such-tenant', true)`),
        app.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM public."${table}"`),
      ]);
      if ((unknown[0]?.n ?? 0) !== 0) problems.push(`${table}: app role sees rows for an unknown tenant`);
    }
  } finally {
    await owner.$disconnect();
    await app.$disconnect();
  }
  return problems;
}

export function rlsOptionsFromEnv(): RlsOptions {
  const ownerUrl = process.env.DATABASE_MIGRATION_URL;
  const appUrl = process.env.DATABASE_URL;
  const systemUrl = process.env.DATABASE_SYSTEM_URL;
  if (!ownerUrl || !appUrl || !systemUrl) {
    throw new Error('DATABASE_MIGRATION_URL, DATABASE_URL and DATABASE_SYSTEM_URL must all be set — see .env.example');
  }
  return {
    ownerUrl,
    appUrl,
    appRole: roleOf(appUrl),
    systemRole: roleOf(systemUrl),
    force: (process.env.RLS_FORCE ?? 'false').toLowerCase() === 'true',
  };
}

async function main(): Promise<void> {
  const checkOnly = process.argv.includes('--check');
  const options = rlsOptionsFromEnv();
  if (!checkOnly) {
    console.log(`\n  Applying ${RLS_SQL} (app ${options.appRole}, system ${options.systemRole})`);
    await applyRls(options);
  }
  const problems = await verifyRls(options);
  if (problems.length > 0) {
    console.error(`\n  RLS check failed (${problems.length}):\n${problems.map((p) => `   - ${p}`).join('\n')}\n`);
    process.exit(1);
  }
  console.log(
    `\n  RLS OK: ${TENANT_MODELS.size} tenant tables, both policies live; ${options.appRole} is bound and sees nothing without app.tenant_id.\n`,
  );
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
