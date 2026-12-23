import { Module } from '@nestjs/common';

import { ApplicationsModule } from '@/modules/applications/applications.module';
import { CareersModule } from '@/modules/careers/careers.module';
import { ResumesModule } from '@/modules/resumes/resumes.module';
import { SubmissionsModule } from '@/modules/submissions/submissions.module';

import { PortalAccessService } from './portal-access.service';
import { PortalAccessController, PublicPortalController } from './portal.controller';
import { PortalService } from './portal.service';

/** Candidate and client portals behind magic links (Phase 6 / Module 6). */
@Module({
  imports: [ApplicationsModule, CareersModule, ResumesModule, SubmissionsModule],
  controllers: [PublicPortalController, PortalAccessController],
  providers: [PortalAccessService, PortalService],
})
export class PortalModule {}
