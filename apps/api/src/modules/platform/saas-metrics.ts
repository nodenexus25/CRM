import type { HealthFactors, MonthMetrics, MrrMovements } from '@talentflow/types';

/**
 * The one place SaaS metrics are defined (Phase 5 / Module 5). Everything the
 * console shows is computed by these pure functions from monthly snapshots,
 * so a definition changes in one file, with its unit test.
 *
 * - **MRR**: normalised monthly recurring revenue of a subscription — base +
 *   seats above the included ones + active add-ons, yearly prices ÷ 12.
 *   Counted for `ACTIVE` and `PAST_DUE` (still owed, not yet churned); zero for
 *   trials, paused, unpaid and canceled. Converted to USD with fixed rates.
 * - **Movements** month over month, per workspace: *new* (first time paying),
 *   *reactivation* (paying again after a gap), *expansion* / *contraction*
 *   (paying more / less), *churn* (stopped paying; last month's amount).
 * - **NRR**: this month's MRR of the workspaces that paid last month ÷ their
 *   MRR last month (12-month NRR uses the cohort of 12 months ago).
 * - **Logo churn**: share of last month's paying workspaces not paying now.
 * - **ARPA**: MRR ÷ paying workspaces.
 * - **Trial conversion**: trials started in a month that have paid since.
 * - **AI cost share**: what the month's AI usage cost us ÷ MRR.
 */

export type SubscriptionStatusLike = 'TRIALING' | 'ACTIVE' | 'PAST_DUE' | 'UNPAID' | 'PAUSED' | 'CANCELED' | string;

export interface PriceLike {
  currency: string;
  interval: 'month' | 'year' | string;
  baseMinor: number;
  seatMinor: number;
  includedSeats: number;
}

export interface MrrInput {
  status: SubscriptionStatusLike;
  currency: string;
  interval: 'MONTHLY' | 'YEARLY' | string;
  seats: number;
  prices: readonly PriceLike[];
  /** Active add-ons: monthly amount per unit in the subscription currency. */
  addOns?: ReadonlyArray<{ quantity: number; prices: ReadonlyArray<{ currency: string; amountMinor: number }> }>;
}

const PAYING = new Set(['ACTIVE', 'PAST_DUE']);

export function isPaying(status: SubscriptionStatusLike): boolean {
  return PAYING.has(status);
}

/** Normalised monthly recurring revenue, minor units of the subscription currency. */
export function monthlyRecurringMinor(input: MrrInput): number {
  if (!isPaying(input.status)) return 0;
  const interval = input.interval === 'YEARLY' ? 'year' : 'month';
  const price =
    input.prices.find((p) => p.currency === input.currency && p.interval === interval) ??
    input.prices.find((p) => p.currency === input.currency);
  let total = 0;
  if (price) {
    const perInterval = price.baseMinor + Math.max(0, input.seats - price.includedSeats) * price.seatMinor;
    total += price.interval === 'year' ? perInterval / 12 : perInterval;
  }
  for (const addOn of input.addOns ?? []) {
    const unit = addOn.prices.find((p) => p.currency === input.currency);
    if (unit) total += unit.amountMinor * addOn.quantity;
  }
  return Math.round(total);
}

/** Minor units of `currency` → US cents. Unknown currencies count as 0 (and are reported by the caller). */
export function toUsdCents(minor: number, currency: string, fxRates: Record<string, number>): number {
  const rate = currency === 'USD' ? 1 : fxRates[currency];
  return rate ? Math.round(minor * rate) : 0;
}

export interface SnapshotLike {
  month: string; // YYYY-MM
  tenantId: string;
  mrrUsdCents: number;
  trialStartedAt: Date | null;
  convertedAt: Date | null;
  aiCostUsdCents: number;
}

export function emptyMovements(): MrrMovements {
  return { newUsdCents: 0, expansionUsdCents: 0, contractionUsdCents: 0, churnedUsdCents: 0, reactivationUsdCents: 0 };
}

/**
 * Movement of one workspace from `previous` to `current` MRR.
 * `paidBefore`: it paid in some month before `previous` (tells reactivation from new).
 */
export function classifyMovement(previous: number, current: number, paidBefore: boolean): keyof MrrMovements | null {
  if (previous <= 0 && current > 0) return paidBefore ? 'reactivationUsdCents' : 'newUsdCents';
  if (previous > 0 && current <= 0) return 'churnedUsdCents';
  if (previous > 0 && current > previous) return 'expansionUsdCents';
  if (previous > 0 && current < previous) return 'contractionUsdCents';
  return null;
}

function ratio(numerator: number, denominator: number): number | null {
  return denominator > 0 ? Math.round((numerator / denominator) * 10_000) / 10_000 : null;
}

/** `2026-03` → `2026-02`. */
export function previousMonth(month: string): string {
  const [year, mon] = month.split('-').map(Number) as [number, number];
  const date = new Date(Date.UTC(year, mon - 2, 1));
  return date.toISOString().slice(0, 7);
}

