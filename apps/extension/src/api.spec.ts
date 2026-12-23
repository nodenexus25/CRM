import { candidatePayload, normalizeApiUrl, originPattern, TalentFlowClient, validateKey } from './api';
import type { CapturedProfile } from './profile';

const profile: CapturedProfile = {
  firstName: 'Ada',
  lastName: '',
  headline: null,
  currentTitle: 'Engineer',
  currentCompany: null,
  locationCity: null,
  locationCountry: null,
  email: 'ada@example.test',
  phone: null,
  linkedinUrl: 'https://www.linkedin.com/in/ada',
  githubUrl: null,
  websiteUrl: null,
  sourceUrl: 'https://www.linkedin.com/in/ada',
  via: 'linkedin',
};

describe('API settings', () => {
  it('normalises the API address and insists on https away from localhost', () => {
    expect(normalizeApiUrl('https://api.talentflow.app')).toBe('https://api.talentflow.app/api/v1');
    expect(normalizeApiUrl('https://api.talentflow.app/api/v1/open/')).toBe('https://api.talentflow.app/api/v1');
    expect(normalizeApiUrl('http://localhost:4000/api/v1')).toBe('http://localhost:4000/api/v1');
    expect(() => normalizeApiUrl('http://api.talentflow.app')).toThrow(/https/);
    expect(() => normalizeApiUrl('https://user:pass@api.test')).toThrow(/user name/);
    expect(() => normalizeApiUrl('not a url')).toThrow();
    expect(originPattern('https://api.talentflow.app/api/v1')).toBe('https://api.talentflow.app/*');
  });

  it('accepts only TalentFlow API keys', () => {
    expect(validateKey(`  tf_live_${'a'.repeat(32)} `)).toBe(`tf_live_${'a'.repeat(32)}`);
    expect(() => validateKey('sk-123')).toThrow(/tf_live_/);
  });
});

describe('API client', () => {
  function stub(status: number, body: unknown) {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const fetcher = async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    };
    return { calls, client: new TalentFlowClient({ apiUrl: 'https://api.test', apiKey: 'tf_live_secret' }, fetcher) };
  }

  it('sends the key as a bearer token without cookies and unwraps the envelope', async () => {
    const { calls, client } = stub(200, { data: { id: 'u1', name: 'Rita', email: 'r@a.test', workspace: { id: 't1' }, scopes: [], appUrl: 'https://app.test' } });
    expect((await client.me()).name).toBe('Rita');
    expect(calls[0]?.url).toBe('https://api.test/api/v1/open/me');
    expect((calls[0]?.init?.headers as Record<string, string>).Authorization).toBe('Bearer tf_live_secret');
    expect(calls[0]?.init?.credentials).toBe('omit');
    expect(calls[0]?.init?.redirect).toBe('error');
  });

  it('creates candidates with only the filled fields, the source and the duplicate override', async () => {
    const body = candidatePayload(profile, true);
    expect(body).toEqual({
      firstName: 'Ada',
      lastName: '-',
      email: 'ada@example.test',
      currentTitle: 'Engineer',
      linkedinUrl: 'https://www.linkedin.com/in/ada',
      source: 'LINKEDIN',
      sourceDetail: 'Browser extension: www.linkedin.com',
      allowDuplicate: true,
    });
    expect(candidatePayload({ ...profile, via: 'page', sourceUrl: 'https://blog.test/about' }, false)).toMatchObject({ source: 'OTHER', sourceDetail: 'Browser extension: blog.test' });
    expect(candidatePayload(profile, false)).not.toHaveProperty('allowDuplicate');

    const { calls, client } = stub(201, { data: { id: 'c1', firstName: 'Ada', lastName: '-' } });
    await client.createCandidate(profile);
    expect(calls[0]?.url).toBe('https://api.test/api/v1/open/candidates');
    expect(calls[0]?.init?.method).toBe('POST');
  });

  it('checks duplicates and searches open jobs', async () => {
    const dup = stub(200, { data: [{ id: 'c9', name: 'Ada L', currentCompany: null, matchType: 'EMAIL', score: 1 }] });
    expect(await dup.client.duplicates(profile)).toHaveLength(1);
    expect(dup.calls[0]?.url).toBe('https://api.test/api/v1/open/candidates/duplicates');
    expect(JSON.parse(String(dup.calls[0]?.init?.body))).toMatchObject({ email: 'ada@example.test', firstName: 'Ada' });

    const jobs = stub(200, { data: [], meta: { total: 0 } });
    await jobs.client.openJobs(' data ');
    expect(jobs.calls[0]?.url).toBe('https://api.test/api/v1/open/jobs?status=OPEN&pageSize=20&q=data');
  });

  it('turns API errors into readable messages', async () => {
    await expect(stub(401, { statusCode: 401, message: 'Unauthorized' }).client.me()).rejects.toMatchObject({ status: 401, message: expect.stringContaining('not accepted') });
    await expect(stub(409, { statusCode: 409, code: 'CONFLICT', message: 'A candidate with this email exists' }).client.createCandidate(profile)).rejects.toMatchObject({
      status: 409,
      code: 'CONFLICT',
      message: 'A candidate with this email exists',
    });
    const offline = new TalentFlowClient({ apiUrl: 'https://api.test', apiKey: 'k' }, async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(offline.me()).rejects.toMatchObject({ status: 0, message: expect.stringContaining('Could not reach') });
  });
});
