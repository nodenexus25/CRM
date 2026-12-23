import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  aiRequestQuerySchema,
  type AiRequestItem,
  type AiRequestQuery,
  type AiStatusView,
  type Paginated,
} from '@talentflow/types';

import { CurrentTenantId } from '@/common/decorators/current-user.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { ZodQuery } from '@/common/decorators/zod.decorator';

import { AiService } from './ai.service';

/**
 * Settings → AI (Phase 6 / Module 0): what runs, what it costs, what ran.
 * The on/off switch is `settings.aiEnabled` on `PATCH /workspace`.
 */
@ApiTags('ai')
@Controller('ai')
export class AiController {
  constructor(private readonly ai: AiService) {}

  @Get('status')
  @RequirePermissions('tenant:read')
  @ApiOperation({ summary: 'AI provider, embeddings and credit usage for this workspace' })
  status(@CurrentTenantId() tenantId: string): Promise<AiStatusView> {
    return this.ai.status(tenantId);
  }

  @Get('requests')
  @RequirePermissions('tenant:manage_settings')
  @ApiOperation({ summary: 'Recent AI requests in this workspace' })
  requests(@ZodQuery(aiRequestQuerySchema) query: AiRequestQuery): Promise<Paginated<AiRequestItem>> {
    return this.ai.listRequests(query);
  }
}
