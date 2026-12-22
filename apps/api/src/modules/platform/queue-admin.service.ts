import { getQueueToken } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { QueueJobItem, QueueJobState, QueueOverview } from '@talentflow/types';
import type { Job, Queue } from 'bullmq';

import { ConflictError, NotFoundError } from '@/common/errors/domain-errors';
import { QUEUE_NAMES } from '@/infra/queue/queue.constants';

export const ALL_QUEUES = Object.values(QUEUE_NAMES);

/**
 * The console's queue view: counts, pause/resume, recent jobs and retry for
 * every BullMQ queue. A native replacement for Bull Board (PHASE-5-PLAN §5
 * deviation): it sits behind the same platform-session guard as the rest of
 * the console and never returns a job's payload, which can hold candidate
 * data. Only ids, names, the tenant and the failure reason leave the server.
 */
@Injectable()
export class QueueAdminService {
  constructor(private readonly modules: ModuleRef) {}

  private queue(name: string): Queue {
    if (!ALL_QUEUES.includes(name as (typeof ALL_QUEUES)[number])) throw new NotFoundError('Queue', name);
    return this.modules.get<Queue>(getQueueToken(name), { strict: false });
  }

  async overview(): Promise<QueueOverview[]> {
    return Promise.all(ALL_QUEUES.map((name) => this.describe(name)));
  }

  async describe(name: string): Promise<QueueOverview> {
    const queue = this.queue(name);
    const [counts, paused] = await Promise.all([
      queue.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed', 'prioritized'),
      queue.isPaused(),
    ]);
    return {
      name,
      paused,
      counts: {
        waiting: counts.waiting ?? 0,
        active: counts.active ?? 0,
        delayed: counts.delayed ?? 0,
        failed: counts.failed ?? 0,
        completed: counts.completed ?? 0,
        prioritized: counts.prioritized ?? 0,
      },
    };
  }

  async jobs(name: string, state: QueueJobState, limit = 50): Promise<QueueJobItem[]> {
    const jobs = await this.queue(name).getJobs([state], 0, Math.min(200, Math.max(1, limit)) - 1, state === 'waiting');
    return jobs.filter((job): job is Job => Boolean(job)).map(toItem);
  }

  async pause(name: string): Promise<QueueOverview> {
    await this.queue(name).pause();
    return this.describe(name);
  }

  async resume(name: string): Promise<QueueOverview> {
    await this.queue(name).resume();
    return this.describe(name);
  }

  async retry(name: string, jobId: string): Promise<{ retried: true }> {
    const job = await this.queue(name).getJob(jobId);
    if (!job) throw new NotFoundError('Job', jobId);
    if (!(await job.isFailed())) throw new ConflictError('Only a failed job can be retried.');
    await job.retry('failed');
    return { retried: true };
  }
}

function toItem(job: Job): QueueJobItem {
  const data = (job.data ?? {}) as { tenantId?: unknown };
  return {
    id: String(job.id),
    name: job.name,
    tenantId: typeof data.tenantId === 'string' ? data.tenantId : null,
    attemptsMade: job.attemptsMade,
    failedReason: job.failedReason ? job.failedReason.slice(0, 500) : null,
    timestamp: new Date(job.timestamp).toISOString(),
    finishedOn: job.finishedOn ? new Date(job.finishedOn).toISOString() : null,
  };
}
