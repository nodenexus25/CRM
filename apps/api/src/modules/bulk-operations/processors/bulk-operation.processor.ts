import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';

import { QUEUE_NAMES, type BulkOperationJob } from '@/infra/queue/queue.constants';
import { WorkerFailureService } from '@/infra/queue/worker-failure.service';

import { BulkOperationsService } from '../bulk-operations.service';

/**
 * Bulk-action worker (Phase 2, Module 6).
 *
 * Runs off the request path on the `bulk` queue. The service re-enters a tenant
 * `AsyncLocalStorage` context before touching the database, because a worker has
 * no HTTP request to inherit it from. Logs carry ids only — a bulk run never
 * names the candidates it touched.
 */
@Processor(QUEUE_NAMES.bulk)
export class BulkOperationProcessor extends WorkerHost {
  private readonly logger = new Logger(BulkOperationProcessor.name);

  constructor(
    private readonly bulk: BulkOperationsService,
    private readonly failures: WorkerFailureService,
  ) {
    super();
  }

  async process(job: Job<BulkOperationJob>): Promise<void> {
    await this.bulk.runBulkOperation(job.data);
    this.logger.debug(`Handled bulk job for operation ${job.data.bulkOperationId} (job ${job.id})`);
  }

  /** Worker-level faults; unhandled, Node would treat the `error` event as fatal. */
  @OnWorkerEvent('error')
  onError(error: Error): void {
    this.failures.onWorkerError(QUEUE_NAMES.bulk, error);
  }

  /** Logs each failed attempt; the last one is dead-lettered for super admins. */
  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): Promise<void> {
    return this.failures.onJobFailed(QUEUE_NAMES.bulk, job, error);
  }
}
