import { Controller, Delete, Get, Patch, Post, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  createDashboardSchema,
  dashboardIdSchema,
  publishDashboardSchema,
  setRoleDefaultsSchema,
  updateDashboardSchema,
  type CreateDashboardInput,
  type DashboardDetail,
  type DashboardSummary,
  type PublishDashboardRequest,
  type SetRoleDefaultsRequest,
  type UpdateDashboardRequest,
} from '@talentflow/types';
import { z } from 'zod';

import type { AuthenticatedUser } from '@/common/auth/principal';
import { Audit } from '@/common/decorators/audit.decorator';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { RequireAnyPermission, RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { ZodBody, ZodParam } from '@/common/decorators/zod.decorator';

import { DashboardsService } from './dashboards.service';
import { RequiresFeature } from '@/common/decorators/entitlements.decorator';

const duplicateSchema = z.object({ name: z.string().trim().min(1).max(80).optional() });

/** Any report permission lets a user see dashboards and build their own. */
const REPORT_VIEW = ['report:view_own', 'report:view_team', 'report:view_all'] as const;

@ApiTags('dashboards')
@Controller('dashboards')
export class DashboardsController {
  constructor(private readonly dashboards: DashboardsService) {}

  @Get()
  @RequireAnyPermission(...REPORT_VIEW)
  @ApiOperation({ summary: 'System dashboards plus the custom dashboards visible to the caller' })
  list(@CurrentUser() user: AuthenticatedUser): Promise<DashboardSummary[]> {
    return this.dashboards.list(user);
  }

  @Get('home')
  @RequireAnyPermission(...REPORT_VIEW)
  @ApiOperation({ summary: "The caller's landing dashboard (role default, else the role's system dashboard)" })
  home(@CurrentUser() user: AuthenticatedUser): Promise<DashboardDetail> {
    return this.dashboards.home(user);
  }

  @Get(':id')
  @RequireAnyPermission(...REPORT_VIEW)
  @ApiOperation({ summary: 'Read one dashboard with its widgets' })
  get(@CurrentUser() user: AuthenticatedUser, @ZodParam(dashboardIdSchema) params: { id: string }): Promise<DashboardDetail> {
    return this.dashboards.get(user, params.id);
  }

  @Post()
  @RequiresFeature('customDashboards')
  @RequireAnyPermission(...REPORT_VIEW)
  @Audit({ action: 'CREATE', entity: 'Dashboard', description: 'Created a dashboard' })
  @ApiOperation({ summary: 'Create a private dashboard' })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @ZodBody(createDashboardSchema) body: CreateDashboardInput,
  ): Promise<DashboardDetail> {
    return this.dashboards.create(user, body);
  }

  @Post(':id/duplicate')
  @RequiresFeature('customDashboards')
  @RequireAnyPermission(...REPORT_VIEW)
  @Audit({ action: 'CREATE', entity: 'Dashboard', description: 'Duplicated a dashboard' })
  @ApiOperation({ summary: 'Copy a system or custom dashboard into a new private one' })
  duplicate(
    @CurrentUser() user: AuthenticatedUser,
    @ZodParam(dashboardIdSchema) params: { id: string },
    @ZodBody(duplicateSchema) body: { name?: string },
  ): Promise<DashboardDetail> {
    return this.dashboards.duplicate(user, params.id, body.name);
  }

  @Patch(':id')
  @RequiresFeature('customDashboards')
  @RequireAnyPermission(...REPORT_VIEW)
  @Audit({ action: 'UPDATE', entity: 'Dashboard', description: 'Updated a dashboard' })
  @ApiOperation({ summary: 'Rename, re-lay-out or change the widgets of a dashboard you can edit' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @ZodParam(dashboardIdSchema) params: { id: string },
    @ZodBody(updateDashboardSchema) body: UpdateDashboardRequest,
  ): Promise<DashboardDetail> {
    return this.dashboards.update(user, params.id, body);
  }

  @Delete(':id')
  @RequireAnyPermission(...REPORT_VIEW)
  @Audit({ action: 'DELETE', entity: 'Dashboard', description: 'Deleted a dashboard' })
  @ApiOperation({ summary: 'Delete a dashboard you can edit' })
  remove(@CurrentUser() user: AuthenticatedUser, @ZodParam(dashboardIdSchema) params: { id: string }): Promise<{ deleted: true }> {
    return this.dashboards.remove(user, params.id);
  }

  @Put(':id/publish')
  @RequiresFeature('customDashboards')
  @RequirePermissions('dashboard:manage')
  @Audit({ action: 'UPDATE', entity: 'Dashboard', description: 'Changed who a dashboard is shared with' })
  @ApiOperation({ summary: 'Share a dashboard with roles and/or teams, or make it private again' })
  publish(
    @CurrentUser() user: AuthenticatedUser,
    @ZodParam(dashboardIdSchema) params: { id: string },
    @ZodBody(publishDashboardSchema) body: PublishDashboardRequest,
  ): Promise<DashboardDetail> {
    return this.dashboards.publish(user, params.id, body);
  }

  @Put(':id/role-defaults')
  @RequirePermissions('dashboard:manage')
  @Audit({ action: 'UPDATE', entity: 'Dashboard', description: 'Changed the roles a dashboard is the default for' })
  @ApiOperation({ summary: 'Make a dashboard the landing dashboard for exactly these roles' })
  setRoleDefaults(
    @CurrentUser() user: AuthenticatedUser,
    @ZodParam(dashboardIdSchema) params: { id: string },
    @ZodBody(setRoleDefaultsSchema) body: SetRoleDefaultsRequest,
  ): Promise<DashboardDetail> {
    return this.dashboards.setRoleDefaults(user, params.id, body);
  }
}
