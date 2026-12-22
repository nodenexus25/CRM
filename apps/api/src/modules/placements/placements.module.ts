import { Module } from '@nestjs/common';

import { CommissionsController } from './commissions.controller';
import { CommissionsService } from './commissions.service';
import { PlacementsController } from './placements.controller';
import { PlacementsService } from './placements.service';

@Module({
  controllers: [PlacementsController, CommissionsController],
  providers: [PlacementsService, CommissionsService],
  exports: [PlacementsService],
})
export class PlacementsModule {}
