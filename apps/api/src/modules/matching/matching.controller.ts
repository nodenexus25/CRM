import { InjectQueue } from '@nestjs/bullmq';
import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  idSchema,
  runMatchSchema,
  semanticSearchQuerySchema,
  type EmbeddingCoverage,
  type MatchRunView,
  type RunMatchInput,
  type SemanticSearchQuery,
  type SemanticSearchResponse,
} from '@talentflow/types';
import type { Queue } from 'bullmq';
import { z } from 'zod';

import { CurrentTenantId } from '@/common/decorators/current-user.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { ZodBody, ZodParam, ZodQuery } from '@/common/decorators/zod.decorator';
import { QUEUE_NAMES, type MatchingJob } from '@/infra/queue/queue.constants';

import { EmbeddingsService } from './embeddings.service';
import { MatchingService } from './matching.service';

const idParamSchema = z.object({ id: idSchema });

/**
 * AI matching and semantic search (Phase 6 / Module 1). Ranking runs over the
 * whole workspace, so it needs workspace-wide read on what is ranked, plus
 * `ai:use`. A run is stored; reopening it is free, re-running costs a credit
 * when an external model does the work.
 */
@ApiTags('matching')
@Controller('matching')
export class MatchingController {
  constructor(
    private readonly matching: MatchingService,
    private readonly embeddings: EmbeddingsService,
    @InjectQueue(QUEUE_NAMES.matching) private readonly queue: Queue<MatchingJob>,
  ) {}

  @Get('jobs/:id')
  @RequirePermissions('ai:use', 'candidate:read_all', 'job:read_all')
  @ApiOperation({ summary: 'The latest ranking of candidates for a job' })
  latestForJob(@CurrentTenantId() tenantId: string, @ZodParam(idParamSchema) params: { id: string }): Promise<MatchRunView | null> {
    return this.matching.latest(tenantId, 'JOB', params.id);
  }

  @Post('jobs/:id')
  @HttpCode(200)
  @RequirePermissions('ai:use', 'candidate:read_all', 'job:read_all')
  @ApiOperation({ summary: 'Rank candidates for a job' })
  runForJob(
    @CurrentTenantId() tenantId: string,
    @ZodParam(idParamSchema) params: { id: string },
    @ZodBody(runMatchSchema) body: RunMatchInput,
  ): Promise<MatchRunView> {
    return this.matching.runForJob(tenantId, params.id, body);
  }

  @Get('candidates/:id')
  @RequirePermissions('ai:use', 'candidate:read_all', 'job:read_all')
  @ApiOperation({ summary: 'The latest ranking of jobs for a candidate' })
  latestForCandidate(@CurrentTenantId() tenantId: string, @ZodParam(idParamSchema) params: { id: string }): Promise<MatchRunView | null> {
    return this.matching.latest(tenantId, 'CANDIDATE', params.id);
  }

  @Post('candidates/:id')
  @HttpCode(200)
  @RequirePermissions('ai:use', 'candidate:read_all', 'job:read_all')
  @ApiOperation({ summary: 'Rank open jobs for a candidate' })
  runForCandidate(
    @CurrentTenantId() tenantId: string,
    @ZodParam(idParamSchema) params: { id: string },
    @ZodBody(runMatchSchema) body: RunMatchInput,
  ): Promise<MatchRunView> {
    return this.matching.runForCandidate(tenantId, params.id, body);
  }

  @Get('search')
  @RequirePermissions('ai:use', 'candidate:read_all')
  @ApiOperation({ summary: 'Find candidates from a description (semantic + full-text)' })
  search(@CurrentTenantId() tenantId: string, @ZodQuery(semanticSearchQuerySchema) query: SemanticSearchQuery): Promise<SemanticSearchResponse> {
    return this.matching.semanticSearch(tenantId, query);
  }

  @Get('coverage')
  @RequirePermissions('ai:use')
  @ApiOperation({ summary: 'How many candidates and jobs are embedded' })
  coverage(@CurrentTenantId() tenantId: string): Promise<EmbeddingCoverage> {
    return this.embeddings.coverage(tenantId);
  }

  @Post('backfill')
  @HttpCode(202)
  @RequirePermissions('tenant:manage_settings')
  @ApiOperation({ summary: 'Embed every candidate and job now instead of waiting for the sweep' })
  async backfill(@CurrentTenantId() tenantId: string): Promise<{ queued: true }> {
    await this.queue.add('backfill', { kind: 'backfill', tenantId }, { jobId: `backfill-${tenantId}`, removeOnComplete: true, removeOnFail: 50 });
    return { queued: true };
  }
}
