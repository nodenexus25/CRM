import { z } from 'zod';

import { idSchema, passwordSchema } from './common';

// ---------------------------------------------------------------------------
// Two-factor authentication (TOTP)
// ---------------------------------------------------------------------------

export const totpCodeSchema = z
  .string()
  .trim()
  .transform((value) => value.replace(/\s+/g, ''))
  .pipe(z.string().regex(/^\d{6}$/, 'Enter the 6-digit code from your authenticator app'));

/** `xxxx-xxxx-xx` style, case-insensitive; hyphens and spaces ignored. */
export const recoveryCodeSchema = z
  .string()
  .trim()
  .transform((value) => value.replace(/[\s-]+/g, '').toLowerCase())
  .pipe(z.string().regex(/^[a-z0-9]{10}$/, 'Enter one of your 10-character recovery codes'));

export interface TwoFactorStatus {
  enabled: boolean;
  enabledAt: string | null;
  recoveryCodesRemaining: number;
  /** True when the workspace requires 2FA for everyone. */
  required: boolean;
}

export interface TwoFactorEnrollment {
  /** Base32 secret, for manual entry. */
  secret: string;
  /** `otpauth://totp/…` — rendered as a QR code by the client. */
  otpauthUri: string;
}

export const twoFactorConfirmSchema = z.object({ code: totpCodeSchema });

export interface TwoFactorRecoveryCodes {
  /** Shown once; only hashes are stored. */
  recoveryCodes: string[];
}

export const twoFactorDisableSchema = z.object({
  password: z.string().min(1, 'Enter your password').max(128),
  code: totpCodeSchema,
});

/** Second step of a sign-in when the account has 2FA. */
export const loginTwoFactorSchema = z
  .object({
    challengeToken: z.string().trim().min(16).max(200),
    code: totpCodeSchema.optional(),
    recoveryCode: recoveryCodeSchema.optional(),
    rememberDevice: z.boolean().default(false),
  })
  .refine((value) => Boolean(value.code) !== Boolean(value.recoveryCode), {
    message: 'Enter a code from your app or a recovery code',
    path: ['code'],
  });
export type LoginTwoFactorRequest = z.infer<typeof loginTwoFactorSchema>;

/** Returned by `POST /auth/login` instead of a session when a second factor is needed. */
export interface LoginChallenge {
  twoFactorRequired: true;
  challengeToken: string;
  /** Seconds the challenge stays valid. */
  expiresIn: number;
}

// ---------------------------------------------------------------------------
// Sessions & trusted devices
// ---------------------------------------------------------------------------

export interface SessionItem {
  /** The session (refresh-token family) id. */
  id: string;
  current: boolean;
  userAgent: string | null;
  /** "Chrome on Windows" — parsed from the user agent. */
  device: string;
  ip: string | null;
  authMethod: string | null;
  startedAt: string;
  lastActiveAt: string;
  expiresAt: string;
}

export interface TrustedDeviceItem {
  id: string;
  label: string | null;
  ip: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
}

export const sessionIdParamSchema = z.object({ id: z.string().trim().min(1).max(64) });

// ---------------------------------------------------------------------------
// Workspace security policy
// ---------------------------------------------------------------------------

/** One IPv4/IPv6 address or CIDR block. */
export const ipRangeSchema = z
  .string()
  .trim()
  .max(64)
  .regex(/^[0-9a-fA-F:.]+(\/\d{1,3})?$/, 'Use an IP address or a CIDR block such as 203.0.113.0/24');

export const ssoProtocolSchema = z.enum(['SAML', 'OIDC']);
export type SsoProtocol = z.infer<typeof ssoProtocolSchema>;

export const samlConfigSchema = z.object({
  entityId: z.string().trim().max(500).default(''),
  ssoUrl: z.string().trim().url().max(1000).or(z.literal('')).default(''),
  /** PEM; public, not a secret. */
  certificate: z.string().trim().max(20_000).default(''),
});

export const oidcConfigSchema = z.object({
  issuer: z.string().trim().url().max(500).or(z.literal('')).default(''),
  clientId: z.string().trim().max(300).default(''),
  /** Write-only: sent to set or replace, never returned. */
  clientSecret: z.string().trim().max(500).optional(),
});

