import { createGoalSchema, goalPace, goalPeriodRange, isGoalMetric, getMetric, nextGoalPeriod, previousGoalPeriod } from '@talentflow/types';

const RANGE = { start: new Date('2026-12-01T00:00:00Z'), end: new Date('2026-12-31T00:00:00Z') };
const at = (day: number) => new Date(Date.UTC(2026, 11, 1 + day));

describe('goal pace', () => {
  it('compares actual with a linear expected-to-date', () => {
    // Day 15 of 30: expected 5 of 10.
    expect(goalPace({ target: 10, actual: 5, range: RANGE, now: at(15) })).toMatchObject({ status: 'on_track', expected: 5, paceRatio: 1 });
    expect(goalPace({ target: 10, actual: 4, range: RANGE, now: at(15) }).status).toBe('at_risk');
    expect(goalPace({ target: 10, actual: 3.75, range: RANGE, now: at(15) }).status).toBe('at_risk');
    expect(goalPace({ target: 10, actual: 3, range: RANGE, now: at(15) }).status).toBe('behind');
  });

  it('is achieved as soon as the target is met, and missed when the period ends short', () => {
    expect(goalPace({ target: 10, actual: 10, range: RANGE, now: at(3) }).status).toBe('achieved');
    expect(goalPace({ target: 10, actual: 9, range: RANGE, now: at(30) })).toMatchObject({ status: 'missed', attainment: 0.9 });
  });

  it('has no pace before the period starts', () => {
    expect(goalPace({ target: 10, actual: 0, range: RANGE, now: at(-2) })).toMatchObject({ status: 'not_started', paceRatio: null });
  });
});

describe('goal periods', () => {
  const calendar = { timezone: 'Asia/Kolkata', weekStartsOn: 1 as const, fiscalYearStartMonth: 4 };

  it('resolves weeks, months, fiscal quarters and years on the workspace clock', () => {
    // 2026-12-19 is a Saturday.
    const instant = new Date('2026-12-19T06:00:00Z');
    const week = goalPeriodRange('week', instant, calendar);
    expect(week.start.toISOString()).toBe('2026-12-13T18:30:00.000Z'); // Mon 14 Dec, IST midnight
    expect(week.end.toISOString()).toBe('2026-12-20T18:30:00.000Z');

    const quarter = goalPeriodRange('quarter', instant, calendar);
    expect(quarter.start.toISOString()).toBe('2026-09-30T18:30:00.000Z'); // fiscal Q3 starts 1 Oct
    const year = goalPeriodRange('year', instant, calendar);
    expect(year.start.toISOString()).toBe('2026-03-31T18:30:00.000Z'); // fiscal year starts 1 Apr
  });

  it('steps to the next and previous period', () => {
    const month = goalPeriodRange('month', new Date('2026-12-19T06:00:00Z'), calendar);
    expect(nextGoalPeriod('month', month, calendar).start.toISOString()).toBe('2026-12-31T18:30:00.000Z');
    expect(previousGoalPeriod('month', month, calendar).start.toISOString()).toBe('2026-10-31T18:30:00.000Z');
  });
});

describe('goal contracts', () => {
  it('only allows additive metrics where more is better', () => {
    expect(isGoalMetric(getMetric('submissions'))).toBe(true);
    expect(isGoalMetric(getMetric('placement_fees'))).toBe(true);
    expect(isGoalMetric(getMetric('submission_to_interview_rate'))).toBe(false);
    expect(isGoalMetric(getMetric('time_to_fill'))).toBe(false);
    expect(isGoalMetric(getMetric('email_opt_outs'))).toBe(false);
  });

  it('requires exactly one assignee', () => {
    const base = { metricId: 'submissions', period: 'month', target: 5 };
    expect(createGoalSchema.safeParse({ ...base, userId: 'u1' }).success).toBe(true);
    expect(createGoalSchema.safeParse(base).success).toBe(false);
    expect(createGoalSchema.safeParse({ ...base, userId: 'u1', teamId: 't1' }).success).toBe(false);
    expect(createGoalSchema.safeParse({ ...base, userId: 'u1', metricId: 'time_to_fill' }).success).toBe(false);
  });
});
