import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';

import { QUEUE_NAMES, type WebhooksJob } from '@/infra/queue/queue.constants';
import { WorkerFailureService } from '@/infra/queue/worker-failure.service';

import { WebhooksService } from './webhooks.service';

const CLEANUP_SCHEDULER_ID = 'webhook-deliveries-cleanup';

/**
 * `webhooks` queue (Phase 6 / Module 4): one job per delivery, retried with
 * exponential backoff; plus a nightly cleanup of delivery logs older than 30
 * days. Not scheduled under `NODE_ENV=test`.
 */
@Processor(QUEUE_NAMES.webhooks, { concurrency: 5 })
export class WebhooksProcessor extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(WebhooksProcessor.name);

  constructor(
    private readonly webhooks: WebhooksService,
    @InjectQueue(QUEUE_NAMES.webhooks) private readonly queue: Queue<WebhooksJob>,
    private readonly failures: WorkerFailureService,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    try {
      await this.queue.upsertJobScheduler(
        CLEANUP_SCHEDULER_ID,
        { pattern: '30 3 * * *', tz: 'UTC' },
        { name: 'cleanup', data: { kind: 'cleanup' }, opts: { removeOnComplete: 20, removeOnFail: 50 } },
      );
    } catch (error) {
      this.logger.warn(`Could not register the webhook log cleanup: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async process(job: Job<WebhooksJob>): Promise<unknown> {
    if (job.data.kind === 'cleanup') return this.webhooks.cleanup();
    const finalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    return { outcome: await this.webhooks.deliver(job.data.tenantId, job.data.deliveryId, { finalAttempt }) };
  }

  @OnWorkerEvent('error')
  onError(error: Error): void {
    this.failures.onWorkerError(QUEUE_NAMES.webhooks, error);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): Promise<void> {
    return this.failures.onJobFailed(QUEUE_NAMES.webhooks, job, error);
  }
}
