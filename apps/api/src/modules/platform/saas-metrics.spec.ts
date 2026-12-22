import {
  classifyMovement,
  cohortNrr,
  computeMonthMetrics,
  healthScore,
  monthlyRecurringMinor,
  previousMonth,
  toUsdCents,
  type SnapshotLike,
} from './saas-metrics';

const PRICES = [
  { currency: 'USD', interval: 'month', baseMinor: 59_00, seatMinor: 19_00, includedSeats: 3 },
  { currency: 'USD', interval: 'year', baseMinor: 590_00, seatMinor: 190_00, includedSeats: 3 },
  { currency: 'INR', interval: 'month', baseMinor: 3_999_00, seatMinor: 1_299_00, includedSeats: 3 },
];

describe('MRR', () => {
  it('adds seats above the included ones and add-ons; yearly is ÷ 12', () => {
    expect(monthlyRecurringMinor({ status: 'ACTIVE', currency: 'USD', interval: 'MONTHLY', seats: 5, prices: PRICES })).toBe(59_00 + 2 * 19_00);
    expect(monthlyRecurringMinor({ status: 'ACTIVE', currency: 'USD', interval: 'YEARLY', seats: 3, prices: PRICES })).toBe(Math.round(590_00 / 12));
    expect(
      monthlyRecurringMinor({
        status: 'PAST_DUE',
        currency: 'INR',
        interval: 'MONTHLY',
        seats: 2,
        prices: PRICES,
        addOns: [{ quantity: 2, prices: [{ currency: 'INR', amountMinor: 499_00 }] }],
      }),
    ).toBe(3_999_00 + 2 * 499_00);
  });

  it('is zero for trials, paused, unpaid and canceled subscriptions', () => {
    for (const status of ['TRIALING', 'PAUSED', 'UNPAID', 'CANCELED']) {
      expect(monthlyRecurringMinor({ status, currency: 'USD', interval: 'MONTHLY', seats: 5, prices: PRICES })).toBe(0);
    }
  });

  it('converts to USD cents with the configured rate', () => {
    expect(toUsdCents(3_999_00, 'INR', { INR: 0.012 })).toBe(Math.round(399_900 * 0.012));
    expect(toUsdCents(59_00, 'USD', {})).toBe(59_00);
    expect(toUsdCents(100, 'JPY', { INR: 0.012 })).toBe(0);
  });
});

describe('MRR movements', () => {
  it('classifies each change', () => {
    expect(classifyMovement(0, 100, false)).toBe('newUsdCents');
    expect(classifyMovement(0, 100, true)).toBe('reactivationUsdCents');
    expect(classifyMovement(100, 0, false)).toBe('churnedUsdCents');
    expect(classifyMovement(100, 150, false)).toBe('expansionUsdCents');
    expect(classifyMovement(150, 100, false)).toBe('contractionUsdCents');
    expect(classifyMovement(100, 100, false)).toBeNull();
    expect(classifyMovement(0, 0, true)).toBeNull();
  });

  it('computes a month: movements, NRR, logo churn, ARPA, trials and AI share', () => {
    const snap = (month: string, tenantId: string, mrr: number, extra: Partial<SnapshotLike> = {}): SnapshotLike => ({
      month,
      tenantId,
      mrrUsdCents: mrr,
      trialStartedAt: null,
      convertedAt: null,
      aiCostUsdCents: 0,
      ...extra,
    });
    const rows = [
      snap('2026-01', 'gone-then-back', 50_00),
      snap('2026-02', 'gone-then-back', 0),
      snap('2026-02', 'a', 100_00),
      snap('2026-02', 'b', 100_00),
      snap('2026-02', 'c', 100_00),
      snap('2026-03', 'a', 150_00, { aiCostUsdCents: 10_00 }), // expansion +50
      snap('2026-03', 'b', 80_00), // contraction −20
      // c churned (−100)
      snap('2026-03', 'd', 40_00, { trialStartedAt: new Date('2026-03-02'), convertedAt: new Date('2026-03-16') }), // new +40
      snap('2026-03', 'e', 0, { trialStartedAt: new Date('2026-03-20') }), // trial, not converted
      snap('2026-03', 'gone-then-back', 60_00), // reactivation +60
    ];
    const [march] = computeMonthMetrics(['2026-03'], rows);
    expect(march).toMatchObject({
      month: '2026-03',
      mrrUsdCents: 150_00 + 80_00 + 40_00 + 60_00,
      newUsdCents: 40_00,
      reactivationUsdCents: 60_00,
      expansionUsdCents: 50_00,
      contractionUsdCents: 20_00,
      churnedUsdCents: 100_00,
      payingTenants: 4,
      newPayingTenants: 1,
      churnedTenants: 1,
      trialsStarted: 2,
      trialsConverted: 1,
      arpaUsdCents: Math.round(330_00 / 4),
      aiCostUsdCents: 10_00,
    });
    // NRR: a+b+c paid 300 in Feb; they pay 230 in March.
    expect(march!.nrr).toBeCloseTo(230 / 300, 4);
    expect(march!.logoChurnRate).toBeCloseTo(1 / 3, 4);
    expect(march!.aiCostShare).toBeCloseTo(10 / 330, 4);
    // The movements reconcile: Feb MRR + new + reactivation + expansion − contraction − churn = March MRR.
    const feb = 300_00;
    expect(feb + 40_00 + 60_00 + 50_00 - 20_00 - 100_00).toBe(march!.mrrUsdCents);
    expect(cohortNrr('2026-02', '2026-03', rows)).toBeCloseTo(230 / 300, 4);
    expect(cohortNrr('2025-01', '2026-03', rows)).toBeNull();
  });

  it('steps back a month across the year boundary', () => {
    expect(previousMonth('2026-01')).toBe('2025-12');
    expect(previousMonth('2026-12')).toBe('2026-11');
  });
});

describe('health score', () => {
  it('rewards adoption, activity, good billing, setup and a quiet support queue', () => {
    const healthy = healthScore({
      seats: 5,
      activeUsers14d: 5,
      coreActions30d: 500,
      subscriptionStatus: 'ACTIVE',
      onboarded: true,
      hasRealData: true,
      hasBillingDetails: true,
      openTickets: 0,
      failedJobs7d: 0,
    });
    expect(healthy.score).toBe(100);

    const struggling = healthScore({
      seats: 10,
      activeUsers14d: 2,
      coreActions30d: 10,
      subscriptionStatus: 'PAST_DUE',
      onboarded: false,
      hasRealData: true,
      hasBillingDetails: false,
      openTickets: 2,
      failedJobs7d: 1,
    });
    expect(struggling.factors).toEqual({ adoption: 8, activity: 5, billing: 4, setup: 3, support: 2 });
    expect(struggling.score).toBe(22);
  });

  it('is zero-safe for an empty workspace', () => {
    const empty = healthScore({
      seats: 0,
      activeUsers14d: 0,
      coreActions30d: 0,
      subscriptionStatus: null,
      onboarded: false,
      hasRealData: false,
      hasBillingDetails: false,
      openTickets: 0,
      failedJobs7d: 0,
    });
    expect(empty.score).toBe(10);
  });
});
