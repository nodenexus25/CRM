import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';

import { QUEUE_NAMES, type ExportsJob, type ReportsJob } from '@/infra/queue/queue.constants';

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

  @OnWorkerEvent('error')
  onError(error: Error): void {
    this.logger.warn(`Exports worker error: ${error.message}`);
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

  @OnWorkerEvent('error')
  onError(error: Error): void {
    this.logger.warn(`Reports worker error: ${error.message}`);
  }
}
