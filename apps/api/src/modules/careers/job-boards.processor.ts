import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';

import { QUEUE_NAMES, type JobBoardsJob } from '@/infra/queue/queue.constants';
import { WorkerFailureService } from '@/infra/queue/worker-failure.service';

import { CareersService } from './careers.service';

const SWEEP_SCHEDULER_ID = 'job-boards-sweep';

/**
 * `job-boards` queue (Phase 6 / Module 3): pushes and removes API postings
 * (retried with backoff), and every ten minutes takes jobs that are no longer
 * public off their boards. Not scheduled under `NODE_ENV=test`.
 */
@Processor(QUEUE_NAMES.jobBoards, { concurrency: 2 })
export class JobBoardsProcessor extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(JobBoardsProcessor.name);

  constructor(
    private readonly careers: CareersService,
    @InjectQueue(QUEUE_NAMES.jobBoards) private readonly queue: Queue<JobBoardsJob>,
    private readonly failures: WorkerFailureService,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    try {
      await this.queue.upsertJobScheduler(
        SWEEP_SCHEDULER_ID,
        { pattern: '*/10 * * * *', tz: 'UTC' },
        { name: 'sweep', data: { kind: 'sweep' }, opts: { removeOnComplete: 20, removeOnFail: 100 } },
      );
    } catch (error) {
      this.logger.warn(`Could not register the job-board sweep: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async process(job: Job<JobBoardsJob>): Promise<unknown> {
    if (job.data.kind === 'sweep') return this.careers.sweep();
    const finalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    return { status: await this.careers.syncPosting(job.data.tenantId, job.data.postingId, finalAttempt) };
  }

  @OnWorkerEvent('error')
  onError(error: Error): void {
    this.failures.onWorkerError(QUEUE_NAMES.jobBoards, error);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): Promise<void> {
    return this.failures.onJobFailed(QUEUE_NAMES.jobBoards, job, error);
  }
}
