import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';

import { QUEUE_NAMES, type MatchingJob } from '@/infra/queue/queue.constants';
import { WorkerFailureService } from '@/infra/queue/worker-failure.service';

import { EmbeddingsService } from './embeddings.service';

const SWEEP_SCHEDULER_ID = 'matching-embeddings-sweep';
/** A backfill stops after this many records per run; the sweep finishes the rest. */
const BACKFILL_MAX = 20_000;

/**
 * `matching` queue: the two-minute embedding sweep, and on-demand backfills
 * (Settings → AI). Not scheduled under `NODE_ENV=test`; suites call
 * `EmbeddingsService` directly.
 */
@Processor(QUEUE_NAMES.matching, { concurrency: 1 })
export class MatchingProcessor extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(MatchingProcessor.name);

  constructor(
    private readonly embeddings: EmbeddingsService,
    @InjectQueue(QUEUE_NAMES.matching) private readonly queue: Queue<MatchingJob>,
    private readonly failures: WorkerFailureService,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    try {
      await this.queue.upsertJobScheduler(
        SWEEP_SCHEDULER_ID,
        { pattern: '*/2 * * * *', tz: 'UTC' },
        { name: 'sweep', data: { kind: 'sweep' }, opts: { removeOnComplete: 20, removeOnFail: 100 } },
      );
    } catch (error) {
      this.logger.warn(`Could not register the embedding sweep: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async process(job: Job<MatchingJob>): Promise<unknown> {
    if (job.data.kind === 'sweep') {
      const result = await this.embeddings.sweep();
      if (result.embedded) this.logger.log(`Embedding sweep: ${result.embedded} record(s) across ${result.tenants} workspace(s)`);
      return result;
    }
    let total = 0;
    for (;;) {
      const embedded = await this.embeddings.sweepTenant(job.data.tenantId, 500);
      total += embedded;
      if (embedded === 0 || total >= BACKFILL_MAX) break;
    }
    this.logger.log(`Embedding backfill for ${job.data.tenantId}: ${total} record(s)`);
    return { embedded: total };
  }

  @OnWorkerEvent('error')
  onError(error: Error): void {
    this.failures.onWorkerError(QUEUE_NAMES.matching, error);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): Promise<void> {
    return this.failures.onJobFailed(QUEUE_NAMES.matching, job, error);
  }
}
