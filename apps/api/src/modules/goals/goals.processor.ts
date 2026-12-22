import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';

import { QUEUE_NAMES, type GoalsJob } from '@/infra/queue/queue.constants';
import { WorkerFailureService } from '@/infra/queue/worker-failure.service';

import { GoalNotifierService } from './goal-notifier.service';

const CHECK_SCHEDULER_ID = 'goals-check';

/**
 * Worker for the `goals` queue: an hourly check that sends mid-period at-risk
 * warnings and period-end summaries. The scheduler is not registered under
 * `NODE_ENV=test`; suites call `GoalNotifierService` directly.
 */
@Processor(QUEUE_NAMES.goals, { concurrency: 1 })
export class GoalsProcessor extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(GoalsProcessor.name);

  constructor(
    private readonly notifier: GoalNotifierService,
    @InjectQueue(QUEUE_NAMES.goals) private readonly queue: Queue<GoalsJob>,
    private readonly failures: WorkerFailureService,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    try {
      await this.queue.upsertJobScheduler(
        CHECK_SCHEDULER_ID,
        { pattern: '5 * * * *', tz: 'UTC' },
        { name: 'check', data: { kind: 'check' }, opts: { removeOnComplete: 48, removeOnFail: 100 } },
      );
    } catch (error) {
      this.logger.warn(`Could not register the goal check: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async process(job: Job<GoalsJob>): Promise<unknown> {
    if (job.data.kind !== 'check') return null;
    const result = await this.notifier.run();
    if (result.atRisk || result.summaries) {
      this.logger.log(`Goal check: ${result.atRisk} at-risk warning(s), ${result.summaries} summary(ies)`);
    }
    return result;
  }

  /** Worker-level faults; unhandled, Node would treat the `error` event as fatal. */
  @OnWorkerEvent('error')
  onError(error: Error): void {
    this.failures.onWorkerError(QUEUE_NAMES.goals, error);
  }

  /** Logs each failed attempt; the last one is dead-lettered for super admins. */
  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): Promise<void> {
    return this.failures.onJobFailed(QUEUE_NAMES.goals, job, error);
  }
}
