import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { AppConfig } from '@/config/configuration';

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TIMEOUT_MS = 5000;

export type TurnstileFetch = (url: string, init: { method: string; body: URLSearchParams; signal: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/**
 * Cloudflare Turnstile (Phase 5 / Module 6): the bot check on signup, password
 * reset requests and the demo form. Off (always passes) when
 * `TURNSTILE_SECRET_KEY` is unset, as in development and tests. When it is on,
 * a missing or refused token fails, and so does an unreachable Cloudflare: these
 * forms are abuse targets, so the check fails closed.
 */
@Injectable()
export class TurnstileService {
  private readonly logger = new Logger(TurnstileService.name);
  private readonly secret: string | null;
  /** Replaced in unit tests. */
  fetcher: TurnstileFetch = (url, init) => fetch(url, init);

  constructor(config: ConfigService<AppConfig, true>) {
    this.secret = config.get('turnstile', { infer: true }).secretKey;
  }

  get enabled(): boolean {
    return Boolean(this.secret);
  }

  async verify(token: string | undefined, remoteIp?: string): Promise<boolean> {
    if (!this.secret) return true;
    if (!token || token.length > 2048) return false;
    const body = new URLSearchParams({ secret: this.secret, response: token });
    if (remoteIp) body.set('remoteip', remoteIp);
    try {
      const response = await this.fetcher(SITEVERIFY_URL, { method: 'POST', body, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!response.ok) return false;
      const result = (await response.json()) as { success?: boolean; 'error-codes'?: string[] };
      if (!result.success) this.logger.warn(`Turnstile refused a token: ${(result['error-codes'] ?? []).join(', ') || 'no reason'}`);
      return result.success === true;
    } catch (error) {
      this.logger.warn(`Turnstile unreachable: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }
}
