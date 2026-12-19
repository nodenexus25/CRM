/**
 * Source of monthly exchange rates. Phase 4 ships only tenant-entered rates;
 * an adapter for a market-data feed implements this interface later and the
 * service persists what it returns as ordinary `ExchangeRate` rows.
 */
export interface ExchangeRateProvider {
  readonly name: string;
  /** Average rate for `month` (YYYY-MM): 1 `from` = N `to`, or null if unknown. */
  monthlyRate(from: string, to: string, month: string): Promise<number | null>;
}

export const EXCHANGE_RATE_PROVIDER = Symbol('EXCHANGE_RATE_PROVIDER');

/** Default provider: knows nothing, so only manually entered rates exist. */
export class ManualExchangeRateProvider implements ExchangeRateProvider {
  readonly name = 'manual';

  async monthlyRate(): Promise<number | null> {
    return null;
  }
}
