import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { QUEUE_NAMES } from '@/infra/queue/queue.constants';

import { GoalNotifierService } from './goal-notifier.service';
import { GoalsController } from './goals.controller';
import { GoalsProcessor } from './goals.processor';
import { GoalsService } from './goals.service';

@Module({
  imports: [BullModule.registerQueue({ name: QUEUE_NAMES.goals })],
  controllers: [GoalsController],
  providers: [GoalsService, GoalNotifierService, GoalsProcessor],
  exports: [GoalsService, GoalNotifierService],
})
export class GoalsModule {}
