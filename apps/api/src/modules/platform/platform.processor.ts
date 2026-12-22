import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';

import { QUEUE_NAMES, type PlatformJob } from '@/infra/queue/queue.constants';
import { WorkerFailureService } from '@/infra/queue/worker-failure.service';

import { PlatformMetricsService } from './platform-metrics.service';

const ROLLUP_ID = 'platform-metrics-rollup';

/**
 * `platform` queue: the nightly SaaS metrics rollup (this month's snapshot of
 * every workspace). Not scheduled under `NODE_ENV=test`; suites call
 * `PlatformMetricsService.rollup()` directly.
 */
@Processor(QUEUE_NAMES.platform, { concurrency: 1 })
export class PlatformProcessor extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(PlatformProcessor.name);

  constructor(
    private readonly metrics: PlatformMetricsService,
    @InjectQueue(QUEUE_NAMES.platform) private readonly queue: Queue<PlatformJob>,
    private readonly failures: WorkerFailureService,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    try {
      await this.queue.upsertJobScheduler(
        ROLLUP_ID,
        { pattern: '0 21 * * *', tz: 'UTC' }, // 02:30 IST, after the billing and compliance sweeps
        { name: 'metrics-rollup', data: { kind: 'metrics-rollup' }, opts: { removeOnComplete: 14, removeOnFail: 30 } },
      );
    } catch (error) {
      this.logger.warn(`Could not register the metrics rollup: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async process(job: Job<PlatformJob>): Promise<unknown> {
    if (job.data.kind === 'metrics-rollup') {
      const result = await this.metrics.rollup();
      this.logger.log(`Metrics rollup: ${result.tenants} workspace(s) for ${result.month}`);
      return result;
    }
    return null;
  }

  @OnWorkerEvent('error')
  onError(error: Error): void {
    this.failures.onWorkerError(QUEUE_NAMES.platform, error);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): Promise<void> {
    return this.failures.onJobFailed(QUEUE_NAMES.platform, job, error);
  }
}
