import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  generateJobDescriptionSchema,
  idSchema,
  type CandidateSummaryView,
  type GenerateJobDescriptionRequest,
  type JobDescriptionDraft,
} from '@talentflow/types';
import { z } from 'zod';

import { CurrentTenantId } from '@/common/decorators/current-user.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { ZodBody, ZodParam } from '@/common/decorators/zod.decorator';

import { AiWritingService } from './ai-writing.service';

const idParamSchema = z.object({ id: idSchema });

/**
 * AI writing (Phase 6 / Module 2). A job-description draft is returned, not
 * saved: the recruiter edits it in the job form. A candidate summary is kept,
 * one per candidate, and reading it again is free.
 */
@ApiTags('ai')
@Controller()
export class AiWritingController {
  constructor(private readonly writing: AiWritingService) {}

  @Post('ai/job-description')
  @HttpCode(200)
  @RequirePermissions('ai:use', 'job:create')
  @ApiOperation({ summary: 'Draft a job description from a brief' })
  draftJobDescription(@CurrentTenantId() tenantId: string, @ZodBody(generateJobDescriptionSchema) body: GenerateJobDescriptionRequest): Promise<JobDescriptionDraft> {
    return this.writing.draftJobDescription(tenantId, body);
  }

  @Get('candidates/:id/ai-summary')
  @RequirePermissions('ai:use', 'candidate:read_all')
  @ApiOperation({ summary: "The candidate's AI summary, if one was written" })
  candidateSummary(@CurrentTenantId() tenantId: string, @ZodParam(idParamSchema) params: { id: string }): Promise<CandidateSummaryView | null> {
    return this.writing.candidateSummary(tenantId, params.id);
  }

  @Post('candidates/:id/ai-summary')
  @HttpCode(200)
  @RequirePermissions('ai:use', 'candidate:read_all')
  @ApiOperation({ summary: 'Write (or rewrite) the candidate summary' })
  summariseCandidate(@CurrentTenantId() tenantId: string, @ZodParam(idParamSchema) params: { id: string }): Promise<CandidateSummaryView> {
    return this.writing.summariseCandidate(tenantId, params.id);
  }
}
