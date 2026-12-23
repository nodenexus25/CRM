import {
  ProviderError,
  providerFetch,
  type CalendarEventInput,
  type ConnectedAccount,
  type FetchLike,
  type MailAddress,
  type MailboxProvider,
  type MailPage,
  type OutgoingMail,
  type SentMail,
  type SyncedMessage,
  type TokenSet,
} from './mailbox-provider';
import { htmlToText } from './mime';

const GRAPH = 'https://graph.microsoft.com/v1.0';

export const MICROSOFT_SCOPES = ['openid', 'email', 'offline_access', 'User.Read', 'Mail.Read', 'Mail.Send', 'Calendars.ReadWrite'];

const PAGE_SIZE = 50;
const FIRST_SYNC_DAYS = 7;
/** Immutable ids keep a message's id stable when it moves folders (Drafts → Sent Items). */
const IMMUTABLE_IDS = { Prefer: 'IdType="ImmutableId"' };

interface GraphRecipient {
  emailAddress?: { name?: string; address?: string };
}

interface GraphMessage {
  id: string;
  conversationId?: string;
  internetMessageId?: string;
  subject?: string;
  from?: GraphRecipient;
  toRecipients?: GraphRecipient[];
  ccRecipients?: GraphRecipient[];
  receivedDateTime?: string;
  sentDateTime?: string;
  body?: { contentType?: string; content?: string };
}

/**
 * Outlook mail and calendar over Microsoft Graph (Phase 6 / Module 5), marked
 * `[ext]` like the Google adapter. Sync reads every folder by received time
 * (the cursor is the last received timestamp), so sent mail is picked up too.
 */
export class MicrosoftMailboxProvider implements MailboxProvider {
  readonly id = 'MICROSOFT' as const;
  readonly mode = 'live' as const;

  constructor(
    private readonly credentials: { clientId: string; clientSecret: string; tenant: string },
    private readonly fetcher: FetchLike = fetch,
  ) {}

  private get authority(): string {
    return `https://login.microsoftonline.com/${encodeURIComponent(this.credentials.tenant)}/oauth2/v2.0`;
  }

  authorizeUrl(state: string, redirectUri: string, loginHint?: string): string {
    const params = new URLSearchParams({
      client_id: this.credentials.clientId,
      response_type: 'code',
      redirect_uri: redirectUri,
      response_mode: 'query',
      scope: MICROSOFT_SCOPES.join(' '),
      prompt: 'select_account',
      state,
    });
    if (loginHint) params.set('login_hint', loginHint);
    return `${this.authority}/authorize?${params.toString()}`;
  }

  async exchangeCode(code: string, redirectUri: string): Promise<ConnectedAccount> {
    const tokens = await this.token({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });
    const me = await this.json<{ mail?: string | null; userPrincipalName?: string }>(`${GRAPH}/me?$select=mail,userPrincipalName`, tokens.accessToken, {}, 'Graph profile');
    const email = (me.mail ?? me.userPrincipalName ?? '').toLowerCase();
    if (!email.includes('@')) throw new ProviderError('This Microsoft account has no mailbox address.');
    return { ...tokens, emailAddress: email };
  }

  refresh(refreshToken: string): Promise<TokenSet> {
    return this.token({ grant_type: 'refresh_token', refresh_token: refreshToken });
  }

  async listMessages(accessToken: string, cursor: string | null): Promise<MailPage> {
    const since = cursor ?? new Date(Date.now() - FIRST_SYNC_DAYS * 86_400_000).toISOString();
    const params = new URLSearchParams({
      $filter: `receivedDateTime gt ${since}`,
      $orderby: 'receivedDateTime asc',
      $top: String(PAGE_SIZE),
      $select: 'id,conversationId,internetMessageId,subject,from,toRecipients,ccRecipients,receivedDateTime,sentDateTime,body',
    });
    const messages: SyncedMessage[] = [];
    let url: string | null = `${GRAPH}/me/messages?${params.toString()}`;
    let pages = 0;
    while (url && pages < 10) {
      const page: { value?: GraphMessage[]; '@odata.nextLink'?: string } = await this.json(url, accessToken, { headers: IMMUTABLE_IDS }, 'Graph messages');
      messages.push(...(page.value ?? []).map(parseGraphMessage));
      url = page['@odata.nextLink'] ?? null;
      pages += 1;
    }
    const last = messages.at(-1);
    return { messages, cursor: last ? last.date.toISOString() : since };
  }

