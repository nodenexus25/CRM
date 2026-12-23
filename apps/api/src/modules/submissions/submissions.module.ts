import { Module } from '@nestjs/common';

import { PipelineModule } from '@/modules/pipeline/pipeline.module';

import { ApplicationSubmissionsController, SubmissionsController } from './submissions.controller';
import { SubmissionDocumentService } from './submission-document.service';
import { SubmissionsService } from './submissions.service';

@Module({
  imports: [PipelineModule],
  controllers: [SubmissionsController, ApplicationSubmissionsController],
  providers: [SubmissionsService, SubmissionDocumentService],
  exports: [SubmissionsService, SubmissionDocumentService],
})
export class SubmissionsModule {}
