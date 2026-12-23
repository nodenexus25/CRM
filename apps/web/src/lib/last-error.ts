'use client';

/**
 * The most recent failed API call in this tab, kept only in memory. "Report a
 * problem" attaches its request id so support can find the exact log line
 * (every API response carries `requestId`), without the user copying anything.
 * Only 5xx and unexpected 4xx count: a validation error is not a bug report.
 */
export interface LastApiFailure {
  requestId: string | undefined;
  status: number;
  code: string;
  path: string;
  at: string;
}

const IGNORED_STATUSES = new Set([401, 402, 409, 422, 429]);
let last: LastApiFailure | null = null;

export function rememberApiFailure(failure: Omit<LastApiFailure, 'at'>): void {
  if (IGNORED_STATUSES.has(failure.status) || failure.code === 'VALIDATION_FAILED') return;
  last = { ...failure, at: new Date().toISOString() };
}

/** The last failure, if it happened in the last 30 minutes. */
export function lastApiFailure(now = Date.now()): LastApiFailure | null {
  if (!last) return null;
  return now - Date.parse(last.at) <= 30 * 60_000 ? last : null;
}

export function clearApiFailure(): void {
  last = null;
}
