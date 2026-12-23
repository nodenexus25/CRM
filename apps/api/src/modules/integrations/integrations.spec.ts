import type { AppConfig } from '@/config/configuration';

import { FakeMailboxProvider, FakeMailboxStore } from './fake.provider';
import { GOOGLE_SCOPES, GoogleMailboxProvider, parseGmailMessage } from './google.provider';
import { ProviderError, type FetchLike, type OutgoingMail } from './mailbox-provider';
import { MicrosoftMailboxProvider, parseGraphMessage } from './microsoft.provider';
import { buildRawMessage, decodeHeader, encodeHeader, htmlToText, parseAddressList } from './mime';
import { signOAuthState, verifyOAuthState } from './oauth-state';
import { createMailboxProviders, providerMode } from './providers';

const key = Buffer.alloc(32, 3);

interface Call {
  url: string;
  init: RequestInit | undefined;
}

/** A scripted fetch: each matcher answers the first call whose URL contains it. */
function stubFetch(routes: [string, (call: Call) => { status?: number; body?: unknown }][]): { fetcher: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetcher: FetchLike = async (url, init) => {
    const call = { url, init };
    calls.push(call);
    const route = routes.find(([match]) => url.includes(match));
    if (!route) return new Response('not found', { status: 404 });
    const { status = 200, body = {} } = route[1](call);
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  };
  return { fetcher, calls };
}

const mail = (overrides: Partial<OutgoingMail> = {}): OutgoingMail => ({
  from: { address: 'rita@agency.test', name: 'Rita Recruiter' },
  to: ['ada@example.test'],
  cc: [],
  bcc: [],
  replyTo: null,
  subject: 'Your interview',
  text: 'Hello Ada',
  html: null,
  headers: {},
  inReplyTo: null,
  threadId: null,
  ...overrides,
});

describe('OAuth state', () => {
  it('round-trips and binds tenant, user and provider', () => {
    const token = signOAuthState({ tenantId: 't1', userId: 'u1', provider: 'GOOGLE' }, key);
    expect(verifyOAuthState(token, key)).toMatchObject({ tenantId: 't1', userId: 'u1', provider: 'GOOGLE' });
  });

  it('rejects tampering, another key and expiry', () => {
    const token = signOAuthState({ tenantId: 't1', userId: 'u1', provider: 'MICROSOFT' }, key, 1_000);
    const [payload, mac] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ tenantId: 't2', userId: 'u1', provider: 'MICROSOFT', nonce: 'x', expiresAt: 9e15 })).toString('base64url');
    expect(verifyOAuthState(`${forged}.${mac}`, key, 2_000)).toBeNull();
    expect(verifyOAuthState(token, Buffer.alloc(32, 4), 2_000)).toBeNull();
    expect(verifyOAuthState(`${payload}.${mac}`, key, 1_000 + 11 * 60_000)).toBeNull();
    expect(verifyOAuthState('garbage', key)).toBeNull();
    expect(verifyOAuthState(`${token}.extra`, key, 2_000)).toBeNull();
  });
});

describe('MIME helpers', () => {
  it('never lets a value start a new header', () => {
    const raw = buildRawMessage(mail({ subject: 'Hi\r\nBcc: victim@evil.test', to: ['ada@example.test\r\nX-Evil: 1'] }));
    const headerBlock = raw.split('\r\n\r\n')[0] ?? '';
    expect(headerBlock).not.toMatch(/^Bcc: victim/m);
    expect(headerBlock).not.toMatch(/^X-Evil/m);
  });

  it('encodes non-ASCII subjects and names, and builds multipart with HTML', () => {
    expect(encodeHeader('Entretien — Zoë')).toMatch(/^=\?UTF-8\?B\?/);
    expect(decodeHeader(encodeHeader('Entretien — Zoë'))).toBe('Entretien — Zoë');
    const raw = buildRawMessage(mail({ html: '<p>Hello</p>', inReplyTo: '<abc@x>', headers: { 'X-TalentFlow': 'yes', 'Bad Header': 'no' } }));
    expect(raw).toContain('multipart/alternative');
    expect(raw).toContain('In-Reply-To: <abc@x>');
    expect(raw).toContain('X-TalentFlow: yes');
    expect(raw).not.toContain('Bad Header');
    expect(raw).toContain('From: "Rita Recruiter" <rita@agency.test>');
  });

  it('parses address lists with quoted commas and decodes Q-encoding', () => {
    expect(parseAddressList('"Lovelace, Ada" <Ada@Example.TEST>, bob@x.io, not-an-address')).toEqual([
      { address: 'ada@example.test', name: 'Lovelace, Ada' },
      { address: 'bob@x.io', name: null },
    ]);
    expect(decodeHeader('=?UTF-8?Q?Zo=C3=AB_B?=')).toBe('Zoë B');
    expect(htmlToText('<p>Hi&nbsp;Ada</p><script>x()</script><div>Line&amp;2</div>')).toBe('Hi Ada\nLine&2');
  });
});

