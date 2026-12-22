import { Controller, Delete, Get, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  exchangeRateIdSchema,
  exchangeRateQuerySchema,
  upsertExchangeRateSchema,
  type ExchangeRateItem,
  type ExchangeRateQuery,
  type UpsertExchangeRateRequest,
} from '@talentflow/types';

import { Audit } from '@/common/decorators/audit.decorator';
import { RequireAnyPermission, RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { ZodBody, ZodParam, ZodQuery } from '@/common/decorators/zod.decorator';

import { ExchangeRatesService } from './exchange-rates.service';

@ApiTags('exchange-rates')
@Controller('exchange-rates')
export class ExchangeRatesController {
  constructor(private readonly rates: ExchangeRatesService) {}

  @Get()
  @RequireAnyPermission('exchange_rate:manage', 'report:revenue')
  @ApiOperation({ summary: 'Monthly exchange rates into the reporting currency' })
  list(
    @ZodQuery(exchangeRateQuerySchema) query: ExchangeRateQuery,
  ): Promise<{ reportingCurrency: string; items: ExchangeRateItem[] }> {
    return this.rates.list(query);
  }

  @Put()
  @RequirePermissions('exchange_rate:manage')
  @Audit({ action: 'UPDATE', entity: 'ExchangeRate', description: 'Set a monthly exchange rate' })
  @ApiOperation({ summary: 'Create or replace the rate for one month and currency pair' })
  upsert(@ZodBody(upsertExchangeRateSchema) body: UpsertExchangeRateRequest): Promise<ExchangeRateItem> {
    return this.rates.upsert(body);
  }

  @Delete(':id')
  @RequirePermissions('exchange_rate:manage')
  @Audit({ action: 'DELETE', entity: 'ExchangeRate', description: 'Removed a monthly exchange rate' })
  @ApiOperation({ summary: 'Delete one monthly rate' })
  remove(@ZodParam(exchangeRateIdSchema) params: { id: string }): Promise<{ deleted: true }> {
    return this.rates.remove(params.id);
  }
}
