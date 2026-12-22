import { TZDate } from '@date-fns/tz';
import {
  addDays,
  addMonths,
  addYears,
  differenceInCalendarDays,
  startOfDay,
  startOfMonth,
  startOfWeek,
} from 'date-fns';
import { z } from 'zod';

/**
 * Shared, DST-safe time utilities.
 *
 * Every period boundary is computed as a wall-clock instant *in a named
 * timezone* (via `TZDate`) and then handed back as a plain UTC `Date`. That is
 * what makes "this week" mean the same thing on the API, in the browser and in
 * the tests, regardless of the machine's own timezone, and what keeps a day
 * that contains a DST transition 23 or 25 hours long instead of drifting.
 *
 * Ranges are always half-open: `[start, end)`.
 */

export const PERIOD_KEYS = [
  'today',
  'yesterday',
  'this_week',
  'last_week',
  'this_month',
  'last_month',
  'this_quarter',
  'last_quarter',
  'this_year',
  'last_year',
  'last_7_days',
  'last_30_days',
  'last_90_days',
  'last_12_months',
  'custom',
] as const;
export const periodKeySchema = z.enum(PERIOD_KEYS);
export type PeriodKey = z.infer<typeof periodKeySchema>;

export const PERIOD_LABELS: Record<PeriodKey, string> = {
  today: 'Today',
  yesterday: 'Yesterday',
  this_week: 'This week',
  last_week: 'Last week',
  this_month: 'This month',
  last_month: 'Last month',
  this_quarter: 'This quarter',
  last_quarter: 'Last quarter',
  this_year: 'This year',
  last_year: 'Last year',
  last_7_days: 'Last 7 days',
  last_30_days: 'Last 30 days',
  last_90_days: 'Last 90 days',
  last_12_months: 'Last 12 months',
  custom: 'Custom range',
};

export const COMPARISON_KEYS = ['none', 'previous_period', 'same_period_last_year'] as const;
export const comparisonKeySchema = z.enum(COMPARISON_KEYS);
export type ComparisonKey = z.infer<typeof comparisonKeySchema>;

export const GRANULARITIES = ['day', 'week', 'month', 'quarter'] as const;
export const granularitySchema = z.enum(GRANULARITIES);
export type Granularity = z.infer<typeof granularitySchema>;

export interface CalendarOptions {
  /** IANA timezone the period is evaluated in. */
  timezone: string;
  /** 0 = Sunday, 1 = Monday. */
  weekStartsOn?: 0 | 1;
  /** 1–12; the month the fiscal year (and so its quarters) starts in. */
  fiscalYearStartMonth?: number;
}

export interface DateRange {
  /** Inclusive UTC instant. */
  start: Date;
  /** Exclusive UTC instant. */
  end: Date;
}

/** Converts a `TZDate` (or any Date) back to a plain UTC `Date`. */
function plain(date: Date): Date {
  return new Date(date.getTime());
}

/** The current instant expressed as a wall clock in `timezone`. */
export function zonedNow(timezone: string, now: Date = new Date()): TZDate {
  return new TZDate(now.getTime(), timezone);
}

/** Midnight (in `timezone`) of the day containing `instant`. */
export function startOfZonedDay(instant: Date, timezone: string): Date {
  return plain(startOfDay(new TZDate(instant.getTime(), timezone)));
}

/** Adds calendar days in `timezone` (a DST day stays one calendar day). */
export function addZonedDays(instant: Date, days: number, timezone: string): Date {
  return plain(addDays(new TZDate(instant.getTime(), timezone), days));
}

/** `YYYY-MM-DD` of `instant` as seen in `timezone`. */
export function zonedDayKey(instant: Date, timezone: string): string {
  const z = new TZDate(instant.getTime(), timezone);
  return `${z.getFullYear()}-${pad(z.getMonth() + 1)}-${pad(z.getDate())}`;
}

