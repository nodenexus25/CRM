import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';

import { MailerService } from '../../mail/mailer.service';
import { QUEUE_NAMES, type EmailJob } from '../queue.constants';
import { WorkerFailureService } from '../worker-failure.service';

@Processor(QUEUE_NAMES.email)
export class EmailProcessor extends WorkerHost {
  private readonly logger = new Logger(EmailProcessor.name);

  constructor(
    private readonly mailer: MailerService,
    private readonly failures: WorkerFailureService,
  ) {
    super();
  }

  async process(job: Job<EmailJob>): Promise<void> {
    await this.mailer.send({
      to: job.data.to,
      subject: job.data.subject,
      template: job.data.template,
      context: job.data.context,
      replyTo: job.data.replyTo,
      tenantId: job.data.tenantId,
    });

    this.logger.debug(`Delivered "${job.data.template}" email (job ${job.id})`);
  }

  /** Worker-level faults; unhandled, Node would treat the `error` event as fatal. */
  @OnWorkerEvent('error')
  onError(error: Error): void {
    this.failures.onWorkerError(QUEUE_NAMES.email, error);
  }

  /** Logs each failed attempt; the last one is dead-lettered for super admins. */
  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): Promise<void> {
    return this.failures.onJobFailed(QUEUE_NAMES.email, job, error);
  }
}
