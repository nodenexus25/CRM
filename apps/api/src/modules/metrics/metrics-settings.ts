import { isValidTimezone } from '@talentflow/types';

import type { PrismaService } from '@/infra/prisma/prisma.service';

/** Workspace settings the metrics layer depends on, with defaults applied. */
export interface MetricsSettings {
  timezone: string;
  currency: string;
  weekStartsOn: 0 | 1;
  fiscalYearStartMonth: number;
  hoursPerWeek: number;
  defaultBurdenPercent: number;
}

export function parseMetricsSettings(raw: unknown): MetricsSettings {
  const settings = (raw ?? {}) as Record<string, unknown>;
  const timezone =
    typeof settings.timezone === 'string' && isValidTimezone(settings.timezone) ? settings.timezone : 'UTC';
  const currency =
    typeof settings.currency === 'string' && /^[A-Z]{3}$/.test(settings.currency) ? settings.currency : 'USD';
  const fiscal = Number(settings.fiscalYearStartMonth);
  const hours = Number(settings.hoursPerWeek);
  const burden = Number(settings.defaultBurdenPercent);
  return {
    timezone,
    currency,
    weekStartsOn: settings.weekStartsOn === 0 ? 0 : 1,
    fiscalYearStartMonth: Number.isInteger(fiscal) && fiscal >= 1 && fiscal <= 12 ? fiscal : 1,
    hoursPerWeek: Number.isFinite(hours) && hours > 0 && hours <= 80 ? hours : 40,
    defaultBurdenPercent: Number.isFinite(burden) && burden >= 0 && burden <= 100 ? burden : 0,
  };
}

export async function loadMetricsSettings(prisma: PrismaService, tenantId: string): Promise<MetricsSettings> {
  const tenant = await prisma.asSystem(() =>
    prisma.client.tenant.findUnique({ where: { id: tenantId }, select: { settings: true } }),
  );
  return parseMetricsSettings(tenant?.settings);
}

/**
 * The settings a stored rollup row was computed under. Week start and fiscal
 * month do not matter — rollups are daily — but the clock, the currency and
 * the contract-money inputs do.
 */
export function rollupFingerprint(settings: MetricsSettings): string {
  return [settings.timezone, settings.currency, settings.hoursPerWeek, settings.defaultBurdenPercent].join('|');
}
