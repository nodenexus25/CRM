import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';

import { QUEUE_NAMES, type MailboxSyncJob } from '@/infra/queue/queue.constants';

/**
 * Tells the calendar sync that an interview changed (Phase 6 / Module 5).
 * Injected optionally into `InterviewsService`; never throws, so a queue
 * outage cannot fail scheduling an interview.
 */
@Injectable()
export class CalendarSyncNotifier {
  private readonly logger = new Logger(CalendarSyncNotifier.name);

  constructor(@InjectQueue(QUEUE_NAMES.mailboxSync) private readonly queue: Queue<MailboxSyncJob>) {}

  async interviewChanged(tenantId: string, interviewId: string): Promise<void> {
    try {
      await this.queue.add(
        'calendar',
        { kind: 'calendar', tenantId, interviewId },
        { attempts: 3, backoff: { type: 'exponential', delay: 30_000 }, removeOnComplete: 200, removeOnFail: 200 },
      );
    } catch (error) {
      this.logger.warn(`Could not queue the calendar update for interview ${interviewId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
