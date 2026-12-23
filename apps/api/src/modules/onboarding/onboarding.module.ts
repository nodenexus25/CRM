import { Module } from '@nestjs/common';

import { OnboardingController, SupportAdminController, SupportController } from './onboarding.controller';
import { OnboardingService } from './onboarding.service';
import { SupportAdminService } from './support-admin.service';
import { SupportService } from './support.service';

/** Self-serve onboarding (Module 3) and support requests with their threads (Modules 3 and 8). */
@Module({
  controllers: [OnboardingController, SupportController, SupportAdminController],
  providers: [OnboardingService, SupportService, SupportAdminService],
  exports: [OnboardingService, SupportService],
})
export class OnboardingModule {}
