import { BullModule } from '@nestjs/bullmq';
import { Global, Logger, Module, type OnModuleInit } from '@nestjs/common';

import { QUEUE_NAMES } from '@/infra/queue/queue.constants';

import { assertFactCoverage } from './facts';
import { MetricsCacheService } from './metrics-cache.service';
import { MetricsInvalidationService } from './metrics-invalidation.service';
import { MetricsLabelsService } from './metrics-labels.service';
import { MetricsQueueService } from './metrics-queue.service';
import { MetricsRollupService } from './metrics-rollup.service';
import { MetricsScopeService } from './metrics-scope.service';
import { MetricsController } from './metrics.controller';
import { MetricsProcessor } from './metrics.processor';
import { MetricsService } from './metrics.service';

/**
 * The metrics layer (Phase 4, Module 1). Global, because every write path that
 * moves a fact into a past day calls `MetricsInvalidationService`, and every
 * reporting surface reads through `MetricsService`.
 */
@Global()
@Module({
  imports: [BullModule.registerQueue({ name: QUEUE_NAMES.metrics })],
  controllers: [MetricsController],
  providers: [
    MetricsService,
    MetricsScopeService,
    MetricsCacheService,
    MetricsRollupService,
    MetricsInvalidationService,
    MetricsLabelsService,
    MetricsQueueService,
    MetricsProcessor,
  ],
  exports: [MetricsService, MetricsInvalidationService, MetricsRollupService, MetricsScopeService, MetricsLabelsService],
})
export class MetricsModule implements OnModuleInit {
  private readonly logger = new Logger(MetricsModule.name);

  onModuleInit(): void {
    const problems = assertFactCoverage();
    if (problems.length > 0) this.logger.error(`Metric catalogue / fact registry mismatch: ${problems.join('; ')}`);
  }
}
