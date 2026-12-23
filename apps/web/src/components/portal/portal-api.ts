import { PORTAL_TOKEN_HEADER } from '@talentflow/types';

import { api } from '@/lib/api-client';

/** Where the portal keeps its link token for this tab (never in a cookie, never in the URL after load). */
export const PORTAL_TOKEN_KEY = 'tf_portal_token';

/** The API client with the portal token attached; no session refresh, no CSRF. */
export function portalApi(token: string) {
  const options = { headers: { [PORTAL_TOKEN_HEADER]: token }, skipAuthRetry: true };
  return {
    get: <T>(path: string) => api.get<T>(`/public/portal${path}`, options),
    post: <T>(path: string, body?: unknown) => api.post<T>(`/public/portal${path}`, body ?? {}, options),
    patch: <T>(path: string, body: unknown) => api.patch<T>(`/public/portal${path}`, body, options),
  };
}

export type PortalApi = ReturnType<typeof portalApi>;

export function formatWhen(value: string, timeZone?: string): string {
  try {
    return new Date(value).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone, timeZoneName: timeZone ? 'short' : undefined });
  } catch {
    return new Date(value).toLocaleString();
  }
}
