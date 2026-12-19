import { Inject, Injectable } from '@nestjs/common';
import type {
  ExchangeRateItem,
  ExchangeRateQuery,
  UpsertExchangeRateRequest,
} from '@talentflow/types';

import { requireTenantId, requireUserId } from '@/common/auth/context-helpers';
import { NotFoundError, ValidationError } from '@/common/errors/domain-errors';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { MetricsInvalidationService } from '@/modules/metrics/metrics-invalidation.service';

import { EXCHANGE_RATE_PROVIDER, type ExchangeRateProvider } from './exchange-rate.provider';

/**
 * Monthly exchange rates into the workspace reporting currency. A change to a
 * rate re-prices every money fact from that month onward (the converter falls
 * back to the latest earlier month), so the invalidation is open-ended.
 */
@Injectable()
export class ExchangeRatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly invalidation: MetricsInvalidationService,
    @Inject(EXCHANGE_RATE_PROVIDER) readonly provider: ExchangeRateProvider,
  ) {}

  async list(query: ExchangeRateQuery): Promise<{ reportingCurrency: string; items: ExchangeRateItem[] }> {
    const reportingCurrency = await this.reportingCurrency();
    const rows = await this.prisma.client.exchangeRate.findMany({
      where: {
        ...(query.fromCurrency ? { fromCurrency: query.fromCurrency } : {}),
        ...(query.year
          ? {
              month: {
                gte: new Date(Date.UTC(query.year, 0, 1)),
                lt: new Date(Date.UTC(query.year + 1, 0, 1)),
              },
            }
          : {}),
      },
      orderBy: [{ month: 'desc' }, { fromCurrency: 'asc' }],
      take: 500,
    });
    return { reportingCurrency, items: rows.map(toItem) };
  }

  async upsert(input: UpsertExchangeRateRequest): Promise<ExchangeRateItem> {
    const tenantId = requireTenantId();
    const userId = requireUserId();
    const toCurrency = input.toCurrency ?? (await this.reportingCurrency());
    if (toCurrency === input.fromCurrency) {
      throw new ValidationError('A rate converts between two different currencies.', {
        fieldErrors: { fromCurrency: ['Pick a currency other than the reporting currency'] },
      });
    }
    const month = monthStart(input.month);

    const row = await this.prisma.client.exchangeRate.upsert({
      where: {
        tenantId_month_fromCurrency_toCurrency: {
          tenantId,
          month,
          fromCurrency: input.fromCurrency,
          toCurrency,
        },
      },
      create: {
        tenantId,
        month,
        fromCurrency: input.fromCurrency,
        toCurrency,
        rate: input.rate,
        createdById: userId,
        updatedById: userId,
      },
      update: { rate: input.rate, updatedById: userId },
    });
    await this.invalidation.touchRange(tenantId, month, null);
    return toItem(row);
  }

  async remove(id: string): Promise<{ deleted: true }> {
    const tenantId = requireTenantId();
    const row = await this.prisma.client.exchangeRate.findFirst({ where: { id } });
    if (!row) throw new NotFoundError('ExchangeRate', id);
    await this.prisma.client.exchangeRate.delete({ where: { id } });
    await this.invalidation.touchRange(tenantId, row.month, null);
    return { deleted: true };
  }

  private async reportingCurrency(): Promise<string> {
    const tenant = await this.prisma.client.tenant.findUnique({
      where: { id: requireTenantId() },
      select: { settings: true },
    });
    const value = (tenant?.settings as { currency?: unknown } | null)?.currency;
    return typeof value === 'string' && value.length === 3 ? value : 'USD';
  }
}

function monthStart(key: string): Date {
  const [year, month] = key.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, month - 1, 1));
}

function toItem(row: {
  id: string;
  month: Date;
  fromCurrency: string;
  toCurrency: string;
  rate: { toNumber(): number };
  updatedAt: Date;
}): ExchangeRateItem {
  return {
    id: row.id,
    month: row.month.toISOString().slice(0, 7),
    fromCurrency: row.fromCurrency,
    toCurrency: row.toCurrency,
    rate: row.rate.toNumber(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
