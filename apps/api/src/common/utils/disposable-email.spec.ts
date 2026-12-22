import { emailDomain, isDisposableEmail } from './disposable-email';

describe('isDisposableEmail', () => {
  it('flags known throw-away providers and their sub-domains, case-insensitively', () => {
    expect(isDisposableEmail('a@mailinator.com')).toBe(true);
    expect(isDisposableEmail('a@inbox.mailinator.com')).toBe(true);
    expect(isDisposableEmail('a@YOPMAIL.COM')).toBe(true);
  });

  it('lets ordinary and look-alike domains through', () => {
    expect(isDisposableEmail('a@gmail.com')).toBe(false);
    expect(isDisposableEmail('a@acme-staffing.in')).toBe(false);
    // Only whole labels match: `notmailinator.com` is someone's real domain.
    expect(isDisposableEmail('a@notmailinator.com')).toBe(false);
    expect(isDisposableEmail('not-an-email')).toBe(false);
  });

  it('adds configured domains to the list', () => {
    expect(isDisposableEmail('a@spam.example', ['spam.example'])).toBe(true);
    expect(isDisposableEmail('a@eu.spam.example', ['spam.example'])).toBe(true);
  });

  it('reads the domain after the last @', () => {
    expect(emailDomain('"odd@name"@Example.COM')).toBe('example.com');
  });
});
