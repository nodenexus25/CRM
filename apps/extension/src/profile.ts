import type { PageSnapshot } from './snapshot';

/** A person read off a page, for the recruiter to check before saving. */
export interface CapturedProfile {
  firstName: string;
  lastName: string;
  headline: string | null;
  currentTitle: string | null;
  currentCompany: string | null;
  locationCity: string | null;
  locationCountry: string | null;
  email: string | null;
  phone: string | null;
  linkedinUrl: string | null;
  githubUrl: string | null;
  websiteUrl: string | null;
  sourceUrl: string;
  /** Where the details came from, shown in the popup. */
  via: 'linkedin' | 'json-ld' | 'page';
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,24}/gi;
const IGNORED_EMAIL = /^(no-?reply|noreply|donotreply|support|info|privacy|abuse|jobs|careers|help|admin|webmaster|sales|hello)@/i;
const IGNORED_EMAIL_DOMAIN = /@(example\.(com|org|net)|sentry\.io|linkedin\.com|github\.com|users\.noreply\.github\.com)$/i;
/** Credentials and pronouns people add to their display name. */
const NAME_NOISE = /\s*(,\s*)?\b(MBA|PhD|Ph\.D\.|CPA|PMP|MSc|BSc|CFA|PE|MD|Jr\.?|Sr\.?)\b\.?|\s*\((she|he|they)\/[a-z]+\)|[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/giu;

function clean(value: unknown, max = 200): string | null {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, max) : null;
}

export function splitName(full: string): { firstName: string; lastName: string } {
  const name = full.replace(NAME_NOISE, '').replace(/[,|·]+$/, '').replace(/\s+/g, ' ').trim();
  const parts = name.split(' ').filter(Boolean);
  if (parts.length === 0) return { firstName: '', lastName: '' };
  if (parts.length === 1) return { firstName: parts[0] as string, lastName: '' };
  return { firstName: parts[0] as string, lastName: parts.slice(1).join(' ') };
}

/** `Senior Engineer at Acme` → title + company. Also handles `@` and ` | ` separated headlines. */
export function splitHeadline(headline: string | null): { title: string | null; company: string | null } {
  if (!headline) return { title: null, company: null };
  const first = headline.split(/\s+[|•·]\s+/)[0] ?? headline;
  const match = /^(.*?)\s+(?:at|@)\s+(.+)$/i.exec(first);
  if (match) return { title: clean(match[1], 150), company: clean(match[2], 150) };
  return { title: clean(first, 150), company: null };
}

/** `Bengaluru, Karnataka, India` → city + country. */
export function splitLocation(value: string | null): { city: string | null; country: string | null } {
  if (!value) return { city: null, country: null };
  const parts = value.split(',').map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) return { city: null, country: null };
  if (parts.length === 1) return { city: parts[0] as string, country: null };
  return { city: parts[0] as string, country: parts[parts.length - 1] as string };
}

/** `https://in.linkedin.com/in/ada-l/?trk=x` → `https://www.linkedin.com/in/ada-l`. */
export function canonicalLinkedin(url: string | null | undefined): string | null {
  if (!url) return null;
  const match = /^https?:\/\/(?:[a-z]{2,3}\.|www\.)?linkedin\.com\/in\/([^/?#]+)/i.exec(url.trim());
  if (!match?.[1]) return null;
  let slug = match[1];
  try {
    slug = decodeURIComponent(slug);
  } catch {
    // keep the raw slug
  }
  return `https://www.linkedin.com/in/${encodeURIComponent(slug.toLowerCase())}`;
}

export function canonicalGithub(url: string | null | undefined): string | null {
  if (!url) return null;
  const match = /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9-]{1,39})\/?$/i.exec(url.trim());
  const user = match?.[1];
  if (!user || /^(orgs|about|features|pricing|login|join|settings|topics|explore|marketplace|sponsors)$/i.test(user)) return null;
  return `https://github.com/${user}`;
}

export function pickEmail(candidates: string[]): string | null {
  for (const raw of candidates) {
    for (const match of raw.matchAll(EMAIL)) {
      const email = match[0].toLowerCase().replace(/\.$/, '');
      if (!IGNORED_EMAIL.test(email) && !IGNORED_EMAIL_DOMAIN.test(email)) return email;
    }
  }
  return null;
}

export function pickPhone(candidates: string[]): string | null {
  for (const raw of candidates) {
    const phone = raw.replace(/[^\d+()\-.\s]/g, '').trim();
    if (phone.replace(/\D/g, '').length >= 7) return phone.slice(0, 40);
  }
  return null;
}

