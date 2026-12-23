import { Module } from '@nestjs/common';

import { LeadsService } from './leads.service';
import { LeadsAdminController, PublicMarketingController } from './marketing.controller';

/** Marketing site back end (Phase 5 / Module 7): demo requests → leads. */
@Module({
  controllers: [PublicMarketingController, LeadsAdminController],
  providers: [LeadsService],
})
export class MarketingModule {}
