import { interviewTimes, partyZone, recipientZone, type ZonedParty } from './email-timezones';

/**
 * Which clock an email's dates are written in (Phase 4, Module 0 #5): the
 * addressee's own zone, else their country's, else the workspace's.
 */

const candidate: ZonedParty = { email: 'priya@example.test', timezone: null, country: 'India' };
const contact: ZonedParty = { email: 'sam@client.test', timezone: 'America/New_York', country: 'US' };

describe('email timezones', () => {
  it('prefers a stored zone, then the country, then the workspace', () => {
    expect(partyZone({ ...candidate, timezone: 'Asia/Dubai' }, 'UTC')).toBe('Asia/Dubai');
    expect(partyZone(candidate, 'UTC')).toBe('Asia/Kolkata');
    // The US spans several zones, so the country alone settles nothing.
    expect(partyZone({ ...contact, timezone: null }, 'Europe/London')).toBe('Europe/London');
    expect(partyZone({ ...candidate, timezone: 'Not/AZone', country: null }, 'UTC')).toBe('UTC');
    expect(partyZone(null, 'Asia/Tokyo')).toBe('Asia/Tokyo');
  });

  it('writes in the zone of whoever the email is addressed to', () => {
    const base = { candidate, contact, tenantZone: 'UTC' };
    expect(recipientZone({ ...base, to: ['SAM@client.test'] })).toBe('America/New_York');
    expect(recipientZone({ ...base, to: ['priya@example.test'] })).toBe('Asia/Kolkata');
    // Unknown addressee or a draft with no recipients: the candidate's clock.
    expect(recipientZone({ ...base, to: ['someone@else.test'] })).toBe('Asia/Kolkata');
    expect(recipientZone({ ...base, candidate: null })).toBe('America/New_York');
    expect(recipientZone({ candidate: null, contact: null, tenantZone: 'Asia/Tokyo' })).toBe('Asia/Tokyo');
  });

  it('shows both sides of an interview only when their clocks differ', () => {
    const start = new Date('2026-12-03T04:30:00Z');
    expect(interviewTimes(start, 'Asia/Kolkata', 'America/New_York')).toBe(
      'Thu, 3 Dec 2026, 10:00 AM IST (candidate) · Wed, 2 Dec 2026, 11:30 PM EST (client)',
    );
    expect(interviewTimes(start, 'Asia/Kolkata', 'Asia/Calcutta')).toBe('Thu, 3 Dec 2026, 10:00 AM IST');
  });
});
