import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';

import { QUEUE_NAMES, type TaskReminderJob } from '@/infra/queue/queue.constants';
import { WorkerFailureService } from '@/infra/queue/worker-failure.service';

import { TaskRemindersService } from '../task-reminders.service';

const SWEEP_SCHEDULER_ID = 'task-reminder-sweep';
const SWEEP_EVERY_MS = 5 * 60_000;

/**
 * Worker for the `task-reminder` queue: delayed per-reminder `deliver` jobs and
 * the 5-minute reconciliation `sweep`, registered here as a job scheduler so a
 * single schedule exists however many API instances boot.
 *
 * The sweep is not scheduled under `NODE_ENV=test`: suites call
 * `TaskRemindersService.sweep()` directly, and a background sweep firing while
 * a suite truncates the database would make results order-dependent.
 */
@Processor(QUEUE_NAMES.taskReminder)
export class TaskReminderProcessor extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(TaskReminderProcessor.name);

  constructor(
    private readonly reminders: TaskRemindersService,
    @InjectQueue(QUEUE_NAMES.taskReminder) private readonly queue: Queue<TaskReminderJob>,
    private readonly failures: WorkerFailureService,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    try {
      await this.queue.upsertJobScheduler(
        SWEEP_SCHEDULER_ID,
        { every: SWEEP_EVERY_MS },
        { name: 'sweep', data: { kind: 'sweep' }, opts: { removeOnComplete: 50, removeOnFail: 100 } },
      );
    } catch (error) {
      this.logger.warn(
        `Could not register the reminder sweep: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async process(job: Job<TaskReminderJob>): Promise<void> {
    const data = job.data;
    if (data.kind === 'sweep') {
      await this.reminders.sweep();
      return;
    }
    const outcome = await this.reminders.deliver(data.tenantId, data.taskId, new Date(data.reminderAt));
    this.logger.debug(`Reminder job ${job.id} for task ${data.taskId}: ${outcome}`);
  }

  /** Worker-level faults; unhandled, Node would treat the `error` event as fatal. */
  @OnWorkerEvent('error')
  onError(error: Error): void {
    this.failures.onWorkerError(QUEUE_NAMES.taskReminder, error);
  }

  /** Logs each failed attempt; the last one is dead-lettered for super admins. */
  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): Promise<void> {
    return this.failures.onJobFailed(QUEUE_NAMES.taskReminder, job, error);
  }
}
