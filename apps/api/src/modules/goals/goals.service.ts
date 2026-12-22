import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  METRICS,
  getMetric,
  goalPace,
  goalPeriodRange,
  isGoalMetric,
  nextGoalPeriod,
  zonedDayKey,
  zonedDayStartFromKey,
  type BulkGoalRequest,
  type CopyGoalsForwardRequest,
  type CreateGoalRequest,
  type GoalBulkResult,
  type GoalItem,
  type GoalListQuery,
  type GoalListResponse,
  type GoalMetricOption,
  type GoalPeriod,
  type UpdateGoalRequest,
} from '@talentflow/types';

import { callerHas, composeName, requireTenantId, requireUserId } from '@/common/auth/context-helpers';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '@/common/errors/domain-errors';
import { PrismaService } from '@/infra/prisma/prisma.service';
import type { Calendar } from '@/modules/metrics/engine';
import { loadMetricsSettings, type MetricsSettings } from '@/modules/metrics/metrics-settings';
import { MetricsScopeService } from '@/modules/metrics/metrics-scope.service';
import { MetricsService, describeRange } from '@/modules/metrics/metrics.service';

const GOAL_INCLUDE = {
  user: { select: { id: true, firstName: true, lastName: true } },
  team: { select: { id: true, name: true } },
} satisfies Prisma.GoalInclude;

export type GoalRow = Prisma.GoalGetPayload<{ include: typeof GOAL_INCLUDE }>;

/** Who the caller may see goals for. `null` = everyone in the workspace. */
interface Visibility {
  userIds: Set<string>;
  teamIds: Set<string>;
}

export interface WorkspaceClock {
  settings: MetricsSettings;
  calendar: Calendar;
}

/**
 * Goals & targets. Progress is evaluated through `MetricsService.evaluate` —
 * user goals as a breakdown by user, team goals as a breakdown by team — so a
 * goal can never disagree with the dashboard or report showing the same
 * metric. Periods run on the workspace clock.
 *
 * Visibility: `goal:manage` or `report:view_all` sees every goal; otherwise a
 * caller sees their own goals, goals of the teams they lead or belong to, and —
 * with `report:view_team` — goals of the members of the teams they lead. Goals
 * on revenue metrics also need `report:revenue`.
 */
