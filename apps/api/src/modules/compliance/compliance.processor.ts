import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';

import { requestContext } from '@/common/request-context';
import { QUEUE_NAMES, type ComplianceJob } from '@/infra/queue/queue.constants';
import { WorkerFailureService } from '@/infra/queue/worker-failure.service';

import { DataExportService } from './data-export.service';
import { RetentionService } from './retention.service';
import { WorkspaceDeletionService } from './workspace-deletion.service';

const SWEEP_ID = 'compliance-sweep';

/**
 * `compliance` queue: full workspace exports (one at a time per worker; a
 * large zip is memory-heavy), and the daily sweep that runs due workspace
 * deletions and the retention rules. The schedule is not registered under
 * `NODE_ENV=test`; suites call the services directly.
 */
@Processor(QUEUE_NAMES.compliance, { concurrency: 1 })
export class ComplianceProcessor extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(ComplianceProcessor.name);

  constructor(
    private readonly exports: DataExportService,
    private readonly retention: RetentionService,
    private readonly deletion: WorkspaceDeletionService,
    @InjectQueue(QUEUE_NAMES.compliance) private readonly queue: Queue<ComplianceJob>,
    private readonly failures: WorkerFailureService,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    try {
      await this.queue.upsertJobScheduler(
        SWEEP_ID,
        { pattern: '15 20 * * *', tz: 'UTC' }, // 01:45 IST, after the billing reconcile window
        { name: 'sweep', data: { kind: 'sweep' }, opts: { removeOnComplete: 14, removeOnFail: 30 } },
      );
    } catch (error) {
      this.logger.warn(`Could not register the compliance sweep: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async process(job: Job<ComplianceJob>): Promise<unknown> {
    const data = job.data;
    switch (data.kind) {
      case 'workspace-export':
        return requestContext.runInTenant(data.tenantId, () => this.exports.buildWorkspaceExport(data.exportId));
      case 'sweep': {
        const deleted = await this.deletion.executeDue();
        const retention = await this.retention.sweep();
        this.logger.log(`Compliance sweep: ${deleted.length} workspace(s) deleted, ${JSON.stringify(retention)}`);
        return { deleted, retention };
      }
      default:
        return null;
    }
  }

  @OnWorkerEvent('error')
  onError(error: Error): void {
    this.failures.onWorkerError(QUEUE_NAMES.compliance, error);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): Promise<void> {
    return this.failures.onJobFailed(QUEUE_NAMES.compliance, job, error);
  }
}
