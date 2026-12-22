import { scrubEvent, scrubText, scrubValue } from './scrub';

describe('log and error scrubbing', () => {
  it('masks emails, card-like numbers and bearer tokens in text', () => {
    expect(scrubText('Failed to send to priya@example.com')).toBe('Failed to send to [email]');
    expect(scrubText('card 4242 4242 4242 4242 declined')).toBe('card [number] declined');
    expect(scrubText('Authorization: Bearer abc.def.ghi')).toBe('Authorization: Bearer [redacted]');
    expect(scrubText('job 12345 failed')).toBe('job 12345 failed');
  });

  it('redacts credential-like keys at any depth', () => {
    expect(scrubValue({ user: { password: 'x', name: 'Ann' }, headers: { cookie: 'tf_at=1', 'x-csrf-token': 't' }, list: [{ refreshToken: 'r' }] })).toEqual({
      user: { password: '[redacted]', name: 'Ann' },
      headers: { cookie: '[redacted]', 'x-csrf-token': '[redacted]' },
      list: [{ refreshToken: '[redacted]' }],
    });
  });

  it('strips bodies, cookies, query strings and user details from error reports', () => {
    const event = scrubEvent({
      request: { url: 'https://api.test/api/v1/auth/reset?token=abc', data: { password: 'p' }, cookies: { tf_at: 'x' }, query_string: 'token=abc', headers: { authorization: 'Bearer x', 'user-agent': 'UA' } },
      user: { id: 'u1', email: 'a@b.co', ip_address: '1.2.3.4' },
      message: 'Lookup for a@b.co failed',
      exception: { values: [{ value: 'duplicate key for ann@corp.io' }] },
    });
    expect(event.request).toEqual({ url: 'https://api.test/api/v1/auth/reset', headers: { authorization: '[redacted]', 'user-agent': 'UA' } });
    expect(event.user).toEqual({ id: 'u1' });
    expect(event.message).toBe('Lookup for [email] failed');
    expect(event.exception?.values?.[0]?.value).toBe('duplicate key for [email]');
  });
});
