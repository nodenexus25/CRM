import { isValidTimezone } from '@talentflow/types';

import type { PrismaService } from '@/infra/prisma/prisma.service';

export interface UserCalendar {
  /** The user's IANA zone, else the workspace's, else `UTC`. */
  timezone: string;
  /** The workspace week start (0 = Sunday, 1 = Monday). */
  weekStartsOn: 0 | 1;
  /** The workspace fiscal year start month (1–12). */
  fiscalYearStartMonth: number;
}

/**
 * Resolves the calendar a user sees "today", "this week" and email times in.
 *
 * The user's own timezone wins — it defaults to the workspace zone at invite
 * and was backfilled from it, so it is never a meaningless placeholder. The
 * workspace zone only covers a missing or unparseable value.
 *
 * Runs on the tenant-scoped client, so it must be called inside a tenant
 * context (a request, or `requestContext.runInTenant` in a worker).
 */
export async function resolveUserCalendar(
  prisma: PrismaService,
  tenantId: string,
  userId: string | null,
): Promise<UserCalendar> {
  const [user, tenant] = await Promise.all([
    userId
      ? prisma.client.user.findFirst({ where: { id: userId }, select: { timezone: true } })
      : Promise.resolve(null),
    prisma.client.tenant.findUnique({ where: { id: tenantId }, select: { settings: true } }),
  ]);
  const settings = (tenant?.settings ?? {}) as {
    timezone?: unknown;
    weekStartsOn?: unknown;
    fiscalYearStartMonth?: unknown;
  };

  const zones = [user?.timezone, settings.timezone];
  const timezone =
    zones.find((zone): zone is string => typeof zone === 'string' && zone !== '' && isValidTimezone(zone)) ??
    'UTC';

  const fiscal = Number(settings.fiscalYearStartMonth);
  return {
    timezone,
    weekStartsOn: settings.weekStartsOn === 0 ? 0 : 1,
    fiscalYearStartMonth: Number.isInteger(fiscal) && fiscal >= 1 && fiscal <= 12 ? fiscal : 1,
  };
}
