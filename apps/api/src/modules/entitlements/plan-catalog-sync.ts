import { createHash } from 'node:crypto';

import { Prisma, type PrismaClient } from '@prisma/client';

import { ADD_ON_CATALOG, PLAN_CATALOG, pricesFor, type CatalogPlan } from './plan-catalog';

export type Db = Pick<PrismaClient, 'plan' | 'planVersion' | 'addOnPack' | '$transaction'>;

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

function versionContent(plan: CatalogPlan) {
  return {
    trialDays: plan.trialDays,
    prices: pricesFor(plan),
    limits: plan.limits,
    features: plan.features,
    overage: plan.overage,
    auditRetentionDays: plan.auditRetentionDays,
  };
}

export function contentHash(plan: CatalogPlan): string {
  return createHash('sha256').update(canonical(versionContent(plan))).digest('hex');
}

/**
 * Writes `PLAN_CATALOG` / `ADD_ON_CATALOG` to the database, idempotently.
 *
 * Run at API boot and by the seed. For each plan: upsert the `plans` row
 * (name, order, visibility, and legacy price columns for older readers). Then,
 * if the current active version's content hash differs, retire it and insert
 * version n+1. Subscriptions pinned to an older version keep it.
 */
export async function syncPlanCatalog(db: Db, logger?: { log(message: string): void }): Promise<{ created: number }> {
  let created = 0;
  for (const plan of PLAN_CATALOG) {
    const usd = plan.monthly.USD;
    const row = await db.plan.upsert({
      where: { code: plan.code },
      update: {
        name: plan.name,
        description: plan.description,
        isPublic: plan.isPublic,
        sortOrder: plan.sortOrder,
        monthlyPriceCents: usd.baseMinor,
        currency: 'USD',
        includedSeats: plan.includedSeats,
        maxJobs: plan.limits.activeJobs,
        maxCandidates: plan.limits.candidates,
        storageGb: plan.limits.storageGb,
        aiCredits: plan.limits.aiCreditsPerMonth,
        features: plan.features,
      },
      create: {
        code: plan.code,
        name: plan.name,
        description: plan.description,
        isPublic: plan.isPublic,
        sortOrder: plan.sortOrder,
        monthlyPriceCents: usd.baseMinor,
        currency: 'USD',
        includedSeats: plan.includedSeats,
        maxJobs: plan.limits.activeJobs,
        maxCandidates: plan.limits.candidates,
        storageGb: plan.limits.storageGb,
        aiCredits: plan.limits.aiCreditsPerMonth,
        features: plan.features,
      },
    });

    const hash = contentHash(plan);
    const active = await db.planVersion.findFirst({
      where: { planId: row.id, status: 'active' },
      orderBy: { version: 'desc' },
    });
    if (active?.contentHash === hash) continue;

    const latest = await db.planVersion.findFirst({ where: { planId: row.id }, orderBy: { version: 'desc' }, select: { version: true } });
    const content = versionContent(plan);
    try {
      await db.$transaction([
        db.planVersion.updateMany({ where: { planId: row.id, status: 'active' }, data: { status: 'retired', retiredAt: new Date() } }),
        db.planVersion.create({
          data: {
            planId: row.id,
            version: (latest?.version ?? 0) + 1,
            status: 'active',
            trialDays: content.trialDays,
            prices: content.prices as unknown as Prisma.InputJsonValue,
            limits: content.limits,
            features: content.features,
            overage: content.overage,
            auditRetentionDays: content.auditRetentionDays,
            contentHash: hash,
            activatedAt: new Date(),
          },
        }),
      ]);
      created += 1;
      logger?.log(`Plan ${plan.code}: version ${(latest?.version ?? 0) + 1} is now active`);
    } catch (error) {
      // Two instances booting together race on (planId, version); the loser is fine.
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
    }
  }

  for (const pack of ADD_ON_CATALOG) {
    await db.addOnPack.upsert({
      where: { code: pack.code },
      update: { name: pack.name, limitKey: pack.limitKey, quantity: pack.quantity, prices: pack.prices, term: pack.term, isActive: true },
      create: { code: pack.code, name: pack.name, limitKey: pack.limitKey, quantity: pack.quantity, prices: pack.prices, term: pack.term },
    });
  }
  return { created };
}

