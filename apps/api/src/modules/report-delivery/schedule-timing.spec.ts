import {
  UNSAVED_REPORT_SCHEDULE_MESSAGE,
  createExportSchema,
  createReportScheduleSchema,
  describeScheduleTiming,
  nextScheduleRun,
} from '@talentflow/types';

describe('nextScheduleRun', () => {
  it('runs daily on the schedule’s own wall clock, strictly after the given instant', () => {
    const timing = { frequency: 'daily' as const, hour: 8, minute: 0, timezone: 'Asia/Kolkata' };
    // 07:30 IST → today at 08:00 IST (02:30 UTC).
    expect(nextScheduleRun(timing, new Date('2026-12-19T02:00:00Z')).toISOString()).toBe('2026-12-19T02:30:00.000Z');
    // Exactly on the slot → tomorrow.
    expect(nextScheduleRun(timing, new Date('2026-12-19T02:30:00Z')).toISOString()).toBe('2026-12-20T02:30:00.000Z');
  });

  it('finds the next weekday for weekly schedules', () => {
    const timing = { frequency: 'weekly' as const, hour: 9, minute: 15, dayOfWeek: 1, timezone: 'America/New_York' };
    // Saturday 19 Dec → Monday 21 Dec, 09:15 EST.
    expect(nextScheduleRun(timing, new Date('2026-12-19T12:00:00Z')).toISOString()).toBe('2026-12-21T14:15:00.000Z');
  });

  it('finds the next day of the month, rolling into next year', () => {
    const timing = { frequency: 'monthly' as const, hour: 8, minute: 0, dayOfMonth: 1, timezone: 'UTC' };
    expect(nextScheduleRun(timing, new Date('2026-12-19T12:00:00Z')).toISOString()).toBe('2027-01-01T08:00:00.000Z');
    const day28 = { ...timing, dayOfMonth: 28 };
    expect(nextScheduleRun(day28, new Date('2027-02-01T00:00:00Z')).toISOString()).toBe('2027-02-28T08:00:00.000Z');
  });

  it('keeps the local time across a DST change', () => {
    const timing = { frequency: 'daily' as const, hour: 9, minute: 0, timezone: 'America/New_York' };
    // 13 Mar 2027 is EST (UTC-5); 15 Mar is EDT (UTC-4).
    expect(nextScheduleRun(timing, new Date('2027-03-13T15:00:00Z')).toISOString()).toBe('2027-03-14T13:00:00.000Z');
    expect(nextScheduleRun(timing, new Date('2027-03-12T15:00:00Z')).toISOString()).toBe('2027-03-13T14:00:00.000Z');
  });

  it('moves a slot in the spring-forward gap to a real instant that same day', () => {
    const timing = { frequency: 'daily' as const, hour: 2, minute: 30, timezone: 'America/New_York' };
    const next = nextScheduleRun(timing, new Date('2027-03-13T12:00:00Z'));
    expect(next.getTime()).toBeGreaterThan(new Date('2027-03-14T06:00:00Z').getTime());
    expect(next.getTime()).toBeLessThanOrEqual(new Date('2027-03-14T08:00:00Z').getTime());
  });
});

describe('schedule and export schemas', () => {
  const base = { source: 'standard' as const, reportKey: 'recruiter_scorecard', name: 'Weekly', frequency: 'weekly' as const };

  it('requires the day for weekly and monthly schedules', () => {
    expect(createReportScheduleSchema.safeParse({ ...base, recipients: ['a@x.com'] }).success).toBe(false);
    expect(createReportScheduleSchema.safeParse({ ...base, dayOfWeek: 1, recipients: ['a@x.com'] }).success).toBe(true);
    expect(
      createReportScheduleSchema.safeParse({ ...base, frequency: 'monthly', dayOfMonth: 31, recipients: ['a@x.com'] }).success,
    ).toBe(false);
  });

  it('explains that a builder draft must be saved before it can be scheduled', () => {
    const result = createReportScheduleSchema.safeParse({ ...base, source: 'builder', dayOfWeek: 1, recipients: ['a@x.com'] });
    expect(result.success).toBe(false);
    expect(result.error?.issues).toHaveLength(1);
    expect(result.error?.issues[0]).toMatchObject({ path: ['source'], message: UNSAVED_REPORT_SCHEDULE_MESSAGE });
  });

  it('normalises recipients and defaults to last week, compared with the week before', () => {
    const parsed = createReportScheduleSchema.parse({ ...base, dayOfWeek: 1, recipients: ['A@X.com', 'a@x.com', 'b@x.com'] });
    expect(parsed.recipients).toEqual(['a@x.com', 'b@x.com']);
    expect(parsed).toMatchObject({ format: 'pdf', hour: 8, minute: 0, skipIfEmpty: true });
    expect(parsed.source === 'standard' && parsed.params).toMatchObject({ period: 'last_week', compare: 'previous_period' });
  });

  it('refuses a fixed custom range for stored report filters', () => {
    expect(
      createExportSchema.safeParse({ source: 'standard', reportKey: 'recruiter_scorecard', params: { period: 'custom' }, format: 'csv' }).success,
    ).toBe(false);
  });

  it('describes the timing in words', () => {
    expect(describeScheduleTiming({ frequency: 'weekly', hour: 8, minute: 5, dayOfWeek: 1, timezone: 'Asia/Kolkata' })).toBe(
      'Every Monday at 08:05 (Asia/Kolkata)',
    );
    expect(describeScheduleTiming({ frequency: 'monthly', hour: 17, minute: 0, dayOfMonth: 3, timezone: 'UTC' })).toBe(
      'Monthly on day 3 at 17:00 (UTC)',
    );
  });
});
