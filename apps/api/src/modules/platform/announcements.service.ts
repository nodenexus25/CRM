import { Injectable } from '@nestjs/common';
import { Prisma, type Announcement } from '@prisma/client';
import type { AnnouncementAdminItem, AnnouncementInput, AnnouncementItem } from '@talentflow/types';

import { NotFoundError, UnauthorizedError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { EntitlementService } from '@/modules/entitlements/entitlement.service';

const MAX_DISMISSED = 200;

export interface AnnouncementAudience {
  tenantId: string;
  planCode: string | null;
  permissions: readonly string[];
  now: Date;
}

/** Whether one announcement is meant for this member right now. */
export function announcementMatches(row: Pick<Announcement, 'plans' | 'tenantIds' | 'permission' | 'startsAt' | 'endsAt'>, audience: AnnouncementAudience): boolean {
  if (row.startsAt > audience.now) return false;
  if (row.endsAt && row.endsAt <= audience.now) return false;
  if (row.tenantIds.length && !row.tenantIds.includes(audience.tenantId)) return false;
  if (row.plans.length && (!audience.planCode || !row.plans.includes(audience.planCode))) return false;
  if (row.permission && !audience.permissions.includes(row.permission)) return false;
  return true;
}

/**
 * In-app announcements from platform staff: a bar at the top of the app,
 * targeted by plan, workspace and permission, inside a time window. Members
 * close dismissible ones; the ids live in their `uiState`.
 */
@Injectable()
export class AnnouncementsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementService,
  ) {}

  /** What the signed-in member should see now. */
  async forCurrentUser(permissions: readonly string[]): Promise<AnnouncementItem[]> {
    const { tenantId, userId } = requireMember();
    const now = new Date();
    const [rows, user, entitlements] = await Promise.all([
      this.prisma.asSystem(() =>
        this.prisma.client.announcement.findMany({
          where: { startsAt: { lte: now }, OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
          orderBy: { startsAt: 'desc' },
          take: 50,
        }),
      ),
      this.prisma.client.user.findFirst({ where: { id: userId }, select: { uiState: true } }),
      this.entitlements.get(tenantId),
    ]);
    const dismissed = new Set(dismissedOf(user?.uiState));
    const audience: AnnouncementAudience = { tenantId, planCode: entitlements.managed ? entitlements.planCode : null, permissions, now };
    return rows
      .filter((row) => announcementMatches(row, audience))
      .filter((row) => !(row.dismissible && dismissed.has(row.id)))
      .map(toItem);
  }

  async dismiss(id: string): Promise<{ dismissed: true }> {
    const { userId } = requireMember();
    const row = await this.prisma.asSystem(() => this.prisma.client.announcement.findUnique({ where: { id }, select: { id: true } }));
    if (!row) throw new NotFoundError('Announcement', id);
    const user = await this.prisma.client.user.findFirst({ where: { id: userId }, select: { uiState: true } });
    const state = asRecord(user?.uiState);
    const list = dismissedOf(state).filter((existing) => existing !== id);
    list.push(id);
    await this.prisma.client.user.update({
      where: { id: userId },
      data: { uiState: { ...state, dismissedAnnouncements: list.slice(-MAX_DISMISSED) } as Prisma.InputJsonValue },
    });
    return { dismissed: true };
  }

  // -- Admin ------------------------------------------------------------------

  async list(): Promise<AnnouncementAdminItem[]> {
    const rows = await this.prisma.asSystem(() => this.prisma.client.announcement.findMany({ orderBy: { createdAt: 'desc' }, take: 200 }));
    return rows.map(toAdminItem);
  }

  async create(input: AnnouncementInput): Promise<AnnouncementAdminItem> {
    const row = await this.prisma.asSystem(() =>
      this.prisma.client.announcement.create({ data: { ...toData(input), createdById: requestContext.userId ?? null } }),
    );
    return toAdminItem(row);
  }

  async update(id: string, input: AnnouncementInput): Promise<AnnouncementAdminItem> {
    await this.require(id);
    const row = await this.prisma.asSystem(() => this.prisma.client.announcement.update({ where: { id }, data: toData(input) }));
    return toAdminItem(row);
  }

  /** Ends an announcement now (kept for the record). */
  async end(id: string): Promise<AnnouncementAdminItem> {
    await this.require(id);
    const row = await this.prisma.asSystem(() => this.prisma.client.announcement.update({ where: { id }, data: { endsAt: new Date() } }));
    return toAdminItem(row);
  }

  async remove(id: string): Promise<{ deleted: true }> {
    await this.require(id);
    await this.prisma.asSystem(() => this.prisma.client.announcement.delete({ where: { id } }));
    return { deleted: true };
  }

  private async require(id: string): Promise<void> {
    const row = await this.prisma.asSystem(() => this.prisma.client.announcement.findUnique({ where: { id }, select: { id: true } }));
    if (!row) throw new NotFoundError('Announcement', id);
  }
}

function requireMember(): { tenantId: string; userId: string } {
  const { tenantId, userId } = requestContext;
  if (!tenantId || !userId) throw new UnauthorizedError();
  return { tenantId, userId };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function dismissedOf(value: unknown): string[] {
  const list = asRecord(value).dismissedAnnouncements;
  return Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string') : [];
}

function toData(input: AnnouncementInput) {
  return {
    title: input.title,
    body: input.body,
    level: input.level,
    plans: input.plans,
    tenantIds: input.tenantIds,
    permission: input.permission || null,
    linkUrl: input.linkUrl || null,
    linkLabel: input.linkLabel || null,
    startsAt: input.startsAt ?? new Date(),
    endsAt: input.endsAt ?? null,
    dismissible: input.dismissible,
  };
}

function toItem(row: Announcement): AnnouncementItem {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    level: (['info', 'warning', 'critical'].includes(row.level) ? row.level : 'info') as AnnouncementItem['level'],
    linkUrl: row.linkUrl,
    linkLabel: row.linkLabel,
    dismissible: row.dismissible,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt?.toISOString() ?? null,
  };
}

function toAdminItem(row: Announcement): AnnouncementAdminItem {
  return { ...toItem(row), plans: row.plans, tenantIds: row.tenantIds, permission: row.permission, createdAt: row.createdAt.toISOString() };
}
