import { BullModule } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { AppConfig } from '@/config/configuration';
import { QUEUE_NAMES } from '@/infra/queue/queue.constants';

import { CalendarSyncNotifier } from './calendar-sync.notifier';
import { IntegrationsController, OAuthCallbackController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';
import { MailboxSyncProcessor } from './mailbox-sync.processor';
import { createMailboxProviders, MAILBOX_PROVIDERS } from './providers';

/**
 * Mailbox and calendar sync (Phase 6 / Module 5). Global so `EmailService`
 * (send through the user's mailbox) and `InterviewsService` (calendar) can
 * use it without import cycles.
 */
@Global()
@Module({
  imports: [BullModule.registerQueue({ name: QUEUE_NAMES.mailboxSync })],
  controllers: [IntegrationsController, OAuthCallbackController],
  providers: [
    {
      provide: MAILBOX_PROVIDERS,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppConfig, true>) => createMailboxProviders(config.get('integrations', { infer: true })),
    },
    IntegrationsService,
    CalendarSyncNotifier,
    MailboxSyncProcessor,
  ],
  exports: [IntegrationsService, CalendarSyncNotifier],
})
export class IntegrationsModule {}
