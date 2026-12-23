import { Global, Module } from '@nestjs/common';

import { EmailBrandingService } from './email-branding.service';
import { MailerService } from './mailer.service';

@Global()
@Module({
  providers: [MailerService, EmailBrandingService],
  exports: [MailerService, EmailBrandingService],
})
export class MailModule {}
