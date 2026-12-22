import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';

import { QUEUE_NAMES, type ImportJobPayload } from '@/infra/queue/queue.constants';
import { WorkerFailureService } from '@/infra/queue/worker-failure.service';

import { ImportsService } from '../imports.service';

/**
 * CSV/Excel import worker (Phase 2, Module 7).
 *
 * Runs off the request path on the `import` queue. The service re-enters a
 * tenant `AsyncLocalStorage` context before touching the database, because a
 * worker has no HTTP request to inherit it from. Logs carry ids only — imported
 * rows hold candidate and contact PII and must never reach the logs.
 */
@Processor(QUEUE_NAMES.import)
export class ImportProcessor extends WorkerHost {
  private readonly logger = new Logger(ImportProcessor.name);

  constructor(
    private readonly imports: ImportsService,
    private readonly failures: WorkerFailureService,
  ) {
    super();
  }

  async process(job: Job<ImportJobPayload>): Promise<void> {
    await this.imports.runImport(job.data);
    this.logger.debug(`Handled import job for ${job.data.importJobId} (job ${job.id})`);
  }

  /** Worker-level faults; unhandled, Node would treat the `error` event as fatal. */
  @OnWorkerEvent('error')
  onError(error: Error): void {
    this.failures.onWorkerError(QUEUE_NAMES.import, error);
  }

  /** Logs each failed attempt; the last one is dead-lettered for super admins. */
  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): Promise<void> {
    return this.failures.onJobFailed(QUEUE_NAMES.import, job, error);
  }
}
