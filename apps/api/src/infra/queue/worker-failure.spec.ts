import { redactErrorMessage } from './worker-failure.service';

describe('redactErrorMessage', () => {
  it('removes emails, phone numbers and credentials', () => {
    const message =
      'Recipient jane.doe+cv@example.com rejected; call +1 (415) 555-0134 or 9876543210. token=abc123 password: hunter2';
    const redacted = redactErrorMessage(message);
    expect(redacted).not.toMatch(/jane|example\.com|555|9876543210|abc123|hunter2/);
    expect(redacted).toContain('[email]');
    expect(redacted).toContain('[number]');
    expect(redacted).toContain('token=[redacted]');
  });

  it('keeps short numbers such as status codes and attempt counts', () => {
    expect(redactErrorMessage('SMTP 550 after 3 tries')).toBe('SMTP 550 after 3 tries');
  });

  it('collapses whitespace and caps the length', () => {
    expect(redactErrorMessage('a\n\n  b')).toBe('a b');
    const long = redactErrorMessage('x'.repeat(2_000));
    expect(long.length).toBe(500);
    expect(long.endsWith('…')).toBe(true);
  });
});