/** Midnight in `timezone` of a `YYYY-MM-DD` calendar date. */
export function zonedDayStartFromKey(key: string, timezone: string): Date {
  const [y, m, d] = key.split('-').map(Number) as [number, number, number];
  return plain(new TZDate(y, m - 1, d, 0, 0, 0, 0, timezone));
}

function startOfFiscalQuarter(z: TZDate, fiscalStartMonth: number): TZDate {
  const monthIndex = z.getMonth();
  const offset = (((monthIndex - (fiscalStartMonth - 1)) % 3) + 3) % 3;
  return startOfMonth(addMonths(z, -offset)) as TZDate;
}

function startOfFiscalYear(z: TZDate, fiscalStartMonth: number): TZDate {
  const monthIndex = z.getMonth();
  const startIndex = fiscalStartMonth - 1;
  const yearsBack = monthIndex >= startIndex ? 0 : 1;
  return new TZDate(z.getFullYear() - yearsBack, startIndex, 1, 0, 0, 0, 0, z.timeZone ?? 'UTC');
}

/**
 * Resolves a named period to a `[start, end)` range of UTC instants.
 *
 * "This …" periods run to the end of the period (not to now), so a goal or a
 * dashboard can show expected-to-date pacing against the whole period.
 */
export function resolvePeriod(
  period: PeriodKey,
  options: CalendarOptions & { now?: Date; customStart?: Date; customEnd?: Date },
): DateRange {
  const { timezone } = options;
  const weekStartsOn = options.weekStartsOn ?? 1;
  const fiscal = options.fiscalYearStartMonth ?? 1;
  const now = zonedNow(timezone, options.now);
  const today = startOfDay(now);

  const range = (start: Date, end: Date): DateRange => ({ start: plain(start), end: plain(end) });

  switch (period) {
    case 'today':
      return range(today, addDays(today, 1));
    case 'yesterday':
      return range(addDays(today, -1), today);
    case 'this_week': {
      const s = startOfWeek(now, { weekStartsOn });
      return range(s, addDays(s, 7));
    }
    case 'last_week': {
      const s = startOfWeek(now, { weekStartsOn });
      return range(addDays(s, -7), s);
    }
    case 'this_month': {
      const s = startOfMonth(now);
      return range(s, addMonths(s, 1));
    }
    case 'last_month': {
      const s = startOfMonth(now);
      return range(addMonths(s, -1), s);
    }
    case 'this_quarter': {
      const s = startOfFiscalQuarter(now, fiscal);
      return range(s, addMonths(s, 3));
    }
    case 'last_quarter': {
      const s = startOfFiscalQuarter(now, fiscal);
      return range(addMonths(s, -3), s);
    }
    case 'this_year': {
      const s = startOfFiscalYear(now, fiscal);
      return range(s, addYears(s, 1));
    }
    case 'last_year': {
      const s = startOfFiscalYear(now, fiscal);
      return range(addYears(s, -1), s);
    }
    case 'last_7_days':
      return range(addDays(today, -6), addDays(today, 1));
    case 'last_30_days':
      return range(addDays(today, -29), addDays(today, 1));
    case 'last_90_days':
      return range(addDays(today, -89), addDays(today, 1));
    case 'last_12_months': {
      const s = startOfMonth(now);
      return range(addMonths(s, -11), addMonths(s, 1));
    }
    case 'custom': {
      if (!options.customStart || !options.customEnd) {
        throw new Error('A custom period needs both a start and an end.');
      }
      // A custom end is a calendar day the user picked: include all of it.
      const s = startOfDay(new TZDate(options.customStart.getTime(), timezone));
      const e = addDays(startOfDay(new TZDate(options.customEnd.getTime(), timezone)), 1);
      if (e.getTime() <= s.getTime()) throw new Error('The period end must be after its start.');
      return range(s, e);
    }
  }
}

