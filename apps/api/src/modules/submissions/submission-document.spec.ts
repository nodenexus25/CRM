import { renderSubmissionDocumentHtml, scrubContactDetails, type SubmissionDocumentData } from './submission-document';

/**
 * The hide-contact promise of the branded submission PDF (Phase 4, Module 0
 * #6): with it on, nothing a client could use to reach the candidate directly
 * may appear anywhere in the document — structured fields or free text.
 */

function data(overrides: Partial<SubmissionDocumentData> = {}): SubmissionDocumentData {
  return {
    workspace: { name: 'Northwind Talent', brandColor: '#0F766E' },
    job: { title: 'Staff Engineer', referenceCode: 'JOB-0042' },
    clientName: 'Acme Corp',
    submittedBy: 'Riya Recruiter',
    submittedOn: 'Thu, 3 Dec 2026',
    note: 'Strong systems background.',
    hideContact: true,
    candidate: {
      fullName: 'Priya Shah',
      headline: 'Platform engineer <script>alert(1)</script>',
      currentTitle: 'Senior Engineer',
      currentCompany: 'Globex',
      location: 'Pune, India',
      totalExperienceMonths: 98,
      availability: null,
      noticePeriodDays: 30,
      summary: 'Reach me at priya.shah@mail.test or +91 98765 43210. See linkedin.com/in/priya. Worked 2019 - 2021.',
      emails: ['priya.shah@mail.test', 'p.shah@other.test'],
      phones: ['+91 98765 43210'],
      links: ['https://linkedin.com/in/priya'],
    },
    experiences: [
      {
        title: 'Senior Engineer',
        company: 'Globex',
        location: null,
        period: 'Mar 2021 – Present',
        description: 'Ping p.shah@other.test about the 2019-2021 migration.',
      },
    ],
    educations: [{ institution: 'IIT Bombay', qualification: 'B.Tech', period: 'Aug 2011 – May 2015' }],
    skills: ['Go', 'Kubernetes'],
    certifications: [],
    languages: ['English', 'Hindi'],
    ...overrides,
  };
}

describe('submission document', () => {
  it('leaves every contact detail out when hide-contact is on', () => {
    const html = renderSubmissionDocumentHtml(data());
    for (const leaked of ['priya.shah@mail.test', 'p.shah@other.test', '98765', 'linkedin.com/in/priya']) {
      expect(html).not.toContain(leaked);
    }
    expect(html).toContain('[contact details removed]');
    // Years and date ranges are not phone numbers.
    expect(html).toContain('2019 - 2021');
    expect(html).toContain('2019-2021');
    expect(html).toContain('arrange all contact with the candidate through Northwind Talent');
  });

  it('includes contact details when hide-contact is off', () => {
    const html = renderSubmissionDocumentHtml(data({ hideContact: false }));
    expect(html).toContain('priya.shah@mail.test');
    expect(html).toContain('+91 98765 43210');
    expect(html).toContain('https://linkedin.com/in/priya');
  });

  it('escapes candidate-entered text and brands with the workspace colour', () => {
    const html = renderSubmissionDocumentHtml(data());
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('#0F766E');
    expect(renderSubmissionDocumentHtml(data({ workspace: { name: 'X', brandColor: 'red;}body{' } }))).not.toContain(
      'red;}body{',
    );
  });

  it('scrubs generic emails, links and long digit runs but keeps short numbers', () => {
    const none = { emails: [], phones: [] };
    expect(scrubContactDetails('mail a.b@c.io now', none)).toBe('mail [contact details removed] now');
    expect(scrubContactDetails('call (415) 555-0134', none)).toBe('call [contact details removed]');
    expect(scrubContactDetails('www.example.com/me', none)).toBe('[contact details removed]');
    expect(scrubContactDetails('5 years, 120 people, 2018', none)).toBe('5 years, 120 people, 2018');
  });
});
