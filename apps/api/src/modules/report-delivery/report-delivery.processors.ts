import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';

import { QUEUE_NAMES, type ExportsJob, type ReportsJob } from '@/infra/queue/queue.constants';
import { WorkerFailureService } from '@/infra/queue/worker-failure.service';

import { ExportsService } from './exports.service';
import { ReportDeliveryService } from './report-delivery.service';

const EXPORT_SWEEP_ID = 'exports-sweep';
const REPORTS_SWEEP_ID = 'reports-sweep';

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * `exports` queue: one job per background export, plus an hourly sweep that
 * deletes files past retention. The sweep is not registered under
 * `NODE_ENV=test` (export jobs themselves still run, so suites poll).
 */
@Processor(QUEUE_NAMES.exports, { concurrency: 2 })
export class ExportsProcessor extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(ExportsProcessor.name);

  constructor(
    private readonly exports: ExportsService,
    @InjectQueue(QUEUE_NAMES.exports) private readonly queue: Queue<ExportsJob>,
    private readonly failures: WorkerFailureService,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    try {
      await this.queue.upsertJobScheduler(
        EXPORT_SWEEP_ID,
        { pattern: '20 * * * *', tz: 'UTC' },
        { name: 'sweep', data: { kind: 'sweep' }, opts: { removeOnComplete: 24, removeOnFail: 50 } },
      );
    } catch (error) {
      this.logger.warn(`Could not register the export sweep: ${describe(error)}`);
    }
  }

  async process(job: Job<ExportsJob>): Promise<unknown> {
    if (job.data.kind === 'run') return this.exports.process(job.data.tenantId, job.data.exportId);
    const removed = await this.exports.sweep();
    if (removed) this.logger.log(`Expired ${removed} export file(s)`);
    return removed;
  }

  /** Worker-level faults; unhandled, Node would treat the `error` event as fatal. */
  @OnWorkerEvent('error')
  onError(error: Error): void {
    this.failures.onWorkerError(QUEUE_NAMES.exports, error);
  }

  /** Logs each failed attempt; the last one is dead-lettered for super admins. */
  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): Promise<void> {
    return this.failures.onJobFailed(QUEUE_NAMES.exports, job, error);
  }
}

/**
 * `reports` queue: a sweep every five minutes that claims due schedules and
 * delivers them. Not registered under `NODE_ENV=test`; suites call
 * `ReportDeliveryService.sweep()` directly.
 */
@Processor(QUEUE_NAMES.reports, { concurrency: 1 })
export class ReportsProcessor extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(ReportsProcessor.name);

  constructor(
    private readonly deliveries: ReportDeliveryService,
    @InjectQueue(QUEUE_NAMES.reports) private readonly queue: Queue<ReportsJob>,
    private readonly failures: WorkerFailureService,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    try {
      await this.queue.upsertJobScheduler(
        REPORTS_SWEEP_ID,
        { pattern: '*/5 * * * *', tz: 'UTC' },
        { name: 'sweep', data: { kind: 'sweep' }, opts: { removeOnComplete: 48, removeOnFail: 100 } },
      );
    } catch (error) {
      this.logger.warn(`Could not register the report schedule sweep: ${describe(error)}`);
    }
  }

  async process(job: Job<ReportsJob>): Promise<unknown> {
    if (job.data.kind !== 'sweep') return null;
    const result = await this.deliveries.sweep();
    if (result.due) {
      this.logger.log(`Report schedules: ${result.sent} sent, ${result.skipped} skipped, ${result.failed} failed`);
    }
    return result;
  }

  /** Worker-level faults; unhandled, Node would treat the `error` event as fatal. */
  @OnWorkerEvent('error')
  onError(error: Error): void {
    this.failures.onWorkerError(QUEUE_NAMES.reports, error);
  }

  /** Logs each failed attempt; the last one is dead-lettered for super admins. */
  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): Promise<void> {
    return this.failures.onJobFailed(QUEUE_NAMES.reports, job, error);
  }
}
