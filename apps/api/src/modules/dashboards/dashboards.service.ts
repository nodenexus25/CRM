import { Injectable, Optional } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  SYSTEM_DASHBOARDS,
  dashboardFiltersSchema,
  defaultSystemDashboard,
  getMetric,
  getSystemDashboard,
  systemDashboardId,
  widgetSchema,
  type CreateDashboardInput,
  type DashboardDetail,
  type DashboardFilters,
  type DashboardSummary,
  type MetricScope,
  type PublishDashboardRequest,
  type SetRoleDefaultsRequest,
  type SystemDashboardDefinition,
  type UpdateDashboardRequest,
  type Widget,
} from '@talentflow/types';

import type { AuthenticatedUser } from '@/common/auth/principal';
import { callerHas, composeName, requireTenantId } from '@/common/auth/context-helpers';
import { ForbiddenError, NotFoundError, ValidationError } from '@/common/errors/domain-errors';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { EntitlementService } from '@/modules/entitlements/entitlement.service';

type DashboardRow = Prisma.DashboardGetPayload<{ include: { owner: { select: { id: true; firstName: true; lastName: true } } } }>;

const OWNER_SELECT = { owner: { select: { id: true, firstName: true, lastName: true } } } as const;

/** What the caller is, for visibility checks. */
interface Viewer {
  userId: string;
  roleIds: string[];
  roleKeys: string[];
  teamIds: string[];
  canManage: boolean;
}

/**
 * Dashboards: four system definitions in code plus custom ones per workspace.
 *
 * - **Visibility.** A custom dashboard is visible to its owner, to anyone it is
 *   published to (role or team), and to `dashboard:manage` holders. Anything
 *   else is a 404, the same as a record in another workspace.
 * - **Editing.** Owners edit their own; `dashboard:manage` edits any custom
 *   dashboard, publishes and sets role defaults. System dashboards are
 *   read-only and can be duplicated.
 * - **Data.** Widgets are queried by the client through `/metrics/query`, so
 *   the metrics layer's scope and revenue rules apply to every number.
 */
