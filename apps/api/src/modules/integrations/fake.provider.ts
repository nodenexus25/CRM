import { randomUUID } from 'node:crypto';

import type { MailboxProvider as ProviderId } from '@talentflow/types';

import {
  ProviderError,
  type CalendarEventInput,
  type ConnectedAccount,
  type MailboxProvider,
  type MailPage,
  type OutgoingMail,
  type SentMail,
  type SyncedMessage,
  type TokenSet,
} from './mailbox-provider';

interface FakeAccount {
  messages: SyncedMessage[];
  sent: (OutgoingMail & SentMail)[];
  events: Map<string, CalendarEventInput>;
  revoked: boolean;
}

/**
 * In-memory mailboxes for development and tests (Phase 6 / Module 5). Never
 * used in production (`INTEGRATIONS_FAKE_ENABLED` is ignored there). Tests put
 * mail in with `deliver()` and read what was sent or written with `account()`.
 */
export class FakeMailboxStore {
  private readonly accounts = new Map<string, FakeAccount>();

  account(email: string): FakeAccount {
    const key = email.toLowerCase();
    let account = this.accounts.get(key);
    if (!account) {
      account = { messages: [], sent: [], events: new Map(), revoked: false };
      this.accounts.set(key, account);
    }
    return account;
  }

  deliver(email: string, message: Partial<SyncedMessage> & Pick<SyncedMessage, 'from' | 'subject'>): SyncedMessage {
    const full: SyncedMessage = {
      providerMessageId: message.providerMessageId ?? `fake-${randomUUID()}`,
      threadId: message.threadId ?? null,
      messageId: message.messageId ?? `<${randomUUID()}@fake.mail>`,
      inReplyTo: message.inReplyTo ?? null,
      to: message.to ?? [{ address: email.toLowerCase(), name: null }],
      cc: message.cc ?? [],
      text: message.text ?? null,
      html: message.html ?? null,
      date: message.date ?? new Date(),
      from: message.from,
      subject: message.subject,
    };
    this.account(email).messages.push(full);
    return full;
  }

  reset(): void {
    this.accounts.clear();
  }
}

export const fakeMailboxStore = new FakeMailboxStore();

const TOKEN_PREFIX = 'fake-token:';

function emailFromToken(token: string): string {
  if (!token.startsWith(TOKEN_PREFIX)) throw new ProviderError('Unknown fake token', { needsReconnect: true, status: 401 });
  return token.slice(TOKEN_PREFIX.length);
}

export class FakeMailboxProvider implements MailboxProvider {
  readonly mode = 'fake' as const;

  constructor(
    readonly id: ProviderId,
    private readonly store: FakeMailboxStore = fakeMailboxStore,
  ) {}

  /** Skips the consent screen: straight back to our callback with a code naming the account. */
  authorizeUrl(state: string, redirectUri: string, loginHint?: string): string {
    const code = `fake:${Buffer.from(loginHint ?? 'someone@example.test', 'utf8').toString('base64url')}`;
    return `${redirectUri}?${new URLSearchParams({ code, state }).toString()}`;
  }

  async exchangeCode(code: string): Promise<ConnectedAccount> {
    if (!code.startsWith('fake:')) throw new ProviderError('Invalid code');
    const email = Buffer.from(code.slice(5), 'base64url').toString('utf8').toLowerCase();
    this.store.account(email).revoked = false;
    return { ...this.tokens(email), emailAddress: email };
  }

  async refresh(refreshToken: string): Promise<TokenSet> {
    const email = emailFromToken(refreshToken);
    if (this.store.account(email).revoked) throw new ProviderError('Grant revoked', { needsReconnect: true, status: 400 });
    return this.tokens(email);
  }

  async listMessages(accessToken: string, cursor: string | null): Promise<MailPage> {
    const account = this.access(accessToken);
    const start = cursor ? Number(cursor) : 0;
    return { messages: account.messages.slice(start), cursor: String(account.messages.length) };
  }

  async sendMessage(accessToken: string, mail: OutgoingMail): Promise<SentMail> {
    const email = emailFromToken(accessToken);
    const account = this.access(accessToken);
    const sent: SentMail = { providerMessageId: `fake-sent-${randomUUID()}`, threadId: mail.threadId ?? `thread-${randomUUID()}` };
    account.sent.push({ ...mail, ...sent });
    // Like a real mailbox, the sent copy shows up in the next sync.
    account.messages.push({
      providerMessageId: sent.providerMessageId,
      threadId: sent.threadId,
      messageId: `<${randomUUID()}@fake.mail>`,
      inReplyTo: mail.inReplyTo,
      from: { address: email, name: mail.from.name },
      to: mail.to.map((address) => ({ address, name: null })),
      cc: mail.cc.map((address) => ({ address, name: null })),
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
      date: new Date(),
    });
    return sent;
  }

  async upsertEvent(accessToken: string, event: CalendarEventInput, externalId: string | null): Promise<string> {
    const account = this.access(accessToken);
    const id = externalId && account.events.has(externalId) ? externalId : `fake-event-${randomUUID()}`;
    account.events.set(id, event);
    return id;
  }

  async deleteEvent(accessToken: string, externalId: string): Promise<void> {
    this.access(accessToken).events.delete(externalId);
  }

  async revoke(token: string): Promise<void> {
    try {
      this.store.account(emailFromToken(token)).revoked = true;
    } catch {
      // ignore
    }
  }

  private access(accessToken: string): FakeAccount {
    const account = this.store.account(emailFromToken(accessToken));
    if (account.revoked) throw new ProviderError('Grant revoked', { needsReconnect: true, status: 401 });
    return account;
  }

  private tokens(email: string): TokenSet {
    return {
      accessToken: `${TOKEN_PREFIX}${email}`,
      refreshToken: `${TOKEN_PREFIX}${email}`,
      expiresAt: new Date(Date.now() + 3600_000),
      scopes: ['mail.read', 'mail.send', 'calendar.events'],
    };
  }
}
