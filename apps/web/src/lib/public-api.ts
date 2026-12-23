import { env } from '@/lib/env';

/**
 * Server-side reads of the API's public endpoints (careers pages). Uses
 * `API_INTERNAL_URL` when the web server reaches the API on a private address,
 * and caches for a minute so a busy careers page does not hammer the API.
 */
export async function publicGet<T>(path: string, revalidate = 60): Promise<T | null> {
  const origin = (process.env.API_INTERNAL_URL || env.apiOrigin).replace(/\/+$/, '');
  const response = await fetch(`${origin}/${env.apiPrefix}${path}`, { next: { revalidate }, headers: { accept: 'application/json' } });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`The careers page could not be loaded (${response.status}).`);
  const body = (await response.json()) as { data?: T };
  return (body.data ?? null) as T | null;
}
