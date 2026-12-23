import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';

import { QUEUE_NAMES, type MailboxSyncJob } from '@/infra/queue/queue.constants';
import { WorkerFailureService } from '@/infra/queue/worker-failure.service';

import { IntegrationsService } from './integrations.service';

const SWEEP_SCHEDULER_ID = 'mailbox-sync-sweep';

/**
 * `mailbox-sync` queue (Phase 6 / Module 5): a five-minute sweep that queues
 * one sync per active mailbox, the syncs themselves, and interview calendar
 * pushes. Not scheduled under `NODE_ENV=test`.
 */
@Processor(QUEUE_NAMES.mailboxSync, { concurrency: 4 })
export class MailboxSyncProcessor extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(MailboxSyncProcessor.name);

  constructor(
    private readonly integrations: IntegrationsService,
    @InjectQueue(QUEUE_NAMES.mailboxSync) private readonly queue: Queue<MailboxSyncJob>,
    private readonly failures: WorkerFailureService,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    try {
      await this.queue.upsertJobScheduler(
        SWEEP_SCHEDULER_ID,
        { pattern: '*/5 * * * *', tz: 'UTC' },
        { name: 'sweep', data: { kind: 'sweep' }, opts: { removeOnComplete: 20, removeOnFail: 50 } },
      );
    } catch (error) {
      this.logger.warn(`Could not register the mailbox sweep: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async process(job: Job<MailboxSyncJob>): Promise<unknown> {
    switch (job.data.kind) {
      case 'sweep':
        return this.integrations.sweep();
      case 'sync':
        return this.integrations.syncMail(job.data.tenantId, job.data.connectionId);
      case 'calendar':
        return this.integrations.pushInterview(job.data.tenantId, job.data.interviewId);
    }
  }

  @OnWorkerEvent('error')
  onError(error: Error): void {
    this.failures.onWorkerError(QUEUE_NAMES.mailboxSync, error);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): Promise<void> {
    return this.failures.onJobFailed(QUEUE_NAMES.mailboxSync, job, error);
  }
}
