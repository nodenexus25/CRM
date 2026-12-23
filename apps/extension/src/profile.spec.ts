import { canonicalGithub, canonicalLinkedin, findPerson, parseProfile, pickEmail, splitHeadline, splitLocation, splitName } from './profile';
import type { PageSnapshot } from './snapshot';

const snapshot = (overrides: Partial<PageSnapshot> = {}): PageSnapshot => ({
  url: 'https://example.test/team/ada',
  title: '',
  meta: {},
  jsonLd: [],
  linkedin: null,
  mailto: [],
  tel: [],
  links: [],
  text: '',
  ...overrides,
});

describe('profile parsing', () => {
  it('reads a LinkedIn profile from its top card, with a canonical URL', () => {
    const profile = parseProfile(
      snapshot({
        url: 'https://in.linkedin.com/in/Ada-Lovelace-123/?trk=public',
        title: '(3) Ada Lovelace - Principal Engineer at Analytical Engines | LinkedIn',
        linkedin: { name: 'Ada Lovelace, PhD', headline: 'Principal Engineer at Analytical Engines | Compilers', location: 'London, England, United Kingdom' },
      }),
    );
    expect(profile).toMatchObject({
      firstName: 'Ada',
      lastName: 'Lovelace',
      currentTitle: 'Principal Engineer',
      currentCompany: 'Analytical Engines',
      locationCity: 'London',
      locationCountry: 'United Kingdom',
      linkedinUrl: 'https://www.linkedin.com/in/ada-lovelace-123',
      via: 'linkedin',
    });
  });

  it('falls back to the LinkedIn page title when the top card is not readable', () => {
    const profile = parseProfile(snapshot({ url: 'https://www.linkedin.com/in/grace', title: 'Grace Hopper - Rear Admiral @ US Navy | LinkedIn', linkedin: { name: null, headline: null, location: null } }));
    expect(profile).toMatchObject({ firstName: 'Grace', lastName: 'Hopper', currentTitle: 'Rear Admiral', currentCompany: 'US Navy' });
  });

  it('reads schema.org Person data, including inside @graph', () => {
    const jsonLd = [
      'not json',
      JSON.stringify({
        '@context': 'https://schema.org',
        '@graph': [
          { '@type': 'WebPage', name: 'Team' },
          {
            '@type': 'Person',
            name: 'Linus Torvalds',
            jobTitle: 'Fellow',
            worksFor: { '@type': 'Organization', name: 'Linux Foundation' },
            address: { addressLocality: 'Portland', addressCountry: 'US' },
            email: 'mailto:linus@kernel.test',
            telephone: '+1 (503) 555-0100',
            sameAs: ['https://github.com/torvalds', 'https://www.linkedin.com/in/linustorvalds'],
            url: 'https://kernel.test/linus',
          },
        ],
      }),
    ];
    const profile = parseProfile(snapshot({ jsonLd }));
    expect(profile).toMatchObject({
      firstName: 'Linus',
      lastName: 'Torvalds',
      currentTitle: 'Fellow',
      currentCompany: 'Linux Foundation',
      locationCity: 'Portland',
      locationCountry: 'US',
      email: 'linus@kernel.test',
      phone: '+1 (503) 555-0100',
      githubUrl: 'https://github.com/torvalds',
      linkedinUrl: 'https://www.linkedin.com/in/linustorvalds',
      websiteUrl: 'https://kernel.test/linus',
      via: 'json-ld',
    });
  });

  it('finds a usable email on a plain page, skipping role and no-reply addresses', () => {
    const profile = parseProfile(snapshot({ title: 'Margaret Hamilton', meta: { 'og:title': 'Margaret Hamilton | Portfolio' }, text: 'Contact: noreply@site.test, jobs@site.test or Margaret.H@Apollo.test.' }));
    expect(profile).toMatchObject({ firstName: 'Margaret', lastName: 'Hamilton', email: 'margaret.h@apollo.test', via: 'page' });
  });

  it('cleans names, headlines, locations and links', () => {
    expect(splitName('  Dr Jane  Doe, MBA (she/her) 🚀 ')).toEqual({ firstName: 'Dr', lastName: 'Jane Doe' });
    expect(splitName('Prince')).toEqual({ firstName: 'Prince', lastName: '' });
    expect(splitHeadline('Data Scientist')).toEqual({ title: 'Data Scientist', company: null });
    expect(splitLocation('Bengaluru, Karnataka, India')).toEqual({ city: 'Bengaluru', country: 'India' });
    expect(canonicalLinkedin('https://www.linkedin.com/company/acme')).toBeNull();
    expect(canonicalLinkedin('javascript:alert(1)')).toBeNull();
    expect(canonicalGithub('https://github.com/orgs')).toBeNull();
    expect(canonicalGithub('https://github.com/octocat/hello-world')).toBeNull();
    expect(pickEmail(['someone@users.noreply.github.com', 'x@example.com'])).toBeNull();
    expect(findPerson(['[{"@type":["Person","Thing"],"name":"A"}]'])).toMatchObject({ name: 'A' });
  });
});
