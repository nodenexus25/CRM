import { Controller, Delete, Get, Patch, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  createDealSchema,
  dealQuerySchema,
  idSchema,
  updateDealSchema,
  type CreateDealInput,
  type DealListItem,
  type DealPipelineSummary,
  type DealQuery,
  type Paginated,
  type UpdateDealRequest,
} from '@talentflow/types';
import { z } from 'zod';

import { Audit } from '@/common/decorators/audit.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { ZodBody, ZodParam, ZodQuery } from '@/common/decorators/zod.decorator';

import { DealsService } from './deals.service';
import { RequiresFeature } from '@/common/decorators/entitlements.decorator';

const idParamSchema = z.object({ id: idSchema });

@ApiTags('deals')
@Controller('deals')
export class DealsController {
  constructor(private readonly deals: DealsService) {}

  @Get()
  @RequirePermissions('deal:read')
  @ApiOperation({ summary: 'List business-development deals' })
  list(@ZodQuery(dealQuerySchema) query: DealQuery): Promise<Paginated<DealListItem>> {
    return this.deals.list(query);
  }

  @Get('summary')
  @RequirePermissions('deal:read')
  @ApiOperation({ summary: 'Pipeline totals per stage, weighted value and win rate' })
  summary(@ZodQuery(dealQuerySchema) query: DealQuery): Promise<DealPipelineSummary> {
    return this.deals.summary(query);
  }

  @Get(':id')
  @RequirePermissions('deal:read')
  @ApiOperation({ summary: 'Read one deal' })
  get(@ZodParam(idParamSchema) params: { id: string }): Promise<DealListItem> {
    return this.deals.get(params.id);
  }

  @Post()
  @RequiresFeature('deals')
  @RequirePermissions('deal:create')
  @Audit({ action: 'CREATE', entity: 'Deal', description: 'Created a deal' })
  @ApiOperation({ summary: 'Create a deal' })
  create(@ZodBody(createDealSchema) body: CreateDealInput): Promise<DealListItem> {
    return this.deals.create(body);
  }

  @Patch(':id')
  @RequiresFeature('deals')
  @RequirePermissions('deal:update')
  @Audit({ action: 'UPDATE', entity: 'Deal', description: 'Updated a deal' })
  @ApiOperation({ summary: 'Edit a deal or move it to another stage' })
  update(
    @ZodParam(idParamSchema) params: { id: string },
    @ZodBody(updateDealSchema) body: UpdateDealRequest,
  ): Promise<DealListItem> {
    return this.deals.update(params.id, body);
  }

  @Delete(':id')
  @RequirePermissions('deal:delete')
  @Audit({ action: 'DELETE', entity: 'Deal', description: 'Deleted a deal' })
  @ApiOperation({ summary: 'Soft-delete a deal' })
  remove(@ZodParam(idParamSchema) params: { id: string }): Promise<{ deleted: true }> {
    return this.deals.remove(params.id);
  }
}
