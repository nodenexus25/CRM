import { Module } from '@nestjs/common';

import { EmailOptOutsController, EmailTrackingController } from './email-tracking.controller';
import { EmailTrackingService } from './email-tracking.service';
import { EmailController } from './email.controller';
import { SesWebhookController } from './ses-webhook.controller';
import { EmailService } from './email.service';

/**
 * Email — templates, merge rendering, the outbound message log and (Phase 4)
 * engagement tracking, opt-outs and bounces.
 *
 * Everything it needs (Prisma, mail, audit and the global queue module) is
 * provided by `@Global()` infrastructure modules. The `email-outbound` worker
 * lives in `QueueModule` alongside the other processors, not here.
 */
@Module({
  controllers: [EmailController, EmailTrackingController, EmailOptOutsController, SesWebhookController],
  providers: [EmailService, EmailTrackingService],
  exports: [EmailService, EmailTrackingService],
})
export class EmailModule {}
