import { createHmac, randomBytes } from 'node:crypto';

import type { MailboxProvider } from '@talentflow/types';

import { constantTimeEqual } from '@/modules/security/crypto.util';

/**
 * The OAuth `state` parameter (Phase 6 / Module 5): who started the connect
 * flow, for which provider, until when — HMAC-signed with the platform key.
 * The callback trusts nothing else, so an attacker cannot attach their own
 * mailbox to someone else's account (they cannot mint a state for that user),
 * and a state is useless after ten minutes.
 */

export interface OAuthState {
  tenantId: string;
  userId: string;
  provider: MailboxProvider;
  nonce: string;
  expiresAt: number;
}

const TTL_MS = 10 * 60_000;

function mac(payload: string, key: Buffer): string {
  return createHmac('sha256', key).update(`oauth-state:${payload}`).digest('base64url');
}

export function signOAuthState(input: Omit<OAuthState, 'nonce' | 'expiresAt'>, key: Buffer, now = Date.now()): string {
  const state: OAuthState = { ...input, nonce: randomBytes(12).toString('base64url'), expiresAt: now + TTL_MS };
  const payload = Buffer.from(JSON.stringify(state), 'utf8').toString('base64url');
  return `${payload}.${mac(payload, key)}`;
}

export function verifyOAuthState(token: string, key: Buffer, now = Date.now()): OAuthState | null {
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra !== undefined) return null;
  if (!constantTimeEqual(signature, mac(payload, key))) return null;
  try {
    const state = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as OAuthState;
    if (typeof state.expiresAt !== 'number' || state.expiresAt < now) return null;
    if (!state.tenantId || !state.userId || (state.provider !== 'GOOGLE' && state.provider !== 'MICROSOFT')) return null;
    return state;
  } catch {
    return null;
  }
}