/** Month metrics for each month in `months` (ascending `YYYY-MM`), from all snapshots. */
export function computeMonthMetrics(months: readonly string[], snapshots: readonly SnapshotLike[]): MonthMetrics[] {
  const byMonth = new Map<string, Map<string, SnapshotLike>>();
  for (const row of snapshots) {
    if (!byMonth.has(row.month)) byMonth.set(row.month, new Map());
    byMonth.get(row.month)!.set(row.tenantId, row);
  }
  const allMonths = [...byMonth.keys()].sort();
  const firstPaidMonth = new Map<string, string>();
  for (const month of allMonths) {
    for (const row of byMonth.get(month)!.values()) {
      if (row.mrrUsdCents > 0 && !firstPaidMonth.has(row.tenantId)) firstPaidMonth.set(row.tenantId, month);
    }
  }

  return months.map((month) => {
    const current = byMonth.get(month) ?? new Map<string, SnapshotLike>();
    const prevKey = previousMonth(month);
    const previous = byMonth.get(prevKey) ?? new Map<string, SnapshotLike>();
    const movements = emptyMovements();
    let newPaying = 0;
    let churned = 0;

    const tenantIds = new Set([...current.keys(), ...previous.keys()]);
    for (const tenantId of tenantIds) {
      const before = previous.get(tenantId)?.mrrUsdCents ?? 0;
      const now = current.get(tenantId)?.mrrUsdCents ?? 0;
      const first = firstPaidMonth.get(tenantId);
      const paidBefore = Boolean(first && first < prevKey);
      const kind = classifyMovement(before, now, paidBefore);
      if (!kind) continue;
      if (kind === 'churnedUsdCents') {
        movements.churnedUsdCents += before;
        churned += 1;
      } else if (kind === 'contractionUsdCents') {
        movements.contractionUsdCents += before - now;
      } else if (kind === 'expansionUsdCents') {
        movements.expansionUsdCents += now - before;
      } else {
        movements[kind] += now;
        if (kind === 'newUsdCents') newPaying += 1;
      }
    }

    const mrr = sum([...current.values()].map((row) => row.mrrUsdCents));
    const paying = [...current.values()].filter((row) => row.mrrUsdCents > 0).length;
    const previousPaying = [...previous.values()].filter((row) => row.mrrUsdCents > 0);
    const retainedNow = sum(previousPaying.map((row) => current.get(row.tenantId)?.mrrUsdCents ?? 0));
    const trials = [...current.values()].filter((row) => row.trialStartedAt && row.trialStartedAt.toISOString().slice(0, 7) === month);
    const aiCost = sum([...current.values()].map((row) => row.aiCostUsdCents));

    return {
      month,
      mrrUsdCents: mrr,
      ...movements,
      payingTenants: paying,
      newPayingTenants: newPaying,
      churnedTenants: churned,
      trialsStarted: trials.length,
      trialsConverted: trials.filter((row) => row.convertedAt).length,
      arpaUsdCents: paying > 0 ? Math.round(mrr / paying) : 0,
      nrr: ratio(retainedNow, sum(previousPaying.map((row) => row.mrrUsdCents))),
      logoChurnRate: ratio(churned, previousPaying.length),
      aiCostUsdCents: aiCost,
      aiCostShare: ratio(aiCost, mrr),
    };
  });
}

/** NRR over a longer window: the cohort paying in `fromMonth`, their MRR in `toMonth` ÷ then. */
export function cohortNrr(fromMonth: string, toMonth: string, snapshots: readonly SnapshotLike[]): number | null {
  const then = snapshots.filter((row) => row.month === fromMonth && row.mrrUsdCents > 0);
  if (then.length === 0) return null;
  const nowByTenant = new Map(snapshots.filter((row) => row.month === toMonth).map((row) => [row.tenantId, row.mrrUsdCents]));
  return ratio(sum(then.map((row) => nowByTenant.get(row.tenantId) ?? 0)), sum(then.map((row) => row.mrrUsdCents)));
}

// ---------------------------------------------------------------------------
// Health score
// ---------------------------------------------------------------------------

export interface HealthInputs {
  seats: number;
  activeUsers14d: number;
  /** Jobs, candidates, applications and submissions created in the last 30 days. */
  coreActions30d: number;
  subscriptionStatus: SubscriptionStatusLike | null;
  onboarded: boolean;
  hasRealData: boolean;
  hasBillingDetails: boolean;
  openTickets: number;
  failedJobs7d: number;
}

/** 0–100. Adoption 40 · activity 25 · billing 15 · setup 10 · support 10 (see `HealthFactors`). */
export function healthScore(input: HealthInputs): { score: number; factors: HealthFactors } {
  const adoption = input.seats > 0 ? Math.round(40 * Math.min(1, input.activeUsers14d / input.seats)) : 0;
  // 25 core actions a month per active seat (at least one seat) is a healthy desk.
  const target = 25 * Math.max(1, input.activeUsers14d);
  const activity = Math.round(25 * Math.min(1, input.coreActions30d / target));
  const billing =
    input.subscriptionStatus === 'ACTIVE' ? 15 : input.subscriptionStatus === 'TRIALING' ? 12 : input.subscriptionStatus === 'PAST_DUE' ? 4 : 0;
  const setup = (input.onboarded ? 4 : 0) + (input.hasRealData ? 3 : 0) + (input.hasBillingDetails ? 3 : 0);
  const support = Math.max(0, 10 - 3 * input.openTickets - 2 * input.failedJobs7d);
  const factors: HealthFactors = { adoption, activity, billing, setup, support };
  return { score: adoption + activity + billing + setup + support, factors };
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
