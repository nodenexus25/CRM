import { Module } from '@nestjs/common';

import { TaskNotificationsService } from './task-notifications.service';
import { TaskRemindersService } from './task-reminders.service';
import { TasksController } from './tasks.controller';
import { TasksService } from './tasks.service';

@Module({
  controllers: [TasksController],
  providers: [TasksService, TaskRemindersService, TaskNotificationsService],
  exports: [TasksService, TaskRemindersService],
})
export class TasksModule {}
