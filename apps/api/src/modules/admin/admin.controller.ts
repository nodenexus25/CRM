import { Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  deadLetterQuerySchema,
  idSchema,
  type DeadLetterItem,
  type DeadLetterQuery,
  type Paginated,
} from '@talentflow/types';
import { z } from 'zod';

import { Audit } from '@/common/decorators/audit.decorator';
import { ZodParam, ZodQuery } from '@/common/decorators/zod.decorator';
import { SuperAdminGuard } from '@/common/guards/super-admin.guard';

import { AdminService } from './admin.service';

const idParamSchema = z.object({ id: idSchema });

/** Platform administration. Every route is super-admin only. */
@ApiTags('admin')
@Controller('admin')
@UseGuards(SuperAdminGuard)
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get('dead-letters')
  @ApiOperation({ summary: 'Background jobs that failed permanently, across all workspaces' })
  listDeadLetters(@ZodQuery(deadLetterQuerySchema) query: DeadLetterQuery): Promise<Paginated<DeadLetterItem>> {
    return this.admin.listDeadLetters(query);
  }

  @Post('dead-letters/:id/resolve')
  @HttpCode(200)
  @Audit({ action: 'UPDATE', entity: 'DeadLetterJob', description: 'Marked a failed background job as resolved' })
  @ApiOperation({ summary: 'Mark a failed job as handled' })
  resolveDeadLetter(@ZodParam(idParamSchema) params: { id: string }): Promise<{ resolved: true }> {
    return this.admin.resolveDeadLetter(params.id);
  }
}
