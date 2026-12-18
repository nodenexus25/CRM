import { formatZonedDateTime, isValidTimezone, timezoneForCountry } from '@talentflow/types';

/** Someone an email may be addressed to, as far as their clock is concerned. */
export interface ZonedParty {
  email: string | null;
  /** Explicit IANA zone stored on the record. */
  timezone: string | null;
  /** Free-text country (name or ISO alpha-2) used when no zone is stored. */
  country: string | null;
}

/** Stored zone → zone implied by the country → the workspace zone. */
export function partyZone(party: ZonedParty | null, tenantZone: string): string {
  if (party?.timezone && isValidTimezone(party.timezone)) return party.timezone;
  return timezoneForCountry(party?.country) ?? tenantZone;
}

/**
 * The zone an email's dates are written in: whichever linked party the first
 * matching `to` address belongs to. With no match (or no `to`, as in a draft
 * preview), the candidate wins over the contact, then the workspace.
 */
export function recipientZone(input: {
  to?: readonly string[];
  candidate: ZonedParty | null;
  contact: ZonedParty | null;
  tenantZone: string;
}): string {
  const addresses = (input.to ?? []).map((address) => address.trim().toLowerCase());
  for (const address of addresses) {
    if (input.candidate?.email && input.candidate.email.toLowerCase() === address) {
      return partyZone(input.candidate, input.tenantZone);
    }
    if (input.contact?.email && input.contact.email.toLowerCase() === address) {
      return partyZone(input.contact, input.tenantZone);
    }
  }
  if (input.candidate) return partyZone(input.candidate, input.tenantZone);
  if (input.contact) return partyZone(input.contact, input.tenantZone);
  return input.tenantZone;
}

/**
 * `{{interview.times}}`: one time when everybody shares a clock, otherwise both
 * sides labelled — `Thu, 3 Dec 2026, 10:00 AM IST (candidate) · Wed, 2 Dec 2026,
 * 11:30 PM EST (client)`. Zones are compared by what they render, so two names
 * for the same offset (`Asia/Calcutta`, `Asia/Kolkata`) count as one.
 */
export function interviewTimes(start: Date, candidateZone: string, clientZone: string): string {
  const forCandidate = formatZonedDateTime(start, candidateZone);
  const forClient = formatZonedDateTime(start, clientZone);
  if (forCandidate === forClient) return forCandidate;
  return `${forCandidate} (candidate) · ${forClient} (client)`;
}