@Injectable()
export class DashboardsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly entitlements?: EntitlementService,
  ) {}

  async list(user: AuthenticatedUser): Promise<DashboardSummary[]> {
    const viewer = await this.viewer(user);
    const [rows, defaults] = await Promise.all([
      this.prisma.client.dashboard.findMany({
        where: { deletedAt: null, ...this.visibleWhere(viewer) },
        include: OWNER_SELECT,
        orderBy: [{ name: 'asc' }],
        take: 200,
      }),
      this.roleDefaults(),
    ]);
    return [
      ...SYSTEM_DASHBOARDS.map((definition) => this.systemSummary(definition, defaults)),
      ...rows.map((row) => this.summary(row, viewer, defaults)),
    ];
  }

  async get(user: AuthenticatedUser, id: string): Promise<DashboardDetail> {
    const viewer = await this.viewer(user);
    const defaults = await this.roleDefaults();
    const system = getSystemDashboard(id);
    if (system) return this.systemDetail(system, defaults);
    const row = await this.loadVisible(viewer, id);
    return this.detail(row, viewer, defaults);
  }

  /**
   * The caller's landing dashboard: the first role default (custom or system)
   * among the caller's roles that the caller can see, else the system
   * dashboard that matches their role.
   */
  async home(user: AuthenticatedUser): Promise<DashboardDetail> {
    const viewer = await this.viewer(user);
    const defaults = await this.roleDefaults();
    for (const roleId of viewer.roleIds) {
      const ref = defaults.byRole.get(roleId);
      if (!ref) continue;
      const system = getSystemDashboard(ref);
      if (system) return this.systemDetail(system, defaults);
      const row = await this.prisma.client.dashboard.findFirst({
        where: { id: ref, deletedAt: null, ...this.visibleWhere(viewer) },
        include: OWNER_SELECT,
      });
      if (row) return this.detail(row, viewer, defaults);
    }
    const key = defaultSystemDashboard(viewer.roleKeys, widestScope());
    return this.systemDetail(getSystemDashboard(systemDashboardId(key))!, defaults);
  }

  async create(user: AuthenticatedUser, input: CreateDashboardInput): Promise<DashboardDetail> {
    const tenantId = requireTenantId();
    assertWidgetsAllowed(input.widgets);
    await this.entitlements?.assertWithinLimit(tenantId, 'customDashboards', 1);
    const row = await this.prisma.client.dashboard.create({
      data: {
        tenantId,
        name: input.name,
        description: input.description ?? null,
        ownerId: user.id,
        widgets: input.widgets as unknown as Prisma.InputJsonValue,
        filters: input.filters as unknown as Prisma.InputJsonValue,
        createdById: user.id,
        updatedById: user.id,
      },
      include: OWNER_SELECT,
    });
    const viewer = await this.viewer(user);
    return this.detail(row, viewer, await this.roleDefaults());
  }

  async duplicate(user: AuthenticatedUser, id: string, name?: string): Promise<DashboardDetail> {
    const source = await this.get(user, id);
    return this.create(user, {
      name: (name ?? `${source.name} (copy)`).slice(0, 80),
      description: source.description,
      widgets: source.widgets,
      filters: source.filters,
    });
  }

  async update(user: AuthenticatedUser, id: string, input: UpdateDashboardRequest): Promise<DashboardDetail> {
    const viewer = await this.viewer(user);
    const row = await this.loadEditable(viewer, id);
    const widgets = input.widgets ? input.widgets.map((widget) => widgetSchema.parse(widget)) : undefined;
    if (widgets) assertWidgetsAllowed(widgets);
    const updated = await this.prisma.client.dashboard.update({
      where: { id: row.id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(widgets ? { widgets: widgets as unknown as Prisma.InputJsonValue } : {}),
        ...(input.filters
          ? { filters: dashboardFiltersSchema.parse(input.filters) as unknown as Prisma.InputJsonValue }
          : {}),
        updatedById: user.id,
      },
      include: OWNER_SELECT,
    });
    return this.detail(updated, viewer, await this.roleDefaults());
  }

  async remove(user: AuthenticatedUser, id: string): Promise<{ deleted: true }> {
    const viewer = await this.viewer(user);
    const row = await this.loadEditable(viewer, id);
    await this.prisma.client.$transaction(async (tx) => {
      await tx.dashboard.update({ where: { id: row.id }, data: { deletedAt: new Date(), updatedById: user.id } });
      await tx.dashboardRoleDefault.deleteMany({ where: { dashboardRef: row.id } });
    });
    return { deleted: true };
  }

  async publish(user: AuthenticatedUser, id: string, input: PublishDashboardRequest): Promise<DashboardDetail> {
    const viewer = await this.viewer(user);
    if (getSystemDashboard(id)) {
      throw new ValidationError('System dashboards are visible to everyone with report access.');
    }
    const row = await this.loadVisible(viewer, id);
    const roleIds = [...new Set(input.roleIds ?? [])];
    const teamIds = [...new Set(input.teamIds ?? [])];
    await this.assertRolesAndTeams(roleIds, teamIds);
    const shared = input.visibility === 'shared';
    if (shared && roleIds.length === 0 && teamIds.length === 0) {
      throw new ValidationError('Pick at least one role or team to share with.', {
        fieldErrors: { roleIds: ['Pick at least one role or team'] },
      });
    }
    const updated = await this.prisma.client.dashboard.update({
      where: { id: row.id },
      data: {
        visibility: input.visibility,
        publishedToRoles: shared ? roleIds : [],
        publishedToTeams: shared ? teamIds : [],
        updatedById: user.id,
      },
      include: OWNER_SELECT,
    });
    return this.detail(updated, viewer, await this.roleDefaults());
  }

  /**
   * Makes `id` the home dashboard for exactly `roleIds`: those roles move to it,
   * and roles it was the default for that are not listed fall back to their
   * system dashboard. A custom dashboard must be shared with every role it is
   * the default for, or its members would land on a 404.
   */
  async setRoleDefaults(user: AuthenticatedUser, id: string, input: SetRoleDefaultsRequest): Promise<DashboardDetail> {
    const tenantId = requireTenantId();
    const viewer = await this.viewer(user);
    const roleIds = [...new Set(input.roleIds)];
    await this.assertRolesAndTeams(roleIds, []);

    const system = getSystemDashboard(id);
    if (!system) {
      const row = await this.loadVisible(viewer, id);
      const unshared = roleIds.filter(
        (roleId) => row.visibility !== 'shared' || !row.publishedToRoles.includes(roleId),
      );
      if (unshared.length > 0) {
        throw new ValidationError('Share the dashboard with a role before making it that role’s default.', {
          fieldErrors: { roleIds: ['Share the dashboard with these roles first'] },
        });
      }
    }

    await this.prisma.client.$transaction(async (tx) => {
      await tx.dashboardRoleDefault.deleteMany({
        where: { OR: [{ dashboardRef: id, roleId: { notIn: roleIds } }, { roleId: { in: roleIds } }] },
      });
      if (roleIds.length > 0) {
        await tx.dashboardRoleDefault.createMany({
          data: roleIds.map((roleId) => ({ tenantId, roleId, dashboardRef: id, updatedById: user.id })),
        });
      }
    });
    return this.get(user, id);
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  private async viewer(user: AuthenticatedUser): Promise<Viewer> {
    const memberships = await this.prisma.client.teamMember.findMany({
      where: { userId: user.id },
      select: { teamId: true },
    });
    return {
      userId: user.id,
      roleIds: user.roles.map((role) => role.id),
      roleKeys: user.roles.map((role) => role.key),
      teamIds: memberships.map((membership) => membership.teamId),
      canManage: callerHas('dashboard:manage'),
    };
  }

  private visibleWhere(viewer: Viewer): Prisma.DashboardWhereInput {
    if (viewer.canManage) return {};
    return {
      OR: [
        { ownerId: viewer.userId },
        {
          visibility: 'shared',
          OR: [
            { publishedToRoles: { hasSome: viewer.roleIds.length ? viewer.roleIds : ['-'] } },
            { publishedToTeams: { hasSome: viewer.teamIds.length ? viewer.teamIds : ['-'] } },
          ],
        },
      ],
    };
  }

  private async loadVisible(viewer: Viewer, id: string): Promise<DashboardRow> {
    const row = await this.prisma.client.dashboard.findFirst({
      where: { id, deletedAt: null, ...this.visibleWhere(viewer) },
      include: OWNER_SELECT,
    });
    if (!row) throw new NotFoundError('Dashboard', id);
    return row;
  }

  private async loadEditable(viewer: Viewer, id: string): Promise<DashboardRow> {
    if (getSystemDashboard(id)) {
      throw new ForbiddenError('System dashboards cannot be changed. Duplicate it to make your own.');
    }
    const row = await this.loadVisible(viewer, id);
    if (!canEdit(row, viewer)) {
      throw new ForbiddenError('Only the owner or a dashboard manager can change this dashboard.');
    }
    return row;
  }

  private async assertRolesAndTeams(roleIds: string[], teamIds: string[]): Promise<void> {
    const [roles, teams] = await Promise.all([
      roleIds.length
        ? this.prisma.client.role.findMany({ where: { id: { in: roleIds } }, select: { id: true } })
        : Promise.resolve([]),
      teamIds.length
        ? this.prisma.client.team.findMany({ where: { id: { in: teamIds }, deletedAt: null }, select: { id: true } })
        : Promise.resolve([]),
    ]);
    const missingRole = roleIds.find((id) => !roles.some((role) => role.id === id));
    if (missingRole) throw new NotFoundError('Role', missingRole);
    const missingTeam = teamIds.find((id) => !teams.some((team) => team.id === id));
    if (missingTeam) throw new NotFoundError('Team', missingTeam);
  }

  private async roleDefaults(): Promise<{ byRole: Map<string, string>; byDashboard: Map<string, string[]> }> {
    const rows = await this.prisma.client.dashboardRoleDefault.findMany({
      select: { roleId: true, dashboardRef: true },
    });
    const byRole = new Map<string, string>();
    const byDashboard = new Map<string, string[]>();
    for (const row of rows) {
      byRole.set(row.roleId, row.dashboardRef);
      byDashboard.set(row.dashboardRef, [...(byDashboard.get(row.dashboardRef) ?? []), row.roleId]);
    }
    return { byRole, byDashboard };
  }

  private systemSummary(
    definition: SystemDashboardDefinition,
    defaults: { byDashboard: Map<string, string[]> },
  ): DashboardSummary {
    const id = systemDashboardId(definition.key);
    return {
      id,
      name: definition.name,
      description: definition.description,
      system: true,
      owner: null,
      visibility: 'shared',
      publishedToRoles: [],
      publishedToTeams: [],
      defaultForRoles: defaults.byDashboard.get(id) ?? [],
      canEdit: false,
      updatedAt: null,
    };
  }

  private systemDetail(
    definition: SystemDashboardDefinition,
    defaults: { byDashboard: Map<string, string[]> },
  ): DashboardDetail {
    return { ...this.systemSummary(definition, defaults), widgets: definition.widgets, filters: definition.filters };
  }

  private summary(row: DashboardRow, viewer: Viewer, defaults: { byDashboard: Map<string, string[]> }): DashboardSummary {
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      system: false,
      owner: row.owner ? { id: row.owner.id, fullName: composeName(row.owner.firstName, row.owner.lastName) } : null,
      visibility: row.visibility === 'shared' ? 'shared' : 'private',
      publishedToRoles: row.publishedToRoles,
      publishedToTeams: row.publishedToTeams,
      defaultForRoles: defaults.byDashboard.get(row.id) ?? [],
      canEdit: canEdit(row, viewer),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private detail(row: DashboardRow, viewer: Viewer, defaults: { byDashboard: Map<string, string[]> }): DashboardDetail {
    return {
      ...this.summary(row, viewer, defaults),
      widgets: parseWidgets(row.widgets),
      filters: parseFilters(row.filters),
    };
  }
}

function canEdit(row: { ownerId: string | null }, viewer: Viewer): boolean {
  return viewer.canManage || row.ownerId === viewer.userId;
}

function widestScope(): MetricScope | null {
  if (callerHas('report:view_all')) return 'tenant';
  if (callerHas('report:view_team')) return 'team';
  if (callerHas('report:view_own')) return 'own';
  return null;
}

/**
 * Stored widgets are re-validated on read; one that no longer parses (a metric
 * renamed or removed) is dropped rather than breaking the whole dashboard.
 */
function parseWidgets(value: Prisma.JsonValue): Widget[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const parsed = widgetSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

function parseFilters(value: Prisma.JsonValue): DashboardFilters {
  const parsed = dashboardFiltersSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : dashboardFiltersSchema.parse({});
}

/** A widget may only break a metric down by a dimension that metric supports. */
function assertWidgetsAllowed(widgets: readonly Widget[]): void {
  const fieldErrors: Record<string, string[]> = {};
  widgets.forEach((widget, index) => {
    // Charts share one value axis, so their metrics must share a unit.
    if (widget.type === 'trend' || widget.type === 'bar' || widget.type === 'funnel') {
      const units = new Set(widget.metrics.map((metricId) => getMetric(metricId)?.unit));
      if (units.size > 1) {
        fieldErrors[`widgets.${index}.metrics`] = ['Metrics on one chart must share a unit (count, money, days or %)'];
      }
    }
    if (!widget.groupBy) return;
    for (const metricId of widget.metrics) {
      const metric = getMetric(metricId);
      if (metric && !metric.dimensions.includes(widget.groupBy)) {
        fieldErrors[`widgets.${index}.groupBy`] = [`${metric.label} cannot be broken down by ${widget.groupBy}`];
      }
    }
  });
  if (Object.keys(fieldErrors).length > 0) {
    throw new ValidationError('Some widgets are not valid.', { fieldErrors });
  }
}

export { assertWidgetsAllowed };
