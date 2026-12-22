import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';

import { QUEUE_NAMES, type MetricsJob } from '@/infra/queue/queue.constants';
import { WorkerFailureService } from '@/infra/queue/worker-failure.service';

import { MetricsRollupService } from './metrics-rollup.service';

const NIGHTLY_SCHEDULER_ID = 'metrics-nightly';

/**
 * Worker for the `metrics` queue: debounced incremental refreshes, on-demand
 * backfills and the nightly recompute of the trailing 90 days (02:30 UTC).
 * The nightly scheduler is not registered under `NODE_ENV=test`.
 */
@Processor(QUEUE_NAMES.metrics, { concurrency: 1 })
export class MetricsProcessor extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(MetricsProcessor.name);

  constructor(
    private readonly rollups: MetricsRollupService,
    @InjectQueue(QUEUE_NAMES.metrics) private readonly queue: Queue<MetricsJob>,
    private readonly failures: WorkerFailureService,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    try {
      await this.queue.upsertJobScheduler(
        NIGHTLY_SCHEDULER_ID,
        { pattern: '30 2 * * *', tz: 'UTC' },
        { name: 'nightly', data: { kind: 'nightly' }, opts: { removeOnComplete: 30, removeOnFail: 60 } },
      );
    } catch (error) {
      this.logger.warn(`Could not register the nightly rollup: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async process(job: Job<MetricsJob>): Promise<unknown> {
    const data = job.data;
    switch (data.kind) {
      case 'nightly':
        return this.rollups.nightly();
      case 'refresh':
      case 'backfill': {
        const result = await this.rollups.refresh(data.tenantId, data.from, data.to);
        this.logger.log(`Rollup ${data.kind} ${data.from}…${data.to} for ${data.tenantId}: ${result.days} day(s)`);
        return result;
      }
    }
  }

  /** Worker-level faults; unhandled, Node would treat the `error` event as fatal. */
  @OnWorkerEvent('error')
  onError(error: Error): void {
    this.failures.onWorkerError(QUEUE_NAMES.metrics, error);
  }

  /** Logs each failed attempt; the last one is dead-lettered for super admins. */
  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): Promise<void> {
    return this.failures.onJobFailed(QUEUE_NAMES.metrics, job, error);
  }
}
