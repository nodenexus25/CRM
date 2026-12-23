import type { MailboxProvider as ProviderId } from '@talentflow/types';

/**
 * The contract every mailbox and calendar provider implements (Phase 6 /
 * Module 5): Google (Gmail + Google Calendar), Microsoft (Graph: Outlook mail +
 * calendar), and a fake for development and tests.
 */

export interface TokenSet {
  accessToken: string;
  /** Not every refresh returns a new refresh token; keep the old one then. */
  refreshToken: string | null;
  expiresAt: Date;
  scopes: string[];
}

export interface ConnectedAccount extends TokenSet {
  emailAddress: string;
}

export interface MailAddress {
  address: string;
  name: string | null;
}

export interface SyncedMessage {
  providerMessageId: string;
  threadId: string | null;
  /** RFC 5322 `Message-ID`, for threading. */
  messageId: string | null;
  inReplyTo: string | null;
  from: MailAddress | null;
  to: MailAddress[];
  cc: MailAddress[];
  subject: string;
  text: string | null;
  html: string | null;
  date: Date;
}

export interface MailPage {
  messages: SyncedMessage[];
  /** Where the next sync starts. */
  cursor: string | null;
}

export interface OutgoingMail {
  from: MailAddress;
  to: string[];
  cc: string[];
  bcc: string[];
  replyTo: string | null;
  subject: string;
  text: string;
  html: string | null;
  headers: Record<string, string>;
  inReplyTo: string | null;
  threadId: string | null;
}

export interface SentMail {
  providerMessageId: string;
  threadId: string | null;
}

export interface CalendarEventInput {
  title: string;
  description: string;
  start: Date;
  end: Date;
  timezone: string;
  location: string | null;
  meetingUrl: string | null;
  attendees: MailAddress[];
}

/** `retryable`: try again later. `needsReconnect`: the grant is gone; ask the user to connect again. */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly options: { retryable?: boolean; needsReconnect?: boolean; status?: number } = {},
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export interface MailboxProvider {
  readonly id: ProviderId;
  readonly mode: 'live' | 'fake';
  authorizeUrl(state: string, redirectUri: string, loginHint?: string): string;
  exchangeCode(code: string, redirectUri: string): Promise<ConnectedAccount>;
  refresh(refreshToken: string): Promise<TokenSet>;
  /** New messages since `cursor` (null = first sync: recent mail only). */
  listMessages(accessToken: string, cursor: string | null): Promise<MailPage>;
  sendMessage(accessToken: string, mail: OutgoingMail): Promise<SentMail>;
  /** Creates the event, or updates it when `externalId` is given. Returns its id. */
  upsertEvent(accessToken: string, event: CalendarEventInput, externalId: string | null): Promise<string>;
  /** A missing event counts as deleted. */
  deleteEvent(accessToken: string, externalId: string): Promise<void>;
  /** Best effort: tells the provider to forget the grant. */
  revoke(token: string): Promise<void>;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** Shared HTTP error mapping: 401 = reconnect, 429 / 5xx / network = retry, other 4xx = final. */
export async function providerFetch(fetcher: FetchLike, url: string, init: RequestInit, what: string): Promise<Response> {
  let response: Response;
  try {
    response = await fetcher(url, { ...init, signal: init.signal ?? AbortSignal.timeout(20_000) });
  } catch (error) {
    throw new ProviderError(`${what}: ${error instanceof Error ? error.message : String(error)}`, { retryable: true });
  }
  if (response.ok) return response;
  const detail = (await response.text().catch(() => '')).slice(0, 300);
  if (response.status === 401 || (response.status === 400 && /invalid_grant/.test(detail))) {
    throw new ProviderError(`${what}: access was revoked or expired`, { needsReconnect: true, status: response.status });
  }
  const retryable = response.status === 429 || response.status >= 500;
  throw new ProviderError(`${what}: ${response.status} ${detail}`.trim(), { retryable, status: response.status });
}