  /** Draft then send, so the message has an id (and an RFC Message-ID) we can recognise when it syncs back. */
  async sendMessage(accessToken: string, mail: OutgoingMail): Promise<SentMail> {
    const recipients = (addresses: string[]) => addresses.map((address) => ({ emailAddress: { address } }));
    const headers = Object.entries(mail.headers)
      .filter(([name]) => /^X-/i.test(name))
      .map(([name, value]) => ({ name, value }));
    const draft = await this.json<{ id: string; conversationId?: string }>(
      `${GRAPH}/me/messages`,
      accessToken,
      {
        method: 'POST',
        headers: IMMUTABLE_IDS,
        body: JSON.stringify({
          subject: mail.subject,
          body: mail.html ? { contentType: 'HTML', content: mail.html } : { contentType: 'Text', content: mail.text },
          toRecipients: recipients(mail.to),
          ccRecipients: recipients(mail.cc),
          bccRecipients: recipients(mail.bcc),
          ...(mail.replyTo ? { replyTo: recipients([mail.replyTo]) } : {}),
          ...(headers.length ? { internetMessageHeaders: headers } : {}),
        }),
      },
      'Graph draft',
    );
    await providerFetch(
      this.fetcher,
      `${GRAPH}/me/messages/${encodeURIComponent(draft.id)}/send`,
      { method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, ...IMMUTABLE_IDS } },
      'Graph send',
    );
    return { providerMessageId: draft.id, threadId: draft.conversationId ?? null };
  }

  async upsertEvent(accessToken: string, event: CalendarEventInput, externalId: string | null): Promise<string> {
    const body = JSON.stringify({
      subject: event.title,
      body: { contentType: 'Text', content: event.description },
      start: { dateTime: event.start.toISOString().replace('Z', ''), timeZone: 'UTC' },
      end: { dateTime: event.end.toISOString().replace('Z', ''), timeZone: 'UTC' },
      location: { displayName: event.location ?? (event.meetingUrl ? 'Online' : '') },
      ...(event.meetingUrl ? { onlineMeetingUrl: event.meetingUrl } : {}),
      isReminderOn: true,
    });
    const url = externalId ? `${GRAPH}/me/events/${encodeURIComponent(externalId)}` : `${GRAPH}/me/events`;
    try {
      const saved = await this.json<{ id: string }>(url, accessToken, { method: externalId ? 'PATCH' : 'POST', body, headers: IMMUTABLE_IDS }, 'Graph event');
      return saved.id;
    } catch (error) {
      if (externalId && error instanceof ProviderError && error.options.status === 404) return this.upsertEvent(accessToken, event, null);
      throw error;
    }
  }

  async deleteEvent(accessToken: string, externalId: string): Promise<void> {
    try {
      await providerFetch(
        this.fetcher,
        `${GRAPH}/me/events/${encodeURIComponent(externalId)}`,
        { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}`, ...IMMUTABLE_IDS } },
        'Graph event delete',
      );
    } catch (error) {
      if (error instanceof ProviderError && error.options.status === 404) return;
      throw error;
    }
  }

  /** Graph has no per-token revocation endpoint for delegated grants; the user removes the app in their account. */
  async revoke(): Promise<void> {
    return Promise.resolve();
  }

  private async token(params: Record<string, string>): Promise<TokenSet> {
    const response = await providerFetch(
      this.fetcher,
      `${this.authority}/token`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: this.credentials.clientId,
          client_secret: this.credentials.clientSecret,
          scope: MICROSOFT_SCOPES.join(' '),
          ...params,
        }).toString(),
      },
      'Microsoft token',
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

function recipient(entry: GraphRecipient | undefined): MailAddress | null {
  const address = entry?.emailAddress?.address?.toLowerCase();
  return address ? { address, name: entry?.emailAddress?.name ?? null } : null;
}

export function parseGraphMessage(message: GraphMessage): SyncedMessage {
  const isHtml = (message.body?.contentType ?? '').toLowerCase() === 'html';
  const content = message.body?.content ?? null;
  return {
    providerMessageId: message.id,
    threadId: message.conversationId ?? null,
    messageId: message.internetMessageId ?? null,
    inReplyTo: null,
    from: recipient(message.from),
    to: (message.toRecipients ?? []).map(recipient).filter((entry): entry is MailAddress => entry !== null),
    cc: (message.ccRecipients ?? []).map(recipient).filter((entry): entry is MailAddress => entry !== null),
    subject: message.subject ?? '(no subject)',
    text: content ? (isHtml ? htmlToText(content) : content) : null,
    html: isHtml ? content : null,
    date: new Date(message.receivedDateTime ?? message.sentDateTime ?? Date.now()),
  };
}
