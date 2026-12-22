import { Module } from '@nestjs/common';

import { OnboardingController, SupportController } from './onboarding.controller';
import { OnboardingService } from './onboarding.service';
import { SupportService } from './support.service';

/** Self-serve onboarding and support requests (Phase 5 / Module 3). */
@Module({
  controllers: [OnboardingController, SupportController],
  providers: [OnboardingService, SupportService],
  exports: [OnboardingService, SupportService],
})
export class OnboardingModule {}