/** The comparison range for `range`, or `null` for `none`. */
export function comparisonRange(
  range: DateRange,
  mode: ComparisonKey,
  timezone: string,
): DateRange | null {
  if (mode === 'none') return null;
  if (mode === 'same_period_last_year') {
    return {
      start: plain(addYears(new TZDate(range.start.getTime(), timezone), -1)),
      end: plain(addYears(new TZDate(range.end.getTime(), timezone), -1)),
    };
  }
  // Previous period: same number of *calendar days*, immediately before.
  const days = differenceInCalendarDays(
    new TZDate(range.end.getTime(), timezone),
    new TZDate(range.start.getTime(), timezone),
  );
  return {
    start: plain(addDays(new TZDate(range.start.getTime(), timezone), -days)),
    end: plain(range.start),
  };
}

/**
 * Fraction (0–1) of `range` that has elapsed at `now`. Used for goal pacing:
 * expected-to-date = target × elapsed fraction.
 */
export function elapsedFraction(range: DateRange, now: Date = new Date()): number {
  const total = range.end.getTime() - range.start.getTime();
  if (total <= 0) return 1;
  const done = now.getTime() - range.start.getTime();
  return Math.min(1, Math.max(0, done / total));
}

/** Picks a sensible trend granularity for a range length. */
export function defaultGranularity(range: DateRange): Granularity {
  const days = (range.end.getTime() - range.start.getTime()) / 86_400_000;
  if (days <= 35) return 'day';
  if (days <= 120) return 'week';
  if (days <= 800) return 'month';
  return 'quarter';
}

/**
 * Start of the bucket containing `instant`, in `timezone`. Weeks honour
 * `weekStartsOn`; quarters honour the fiscal start month. Mirrors the SQL
 * bucketing in the metrics engine exactly.
 */
export function bucketStart(instant: Date, granularity: Granularity, options: CalendarOptions): Date {
  const z = new TZDate(instant.getTime(), options.timezone);
  switch (granularity) {
    case 'day':
      return plain(startOfDay(z));
    case 'week':
      return plain(startOfWeek(z, { weekStartsOn: options.weekStartsOn ?? 1 }));
    case 'month':
      return plain(startOfMonth(z));
    case 'quarter':
      return plain(startOfFiscalQuarter(z, options.fiscalYearStartMonth ?? 1));
  }
}

function nextBucket(start: Date, granularity: Granularity, timezone: string): Date {
  const z = new TZDate(start.getTime(), timezone);
  switch (granularity) {
    case 'day':
      return plain(addDays(z, 1));
    case 'week':
      return plain(addDays(z, 7));
    case 'month':
      return plain(addMonths(z, 1));
    case 'quarter':
      return plain(addMonths(z, 3));
  }
}

export interface Bucket {
  /** `YYYY-MM-DD` of the bucket start on the query clock. */
  key: string;
  start: Date;
  end: Date;
}

