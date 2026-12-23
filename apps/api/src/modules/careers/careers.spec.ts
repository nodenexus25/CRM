import type { ConfigService } from '@nestjs/config';

import type { AppConfig } from '@/config/configuration';

import { CareersApplyService } from './careers-apply.service';
import {
  cdata,
  experienceText,
  indeedFeed,
  jobPostingJsonLd,
  linkedinFeed,
  locationText,
  payText,
  rssFeed,
  slugify,
  textToHtml,
  type FeedContext,
  type PublicJobSource,
} from './careers-format';
import { boardOptions, createJobBoardPublishers, FakeJobBoardPublisher, HttpJobBoardPublisher, JobBoardError, type BoardFetch, type BoardJob } from './job-boards';

const job = (overrides: Partial<PublicJobSource> = {}): PublicJobSource => ({
  id: 'job_1',
  slug: 'senior-frontend-engineer',
  title: 'Senior Frontend Engineer',
  referenceCode: 'JOB-0042',
  description: 'Build our web app.\n\nWhat you get:\n- Real ownership\n- A kind team',
  requirements: '- 5+ years of React\n- TypeScript',
  responsibilities: '- Ship features',
  jobType: 'FULL_TIME',
  remoteType: 'HYBRID',
  locationCity: 'Pune',
  locationState: 'Maharashtra',
  locationCountry: 'India',
  minExperienceYears: 5,
  maxExperienceYears: 8,
  currency: 'INR',
  payRateMinCents: 2_000_000_00,
  payRateMaxCents: 3_000_000_00,
  rateType: 'ANNUAL',
  publishedAt: new Date('2026-12-01T10:00:00Z'),
  openedAt: null,
  createdAt: new Date('2026-11-20T10:00:00Z'),
  targetFillAt: new Date('2027-02-01T00:00:00Z'),
  ...overrides,
});

const context = (overrides: Partial<FeedContext> = {}): FeedContext => ({
  tenant: { name: 'Acme Staffing', slug: 'acme', logoUrl: null, brandColor: '#4F46E5', website: 'https://acme.example' },
  careersUrl: 'https://app.example.com/careers/acme',
  showPay: false,
  now: new Date('2026-12-23T00:00:00Z'),
  ...overrides,
});

describe('careers formatting', () => {
  it('makes slugs and display text', () => {
    expect(slugify('Senior Frontend Engineer (React)')).toBe('senior-frontend-engineer-react');
    expect(slugify('Développeur·se Back-end')).toBe('developpeur-se-back-end');
    expect(slugify('QA')).toBe('job-qa');
    expect(locationText(job())).toBe('Pune, Maharashtra, India (hybrid)');
    expect(locationText(job({ remoteType: 'REMOTE', locationCity: null, locationState: null }))).toBe('Remote (India)');
    expect(experienceText(job())).toBe('5–8 years');
    expect(experienceText(job({ maxExperienceYears: null }))).toBe('5+ years');
    expect(payText(job())).toBe('₹2,000,000 – ₹3,000,000 per year');
  });

  it('turns plain text into escaped HTML with lists', () => {
    expect(textToHtml('Line <one>\nline two\n\n- a\n- b')).toBe('<p>Line &lt;one&gt;<br>line two</p><ul><li>a</li><li>b</li></ul>');
    expect(textToHtml('What you get:\n- Real ownership')).toBe('<p><strong>What you get:</strong></p><ul><li>Real ownership</li></ul>');
    expect(textToHtml(null)).toBe('');
  });

  it('builds schema.org JobPosting without pay unless the workspace publishes it', () => {
    const data = jobPostingJsonLd(job(), context());
    expect(data).toMatchObject({
      '@type': 'JobPosting',
      title: 'Senior Frontend Engineer',
      datePosted: '2026-12-01',
      validThrough: '2027-02-01T00:00:00.000Z',
      employmentType: 'FULL_TIME',
      hiringOrganization: { '@type': 'Organization', name: 'Acme Staffing', sameAs: 'https://acme.example' },
      jobLocation: { '@type': 'Place', address: { addressLocality: 'Pune', addressRegion: 'Maharashtra', addressCountry: 'India' } },
      identifier: { value: 'JOB-0042' },
      url: 'https://app.example.com/careers/acme/senior-frontend-engineer',
      directApply: true,
    });
    expect(data.baseSalary).toBeUndefined();
    expect(jobPostingJsonLd(job(), context({ showPay: true })).baseSalary).toEqual({
      '@type': 'MonetaryAmount',
      currency: 'INR',
      value: { '@type': 'QuantitativeValue', minValue: 2_000_000, maxValue: 3_000_000, unitText: 'YEAR' },
    });
    const remote = jobPostingJsonLd(job({ remoteType: 'REMOTE', jobType: 'CONTRACT' }), context());
    expect(remote).toMatchObject({ jobLocationType: 'TELECOMMUTE', applicantLocationRequirements: { name: 'India' }, employmentType: 'CONTRACTOR' });
  });

  it('writes Indeed, LinkedIn and RSS feeds that cannot be broken out of', () => {
    const hostile = job({ title: 'Engineer ]]><script>alert(1)</script>' });
    expect(cdata('a]]>b')).toBe('<![CDATA[a]]]]><![CDATA[>b]]>');

    const indeed = indeedFeed([hostile], context({ showPay: true }));
    expect(indeed).toContain('<referencenumber><![CDATA[JOB-0042]]></referencenumber>');
    expect(indeed).toContain('<url><![CDATA[https://app.example.com/careers/acme/senior-frontend-engineer]]></url>');
    expect(indeed).toContain('<jobtype><![CDATA[fulltime]]></jobtype>');
    expect(indeed).toContain('<remotetype><![CDATA[Hybrid remote]]></remotetype>');
    expect(indeed).toContain('<salary>');
    expect(indeed).not.toContain(']]><script>');
    expect(indeedFeed([job()], context())).not.toContain('<salary>');

    const linkedin = linkedinFeed([job()], context());
    expect(linkedin).toContain('<partnerJobId><![CDATA[job_1]]></partnerJobId>');
    expect(linkedin).toContain('<workplaceTypes><![CDATA[Hybrid]]></workplaceTypes>');
    expect(linkedin).toContain('<applyUrl>');

    const rss = rssFeed([job()], context());
    expect(rss).toContain('<rss version="2.0">');
    expect(rss).toContain('<guid isPermaLink="false">acme:JOB-0042</guid>');
    expect(rss).toContain('<link>https://app.example.com/careers/acme/senior-frontend-engineer</link>');
  });
});

