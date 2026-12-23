import {
  ProviderError,
  providerFetch,
  type CalendarEventInput,
  type ConnectedAccount,
  type FetchLike,
  type MailboxProvider,
  type MailPage,
  type OutgoingMail,
  type SentMail,
  type SyncedMessage,
  type TokenSet,
} from './mailbox-provider';
import { buildRawMessage, decodeHeader, htmlToText, parseAddressList } from './mime';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const CALENDAR = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';

/** The narrowest scopes that do the job: read mail, send mail, write calendar events. */
export const GOOGLE_SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/calendar.events',
];

/** First sync looks back this far. */
const FIRST_SYNC_QUERY = 'newer_than:7d';
const PAGE_SIZE = 50;

interface GmailPart {
  mimeType?: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string };
  parts?: GmailPart[];
}

interface GmailMessage {
  id: string;
  threadId?: string;
  internalDate?: string;
  payload?: GmailPart;
}

/**
 * Gmail + Google Calendar over their REST APIs (Phase 6 / Module 5), marked
 * `[ext]`: request shapes follow Google's published API reference and are
 * covered by stub-fetch tests, not yet by a live Google project.
 */
export class GoogleMailboxProvider implements MailboxProvider {
  readonly id = 'GOOGLE' as const;
  readonly mode = 'live' as const;

  constructor(
    private readonly credentials: { clientId: string; clientSecret: string },
    private readonly fetcher: FetchLike = fetch,
  ) {}

  authorizeUrl(state: string, redirectUri: string, loginHint?: string): string {
    const params = new URLSearchParams({
      client_id: this.credentials.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: GOOGLE_SCOPES.join(' '),
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      state,
    });
    if (loginHint) params.set('login_hint', loginHint);
    return `${AUTH_URL}?${params.toString()}`;
  }

  async exchangeCode(code: string, redirectUri: string): Promise<ConnectedAccount> {
    const tokens = await this.token({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });
    const profile = await this.json<{ emailAddress: string }>(`${GMAIL}/profile`, tokens.accessToken, {}, 'Gmail profile');
    return { ...tokens, emailAddress: profile.emailAddress.toLowerCase() };
  }

  refresh(refreshToken: string): Promise<TokenSet> {
    return this.token({ grant_type: 'refresh_token', refresh_token: refreshToken });
  }

  async listMessages(accessToken: string, cursor: string | null): Promise<MailPage> {
    let ids: string[] = [];
    let next: string | null = cursor;
    if (cursor) {
      try {
        const history = await this.json<{ historyId?: string; history?: { messagesAdded?: { message: { id: string } }[] }[] }>(
          `${GMAIL}/history?${new URLSearchParams({ startHistoryId: cursor, historyTypes: 'messageAdded', maxResults: '500' })}`,
          accessToken,
          {},
          'Gmail history',
        );
        ids = (history.history ?? []).flatMap((entry) => (entry.messagesAdded ?? []).map((added) => added.message.id));
        next = history.historyId ?? cursor;
      } catch (error) {
        // A history id older than about a week is gone (404): start again from recent mail.
        if (!(error instanceof ProviderError && error.options.status === 404)) throw error;
        return this.listMessages(accessToken, null);
      }
    } else {
      const profile = await this.json<{ historyId: string }>(`${GMAIL}/profile`, accessToken, {}, 'Gmail profile');
      const list = await this.json<{ messages?: { id: string }[] }>(
        `${GMAIL}/messages?${new URLSearchParams({ q: FIRST_SYNC_QUERY, maxResults: String(PAGE_SIZE) })}`,
        accessToken,
        {},
        'Gmail messages',
      );
      ids = (list.messages ?? []).map((message) => message.id);
      next = profile.historyId;
    }

    const messages: SyncedMessage[] = [];
    for (const id of [...new Set(ids)].slice(0, 500)) {
      try {
        const message = await this.json<GmailMessage>(`${GMAIL}/messages/${encodeURIComponent(id)}?format=full`, accessToken, {}, 'Gmail message');
        messages.push(parseGmailMessage(message));
      } catch (error) {
        // Deleted between the list and the fetch.
        if (error instanceof ProviderError && error.options.status === 404) continue;
        throw error;
      }
    }
    return { messages, cursor: next };
  }

