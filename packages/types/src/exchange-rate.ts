import { z } from 'zod';

import { currencySchema, idSchema } from './common';

/**
 * Tenant-managed monthly exchange rates. One row converts 1 unit of
 * `fromCurrency` into `rate` units of `toCurrency` for the calendar month.
 * Money metrics convert at the rate of the placement's start month, falling
 * back to the latest earlier month and finally to 1.0 (flagged).
 */
export const monthKeySchema = z
  .string()
  .trim()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');

export const upsertExchangeRateSchema = z.object({
  month: monthKeySchema,
  fromCurrency: currencySchema,
  toCurrency: currencySchema.optional(),
  rate: z.coerce.number().positive().max(1_000_000),
});
export type UpsertExchangeRateRequest = z.infer<typeof upsertExchangeRateSchema>;

export const exchangeRateQuerySchema = z.object({
  fromCurrency: currencySchema.optional(),
  year: z.coerce.number().int().min(2000).max(2100).optional(),
});
export type ExchangeRateQuery = z.infer<typeof exchangeRateQuerySchema>;

export interface ExchangeRateItem {
  id: string;
  month: string;
  fromCurrency: string;
  toCurrency: string;
  rate: number;
  updatedAt: string;
}

export const exchangeRateIdSchema = z.object({ id: idSchema });