export const updateSecurityPolicySchema = z.object({
  require2fa: z.boolean().optional(),
  ipAllowlist: z.array(ipRangeSchema).max(100).optional(),
  passwordMinLength: z.number().int().min(10).max(128).optional(),
  passwordBreachCheck: z.boolean().optional(),
  passwordMaxAgeDays: z.number().int().min(30).max(730).nullable().optional(),
  sessionMaxAgeDays: z.number().int().min(1).max(90).nullable().optional(),
  ssoProtocol: ssoProtocolSchema.nullable().optional(),
  saml: samlConfigSchema.optional(),
  oidc: oidcConfigSchema.optional(),
  ssoEnforced: z.boolean().optional(),
  candidateRetentionMonths: z.number().int().min(6).max(240).nullable().optional(),
  /** null = keep as long as the plan allows. */
  auditRetentionDays: z.number().int().min(90).max(3650).nullable().optional(),
});
export type UpdateSecurityPolicyRequest = z.infer<typeof updateSecurityPolicySchema>;

export interface SecurityPolicyView {
  require2fa: boolean;
  ipAllowlist: string[];
  passwordMinLength: number;
  passwordBreachCheck: boolean;
  passwordMaxAgeDays: number | null;
  sessionMaxAgeDays: number | null;
  sso: {
    protocol: SsoProtocol | null;
    saml: { entityId: string; ssoUrl: string; certificate: string };
    oidc: { issuer: string; clientId: string; clientSecretSet: boolean };
    enforced: boolean;
    /** Our side of the connection, to paste into the identity provider. */
    serviceProvider: { entityId: string; acsUrl: string; redirectUri: string };
    /** False until the SAML/OIDC sign-in flow ships. */
    available: boolean;
  };
  candidateRetentionMonths: number | null;
  /** The workspace's choice; null = the plan's period. */
  auditRetentionDays: number | null;
  /** What the plan allows; the workspace can only shorten it. */
  planAuditRetentionDays: number;
  /** The caller's address, so the allowlist editor can warn before a lock-out. */
  yourIp: string | null;
  /** Members without 2FA, shown before turning `require2fa` on. */
  membersWithoutTwoFactor: number;
}

// ---------------------------------------------------------------------------
// Data rights: exports, erasure, workspace deletion
// ---------------------------------------------------------------------------

export const dataExportKindSchema = z.enum(['WORKSPACE', 'CANDIDATE']);
export type DataExportKind = z.infer<typeof dataExportKindSchema>;
export const dataExportStatusSchema = z.enum(['QUEUED', 'RUNNING', 'READY', 'FAILED', 'EXPIRED']);
export type DataExportStatus = z.infer<typeof dataExportStatusSchema>;

export interface DataExportItem {
  id: string;
  kind: DataExportKind;
  status: DataExportStatus;
  subjectId: string | null;
  sizeBytes: number | null;
  counts: Record<string, number>;
  error: string | null;
  requestedBy: string | null;
  createdAt: string;
  completedAt: string | null;
  expiresAt: string | null;
}

export const candidateEraseSchema = z.object({
  reason: z.string().trim().min(3, 'Say why (for the erasure record)').max(500),
  /** Type the candidate's full name to confirm. */
  confirmName: z.string().trim().min(1).max(200),
});
export type CandidateEraseRequest = z.infer<typeof candidateEraseSchema>;

export interface ErasureResult {
  candidateId: string;
  erasedAt: string;
  counts: Record<string, number>;
}

export interface ErasureRecordItem {
  id: string;
  candidateId: string;
  reason: string;
  source: string;
  requestedBy: string | null;
  counts: Record<string, number>;
  erasedAt: string;
}

export const workspaceDeletionSchema = z.object({
  /** Type the workspace name to confirm. */
  confirmName: z.string().trim().min(1).max(200),
  password: z.string().min(1, 'Enter your password').max(128),
  reason: z.string().trim().max(1000).optional(),
});
export type WorkspaceDeletionRequest = z.infer<typeof workspaceDeletionSchema>;

export interface WorkspaceDeletionStatus {
  pending: {
    id: string;
    requestedBy: string;
    scheduledFor: string;
    createdAt: string;
  } | null;
  coolingDays: number;
}

export interface DeletionCertificateView {
  number: string;
  tenantName: string;
  tenantSlug: string;
  requestedAt: string;
  requestedBy: string;
  executedAt: string;
  counts: Record<string, number>;
  retained: Record<string, unknown>;
  sha256: string;
}

export const auditExportQuerySchema = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

export const candidateIdParamSchema = z.object({ id: idSchema });

/** Password field used by every set-password form; length is then checked against the workspace policy. */
export const policyPasswordSchema = passwordSchema;
