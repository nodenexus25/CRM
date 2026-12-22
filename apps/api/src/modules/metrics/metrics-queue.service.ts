import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';

import { QUEUE_NAMES, type MetricsJob } from '@/infra/queue/queue.constants';

/** Enqueues on-demand rollup work (backfills). */
@Injectable()
export class MetricsQueueService {
  constructor(@InjectQueue(QUEUE_NAMES.metrics) private readonly queue: Queue<MetricsJob>) {}

  async backfill(tenantId: string, from: string, to: string): Promise<void> {
    await this.queue.add(
      'backfill',
      { kind: 'backfill', tenantId, from, to },
      {
        deduplication: { id: `backfill-${tenantId}-${from}-${to}` },
        removeOnComplete: 50,
        removeOnFail: 100,
        attempts: 2,
      },
    );
  }
}
