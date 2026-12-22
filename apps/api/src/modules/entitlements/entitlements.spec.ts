import { annualFromMonthly } from '@talentflow/types';

import { deriveAccess, PAST_DUE_GRACE_DAYS } from './entitlement.service';
import { PLAN_CATALOG, priceForSeats, pricesFor } from './plan-catalog';
import { contentHash } from './plan-catalog-sync';
import { periodFor } from './usage-meter';

const DAY = 86_400_000;
const now = new Date('2026-12-22T12:00:00Z');
const at = (days: number) => new Date(now.getTime() + days * DAY);

describe('deriveAccess', () => {
  it.each([
    ['trial running', { status: 'TRIALING', trialEndsAt: at(3), currentPeriodEnd: null }, 'full'],
    ['trial ended', { status: 'TRIALING', trialEndsAt: at(-1), currentPeriodEnd: null }, 'read_only'],
    ['active', { status: 'ACTIVE', trialEndsAt: null, currentPeriodEnd: at(10) }, 'full'],
    ['past due, inside grace', { status: 'PAST_DUE', trialEndsAt: null, currentPeriodEnd: at(-(PAST_DUE_GRACE_DAYS - 1)) }, 'full'],
    ['past due, beyond grace', { status: 'PAST_DUE', trialEndsAt: null, currentPeriodEnd: at(-(PAST_DUE_GRACE_DAYS + 1)) }, 'read_only'],
    ['cancelled, period not over', { status: 'CANCELED', trialEndsAt: null, currentPeriodEnd: at(5) }, 'full'],
    ['cancelled, period over', { status: 'CANCELED', trialEndsAt: null, currentPeriodEnd: at(-1) }, 'read_only'],
    ['unpaid', { status: 'UNPAID', trialEndsAt: null, currentPeriodEnd: at(5) }, 'read_only'],
  ])('%s → %s', (_label, sub, expected) => {
    expect(deriveAccess(sub, 'ACTIVE', now).access).toBe(expected);
  });

  it('suspension wins over everything', () => {
    expect(deriveAccess({ status: 'ACTIVE', trialEndsAt: null, currentPeriodEnd: at(10) }, 'SUSPENDED', now).access).toBe('suspended');
  });

  it('a trial extension moves the end date', () => {
    const result = deriveAccess({ status: 'TRIALING', trialEndsAt: at(-1), currentPeriodEnd: null }, 'TRIAL', now, 3);
    expect(result.access).toBe('full');
    expect(result.trialEndsAt?.toISOString()).toBe(at(2).toISOString());
  });
});

describe('plan catalogue', () => {
  it('prices every public plan in INR and USD, monthly and annual (two months free)', () => {
    for (const plan of PLAN_CATALOG) {
      const prices = pricesFor(plan, {});
      expect(prices).toHaveLength(4);
      const inrMonth = prices.find((price) => price.currency === 'INR' && price.interval === 'month')!;
      const inrYear = prices.find((price) => price.currency === 'INR' && price.interval === 'year')!;
      expect(inrYear.baseMinor).toBe(annualFromMonthly(inrMonth.baseMinor));
      expect(inrYear.baseMinor).toBeLessThan(inrMonth.baseMinor * 12);
      expect(Number.isInteger(inrYear.seatMinor)).toBe(true);
    }
  });

  it('charges extra seats above the included ones', () => {
    const price = { baseMinor: 1_999_00, seatMinor: 799_00, includedSeats: 2 };
    expect(priceForSeats(price, 1)).toBe(1_999_00);
    expect(priceForSeats(price, 2)).toBe(1_999_00);
    expect(priceForSeats(price, 5)).toBe(1_999_00 + 3 * 799_00);
  });

  it('upgrade order only ever adds features and raises limits', () => {
    const ordered = [...PLAN_CATALOG].sort((a, b) => a.sortOrder - b.sortOrder);
    for (let index = 1; index < ordered.length; index += 1) {
      const lower = ordered[index - 1]!;
      const higher = ordered[index]!;
      for (const [key, value] of Object.entries(lower.features)) {
        if (value) expect(higher.features[key as keyof typeof higher.features]).toBe(true);
      }
      for (const [key, value] of Object.entries(lower.limits)) {
        const next = higher.limits[key as keyof typeof higher.limits];
        if (value !== null) expect(next === null || next >= value).toBe(true);
        else expect(next).toBeNull();
      }
    }
  });

  it('content hash is stable and changes with content', () => {
    const plan = PLAN_CATALOG[0]!;
    expect(contentHash(plan)).toBe(contentHash({ ...plan }));
    expect(contentHash({ ...plan, trialDays: plan.trialDays + 1 })).not.toBe(contentHash(plan));
  });
});

describe('periodFor', () => {
  it('buckets daily and monthly keys in UTC', () => {
    const instant = new Date('2026-12-31T23:30:00Z');
    expect(periodFor('emailsPerDay', instant)).toBe('2026-12-31');
    expect(periodFor('aiParsesPerMonth', instant)).toBe('2026-12');
  });
});
