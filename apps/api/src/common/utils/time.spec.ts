import {
  comparisonRange,
  elapsedFraction,
  formatZonedDateTime,
  resolvePeriod,
  startOfZonedDay,
  timezoneAbbreviation,
  timezoneForCountry,
  zonedDayKey,
} from '@talentflow/types';

/**
 * The shared time utility is the single definition of "this week", "today" and
 * friends for the API, the web app and every metric. These cases pin the
 * behaviour that is easy to get wrong: DST days, fiscal quarters, week starts
 * and the half-open range convention.
 */
describe('time utility', () => {
  const iso = (d: Date) => d.toISOString();

  it('resolves "today" in the given zone, not the host zone', () => {
    // 2026-12-03 02:00 UTC is still 2 Dec in New York.
    const now = new Date('2026-12-03T02:00:00Z');
    const range = resolvePeriod('today', { timezone: 'America/New_York', now });
    expect(iso(range.start)).toBe('2026-12-02T05:00:00.000Z');
    expect(iso(range.end)).toBe('2026-12-03T05:00:00.000Z');

    const kolkata = resolvePeriod('today', { timezone: 'Asia/Kolkata', now });
    expect(iso(kolkata.start)).toBe('2026-12-02T18:30:00.000Z');
  });

  it('keeps a DST-transition day 23 hours long', () => {
    // US spring-forward: 8 March 2026.
    const now = new Date('2026-03-08T15:00:00Z');
    const range = resolvePeriod('today', { timezone: 'America/New_York', now });
    expect(range.end.getTime() - range.start.getTime()).toBe(23 * 3_600_000);
  });

  it('honours weekStartsOn', () => {
    const now = new Date('2026-12-03T12:00:00Z'); // Thursday
    const monday = resolvePeriod('this_week', { timezone: 'UTC', now, weekStartsOn: 1 });
    const sunday = resolvePeriod('this_week', { timezone: 'UTC', now, weekStartsOn: 0 });
    expect(iso(monday.start)).toBe('2026-11-30T00:00:00.000Z');
    expect(iso(sunday.start)).toBe('2026-11-29T00:00:00.000Z');
    expect(monday.end.getTime() - monday.start.getTime()).toBe(7 * 86_400_000);
  });

  it('computes fiscal quarters and years from fiscalYearStartMonth', () => {
    const now = new Date('2026-05-15T12:00:00Z');
    // April fiscal year (India): Q1 = Apr–Jun.
    const q = resolvePeriod('this_quarter', { timezone: 'UTC', now, fiscalYearStartMonth: 4 });
    expect(iso(q.start)).toBe('2026-04-01T00:00:00.000Z');
    expect(iso(q.end)).toBe('2026-07-01T00:00:00.000Z');
    const y = resolvePeriod('this_year', { timezone: 'UTC', now, fiscalYearStartMonth: 4 });
    expect(iso(y.start)).toBe('2026-04-01T00:00:00.000Z');
    expect(iso(y.end)).toBe('2027-04-01T00:00:00.000Z');

    const feb = new Date('2026-02-10T00:00:00Z');
    const prior = resolvePeriod('this_year', { timezone: 'UTC', now: feb, fiscalYearStartMonth: 4 });
    expect(iso(prior.start)).toBe('2025-04-01T00:00:00.000Z');

    const calendarQ = resolvePeriod('last_quarter', { timezone: 'UTC', now });
    expect(iso(calendarQ.start)).toBe('2026-01-01T00:00:00.000Z');
    expect(iso(calendarQ.end)).toBe('2026-04-01T00:00:00.000Z');
  });

  it('includes the whole end day of a custom range', () => {
    const range = resolvePeriod('custom', {
      timezone: 'UTC',
      customStart: new Date('2026-01-01T00:00:00Z'),
      customEnd: new Date('2026-01-31T00:00:00Z'),
    });
    expect(iso(range.end)).toBe('2026-02-01T00:00:00.000Z');
  });

  it('builds previous-period and same-period-last-year comparisons', () => {
    const now = new Date('2026-03-15T12:00:00Z');
    const march = resolvePeriod('this_month', { timezone: 'UTC', now });
    const prev = comparisonRange(march, 'previous_period', 'UTC')!;
    expect(iso(prev.end)).toBe(iso(march.start));
    expect(iso(prev.start)).toBe('2026-01-29T00:00:00.000Z'); // 31 days before 1 Mar
    const lastYear = comparisonRange(march, 'same_period_last_year', 'UTC')!;
    expect(iso(lastYear.start)).toBe('2025-03-01T00:00:00.000Z');
    expect(comparisonRange(march, 'none', 'UTC')).toBeNull();
  });

  it('reports elapsed fraction for pacing', () => {
    const range = { start: new Date('2026-01-01T00:00:00Z'), end: new Date('2026-01-11T00:00:00Z') };
    expect(elapsedFraction(range, new Date('2026-01-06T00:00:00Z'))).toBeCloseTo(0.5);
    expect(elapsedFraction(range, new Date('2025-12-01T00:00:00Z'))).toBe(0);
    expect(elapsedFraction(range, new Date('2027-01-01T00:00:00Z'))).toBe(1);
  });

  it('formats email date-times with a zone abbreviation', () => {
    const instant = new Date('2026-12-03T04:30:00Z');
    expect(formatZonedDateTime(instant, 'Asia/Kolkata')).toBe('Thu, 3 Dec 2026, 10:00 AM IST');
    expect(timezoneAbbreviation(instant, 'America/New_York')).toBe('EST');
    expect(timezoneAbbreviation(instant, 'Europe/Berlin')).toBe('CET');
    // An unknown zone degrades to UTC rather than throwing inside a mail job.
    expect(formatZonedDateTime(instant, 'Not/AZone')).toBe('Thu, 3 Dec 2026, 4:30 AM UTC');
  });

  it('maps day keys and countries', () => {
    const instant = new Date('2026-12-02T20:00:00Z');
    expect(zonedDayKey(instant, 'Asia/Kolkata')).toBe('2026-12-03');
    expect(iso(startOfZonedDay(instant, 'Asia/Kolkata'))).toBe('2026-12-02T18:30:00.000Z');
    expect(timezoneForCountry('India')).toBe('Asia/Kolkata');
    expect(timezoneForCountry('US')).toBeNull();
  });
});
