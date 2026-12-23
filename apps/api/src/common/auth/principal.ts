import type { SessionRole } from '@talentflow/types';

/** Decoded access token. Kept deliberately small — no PII beyond identifiers. */
export interface AccessTokenPayload {
  /** User id. */
  sub: string;
  /** Tenant id the session was issued for. */
  tid: string;
  /** Refresh-token family id, used to revoke a whole session. */
  sid: string;
  /** True when the user holds the platform `SUPER_ADMIN` role. */
  sad?: boolean;
  /** True when a super admin is acting inside a tenant they do not belong to. */
  imp?: boolean;
  /** How the session signed in: `password`, `password+totp`, `admin:password+totp`… */
  amr?: string;
  iat?: number;
  exp?: number;
}

/** Decoded refresh token. */
export interface RefreshTokenPayload {
  sub: string;
  tid: string;
  /** Rotation family — every rotation keeps the same id. */
  fid: string;
  /** Id of this specific refresh token row. */
  jti: string;
  iat?: number;
  exp?: number;
}

/**
 * The authenticated principal attached to a request by `JwtAuthGuard` and
 * mirrored into the ambient request context.
 */
export interface AuthenticatedUser {
  id: string;
  tenantId: string;
  sessionId: string;
  /** How this session signed in (`amr`); `admin:` marks a platform sign-in. */
  authMethod?: string;
  email: string;
  firstName: string;
  lastName: string;
  isSuperAdmin: boolean;
  isImpersonating: boolean;
  roles: SessionRole[];
  permissions: readonly string[];
  /** Phase 5 / Module 4: what the security gate in `JwtAuthGuard` needs. */
  twoFactorEnabled?: boolean;
  /** When the password was last set (falls back to the account creation date). */
  passwordSetAt?: Date | null;
  /** Phase 6 / Module 4: the API key this request authenticated with, if any. */
  apiKey?: { id: string; scopes: string[] };
}

/** A super admin signed in through the platform sign-in (2FA): the only session that reaches platform routes. */
export function isPlatformSession(user: Pick<AuthenticatedUser, 'isSuperAdmin' | 'authMethod'> | undefined): boolean {
  return Boolean(user?.isSuperAdmin && user.authMethod?.startsWith('admin:'));
}