@Injectable()
export class GoalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly metrics: MetricsService,
    private readonly scopes: MetricsScopeService,
  ) {}

  metricOptions(): GoalMetricOption[] {
    const revenue = callerHas('report:revenue');
    return METRICS.filter(isGoalMetric)
      .filter((metric) => revenue || !metric.sensitive)
      .map((metric) => ({
        id: metric.id,
        label: metric.label,
        unit: metric.unit,
        group: metric.group,
        sensitive: metric.sensitive,
        teamGoals: metric.dimensions.includes('team'),
      }));
  }

  async list(query: GoalListQuery): Promise<GoalListResponse> {
    const tenantId = requireTenantId();
    const clock = await this.clock(tenantId);
    const date = query.date ?? zonedDayKey(new Date(), clock.settings.timezone);
    const instant = zonedDayStartFromKey(date, clock.settings.timezone);

    const visibility = await this.visibility(tenantId);
    const where: Prisma.GoalWhereInput = {
      periodStart: { lte: instant },
      periodEnd: { gt: instant },
      ...(query.period ? { period: query.period } : {}),
      ...(query.metricId ? { metricId: query.metricId } : {}),
      ...(query.userId ? { userId: query.userId } : {}),
      ...(query.teamId ? { teamId: query.teamId } : {}),
      AND: [visibilityWhere(visibility), query.mine ? await this.mineWhere() : {}],
    };
    const rows = await this.prisma.client.goal.findMany({
      where,
      include: GOAL_INCLUDE,
      orderBy: [{ periodStart: 'asc' }, { metricId: 'asc' }, { createdAt: 'asc' }],
      take: 1000,
    });

    const revenue = callerHas('report:revenue');
    const visible = rows.filter((row) => revenue || !getMetric(row.metricId)?.sensitive);
    const items = await this.progress(tenantId, visible, clock);
    items.sort(
      (a, b) =>
        a.assignee.type.localeCompare(b.assignee.type) ||
        a.assignee.name.localeCompare(b.assignee.name) ||
        a.metricLabel.localeCompare(b.metricLabel),
    );
    return {
      items,
      timezone: clock.settings.timezone,
      currency: clock.settings.currency,
      date,
      hiddenCount: rows.length - visible.length,
    };
  }

  async get(id: string): Promise<GoalItem> {
    const tenantId = requireTenantId();
    const row = await this.findVisible(tenantId, id);
    const [item] = await this.progress(tenantId, [row], await this.clock(tenantId));
    return item!;
  }

  async create(input: CreateGoalRequest): Promise<GoalItem> {
    const tenantId = requireTenantId();
    const userId = requireUserId();
    const metric = this.requireGoalMetric(input.metricId, Boolean(input.teamId));
    const clock = await this.clock(tenantId);
    const range = this.rangeFor(input.period, input.date, clock);

    if (input.userId) await this.requireActiveUsers([input.userId]);
    if (input.teamId) await this.requireTeam(input.teamId);

    try {
      const row = await this.prisma.client.goal.create({
        data: {
          tenantId,
          metricId: metric.id,
          period: input.period,
          periodStart: range.start,
          periodEnd: range.end,
          userId: input.userId ?? null,
          teamId: input.teamId ?? null,
          assigneeKey: input.userId ? `user:${input.userId}` : `team:${input.teamId}`,
          target: input.target,
          createdById: userId,
          updatedById: userId,
        },
        include: GOAL_INCLUDE,
      });
      const [item] = await this.progress(tenantId, [row], clock);
      return item!;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictError('That assignee already has a goal on this metric for this period. Edit its target instead.');
      }
      throw error;
    }
  }

  /** One user goal per selected user (a team selection means each member, not a team goal). */
  async bulk(input: BulkGoalRequest): Promise<GoalBulkResult> {
    const tenantId = requireTenantId();
    const actorId = requireUserId();
    const metric = this.requireGoalMetric(input.metricId, false);
    const clock = await this.clock(tenantId);
    const range = this.rangeFor(input.period, input.date, clock);

    const ids = new Set<string>(input.userIds ?? []);
    if (input.roleId) {
      const role = await this.prisma.client.role.findFirst({ where: { id: input.roleId, deletedAt: null }, select: { id: true } });
      if (!role) throw new NotFoundError('Role', input.roleId);
      const holders = await this.prisma.client.userRole.findMany({
        where: { roleId: input.roleId, user: { deletedAt: null, status: 'ACTIVE' } },
        select: { userId: true },
      });
      holders.forEach((holder) => ids.add(holder.userId));
    }
    if (input.teamId) {
      await this.requireTeam(input.teamId);
      const members = await this.prisma.client.teamMember.findMany({
        where: { teamId: input.teamId, user: { deletedAt: null, status: 'ACTIVE' } },
        select: { userId: true },
      });
      members.forEach((member) => ids.add(member.userId));
    }
    if (input.userIds?.length) await this.requireActiveUsers(input.userIds);
    if (ids.size === 0) return { created: 0, updated: 0, skipped: 0 };

    return this.writeMany(
      tenantId,
      actorId,
      [...ids].map((id) => ({
        metricId: metric.id,
        period: input.period,
        periodStart: range.start,
        periodEnd: range.end,
        userId: id,
        teamId: null,
        target: input.target,
      })),
      input.overwrite,
    );
  }

  async update(id: string, input: UpdateGoalRequest): Promise<GoalItem> {
    const tenantId = requireTenantId();
    const userId = requireUserId();
    const existing = await this.findVisible(tenantId, id);
    this.requireGoalMetric(existing.metricId, Boolean(existing.teamId));
    const row = await this.prisma.client.goal.update({
      where: { id: existing.id },
      // A new target re-arms the mid-period warning.
      data: { target: input.target, updatedById: userId, atRiskNotifiedAt: null },
      include: GOAL_INCLUDE,
    });
    const [item] = await this.progress(tenantId, [row], await this.clock(tenantId));
    return item!;
  }

  async remove(id: string): Promise<{ deleted: true }> {
    const tenantId = requireTenantId();
    const existing = await this.findVisible(tenantId, id);
    if (getMetric(existing.metricId)?.sensitive && !callerHas('report:revenue')) {
      throw new ForbiddenError('Goals on revenue metrics need revenue reporting access.');
    }
    await this.prisma.client.goal.delete({ where: { id: existing.id } });
    return { deleted: true };
  }

  /** Copies every goal of the period containing `date` into the period after it. */
  async copyForward(input: CopyGoalsForwardRequest): Promise<GoalBulkResult & { periodStart: string; periodEnd: string }> {
    const tenantId = requireTenantId();
    const actorId = requireUserId();
    const clock = await this.clock(tenantId);
    const source = this.rangeFor(input.period, input.date, clock);
    const target = nextGoalPeriod(input.period, source, clock.calendar);

    const revenue = callerHas('report:revenue');
    const rows = await this.prisma.client.goal.findMany({
      where: { period: input.period, periodStart: source.start },
      select: { metricId: true, userId: true, teamId: true, target: true },
    });
    const copies = rows
      .filter((row) => revenue || !getMetric(row.metricId)?.sensitive)
      .map((row) => ({
        metricId: row.metricId,
        period: input.period,
        periodStart: target.start,
        periodEnd: target.end,
        userId: row.userId,
        teamId: row.teamId,
        target: row.target,
      }));
    const result = await this.writeMany(tenantId, actorId, copies, input.overwrite);
    return { ...result, periodStart: target.start.toISOString(), periodEnd: target.end.toISOString() };
  }

  // ---------------------------------------------------------------------------
  // Progress (also used by the notifier, which runs without a caller)
  // ---------------------------------------------------------------------------

  async clock(tenantId: string): Promise<WorkspaceClock> {
    const settings = await loadMetricsSettings(this.prisma, tenantId);
    return {
      settings,
      calendar: {
        timezone: settings.timezone,
        weekStartsOn: settings.weekStartsOn,
        fiscalYearStartMonth: settings.fiscalYearStartMonth,
      },
    };
  }

  /** Evaluates actuals in one metrics query per (metric, period, assignee type). */
  async progress(tenantId: string, rows: GoalRow[], clock: WorkspaceClock, now = new Date()): Promise<GoalItem[]> {
    const groups = new Map<string, GoalRow[]>();
    for (const row of rows) {
      const key = [row.metricId, row.periodStart.toISOString(), row.periodEnd.toISOString(), row.teamId ? 'team' : 'user'].join('|');
      const group = groups.get(key) ?? [];
      group.push(row);
      groups.set(key, group);
    }

    const actuals = new Map<string, number>();
    for (const group of groups.values()) {
      const first = group[0]!;
      const team = Boolean(first.teamId);
      const ids = [...new Set(group.map((row) => (team ? row.teamId! : row.userId!)))];
      const range = { start: first.periodStart, end: first.periodEnd };
      const evaluation = await this.metrics.evaluate({
        tenantId,
        metricIds: [first.metricId],
        range,
        comparison: null,
        calendar: clock.calendar,
        settings: clock.settings,
        scope: { userIds: null },
        filters: team ? { teamIds: ids } : { userIds: ids },
        granularity: null,
        groupBy: team ? 'team' : 'user',
        limit: ids.length + 1,
        now,
      });
      const values = new Map((evaluation.results[0]?.breakdown ?? []).map((entry) => [entry.key, entry.value ?? 0]));
      for (const row of group) actuals.set(row.id, values.get(team ? row.teamId! : row.userId!) ?? 0);
    }

    return rows.map((row) => {
      const metric = getMetric(row.metricId);
      const range = { start: row.periodStart, end: row.periodEnd };
      const actual = actuals.get(row.id) ?? 0;
      const pace = goalPace({ target: row.target, actual, range, now });
      return {
        id: row.id,
        metricId: row.metricId,
        metricLabel: metric?.label ?? row.metricId,
        unit: metric?.unit ?? 'count',
        period: row.period as GoalPeriod,
        periodStart: row.periodStart.toISOString(),
        periodEnd: row.periodEnd.toISOString(),
        periodLabel: describeRange(range, 'custom', clock.settings.timezone).label,
        assignee: row.team
          ? { type: 'team', id: row.team.id, name: row.team.name }
          : { type: 'user', id: row.userId ?? '', name: row.user ? composeName(row.user.firstName, row.user.lastName) : 'Former user' },
        target: row.target,
        actual,
        expected: round(pace.expected),
        attainment: round(pace.attainment, 4),
        paceRatio: pace.paceRatio === null ? null : round(pace.paceRatio, 4),
        elapsed: round(pace.elapsed, 4),
        status: pace.status,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      };
    });
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  private rangeFor(period: GoalPeriod, date: string | undefined, clock: WorkspaceClock) {
    const instant = date ? zonedDayStartFromKey(date, clock.settings.timezone) : new Date();
    return goalPeriodRange(period, instant, clock.calendar);
  }

  private requireGoalMetric(metricId: string, team: boolean) {
    const metric = getMetric(metricId);
    if (!isGoalMetric(metric)) {
      throw new ValidationError('Goals can only target a countable or summable metric where more is better.', {
        fieldErrors: { metricId: ['Pick a goal metric'] },
      });
    }
    if (team && !metric.dimensions.includes('team')) {
      throw new ValidationError(`${metric.label} cannot be measured per team.`, { fieldErrors: { teamId: ['Assign it to users instead'] } });
    }
    if (metric.sensitive && !callerHas('report:revenue')) {
      throw new ForbiddenError('Goals on revenue metrics need revenue reporting access.');
    }
    return metric;
  }

  private async requireActiveUsers(userIds: string[]): Promise<void> {
    const unique = [...new Set(userIds)];
    const found = await this.prisma.client.user.count({ where: { id: { in: unique }, deletedAt: null, status: 'ACTIVE' } });
    if (found !== unique.length) throw new NotFoundError('User');
  }

  private async requireTeam(teamId: string): Promise<void> {
    const team = await this.prisma.client.team.findFirst({ where: { id: teamId, deletedAt: null }, select: { id: true } });
    if (!team) throw new NotFoundError('Team', teamId);
  }

  private async findVisible(tenantId: string, id: string): Promise<GoalRow> {
    const visibility = await this.visibility(tenantId);
    const row = await this.prisma.client.goal.findFirst({ where: { id, AND: [visibilityWhere(visibility)] }, include: GOAL_INCLUDE });
    if (!row || (getMetric(row.metricId)?.sensitive && !callerHas('report:revenue'))) throw new NotFoundError('Goal', id);
    return row;
  }

  private async visibility(tenantId: string): Promise<Visibility | null> {
    if (callerHas('goal:manage') || callerHas('report:view_all')) return null;
    const userId = requireUserId();
    const userIds = callerHas('report:view_team') ? await this.scopes.teamUserIds(tenantId, userId) : [userId];
    const teams = await this.prisma.client.team.findMany({
      where: {
        deletedAt: null,
        OR: [{ leaderId: userId }, { members: { some: { userId } } }],
      },
      select: { id: true },
    });
    return { userIds: new Set(userIds), teamIds: new Set(teams.map((team) => team.id)) };
  }

  private async mineWhere(): Promise<Prisma.GoalWhereInput> {
    const userId = requireUserId();
    const teams = await this.prisma.client.teamMember.findMany({ where: { userId }, select: { teamId: true } });
    return { OR: [{ userId }, { teamId: { in: teams.map((team) => team.teamId) } }] };
  }

  /** Inserts goals, skipping (or, with `overwrite`, re-targeting) ones that already exist. */
  private async writeMany(
    tenantId: string,
    actorId: string,
    goals: {
      metricId: string;
      period: GoalPeriod;
      periodStart: Date;
      periodEnd: Date;
      userId: string | null;
      teamId: string | null;
      target: number;
    }[],
    overwrite: boolean,
  ): Promise<GoalBulkResult> {
    if (goals.length === 0) return { created: 0, updated: 0, skipped: 0 };
    const withKeys = goals.map((goal) => ({ ...goal, assigneeKey: goal.userId ? `user:${goal.userId}` : `team:${goal.teamId}` }));
    const identity = (goal: { metricId: string; period: string; periodStart: Date; assigneeKey: string }) =>
      [goal.metricId, goal.period, goal.periodStart.toISOString(), goal.assigneeKey].join('|');

    const existing = await this.prisma.client.goal.findMany({
      where: {
        OR: withKeys.map((goal) => ({
          metricId: goal.metricId,
          period: goal.period,
          periodStart: goal.periodStart,
          assigneeKey: goal.assigneeKey,
        })),
      },
      select: { id: true, metricId: true, period: true, periodStart: true, assigneeKey: true },
    });
    const byIdentity = new Map(existing.map((row) => [identity(row), row.id]));

    const fresh = withKeys.filter((goal) => !byIdentity.has(identity(goal)));
    const repeated = withKeys.filter((goal) => byIdentity.has(identity(goal)));

    const created = fresh.length
      ? (
          await this.prisma.client.goal.createMany({
            data: fresh.map((goal) => ({ ...goal, tenantId, createdById: actorId, updatedById: actorId })),
            skipDuplicates: true,
          })
        ).count
      : 0;

    let updated = 0;
    if (overwrite) {
      for (const goal of repeated) {
        await this.prisma.client.goal.update({
          where: { id: byIdentity.get(identity(goal))! },
          data: { target: goal.target, updatedById: actorId, atRiskNotifiedAt: null },
        });
        updated += 1;
      }
    }
    return { created, updated, skipped: goals.length - created - updated };
  }
}

function visibilityWhere(visibility: Visibility | null): Prisma.GoalWhereInput {
  if (!visibility) return {};
  return {
    OR: [{ userId: { in: [...visibility.userIds] } }, { teamId: { in: [...visibility.teamIds] } }],
  };
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

function round(value: number, places = 2): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}
