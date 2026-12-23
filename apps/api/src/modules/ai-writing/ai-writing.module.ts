import { Module } from '@nestjs/common';

import { AiWritingController } from './ai-writing.controller';
import { AiWritingService } from './ai-writing.service';

/** Job-description drafts and candidate summaries (Phase 6 / Module 2). */
@Module({
  controllers: [AiWritingController],
  providers: [AiWritingService],
  exports: [AiWritingService],
})
export class AiWritingModule {}
