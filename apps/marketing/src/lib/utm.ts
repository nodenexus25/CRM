/**
 * First-touch campaign parameters. Captured on whichever page a visitor lands
 * on and kept for the visit (sessionStorage, not a cookie), so a demo request
 * made three pages later still says which campaign it came from.
 */
const KEY = 'tf_utm';
const FIELDS = ['source', 'medium', 'campaign', 'term', 'content'] as const;

export type Utm = Partial<Record<(typeof FIELDS)[number], string>>;

export function captureUtm(): void {
  try {
    if (window.sessionStorage.getItem(KEY)) return;
    const params = new URLSearchParams(window.location.search);
    const utm: Utm = {};
    for (const field of FIELDS) {
      const value = params.get(`utm_${field}`)?.trim();
      if (value) utm[field] = value.slice(0, 120);
    }
    if (!utm.source && document.referrer) {
      const referrer = new URL(document.referrer);
      if (referrer.host !== window.location.host) utm.source = referrer.host.slice(0, 120);
    }
    if (Object.keys(utm).length) window.sessionStorage.setItem(KEY, JSON.stringify(utm));
  } catch {
    // Storage blocked: nothing to remember.
  }
}

export function readUtm(): Utm | undefined {
  try {
    const stored = window.sessionStorage.getItem(KEY);
    if (stored) return JSON.parse(stored) as Utm;
  } catch {
    // fall through
  }
  captureUtm();
  try {
    const stored = window.sessionStorage.getItem(KEY);
    return stored ? (JSON.parse(stored) as Utm) : undefined;
  } catch {
    return undefined;
  }
}
