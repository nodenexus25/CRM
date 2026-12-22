import { IdleWorker, originMatcher, parseProcessRole, runsWorkers, servesApi } from './process-role';

// A stand-in for BullMQ's Worker: records the options it was built with, no Redis.
jest.mock('bullmq', () => ({
  Worker: class {
    constructor(
      public readonly name: string,
      public readonly processor: unknown,
      public readonly opts: Record<string, unknown>,
    ) {}
  },
}));

describe('process role', () => {
  it('defaults to all and accepts api and worker', () => {
    expect(parseProcessRole(undefined)).toBe('all');
    expect(parseProcessRole('')).toBe('all');
    expect(parseProcessRole(' API ')).toBe('api');
    expect(parseProcessRole('worker')).toBe('worker');
    expect(() => parseProcessRole('both')).toThrow(/PROCESS_ROLE/);
  });

  it('splits HTTP and queue consumption', () => {
    expect([runsWorkers('all'), servesApi('all')]).toEqual([true, true]);
    expect([runsWorkers('api'), servesApi('api')]).toEqual([false, true]);
    expect([runsWorkers('worker'), servesApi('worker')]).toEqual([true, false]);
  });

  it('builds workers that never start consuming', () => {
    const worker = new IdleWorker('noop', async () => null, { connection: { host: 'redis' }, concurrency: 2, autorun: true });
    expect(worker.opts).toMatchObject({ autorun: false, concurrency: 2, connection: { host: 'redis' } });
  });
});

describe('CORS origins', () => {
  const allowed = originMatcher('https://app.talentflow.app, https://*.talentflow.app,http://localhost:3000/');

  it('matches exact origins and one workspace label', () => {
    expect(allowed('https://app.talentflow.app')).toBe(true);
    expect(allowed('http://localhost:3000')).toBe(true);
    expect(allowed('https://acme.talentflow.app')).toBe(true);
    expect(allowed('https://ACME-2.talentflow.app')).toBe(true);
  });

  it('refuses nested labels, look-alike hosts, other schemes and no origin', () => {
    expect(allowed('https://a.b.talentflow.app')).toBe(false);
    expect(allowed('https://talentflow.app')).toBe(false);
    expect(allowed('https://acme.talentflow.app.evil.com')).toBe(false);
    expect(allowed('https://eviltalentflow.app')).toBe(false);
    expect(allowed('http://acme.talentflow.app')).toBe(false);
    expect(allowed(undefined)).toBe(false);
  });

  it('rejects patterns that are not a whole leading label', () => {
    expect(() => originMatcher('https://app*.talentflow.app')).toThrow(/WEB_ORIGIN/);
    expect(() => originMatcher('https://*.*.talentflow.app')).toThrow(/WEB_ORIGIN/);
  });
});
