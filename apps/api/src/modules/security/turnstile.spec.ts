import type { ConfigService } from '@nestjs/config';

import type { AppConfig } from '@/config/configuration';

import { TurnstileService } from './turnstile.service';

function service(secretKey: string | null) {
  const config = { get: () => ({ secretKey }) } as unknown as ConfigService<AppConfig, true>;
  return new TurnstileService(config);
}

describe('TurnstileService', () => {
  it('passes everything when no secret is configured', async () => {
    const turnstile = service(null);
    expect(turnstile.enabled).toBe(false);
    expect(await turnstile.verify(undefined)).toBe(true);
  });

  it('sends the secret, token and client IP, and trusts only success: true', async () => {
    const turnstile = service('s3cret');
    const calls: URLSearchParams[] = [];
    turnstile.fetcher = async (_url, init) => {
      calls.push(init.body);
      return { ok: true, json: async () => ({ success: init.body.get('response') === 'good' }) };
    };
    expect(await turnstile.verify('good', '203.0.113.9')).toBe(true);
    expect(await turnstile.verify('bad')).toBe(false);
    expect(calls[0]!.get('secret')).toBe('s3cret');
    expect(calls[0]!.get('remoteip')).toBe('203.0.113.9');
  });

  it('fails closed without a token, on HTTP errors and when Cloudflare is unreachable', async () => {
    const turnstile = service('s3cret');
    turnstile.fetcher = async () => ({ ok: false, json: async () => ({}) });
    expect(await turnstile.verify(undefined)).toBe(false);
    expect(await turnstile.verify('x'.repeat(3000))).toBe(false);
    expect(await turnstile.verify('token')).toBe(false);
    turnstile.fetcher = async () => {
      throw new Error('ECONNRESET');
    };
    expect(await turnstile.verify('token')).toBe(false);
  });
});
