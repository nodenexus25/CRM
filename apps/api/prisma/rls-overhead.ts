/**
 * Measures what binding RLS costs per statement (Phase 5 / Module 0).
 *
 *   pnpm --filter @talentflow/api db:rls-overhead
 *
 * Runs the same tenant query N times three ways against the demo tenant:
 *   A. owner role, layer-2 only (how Phase 4 ran: no GUC, no RLS);
 *   B. runtime role, each statement wrapped in `[set_config, query]`;
 *   C. runtime role inside one interactive transaction (GUC set once).
 * and prints p50/p95 for each, so the overhead is measured, not guessed.
 */
import { performance } from 'node:perf_hooks';
import { resolve } from 'node:path';

import { PrismaClient } from '@prisma/client';
import { config as loadEnv } from 'dotenv';

import { createRequestContext, requestContext } from '../src/common/request-context';
import { withTenancy } from '../src/infra/prisma/tenancy.extension';

loadEnv({ path: resolve(process.cwd(), '../../.env'), quiet: true });

const N = Number(process.env.RLS_OVERHEAD_N ?? 300);

function stats(samples: number[]): string {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  return `p50 ${at(0.5).toFixed(2)} ms · p95 ${at(0.95).toFixed(2)} ms`;
}

async function time(work: () => Promise<unknown>): Promise<number[]> {
  for (let i = 0; i < 20; i += 1) await work(); // warm the pool and plan cache
  const samples: number[] = [];
  for (let i = 0; i < N; i += 1) {
    const start = performance.now();
    await work();
    samples.push(performance.now() - start);
  }
  return samples;
}

async function main(): Promise<void> {
  const ownerUrl = process.env.DATABASE_MIGRATION_URL;
  const appUrl = process.env.DATABASE_URL;
  if (!ownerUrl || !appUrl) throw new Error('DATABASE_MIGRATION_URL and DATABASE_URL must be set');

  const ownerBase = new PrismaClient({ datasourceUrl: ownerUrl });
  const appBase = new PrismaClient({ datasourceUrl: appUrl });
  const owner = withTenancy(ownerBase);
  const app = withTenancy(appBase, { rlsBase: appBase });

  try {
    const tenant = await ownerBase.tenant.findFirst({
      where: { isPlatform: false },
      orderBy: { candidates: { _count: 'desc' } },
      select: { id: true, name: true },
    });
    if (!tenant) throw new Error('No tenant — run pnpm db:seed first');

    const inTenant = <T>(work: () => Promise<T>) =>
      requestContext.run(createRequestContext({ tenantId: tenant.id }), async () => await work());
    const query = (client: typeof app) => client.candidate.findMany({ take: 25, orderBy: { createdAt: 'desc' } });

    const a = await inTenant(() => time(() => query(owner)));
    const b = await inTenant(() => time(() => query(app)));
    const c = await inTenant(() =>
      app.$transaction(async (tx) => time(() => tx.candidate.findMany({ take: 25, orderBy: { createdAt: 'desc' } })), {
        timeout: 120_000,
      }),
    );

    const p50 = (s: number[]) => [...s].sort((x, y) => x - y)[Math.floor(s.length / 2)] ?? 0;
    console.log(`\n  RLS overhead — ${N}× candidate.findMany(take 25) for "${tenant.name}"`);
    console.log(`  A owner, no RLS (Phase 4)        ${stats(a)}`);
    console.log(`  B app role, set_config per stmt  ${stats(b)}`);
    console.log(`  C app role, inside one tx        ${stats(c)}`);
    console.log(`  per-statement overhead (B−A p50) ${(p50(b) - p50(a)).toFixed(2)} ms\n`);
  } finally {
    await Promise.all([ownerBase.$disconnect(), appBase.$disconnect()]);
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
