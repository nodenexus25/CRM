import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';

import { QUEUE_NAMES, type BillingJob } from '@/infra/queue/queue.constants';
import { WorkerFailureService } from '@/infra/queue/worker-failure.service';

import { BillingEventsService } from './billing-events.service';
import { BillingLifecycleService } from './billing-lifecycle.service';
import { BillingReconcileService } from './billing-reconcile.service';

const LIFECYCLE_ID = 'billing-lifecycle';
const RECONCILE_ID = 'billing-reconcile';

/**
 * `billing` queue: verified provider webhooks (5 attempts, exponential
 * backoff, then dead-lettered for super admins to replay), the hourly
 * lifecycle sweep and the nightly reconciliation. The two schedules are not
 * registered under `NODE_ENV=test`; suites call the services directly.
 * Concurrency 4: events for one workspace serialise on an advisory lock.
 */
@Processor(QUEUE_NAMES.billing, { concurrency: 4 })
export class BillingProcessor extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(BillingProcessor.name);

  constructor(
    private readonly events: BillingEventsService,
    private readonly lifecycle: BillingLifecycleService,
    private readonly reconcile: BillingReconcileService,
    @InjectQueue(QUEUE_NAMES.billing) private readonly queue: Queue<BillingJob>,
    private readonly failures: WorkerFailureService,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    try {
      await this.queue.upsertJobScheduler(
        LIFECYCLE_ID,
        { pattern: '7 * * * *', tz: 'UTC' },
        { name: 'lifecycle', data: { kind: 'lifecycle' }, opts: { removeOnComplete: 48, removeOnFail: 100 } },
      );
      await this.queue.upsertJobScheduler(
        RECONCILE_ID,
        { pattern: '30 21 * * *', tz: 'UTC' }, // 03:00 IST
        { name: 'reconcile', data: { kind: 'reconcile' }, opts: { removeOnComplete: 14, removeOnFail: 30 } },
      );
    } catch (error) {
      this.logger.warn(`Could not register the billing schedules: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async process(job: Job<BillingJob>): Promise<unknown> {
    switch (job.data.kind) {
      case 'webhook':
        return this.events.process(job.data.eventId);
      case 'lifecycle':
        return this.lifecycle.sweep();
      case 'reconcile':
        return this.reconcile.run();
      default:
        return null;
    }
  }

  @OnWorkerEvent('error')
  onError(error: Error): void {
    this.failures.onWorkerError(QUEUE_NAMES.billing, error);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): Promise<void> {
    return this.failures.onJobFailed(QUEUE_NAMES.billing, job, error);
  }
}