describe('Google provider [ext]', () => {
  const credentials = { clientId: 'cid', clientSecret: 'secret' };

  it('asks for offline access with the narrow scopes', () => {
    const url = new URL(new GoogleMailboxProvider(credentials).authorizeUrl('st', 'https://api.test/cb', 'rita@agency.test'));
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('scope')).toBe(GOOGLE_SCOPES.join(' '));
    expect(url.searchParams.get('state')).toBe('st');
    expect(url.searchParams.get('login_hint')).toBe('rita@agency.test');
    expect(GOOGLE_SCOPES).not.toContain('https://mail.google.com/');
  });

  it('exchanges the code and reads the mailbox address', async () => {
    const { fetcher, calls } = stubFetch([
      ['oauth2.googleapis.com/token', () => ({ body: { access_token: 'at', refresh_token: 'rt', expires_in: 3600, scope: 'a b' } })],
      ['/profile', () => ({ body: { emailAddress: 'Rita@Agency.test', historyId: '10' } })],
    ]);
    const account = await new GoogleMailboxProvider(credentials, fetcher).exchangeCode('code-1', 'https://api.test/cb');
    expect(account).toMatchObject({ accessToken: 'at', refreshToken: 'rt', emailAddress: 'rita@agency.test', scopes: ['a', 'b'] });
    expect(String(calls[0]?.init?.body)).toContain('grant_type=authorization_code');
    expect(String(calls[0]?.init?.body)).toContain('code=code-1');
  });

  it('first sync lists recent mail; later syncs read history; an expired history id starts over', async () => {
    const message = {
      id: 'm1',
      threadId: 't1',
      internalDate: '1700000000000',
      payload: {
        mimeType: 'multipart/alternative',
        headers: [
          { name: 'From', value: 'Ada <ada@example.test>' },
          { name: 'To', value: 'rita@agency.test' },
          { name: 'Subject', value: 'Re: role' },
          { name: 'Message-ID', value: '<m1@mail>' },
        ],
        parts: [{ mimeType: 'text/plain', body: { data: Buffer.from('Thanks!').toString('base64url') } }],
      },
    };
    let historyStatus = 200;
    const { fetcher, calls } = stubFetch([
      ['/profile', () => ({ body: { historyId: '100' } })],
      ['/history', () => ({ status: historyStatus, body: { historyId: '120', history: [{ messagesAdded: [{ message: { id: 'm1' } }] }] } })],
      ['/messages/m1', () => ({ body: message })],
      ['/messages?', () => ({ body: { messages: [{ id: 'm1' }] } })],
    ]);
    const google = new GoogleMailboxProvider(credentials, fetcher);

    const first = await google.listMessages('at', null);
    expect(first.cursor).toBe('100');
    expect(first.messages[0]).toMatchObject({ providerMessageId: 'm1', from: { address: 'ada@example.test' }, text: 'Thanks!', messageId: '<m1@mail>' });
    expect(calls.some((call) => call.url.includes('newer_than%3A7d'))).toBe(true);

    const next = await google.listMessages('at', '100');
    expect(next.cursor).toBe('120');
    expect(next.messages).toHaveLength(1);

    historyStatus = 404;
    const restarted = await google.listMessages('at', '1');
    expect(restarted.cursor).toBe('100');
  });

  it('sends a base64url RFC 822 message and maps a revoked grant to reconnect', async () => {
    const { fetcher, calls } = stubFetch([['/messages/send', () => ({ body: { id: 'sent-1', threadId: 'th' } })]]);
    const sent = await new GoogleMailboxProvider(credentials, fetcher).sendMessage('at', mail({ threadId: 'th' }));
    expect(sent).toEqual({ providerMessageId: 'sent-1', threadId: 'th' });
    const body = JSON.parse(String(calls[0]?.init?.body)) as { raw: string; threadId: string };
    expect(Buffer.from(body.raw, 'base64url').toString('utf8')).toContain('Subject: Your interview');
    expect(body.threadId).toBe('th');

    const denied = stubFetch([['/messages/send', () => ({ status: 401, body: 'unauthorized' })]]);
    await expect(new GoogleMailboxProvider(credentials, denied.fetcher).sendMessage('at', mail())).rejects.toMatchObject({ options: { needsReconnect: true } });
  });

  it('re-creates an event deleted in the calendar, and treats a gone event as deleted', async () => {
    const { fetcher, calls } = stubFetch([
      ['/events/old-id', (call) => ({ status: call.init?.method === 'DELETE' ? 410 : 404, body: 'gone' })],
      ['/events?sendUpdates', () => ({ body: { id: 'new-id' } })],
    ]);
    const google = new GoogleMailboxProvider(credentials, fetcher);
    const event = { title: 'Interview', description: 'd', start: new Date(), end: new Date(), timezone: 'Asia/Kolkata', location: null, meetingUrl: 'https://meet.test/x', attendees: [] };
    expect(await google.upsertEvent('at', event, 'old-id')).toBe('new-id');
    expect(calls.map((call) => call.init?.method)).toEqual(['PATCH', 'POST']);
    await expect(google.deleteEvent('at', 'old-id')).resolves.toBeUndefined();
  });

  it('classifies 5xx as retryable and other 4xx as final', async () => {
    const flaky = stubFetch([['/profile', () => ({ status: 503, body: 'busy' })]]);
    await expect(new GoogleMailboxProvider(credentials, flaky.fetcher).listMessages('at', null)).rejects.toMatchObject({ options: { retryable: true } });
    const bad = stubFetch([['/profile', () => ({ status: 403, body: 'forbidden' })]]);
    const error = await new GoogleMailboxProvider(credentials, bad.fetcher).listMessages('at', null).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).options).toMatchObject({ retryable: false, status: 403 });
  });

  it('reads nested parts and falls back to HTML', () => {
    const parsed = parseGmailMessage({
      id: 'x',
      payload: { mimeType: 'multipart/mixed', headers: [{ name: 'Subject', value: '=?UTF-8?B?w6l0w6k=?=' }], parts: [{ mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/html', body: { data: Buffer.from('<p>Bonjour</p>').toString('base64url') } }] }] },
    });
    expect(parsed.subject).toBe('été');
    expect(parsed.text).toBe('Bonjour');
  });
});

describe('Microsoft provider [ext]', () => {
  const credentials = { clientId: 'cid', clientSecret: 'secret', tenant: 'common' };

  it('uses the configured tenant and offline access', () => {
    const url = new URL(new MicrosoftMailboxProvider(credentials).authorizeUrl('st', 'https://api.test/cb'));
    expect(url.pathname).toBe('/common/oauth2/v2.0/authorize');
    expect(url.searchParams.get('scope')).toContain('offline_access');
    expect(url.searchParams.get('scope')).toContain('Mail.Send');
  });

  it('pages by received time and follows next links', async () => {
    const { fetcher, calls } = stubFetch([
      ['page=2', () => ({ body: { value: [{ id: 'b', receivedDateTime: '2026-12-20T10:00:00Z', from: { emailAddress: { address: 'Ada@Example.test' } }, body: { contentType: 'html', content: '<p>Hi</p>' } }] } })],
      ['/me/messages?', () => ({ body: { value: [{ id: 'a', receivedDateTime: '2026-12-20T09:00:00Z', subject: 'One' }], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/messages?page=2' } })],
    ]);
    const page = await new MicrosoftMailboxProvider(credentials, fetcher).listMessages('at', '2026-12-19T00:00:00.000Z');
    expect(new URL(calls[0]?.url ?? '').searchParams.get('$filter')).toBe('receivedDateTime gt 2026-12-19T00:00:00.000Z');
    expect((calls[0]?.init?.headers as Record<string, string>).Prefer).toBe('IdType="ImmutableId"');
    expect(page.messages.map((entry) => entry.providerMessageId)).toEqual(['a', 'b']);
    expect(page.messages[1]).toMatchObject({ from: { address: 'ada@example.test' }, text: 'Hi' });
    expect(page.cursor).toBe('2026-12-20T10:00:00.000Z');
  });

  it('sends as draft then send, keeping only X- headers', async () => {
    const { fetcher, calls } = stubFetch([
      ['/send', () => ({ status: 202, body: '' })],
      ['/me/messages', () => ({ body: { id: 'draft-1', conversationId: 'conv' } })],
    ]);
    const sent = await new MicrosoftMailboxProvider(credentials, fetcher).sendMessage('at', mail({ headers: { 'X-Track': '1', 'List-Unsubscribe': '<x>' } }));
    expect(sent).toEqual({ providerMessageId: 'draft-1', threadId: 'conv' });
    const draft = JSON.parse(String(calls[0]?.init?.body)) as { internetMessageHeaders: { name: string }[] };
    expect(draft.internetMessageHeaders.map((header) => header.name)).toEqual(['X-Track']);
    expect(calls[1]?.url).toContain('/me/messages/draft-1/send');
  });

  it('parses recipients', () => {
    expect(parseGraphMessage({ id: 'z', toRecipients: [{ emailAddress: { address: 'A@B.io', name: 'A' } }, {}] }).to).toEqual([{ address: 'a@b.io', name: 'A' }]);
  });
});

describe('fake provider and provider selection', () => {
  it('connects, syncs from a cursor, and shows sent mail on the next sync', async () => {
    const store = new FakeMailboxStore();
    const fake = new FakeMailboxProvider('GOOGLE', store);
    const url = new URL(fake.authorizeUrl('st', 'https://api.test/cb', 'Rita@Agency.test'));
    const account = await fake.exchangeCode(url.searchParams.get('code') ?? '');
    expect(account.emailAddress).toBe('rita@agency.test');

    store.deliver('rita@agency.test', { from: { address: 'ada@example.test', name: 'Ada' }, subject: 'Hi' });
    const first = await fake.listMessages(account.accessToken, null);
    expect(first.messages).toHaveLength(1);
    await fake.sendMessage(account.accessToken, mail());
    const second = await fake.listMessages(account.accessToken, first.cursor);
    expect(second.messages.map((entry) => entry.subject)).toEqual(['Your interview']);

    await fake.revoke(account.refreshToken ?? '');
    await expect(fake.listMessages(account.accessToken, null)).rejects.toMatchObject({ options: { needsReconnect: true } });
  });

  it('is live with credentials, fake only when allowed, otherwise off', () => {
    const base = { fakeEnabled: false, jobBoards: { NAUKRI: null, DICE: null } } as AppConfig['integrations'];
    const none = createMailboxProviders({ ...base, oauth: { GOOGLE: null, MICROSOFT: null } });
    expect(providerMode(none, 'GOOGLE')).toBe('off');
    const fakes = createMailboxProviders({ ...base, fakeEnabled: true, oauth: { GOOGLE: null, MICROSOFT: null } });
    expect(providerMode(fakes, 'MICROSOFT')).toBe('fake');
    const live = createMailboxProviders({ ...base, fakeEnabled: true, oauth: { GOOGLE: { clientId: 'a', clientSecret: 'b' }, MICROSOFT: null } });
    expect(providerMode(live, 'GOOGLE')).toBe('live');
  });
});
