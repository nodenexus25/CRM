import { Controller, Delete, Get, Patch, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  bulkGoalSchema,
  copyGoalsForwardSchema,
  createGoalSchema,
  goalIdSchema,
  goalListQuerySchema,
  updateGoalSchema,
  type BulkGoalRequest,
  type CopyGoalsForwardRequest,
  type CreateGoalRequest,
  type GoalBulkResult,
  type GoalItem,
  type GoalListQuery,
  type GoalListResponse,
  type GoalMetricOption,
  type UpdateGoalRequest,
} from '@talentflow/types';

import { Audit } from '@/common/decorators/audit.decorator';
import { RequireAnyPermission, RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { ZodBody, ZodParam, ZodQuery } from '@/common/decorators/zod.decorator';

import { GoalsService } from './goals.service';

@ApiTags('goals')
@Controller('goals')
export class GoalsController {
  constructor(private readonly goals: GoalsService) {}

  @Get()
  @RequireAnyPermission('goal:read', 'goal:manage')
  @ApiOperation({ summary: 'Goals whose period contains a day, with progress and pace' })
  list(@ZodQuery(goalListQuerySchema) query: GoalListQuery): Promise<GoalListResponse> {
    return this.goals.list(query);
  }

  @Get('metrics')
  @RequireAnyPermission('goal:read', 'goal:manage')
  @ApiOperation({ summary: 'Metrics a goal can target' })
  metrics(): GoalMetricOption[] {
    return this.goals.metricOptions();
  }

  @Get(':id')
  @RequireAnyPermission('goal:read', 'goal:manage')
  @ApiOperation({ summary: 'One goal with progress' })
  get(@ZodParam(goalIdSchema) params: { id: string }): Promise<GoalItem> {
    return this.goals.get(params.id);
  }

  @Post()
  @RequirePermissions('goal:manage')
  @Audit({ action: 'CREATE', entity: 'Goal', description: 'Set a goal' })
  @ApiOperation({ summary: 'Set a goal for one user or one team' })
  create(@ZodBody(createGoalSchema) body: CreateGoalRequest): Promise<GoalItem> {
    return this.goals.create(body);
  }

  @Post('bulk')
  @RequirePermissions('goal:manage')
  @Audit({ action: 'CREATE', entity: 'Goal', description: 'Assigned goals in bulk' })
  @ApiOperation({ summary: 'Give every user in a role, a team or a list the same goal' })
  bulk(@ZodBody(bulkGoalSchema) body: BulkGoalRequest): Promise<GoalBulkResult> {
    return this.goals.bulk(body);
  }

  @Post('copy-forward')
  @RequirePermissions('goal:manage')
  @Audit({ action: 'CREATE', entity: 'Goal', description: 'Copied goals into the next period' })
  @ApiOperation({ summary: 'Copy one period’s goals into the next period' })
  copyForward(
    @ZodBody(copyGoalsForwardSchema) body: CopyGoalsForwardRequest,
  ): Promise<GoalBulkResult & { periodStart: string; periodEnd: string }> {
    return this.goals.copyForward(body);
  }

  @Patch(':id')
  @RequirePermissions('goal:manage')
  @Audit({ action: 'UPDATE', entity: 'Goal', description: 'Changed a goal target' })
  @ApiOperation({ summary: 'Change a goal target' })
  update(@ZodParam(goalIdSchema) params: { id: string }, @ZodBody(updateGoalSchema) body: UpdateGoalRequest): Promise<GoalItem> {
    return this.goals.update(params.id, body);
  }

  @Delete(':id')
  @RequirePermissions('goal:manage')
  @Audit({ action: 'DELETE', entity: 'Goal', description: 'Removed a goal' })
  @ApiOperation({ summary: 'Remove a goal' })
  remove(@ZodParam(goalIdSchema) params: { id: string }): Promise<{ deleted: true }> {
    return this.goals.remove(params.id);
  }
}
