import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { AppConfig } from '@/config/configuration';
import { QUEUE_NAMES } from '@/infra/queue/queue.constants';
import { ApplicationsModule } from '@/modules/applications/applications.module';
import { ResumesModule } from '@/modules/resumes/resumes.module';

import { CareersApplyService } from './careers-apply.service';
import { CareersController, PublicCareersController } from './careers.controller';
import { CareersService, JOB_BOARD_PUBLISHERS } from './careers.service';
import { createJobBoardPublishers } from './job-boards';
import { JobBoardsProcessor } from './job-boards.processor';

/** Careers page, job feeds and board postings (Phase 6 / Module 3). */
@Module({
  imports: [BullModule.registerQueue({ name: QUEUE_NAMES.jobBoards }), ApplicationsModule, ResumesModule],
  controllers: [CareersController, PublicCareersController],
  providers: [
    {
      provide: JOB_BOARD_PUBLISHERS,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppConfig, true>) => createJobBoardPublishers(config.get('integrations', { infer: true })),
    },
    CareersService,
    CareersApplyService,
    JobBoardsProcessor,
  ],
  exports: [CareersService],
})
export class CareersModule {}
