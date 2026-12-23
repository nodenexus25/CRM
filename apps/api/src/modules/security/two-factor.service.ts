import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import type { TwoFactorEnrollment, TwoFactorRecoveryCodes, TwoFactorStatus } from '@talentflow/types';

import { AuditService } from '@/common/audit/audit.service';
import {
  ConflictError,
  ForbiddenError,
  InvalidCredentialsError,
  NotFoundError,
  TwoFactorInvalidError,
} from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { PasswordService } from '@/modules/auth/password.service';

import { decryptSecret, encryptSecret, sha256Hex } from './crypto.util';
import { SecurityPolicyService } from './security-policy.service';
import { SecurityNoticesService } from './security-notices.service';
import { generateRecoveryCodes, generateTotpSecret, normalizeRecoveryCode, otpauthUri, verifyTotp } from './totp';

interface StoredRecoveryCode {
  hash: string;
  usedAt: string | null;
}

/**
 * TOTP second factor (Phase 5 / Module 4).
 *
 * Enrolment is two-step: `begin` issues a secret (stored encrypted, not yet
 * active), `confirm` proves the authenticator app has it and only then turns
 * 2FA on and hands out ten single-use recovery codes, of which only hashes
 * are kept. Every accepted code advances `lastUsedStep`, so the same code
 * cannot be used twice.
 */
