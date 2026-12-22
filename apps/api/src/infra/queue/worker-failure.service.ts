import { Injectable, Logger } from '@nestjs/common';
import type { Job } from 'bullmq';

import { PrismaService } from '@/infra/prisma/prisma.service';
import { reportError } from '@/runtime/instrument';

/** Longest redacted error message kept on a dead-letter row. */
const MAX_MESSAGE_LENGTH = 500;

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
/** Phone numbers, card-like and other long digit runs (7+ digits, separators allowed). */
const LONG_NUMBER = /\+?\d[\d\s().-]{5,}\d/g;
const BEARER = /\b(bearer|token|password|secret|apikey|api_key)[=:\s]+\S+/gi;

/**
 * Strips what could identify a person from an error message before it is
 * logged or stored: email addresses, phone-like digit runs and credentials.
 * Job payloads are never logged at all; this covers messages that quote them.
 */
export function redactErrorMessage(message: string): string {
  const redacted = message
    .replace(EMAIL, '[email]')
    .replace(BEARER, '$1=[redacted]')
    .replace(LONG_NUMBER, '[number]')
    .replace(/\s+/g, ' ')
    .trim();
  return redacted.length > MAX_MESSAGE_LENGTH
    ? `${redacted.slice(0, MAX_MESSAGE_LENGTH - 1)}…`
    : redacted;
}

/** The workspace a job belongs to, when its payload names one. */
function tenantOf(job: Job | undefined): string | null {
  const data = job?.data as { tenantId?: unknown } | undefined;
  return typeof data?.tenantId === 'string' ? data.tenantId : null;
}

/**
 * Shared `error` / `failed` handling for every BullMQ worker.
 *
 * - `error` is a worker-level fault (Redis blip, lost lock). Without a listener
 *   Node treats the event as fatal, so every worker must forward it here.
 * - `failed` fires after each failed attempt. Retries are logged as warnings;
 *   the last attempt is logged as an error and written to `dead_letter_jobs`,
 *   which super admins see under Admin → Failed jobs.
 *
 * Logs carry the queue, job id, job name, tenant id and attempt count only —
 * never the payload, which may hold names, emails or résumé text.
 */
@Injectable()
export class WorkerFailureService {
  private readonly logger = new Logger('WorkerFailure');

  constructor(private readonly prisma: PrismaService) {}

  onWorkerError(queue: string, error: Error): void {
    this.logger.warn(`[${queue}] worker error: ${redactErrorMessage(error.message)}`);
  }

  async onJobFailed(queue: string, job: Job | undefined, error: Error): Promise<void> {
    if (!job) {
      // BullMQ passes no job when a stalled job exceeded its stall limit.
      this.logger.error(`[${queue}] job failed without a job reference: ${redactErrorMessage(error.message)}`);
      return;
    }

    const maxAttempts = Math.max(1, job.opts.attempts ?? 1);
    const attemptsMade = job.attemptsMade;
    const tenantId = tenantOf(job);
    const message = redactErrorMessage(error.message);
    const where = `queue=${queue} job=${job.id ?? '?'} name=${job.name} tenant=${tenantId ?? '-'} attempt=${attemptsMade}/${maxAttempts}`;

    if (attemptsMade < maxAttempts) {
      this.logger.warn(`Job attempt failed, will retry (${where}): ${error.name}: ${message}`);
      return;
    }

    this.logger.error(`Job failed permanently, dead-lettered (${where}): ${error.name}: ${message}`);
    reportError(error, { queue, job: job.name, tenantId: tenantId ?? undefined, attempts: attemptsMade });

    try {
      const jobId = String(job.id ?? `${job.name}-${job.timestamp}`);
      const row = {
        jobName: job.name,
        tenantId,
        attemptsMade,
        maxAttempts,
        errorName: error.name || 'Error',
        errorMessage: message,
        failedAt: new Date(),
        resolvedAt: null,
        resolvedById: null,
      };
      // A job id can be retried by hand after it was dead-lettered; keep one row per job.
      await this.prisma.asSystem(() =>
        this.prisma.client.deadLetterJob.upsert({
          where: { queue_jobId: { queue, jobId } },
          create: { queue, jobId, ...row },
          update: row,
        }),
      );
    } catch (writeError) {
      this.logger.error(
        `Could not record dead letter (${where}): ${
          writeError instanceof Error ? redactErrorMessage(writeError.message) : 'unknown error'
        }`,
      );
    }
  }
}
