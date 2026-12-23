import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { QUEUE_NAMES } from '@/infra/queue/queue.constants';

import { EmbeddingsService } from './embeddings.service';
import { MatchingController } from './matching.controller';
import { MatchingProcessor } from './matching.processor';
import { MatchingService } from './matching.service';

/** AI matching and semantic search (Phase 6 / Module 1). */
@Module({
  imports: [BullModule.registerQueue({ name: QUEUE_NAMES.matching })],
  controllers: [MatchingController],
  providers: [EmbeddingsService, MatchingService, MatchingProcessor],
  exports: [EmbeddingsService, MatchingService],
})
export class MatchingModule {}
