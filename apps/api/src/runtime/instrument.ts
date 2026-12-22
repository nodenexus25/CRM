/**
 * Error reporting (Phase 5 / Module 6). Imported by `main.ts` straight after
 * `./env` and before Nest, so the SDK's OpenTelemetry-based instrumentation can
 * wrap `http`, Express, Prisma and ioredis as they load.
 *
 * Off unless `SENTRY_DSN` is set. Never sends request bodies, cookies or
 * headers that carry credentials, and scrubs the rest (`scrubEvent`).
 */
import * as Sentry from '@sentry/node';

import { scrubEvent } from './scrub';

const dsn = process.env.SENTRY_DSN?.trim();

if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || 'development',
    release: process.env.APP_VERSION || undefined,
    serverName: process.env.PROCESS_ROLE || 'all',
    // Performance traces are opt-in: 0 keeps errors only.
    tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE ?? 0),
    // Collect nothing personal: no user fields, cookies, bodies or query strings.
    dataCollection: { userInfo: false, cookies: false, httpBodies: [], urlQueryParams: false, httpHeaders: { request: { deny: ['authorization', 'cookie', 'x-csrf-token', 'x-webhook-secret', 'x-turnstile-token'] }, response: false } },
    beforeSend: (event) => scrubEvent(event),
    beforeSendTransaction: (event) => scrubEvent(event),
  });
  Sentry.setTag('process_role', process.env.PROCESS_ROLE || 'all');
}

export function reportError(error: unknown, context: Record<string, string | number | undefined> = {}): void {
  if (!Sentry.isInitialized()) return;
  Sentry.withScope((scope) => {
    for (const [key, value] of Object.entries(context)) if (value !== undefined) scope.setTag(key, String(value));
    Sentry.captureException(error);
  });
}

export async function flushErrors(timeoutMs = 2000): Promise<void> {
  if (Sentry.isInitialized()) await Sentry.flush(timeoutMs);
}