/** Every bucket overlapping `[range.start, range.end)`, in order. Capped at `max`. */
export function enumerateBuckets(
  range: DateRange,
  granularity: Granularity,
  options: CalendarOptions,
  max = 400,
): Bucket[] {
  const buckets: Bucket[] = [];
  let cursor = bucketStart(range.start, granularity, options);
  while (cursor.getTime() < range.end.getTime() && buckets.length < max) {
    const end = nextBucket(cursor, granularity, options.timezone);
    buckets.push({ key: zonedDayKey(cursor, options.timezone), start: cursor, end });
    cursor = end;
  }
  return buckets;
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

const ABBREVIATION_LOCALES = ['en-US', 'en-GB', 'en-IN', 'en-AU'];

/**
 * Short timezone abbreviation for `instant` in `timezone` — `IST`, `EST`,
 * `CET`, `AEDT` — falling back to the `GMT+5:30` offset form when no locale
 * knows a name for the zone.
 */
export function timezoneAbbreviation(instant: Date, timezone: string): string {
  let fallback = 'UTC';
  for (const locale of ABBREVIATION_LOCALES) {
    try {
      const part = new Intl.DateTimeFormat(locale, { timeZone: timezone, timeZoneName: 'short' })
        .formatToParts(instant)
        .find((p) => p.type === 'timeZoneName')?.value;
      if (!part) continue;
      if (!/^GMT[+-]/.test(part)) return part;
      fallback = part;
    } catch {
      return 'UTC';
    }
  }
  return fallback;
}

/** `Tue, 3 Dec 2026` in `timezone`. */
export function formatZonedDate(instant: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: safeZone(timezone),
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
    .format(instant)
    .replace(/^(\w+) /, '$1, ');
}

/** `10:00 AM` in `timezone`. */
export function formatZonedTime(instant: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: safeZone(timezone),
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(instant);
}

/** `Tue, 3 Dec 2026, 10:00 AM IST` — the format every outbound email uses. */
export function formatZonedDateTime(instant: Date, timezone: string): string {
  const zone = safeZone(timezone);
  return `${formatZonedDate(instant, zone)}, ${formatZonedTime(instant, zone)} ${timezoneAbbreviation(instant, zone)}`;
}

/** True when `timezone` is an IANA zone the runtime understands. */
export function isValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

/**
 * A real IANA zone, for fields that drive date rendering (users, candidates,
 * contacts) where a typo would silently shift every time shown. Tenant
 * settings keep the looser `timezoneSchema` so a legacy value cannot block
 * sign-in; their readers fall back to UTC instead.
 */
export const ianaTimezoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(isValidTimezone, 'Choose a valid timezone');

function safeZone(timezone: string | null | undefined): string {
  return timezone && isValidTimezone(timezone) ? timezone : 'UTC';
}

/**
 * Best-guess timezone for an ISO-3166 country (name or alpha-2), used when a
 * candidate or contact has no explicit timezone. Only single-zone or
 * overwhelmingly-one-zone countries are listed; anything else returns `null`
 * and the caller falls back to the tenant timezone.
 */
const COUNTRY_TIMEZONES: Record<string, string> = {
  in: 'Asia/Kolkata',
  india: 'Asia/Kolkata',
  gb: 'Europe/London',
  uk: 'Europe/London',
  'united kingdom': 'Europe/London',
  ie: 'Europe/Dublin',
  ireland: 'Europe/Dublin',
  de: 'Europe/Berlin',
  germany: 'Europe/Berlin',
  fr: 'Europe/Paris',
  france: 'Europe/Paris',
  nl: 'Europe/Amsterdam',
  netherlands: 'Europe/Amsterdam',
  es: 'Europe/Madrid',
  spain: 'Europe/Madrid',
  it: 'Europe/Rome',
  italy: 'Europe/Rome',
  pl: 'Europe/Warsaw',
  poland: 'Europe/Warsaw',
  se: 'Europe/Stockholm',
  sweden: 'Europe/Stockholm',
  ch: 'Europe/Zurich',
  switzerland: 'Europe/Zurich',
  ae: 'Asia/Dubai',
  'united arab emirates': 'Asia/Dubai',
  sg: 'Asia/Singapore',
  singapore: 'Asia/Singapore',
  jp: 'Asia/Tokyo',
  japan: 'Asia/Tokyo',
  ph: 'Asia/Manila',
  philippines: 'Asia/Manila',
  pk: 'Asia/Karachi',
  pakistan: 'Asia/Karachi',
  bd: 'Asia/Dhaka',
  bangladesh: 'Asia/Dhaka',
  lk: 'Asia/Colombo',
  'sri lanka': 'Asia/Colombo',
  nz: 'Pacific/Auckland',
  'new zealand': 'Pacific/Auckland',
  za: 'Africa/Johannesburg',
  'south africa': 'Africa/Johannesburg',
  il: 'Asia/Jerusalem',
  israel: 'Asia/Jerusalem',
};

export function timezoneForCountry(country: string | null | undefined): string | null {
  if (!country) return null;
  return COUNTRY_TIMEZONES[country.trim().toLowerCase()] ?? null;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}
