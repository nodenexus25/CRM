import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';

import { QUEUE_NAMES, type EmailOutboundJob } from '@/infra/queue/queue.constants';
import { WorkerFailureService } from '@/infra/queue/worker-failure.service';

import { EmailService } from '../email.service';

/**
 * Outbound email worker.
 *
 * Runs off the request path on the `email-outbound` queue. The service re-enters
 * a tenant `AsyncLocalStorage` context before touching the database, because a
 * worker has no HTTP request to inherit it from. Logs carry the message id only
 * — the subject, body and recipients are PII and must never reach the logs.
 */
@Processor(QUEUE_NAMES.emailOutbound)
export class EmailOutboundProcessor extends WorkerHost {
  private readonly logger = new Logger(EmailOutboundProcessor.name);

  constructor(
    private readonly email: EmailService,
    private readonly failures: WorkerFailureService,
  ) {
    super();
  }

  async process(job: Job<EmailOutboundJob>): Promise<void> {
    await this.email.runOutboundJob(job.data);
    this.logger.debug(`Handled outbound email ${job.data.messageId} (job ${job.id})`);
  }

  /** Worker-level faults; unhandled, Node would treat the `error` event as fatal. */
  @OnWorkerEvent('error')
  onError(error: Error): void {
    this.failures.onWorkerError(QUEUE_NAMES.emailOutbound, error);
  }

  /** Logs each failed attempt; the last one is dead-lettered for super admins. */
  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): Promise<void> {
    return this.failures.onJobFailed(QUEUE_NAMES.emailOutbound, job, error);
  }
}
