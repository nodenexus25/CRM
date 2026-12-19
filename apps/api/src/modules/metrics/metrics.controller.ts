import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  metricBackfillSchema,
  metricQuerySchema,
  metricRecordsQuerySchema,
  type MetricBackfillRequest,
  type MetricCatalogueItem,
  type MetricQuery,
  type MetricQueryResponse,
  type MetricRecordsQuery,
  type MetricRecordsResponse,
} from '@talentflow/types';
import { z } from 'zod';

import { requireTenantId } from '@/common/auth/context-helpers';
import { Audit } from '@/common/decorators/audit.decorator';
import { RequireAnyPermission, RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { ZodBody, ZodParam, ZodQuery } from '@/common/decorators/zod.decorator';

import { MetricsQueueService } from './metrics-queue.service';
import { MetricsRollupService, type RollupCoverage } from './metrics-rollup.service';
import { MetricsService } from './metrics.service';

// A path id is looked up, not validated: an unknown metric is a 404, like any other missing resource.
const metricParamSchema = z.object({ id: z.string().trim().regex(/^[a-z0-9_]{1,80}$/) });

@ApiTags('metrics')
@Controller('metrics')
export class MetricsController {
  constructor(
    private readonly metrics: MetricsService,
    private readonly rollups: MetricsRollupService,
    private readonly queue: MetricsQueueService,
  ) {}

  @Get('catalogue')
  @RequireAnyPermission('report:view_own', 'report:view_team', 'report:view_all')
  @ApiOperation({ summary: 'Every metric definition, flagged by whether the caller may query it' })
  catalogue(): MetricCatalogueItem[] {
    return this.metrics.catalogue();
  }

  @Get('query')
  @RequireAnyPermission('report:view_own', 'report:view_team', 'report:view_all')
  @ApiOperation({ summary: 'Totals, comparison, trend and breakdown for one or more metrics' })
  query(@ZodQuery(metricQuerySchema) query: MetricQuery): Promise<MetricQueryResponse> {
    return this.metrics.query(query);
  }

  @Get('rollups')
  @RequirePermissions('report:view_all')
  @ApiOperation({ summary: 'Which days the rollup table covers for this workspace' })
  coverage(): Promise<RollupCoverage | null> {
    return this.rollups.coverage(requireTenantId());
  }

  @Post('backfill')
  @HttpCode(202)
  @RequirePermissions('report:view_all', 'tenant:manage_settings')
  @Audit({ action: 'UPDATE', entity: 'MetricRollupState', description: 'Requested a metrics backfill' })
  @ApiOperation({ summary: 'Queue a rebuild of the daily rollups for a range of days' })
  async backfill(@ZodBody(metricBackfillSchema) body: MetricBackfillRequest): Promise<{ queued: true; from: string; to: string }> {
    const tenantId = requireTenantId();
    const defaults = await this.rollups.defaultBackfillRange(tenantId);
    const from = body.from ?? defaults.from;
    const to = body.to ?? defaults.to;
    await this.queue.backfill(tenantId, from, to);
    return { queued: true, from, to };
  }

  @Get(':id/records')
  @RequireAnyPermission('report:view_own', 'report:view_team', 'report:view_all')
  @ApiOperation({ summary: 'Drill-down: the records behind a metric value' })
  records(
    @ZodParam(metricParamSchema) params: { id: string },
    @ZodQuery(metricRecordsQuerySchema) query: MetricRecordsQuery,
  ): Promise<MetricRecordsResponse> {
    return this.metrics.records(params.id, query);
  }
}