type Json = Record<string, unknown>;

/** The first schema.org Person in the page's JSON-LD (top level, arrays, or `@graph`). */
export function findPerson(blocks: string[]): Json | null {
  const visit = (node: unknown, depth: number): Json | null => {
    if (depth > 4 || node === null || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const item of node) {
        const found = visit(item, depth + 1);
        if (found) return found;
      }
      return null;
    }
    const record = node as Json;
    const type = record['@type'];
    if (type === 'Person' || (Array.isArray(type) && type.includes('Person'))) return record;
    return visit(record['@graph'], depth + 1) ?? visit(record.mainEntity, depth + 1);
  };
  for (const block of blocks) {
    try {
      const found = visit(JSON.parse(block), 0);
      if (found) return found;
    } catch {
      // not JSON: ignore the block
    }
  }
  return null;
}

/** LinkedIn titles look like `Ada Lovelace - Engineer at Acme | LinkedIn`. */
function fromTitle(title: string): { name: string | null; headline: string | null } {
  const stripped = title.replace(/^\(\d+\)\s*/, '').replace(/\s*\|\s*LinkedIn\s*$/i, '');
  const [name, ...rest] = stripped.split(/\s+[-–—]\s+/);
  return { name: clean(name, 120), headline: clean(rest.join(' - '), 300) };
}

/** Turns what was read off a page into the fields of a new candidate. */
export function parseProfile(snapshot: PageSnapshot): CapturedProfile {
  const person = findPerson(snapshot.jsonLd);
  const isLinkedin = /^https?:\/\/([a-z]{2,3}\.|www\.)?linkedin\.com\/in\//i.test(snapshot.url);
  const titleBits = isLinkedin ? fromTitle(snapshot.title) : { name: null, headline: null };

  const worksFor = person?.worksFor;
  const employer = Array.isArray(worksFor) ? worksFor[0] : worksFor;
  const address = person?.address as Json | undefined;
  const sameAs = Array.isArray(person?.sameAs) ? (person?.sameAs as unknown[]).filter((value): value is string => typeof value === 'string') : typeof person?.sameAs === 'string' ? [person.sameAs as string] : [];

  const name =
    clean(snapshot.linkedin?.name) ??
    clean(person?.name) ??
    (clean(person?.givenName) ? `${clean(person?.givenName)} ${clean(person?.familyName) ?? ''}` : null) ??
    titleBits.name ??
    clean(snapshot.meta['og:title']?.split(/\s+[-–|]\s+/)[0]) ??
    '';
  const { firstName, lastName } = splitName(name);

  const headline = clean(snapshot.linkedin?.headline, 300) ?? clean(person?.jobTitle, 300) ?? titleBits.headline ?? null;
  const split = splitHeadline(headline);
  const company = clean((employer as Json | undefined)?.name, 150) ?? split.company;
  const title = clean(person?.jobTitle, 150) ?? split.title;

  const locationText =
    clean(snapshot.linkedin?.location, 160) ??
    (address ? [clean(address.addressLocality), clean(address.addressCountry)].filter(Boolean).join(', ') || null : null) ??
    clean(person?.homeLocation && (person.homeLocation as Json).name);
  const place = splitLocation(locationText);

  const allLinks = [...sameAs, ...snapshot.links, snapshot.url];
  const linkedinUrl = canonicalLinkedin(isLinkedin ? snapshot.url : allLinks.find((link) => canonicalLinkedin(link)));
  const githubUrl = canonicalGithub(allLinks.find((link) => canonicalGithub(link)));
  const personUrl = clean(person?.url, 500);
  const websiteUrl = personUrl && /^https:\/\//i.test(personUrl) && !canonicalLinkedin(personUrl) && !canonicalGithub(personUrl) ? personUrl : null;

  const email = pickEmail([...(typeof person?.email === 'string' ? [person.email.replace(/^mailto:/i, '')] : []), ...snapshot.mailto, snapshot.text]);
  const phone = pickPhone([...(typeof person?.telephone === 'string' ? [person.telephone] : []), ...snapshot.tel]);

  return {
    firstName,
    lastName,
    headline,
    currentTitle: title,
    currentCompany: company,
    locationCity: place.city,
    locationCountry: place.country,
    email,
    phone,
    linkedinUrl,
    githubUrl,
    websiteUrl,
    sourceUrl: snapshot.url,
    via: isLinkedin ? 'linkedin' : person ? 'json-ld' : 'page',
  };
}
