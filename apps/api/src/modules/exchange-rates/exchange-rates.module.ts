import { Module } from '@nestjs/common';

import { EXCHANGE_RATE_PROVIDER, ManualExchangeRateProvider } from './exchange-rate.provider';
import { ExchangeRatesController } from './exchange-rates.controller';
import { ExchangeRatesService } from './exchange-rates.service';

@Module({
  controllers: [ExchangeRatesController],
  providers: [
    ExchangeRatesService,
    { provide: EXCHANGE_RATE_PROVIDER, useClass: ManualExchangeRateProvider },
  ],
  exports: [ExchangeRatesService],
})
export class ExchangeRatesModule {}