  async sendMessage(accessToken: string, mail: OutgoingMail): Promise<SentMail> {
    const raw = Buffer.from(buildRawMessage(mail), 'utf8').toString('base64url');
    const sent = await this.json<{ id: string; threadId?: string }>(
      `${GMAIL}/messages/send`,
      accessToken,
      { method: 'POST', body: JSON.stringify({ raw, ...(mail.threadId ? { threadId: mail.threadId } : {}) }) },
      'Gmail send',
    );
    return { providerMessageId: sent.id, threadId: sent.threadId ?? null };
  }

  async upsertEvent(accessToken: string, event: CalendarEventInput, externalId: string | null): Promise<string> {
    const body = JSON.stringify({
      summary: event.title,
      description: event.description,
      location: event.location ?? event.meetingUrl ?? undefined,
      start: { dateTime: event.start.toISOString(), timeZone: event.timezone },
      end: { dateTime: event.end.toISOString(), timeZone: event.timezone },
      source: event.meetingUrl ? { title: 'Meeting link', url: event.meetingUrl } : undefined,
      reminders: { useDefault: true },
    });
    const url = externalId ? `${CALENDAR}/${encodeURIComponent(externalId)}?sendUpdates=none` : `${CALENDAR}?sendUpdates=none`;
    try {
      const saved = await this.json<{ id: string }>(url, accessToken, { method: externalId ? 'PATCH' : 'POST', body }, 'Google Calendar');
      return saved.id;
    } catch (error) {
      // Deleted in the calendar by the user: write it again.
      if (externalId && error instanceof ProviderError && (error.options.status === 404 || error.options.status === 410)) {
        return this.upsertEvent(accessToken, event, null);
      }
      throw error;
    }
  }

  async deleteEvent(accessToken: string, externalId: string): Promise<void> {
    try {
      await providerFetch(
        this.fetcher,
        `${CALENDAR}/${encodeURIComponent(externalId)}?sendUpdates=none`,
        { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } },
        'Google Calendar delete',
      );
    } catch (error) {
      if (error instanceof ProviderError && (error.options.status === 404 || error.options.status === 410)) return;
      throw error;
    }
  }

  async revoke(token: string): Promise<void> {
    await this.fetcher(`${REVOKE_URL}?${new URLSearchParams({ token })}`, { method: 'POST' }).catch(() => undefined);
  }

  private async token(params: Record<string, string>): Promise<TokenSet> {
    const response = await providerFetch(
      this.fetcher,
      TOKEN_URL,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: this.credentials.clientId, client_secret: this.credentials.clientSecret, ...params }).toString(),
      },
      'Google token',
    );
    const data = (await response.json()) as { access_token: string; refresh_token?: string; expires_in?: number; scope?: string };
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? null,
      expiresAt: new Date(Date.now() + (data.expires_in ?? 3600) * 1000),
      scopes: (data.scope ?? '').split(' ').filter(Boolean),
    };
  }

  private async json<T>(url: string, accessToken: string, init: RequestInit, what: string): Promise<T> {
    const response = await providerFetch(
      this.fetcher,
      url,
      { ...init, headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', ...(init.headers as Record<string, string>) } },
      what,
    );
    return (await response.json()) as T;
  }
}

function decodeBody(data: string | undefined): string | null {
  return data ? Buffer.from(data, 'base64url').toString('utf8') : null;
}

function findPart(part: GmailPart | undefined, mimeType: string): string | null {
  if (!part) return null;
  if (part.mimeType === mimeType && part.body?.data) return decodeBody(part.body.data);
  for (const child of part.parts ?? []) {
    const found = findPart(child, mimeType);
    if (found !== null) return found;
  }
  return null;
}

export function parseGmailMessage(message: GmailMessage): SyncedMessage {
  const headers = new Map((message.payload?.headers ?? []).map((header) => [header.name.toLowerCase(), header.value]));
  const html = findPart(message.payload, 'text/html');
  const text = findPart(message.payload, 'text/plain') ?? (html ? htmlToText(html) : null);
  const date = message.internalDate ? new Date(Number(message.internalDate)) : new Date(headers.get('date') ?? Date.now());
  return {
    providerMessageId: message.id,
    threadId: message.threadId ?? null,
    messageId: headers.get('message-id') ?? null,
    inReplyTo: headers.get('in-reply-to') ?? null,
    from: parseAddressList(headers.get('from'))[0] ?? null,
    to: parseAddressList(headers.get('to')),
    cc: parseAddressList(headers.get('cc')),
    subject: decodeHeader(headers.get('subject') ?? '(no subject)'),
    text,
    html,
    date: Number.isNaN(date.getTime()) ? new Date() : date,
  };
}
