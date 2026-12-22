import { Controller, Get, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  idSchema,
  replaceCommissionSplitsSchema,
  type CommissionSplitSet,
  type ReplaceCommissionSplitsRequest,
} from '@talentflow/types';
import { z } from 'zod';

import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { ZodBody, ZodParam } from '@/common/decorators/zod.decorator';

import { CommissionsService } from './commissions.service';
import { RequiresFeature } from '@/common/decorators/entitlements.decorator';

const idParamSchema = z.object({ id: idSchema });

@ApiTags('placements')
@Controller('placements/:id/commissions')
export class CommissionsController {
  constructor(private readonly commissions: CommissionsService) {}

  @Get()
  @RequirePermissions('commission:read')
  @ApiOperation({ summary: 'Commission splits on a placement' })
  get(@ZodParam(idParamSchema) params: { id: string }): Promise<CommissionSplitSet> {
    return this.commissions.get(params.id);
  }

  @Put()
  @RequiresFeature('commissions')
  @RequirePermissions('commission:manage')
  @ApiOperation({ summary: 'Replace the commission splits on a placement (total ≤ 100%)' })
  replace(
    @ZodParam(idParamSchema) params: { id: string },
    @ZodBody(replaceCommissionSplitsSchema) body: ReplaceCommissionSplitsRequest,
  ): Promise<CommissionSplitSet> {
    return this.commissions.replace(params.id, body);
  }
}