const boardJob: BoardJob = {
  id: 'job_1',
  referenceCode: 'JOB-0042',
  title: 'Senior Frontend Engineer',
  descriptionHtml: '<p>Build</p>',
  location: 'Pune',
  city: 'Pune',
  state: null,
  country: 'India',
  jobType: 'FULL_TIME',
  remoteType: 'HYBRID',
  experience: '5–8 years',
  applyUrl: 'https://app.example.com/careers/acme/senior-frontend-engineer',
  company: 'Acme Staffing',
};

describe('job-board publishers', () => {
  it('offers feed boards always and API boards only when configured (or faked outside production)', () => {
    expect(boardOptions(createJobBoardPublishers({ fakeEnabled: false, jobBoards: {} })).map((option) => `${option.board}:${option.mode}`)).toEqual([
      'INDEED:live',
      'LINKEDIN:live',
      'GENERIC:live',
      'NAUKRI:off',
      'DICE:off',
    ]);
    const mixed = createJobBoardPublishers({ fakeEnabled: true, jobBoards: { NAUKRI: { apiUrl: 'https://naukri.example/api', apiKey: 'k' } } });
    expect(mixed.get('NAUKRI')).toBeInstanceOf(HttpJobBoardPublisher);
    expect(mixed.get('DICE')).toBeInstanceOf(FakeJobBoardPublisher);
  });

  it('pushes and removes a job over HTTP, classifying failures', async () => {
    const calls: { url: string; method: string; body?: string; auth?: string }[] = [];
    let status = 201;
    const fetcher: BoardFetch = async (url, init) => {
      calls.push({ url, method: init.method, body: init.body, auth: init.headers.authorization });
      return { ok: status < 400, status, json: async () => ({ id: 987, url: 'https://naukri.example/job/987' }), text: async () => 'bad payload' };
    };
    const publisher = new HttpJobBoardPublisher('NAUKRI', { apiUrl: 'https://naukri.example/api/', apiKey: 'secret' }, fetcher);

    await expect(publisher.publish(boardJob, null)).resolves.toEqual({ externalId: '987', externalUrl: 'https://naukri.example/job/987' });
    expect(calls[0]).toMatchObject({ url: 'https://naukri.example/api/jobs', method: 'POST', auth: 'Bearer secret' });
    expect(JSON.parse(calls[0]!.body!)).toMatchObject({ reference: 'JOB-0042', applyUrl: boardJob.applyUrl });

    await publisher.publish(boardJob, '987');
    expect(calls[1]).toMatchObject({ url: 'https://naukri.example/api/jobs/987', method: 'PUT' });

    status = 422;
    await expect(publisher.publish(boardJob, null)).rejects.toMatchObject({ retryable: false, message: expect.stringContaining('422') });
    status = 503;
    await expect(publisher.publish(boardJob, null)).rejects.toMatchObject({ retryable: true });
    status = 404;
    await expect(publisher.unpublish('987')).resolves.toBeUndefined();
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE' });
  });

  it('fake publisher records calls and can be told to fail', async () => {
    const fake = new FakeJobBoardPublisher('DICE');
    const first = await fake.publish(boardJob, null);
    expect(first.externalId).toMatch(/^fake-dice-/);
    fake.failNext = new JobBoardError('nope', false);
    await expect(fake.publish(boardJob, null)).rejects.toThrow('nope');
    await fake.unpublish(first.externalId!);
    expect(fake.removed).toEqual([first.externalId]);
  });
});

describe('careers upload tokens', () => {
  const config = { get: () => ({ encryptionKey: Buffer.alloc(32, 7) }) } as unknown as ConfigService<AppConfig, true>;
  const service = new CareersApplyService(null as never, null as never, null as never, null as never, null as never, config);

  it('signs, verifies and expires', () => {
    const now = new Date('2026-12-23T10:00:00Z');
    const token = service.signUpload('tenant_1', 'resume_1', now);
    expect(service.verifyUpload(token, now)).toEqual({ tenantId: 'tenant_1', resumeId: 'resume_1' });
    expect(service.verifyUpload(token, new Date(now.getTime() + 31 * 60_000))).toBeNull();
    const [payload] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ t: 'tenant_2', r: 'resume_1', e: now.getTime() + 60_000 })).toString('base64url');
    expect(service.verifyUpload(`${forged}.${token.split('.')[1]}`, now)).toBeNull();
    expect(service.verifyUpload(`${payload}.x`, now)).toBeNull();
    expect(service.verifyUpload('garbage', now)).toBeNull();
  });
});