@Injectable()
export class TwoFactorService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly policies: SecurityPolicyService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly notices: SecurityNoticesService,
  ) {}

  private get key(): Buffer {
    return this.config.get('security', { infer: true }).encryptionKey;
  }

  async status(userId: string, tenantId: string): Promise<TwoFactorStatus> {
    const [row, policy] = await Promise.all([
      this.prisma.client.userTwoFactor.findFirst({ where: { userId } }),
      this.policies.get(tenantId),
    ]);
    const codes = (row?.recoveryCodes ?? []) as unknown as StoredRecoveryCode[];
    return {
      enabled: Boolean(row?.enabledAt),
      enabledAt: row?.enabledAt?.toISOString() ?? null,
      recoveryCodesRemaining: row?.enabledAt ? codes.filter((code) => !code.usedAt).length : 0,
      required: policy.require2fa,
    };
  }

  async begin(userId: string, tenantId: string, email: string): Promise<TwoFactorEnrollment> {
    const existing = await this.prisma.client.userTwoFactor.findFirst({ where: { userId } });
    if (existing?.enabledAt) {
      throw new ConflictError('Two-factor authentication is already on. Turn it off first to move it to a new device.');
    }
    const secret = generateTotpSecret();
    const secretEncrypted = encryptSecret(secret, this.key);
    await this.prisma.client.userTwoFactor.upsert({
      where: { userId },
      update: { secretEncrypted, enabledAt: null, recoveryCodes: [], lastUsedStep: null },
      create: { tenantId, userId, secretEncrypted },
    });
    const issuer = this.config.get('appName', { infer: true });
    return { secret, otpauthUri: otpauthUri(issuer, email, secret) };
  }

  async confirm(userId: string, code: string): Promise<TwoFactorRecoveryCodes> {
    const row = await this.prisma.client.userTwoFactor.findFirst({ where: { userId } });
    if (!row) throw new NotFoundError('Two-factor enrolment');
    if (row.enabledAt) throw new ConflictError('Two-factor authentication is already on.');

    const step = verifyTotp(decryptSecret(row.secretEncrypted, this.key), code, Date.now(), row.lastUsedStep);
    if (step === null) throw new TwoFactorInvalidError();

    const recoveryCodes = generateRecoveryCodes();
    await this.prisma.client.userTwoFactor.update({
      where: { userId },
      data: {
        enabledAt: new Date(),
        lastUsedStep: step,
        recoveryCodes: hashCodes(recoveryCodes) as unknown as Prisma.InputJsonValue,
      },
    });
    await this.audit.record({ action: 'UPDATE', entity: 'User', entityId: userId, description: 'Turned on two-factor authentication' });
    await this.notices.notify(userId, 'two_factor_on');
    return { recoveryCodes };
  }

  async regenerateRecoveryCodes(userId: string, code: string): Promise<TwoFactorRecoveryCodes> {
    const row = await this.requireEnabled(userId);
    const step = verifyTotp(decryptSecret(row.secretEncrypted, this.key), code, Date.now(), row.lastUsedStep);
    if (step === null) throw new TwoFactorInvalidError();
    const recoveryCodes = generateRecoveryCodes();
    await this.prisma.client.userTwoFactor.update({
      where: { userId },
      data: { lastUsedStep: step, recoveryCodes: hashCodes(recoveryCodes) as unknown as Prisma.InputJsonValue },
    });
    await this.audit.record({ action: 'UPDATE', entity: 'User', entityId: userId, description: 'Generated new 2FA recovery codes' });
    await this.notices.notify(userId, 'recovery_codes');
    return { recoveryCodes };
  }

  async disable(userId: string, tenantId: string, password: string, code: string): Promise<TwoFactorStatus> {
    const policy = await this.policies.get(tenantId);
    if (policy.require2fa) {
      throw new ForbiddenError('Your workspace requires two-factor authentication, so it cannot be turned off.');
    }
    const user = await this.prisma.client.user.findFirstOrThrow({ where: { id: userId }, select: { passwordHash: true } });
    if (!user.passwordHash || !(await this.passwords.verify(user.passwordHash, password))) {
      throw new InvalidCredentialsError('That password is not correct.');
    }
    const row = await this.requireEnabled(userId);
    if (verifyTotp(decryptSecret(row.secretEncrypted, this.key), code, Date.now(), row.lastUsedStep) === null) {
      throw new TwoFactorInvalidError();
    }
    await this.prisma.client.userTwoFactor.delete({ where: { userId } });
    await this.prisma.client.trustedDevice.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
    await this.audit.record({ action: 'UPDATE', entity: 'User', entityId: userId, description: 'Turned off two-factor authentication' });
    await this.notices.notify(userId, 'two_factor_off');
    return this.status(userId, tenantId);
  }

  /** An administrator removes a member's 2FA (lost phone, no recovery codes). */
  async resetForUser(targetUserId: string): Promise<void> {
    const actorId = requestContext.userId;
    if (actorId === targetUserId) {
      throw new ForbiddenError('Use your own security settings to change your two-factor authentication.');
    }
    const target = await this.prisma.client.user.findFirst({ where: { id: targetUserId, deletedAt: null }, select: { id: true } });
    if (!target) throw new NotFoundError('User', targetUserId);
    await this.prisma.client.userTwoFactor.deleteMany({ where: { userId: targetUserId } });
    await this.prisma.client.trustedDevice.updateMany({
      where: { userId: targetUserId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await this.audit.record({
      action: 'UPDATE',
      entity: 'User',
      entityId: targetUserId,
      description: 'Reset two-factor authentication for a member',
    });
    await this.notices.notify(targetUserId, 'two_factor_reset');
  }

  async isEnabled(userId: string): Promise<boolean> {
    const row = await this.prisma.client.userTwoFactor.findFirst({ where: { userId }, select: { enabledAt: true } });
    return Boolean(row?.enabledAt);
  }

  /**
   * Checks a sign-in's second factor: a TOTP code or one unused recovery
   * code (which is then burnt). Returns how it was satisfied.
   */
  async verifyForLogin(userId: string, input: { code?: string; recoveryCode?: string }): Promise<'totp' | 'recovery'> {
    const row = await this.requireEnabled(userId);
    if (input.code) {
      const step = verifyTotp(decryptSecret(row.secretEncrypted, this.key), input.code, Date.now(), row.lastUsedStep);
      if (step === null) throw new TwoFactorInvalidError();
      // Conditional update: two parallel requests with the same code cannot both win.
      const updated = await this.prisma.client.userTwoFactor.updateMany({
        where: { userId, OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: step } }] },
        data: { lastUsedStep: step },
      });
      if (updated.count === 0) throw new TwoFactorInvalidError();
      return 'totp';
    }

    const hash = sha256Hex(normalizeRecoveryCode(input.recoveryCode ?? ''));
    const codes = (row.recoveryCodes ?? []) as unknown as StoredRecoveryCode[];
    const match = codes.find((entry) => entry.hash === hash && !entry.usedAt);
    if (!match) throw new TwoFactorInvalidError('That recovery code is not valid or was already used.');
    match.usedAt = new Date().toISOString();
    await this.prisma.client.userTwoFactor.update({
      where: { userId },
      data: { recoveryCodes: codes as unknown as Prisma.InputJsonValue },
    });
    await this.audit.record({
      action: 'LOGIN',
      entity: 'User',
      entityId: userId,
      description: `Signed in with a recovery code (${codes.filter((entry) => !entry.usedAt).length} left)`,
    });
    return 'recovery';
  }

  private async requireEnabled(userId: string) {
    const row = await this.prisma.client.userTwoFactor.findFirst({ where: { userId } });
    if (!row?.enabledAt) throw new NotFoundError('Two-factor authentication');
    return row;
  }
}

function hashCodes(codes: string[]): StoredRecoveryCode[] {
  return codes.map((code) => ({ hash: sha256Hex(normalizeRecoveryCode(code)), usedAt: null }));
}
