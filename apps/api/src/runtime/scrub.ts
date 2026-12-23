/**
 * What may leave the process in logs and error reports. Shared by the JSON
 * logger (`LOG_REDACT_PATHS`) and Sentry (`scrubEvent`), so both drop the same
 * things: credentials, cookies, CSRF and webhook secrets, and anything named
 * like a password, token or secret; emails and long digit runs (cards, phone
 * numbers) inside free text are masked.
 */

const SENSITIVE_KEY = /pass(word)?|secret|token|authorization|cookie|csrf|api[-_]?key|signature|otp|recovery|code$/i;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const DIGITS = /\b\d(?:[ -]?\d){11,18}\b/g;
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;

/** pino `redact` paths (one level of wildcard is all pino supports). */
export const LOG_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-csrf-token"]',
  'req.headers["x-turnstile-token"]',
  'req.headers["x-api-key"]',
  'req.headers["x-portal-token"]',
  'req.headers["x-webhook-secret"]',
  'req.headers["x-razorpay-signature"]',
  'req.headers["stripe-signature"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.newPassword',
  '*.currentPassword',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.secret',
  '*.code',
  '*.recoveryCode',
];

export function scrubText(text: string): string {
  return text.replace(BEARER, '$1 [redacted]').replace(EMAIL, '[email]').replace(DIGITS, '[number]');
}

export function scrubValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[truncated]';
  if (typeof value === 'string') return scrubText(value);
  if (Array.isArray(value)) return value.map((item) => scrubValue(item, depth + 1));
  if (value && typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      output[key] = SENSITIVE_KEY.test(key) ? '[redacted]' : scrubValue(inner, depth + 1);
    }
    return output;
  }
  return value;
}

interface EventLike {
  request?: { headers?: Record<string, unknown>; cookies?: unknown; data?: unknown; query_string?: unknown; url?: string };
  user?: unknown;
  message?: string;
  exception?: { values?: Array<{ value?: string }> };
  extra?: Record<string, unknown>;
  breadcrumbs?: Array<{ message?: string; data?: Record<string, unknown> }>;
}

/** Sentry `beforeSend`: no bodies, cookies or credentials; PII-looking text masked. */
export function scrubEvent<T extends EventLike>(event: T): T {
  if (event.request) {
    delete event.request.cookies;
    delete event.request.data;
    delete event.request.query_string;
    if (event.request.headers) event.request.headers = scrubValue(event.request.headers) as Record<string, unknown>;
    if (event.request.url) event.request.url = event.request.url.split('?')[0];
  }
  // Only the opaque ids; never an email or name.
  if (event.user && typeof event.user === 'object') {
    const { id } = event.user as { id?: unknown };
    event.user = id ? { id } : undefined;
  }
  if (event.message) event.message = scrubText(event.message);
  for (const item of event.exception?.values ?? []) if (item.value) item.value = scrubText(item.value);
  if (event.extra) event.extra = scrubValue(event.extra) as Record<string, unknown>;
  for (const crumb of event.breadcrumbs ?? []) {
    if (crumb.message) crumb.message = scrubText(crumb.message);
    if (crumb.data) crumb.data = scrubValue(crumb.data) as Record<string, unknown>;
  }
  return event;
}
