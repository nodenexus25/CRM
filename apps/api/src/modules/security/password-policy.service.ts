import { createHash } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { PasswordBreachedError, ValidationError } from '@/common/errors/domain-errors';
import type { AppConfig } from '@/config/configuration';

import { SecurityPolicyService } from './security-policy.service';

export interface PasswordContext {
  tenantId?: string | null;
  email?: string | null;
  names?: (string | null | undefined)[];
}

/**
 * Password rules beyond the shared schema (10+ chars, mixed case, a digit):
 * the workspace's minimum length, no personal details, and — unless the
 * workspace turns it off — a Have I Been Pwned range check.
 *
 * The HIBP check is k-anonymous: only the first five hex characters of the
 * password's SHA-1 leave the server (`Add-Padding` hides the response size),
 * and the API is never sent the password or its full hash. If the service is
 * slow or down the check is skipped rather than blocking every sign-up.
 */
@Injectable()
export class PasswordPolicyService {
  private readonly logger = new Logger(PasswordPolicyService.name);

  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly policies: SecurityPolicyService,
  ) {}

  async assertAcceptable(password: string, context: PasswordContext = {}): Promise<void> {
    const policy = context.tenantId ? await this.policies.get(context.tenantId) : null;
    const minLength = policy?.passwordMinLength ?? 10;
    if (password.length < minLength) {
      throw new ValidationError(`Your workspace requires at least ${minLength} characters.`, [
        { path: 'password', message: `Use at least ${minLength} characters`, code: 'too_short' },
      ]);
    }

    const lowered = password.toLowerCase();
    const personal = [context.email?.split('@')[0], ...(context.names ?? [])]
      .map((value) => value?.trim().toLowerCase())
      .filter((value): value is string => Boolean(value && value.length >= 4));
    if (personal.some((value) => lowered.includes(value))) {
      throw new ValidationError('Do not use your name or email in your password.', [
        { path: 'password', message: 'Do not include your name or email', code: 'personal' },
      ]);
    }

    if (policy && !policy.passwordBreachCheck) return;
    const count = await this.breachCount(password);
    if (count > 0) throw new PasswordBreachedError(count);
  }

  /** Times the password appears in the HIBP corpus; 0 when unknown or the check is off. */
  async breachCount(password: string): Promise<number> {
    const security = this.config.get('security', { infer: true });
    if (!security.hibpEnabled) return 0;
    return pwnedCount(password, { timeoutMs: security.hibpTimeoutMs }).catch((error: unknown) => {
      this.logger.warn(`HIBP range check skipped: ${error instanceof Error ? error.message : String(error)}`);
      return 0;
    });
  }
}

/** Exported for the unit test, which stubs `fetchImpl`. */
export async function pwnedCount(
  password: string,
  options: { timeoutMs: number; fetchImpl?: typeof fetch },
): Promise<number> {
  const sha1 = createHash('sha1').update(password).digest('hex').toUpperCase();
  const prefix = sha1.slice(0, 5);
  const suffix = sha1.slice(5);
  const response = await (options.fetchImpl ?? fetch)(`https://api.pwnedpasswords.com/range/${prefix}`, {
    headers: { 'Add-Padding': 'true', 'User-Agent': 'TalentFlow-password-check' },
    signal: AbortSignal.timeout(options.timeoutMs),
  });
  if (!response.ok) throw new Error(`HIBP answered ${response.status}`);
  const body = await response.text();
  for (const line of body.split('\n')) {
    const [hashSuffix, countText] = line.trim().split(':');
    if (hashSuffix === suffix) return Number(countText) || 0;
  }
  return 0;
}
