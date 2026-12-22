import { announcementMatches } from './announcements.service';
import { evaluateFlag, rolloutBucket, type FlagRule } from './feature-flags.service';

const flag = (overrides: Partial<FlagRule> = {}): FlagRule => ({
  key: 'new-pipeline',
  enabled: true,
  rolloutPercent: 100,
  plans: [],
  tenantAllow: [],
  tenantDeny: [],
  ...overrides,
});

describe('feature flag rules', () => {
  it('puts a workspace in the same bucket every time, between 0 and 99', () => {
    const bucket = rolloutBucket('new-pipeline', 'tenant-1');
    expect(rolloutBucket('new-pipeline', 'tenant-1')).toBe(bucket);
    expect(bucket).toBeGreaterThanOrEqual(0);
    expect(bucket).toBeLessThan(100);
  });

  it('spreads workspaces roughly evenly across buckets', () => {
    const ids = Array.from({ length: 2000 }, (_, i) => `tenant-${i}`);
    const on = ids.filter((id) => evaluateFlag(flag({ rolloutPercent: 25 }), id, 'GROWTH')).length;
    expect(on / ids.length).toBeGreaterThan(0.2);
    expect(on / ids.length).toBeLessThan(0.3);
  });

  it('buckets independently per flag', () => {
    const ids = Array.from({ length: 200 }, (_, i) => `tenant-${i}`);
    const differ = ids.filter((id) => rolloutBucket('a', id) !== rolloutBucket('b', id)).length;
    expect(differ).toBeGreaterThan(150);
  });

  it('is monotonic: raising the rollout never turns a workspace off', () => {
    const ids = Array.from({ length: 300 }, (_, i) => `tenant-${i}`);
    for (const id of ids) {
      if (evaluateFlag(flag({ rolloutPercent: 10 }), id, null)) expect(evaluateFlag(flag({ rolloutPercent: 40 }), id, null)).toBe(true);
    }
  });

  it('lets deny win over allow, and allow win over a disabled flag', () => {
    expect(evaluateFlag(flag({ tenantAllow: ['t'], tenantDeny: ['t'] }), 't', null)).toBe(false);
    expect(evaluateFlag(flag({ enabled: false, rolloutPercent: 0, tenantAllow: ['t'] }), 't', null)).toBe(true);
    expect(evaluateFlag(flag({ enabled: false }), 't', null)).toBe(false);
  });

  it('limits a flag to its plans', () => {
    expect(evaluateFlag(flag({ plans: ['PRO'] }), 't', 'PRO')).toBe(true);
    expect(evaluateFlag(flag({ plans: ['PRO'] }), 't', 'STARTER')).toBe(false);
    expect(evaluateFlag(flag({ plans: ['PRO'] }), 't', null)).toBe(false);
  });

  it('is off for everyone at 0% unless allow-listed', () => {
    const ids = Array.from({ length: 100 }, (_, i) => `tenant-${i}`);
    expect(ids.some((id) => evaluateFlag(flag({ rolloutPercent: 0 }), id, null))).toBe(false);
  });
});

describe('announcement targeting', () => {
  const now = new Date('2026-12-20T10:00:00Z');
  const base = { plans: [], tenantIds: [], permission: null, startsAt: new Date('2026-12-19T00:00:00Z'), endsAt: null };
  const audience = { tenantId: 't1', planCode: 'GROWTH', permissions: ['candidates:read'], now };

  it('shows an untargeted announcement inside its window', () => {
    expect(announcementMatches(base, audience)).toBe(true);
    expect(announcementMatches({ ...base, startsAt: new Date('2026-12-21T00:00:00Z') }, audience)).toBe(false);
    expect(announcementMatches({ ...base, endsAt: new Date('2026-12-20T09:00:00Z') }, audience)).toBe(false);
  });

  it('targets by workspace, plan and permission', () => {
    expect(announcementMatches({ ...base, tenantIds: ['t2'] }, audience)).toBe(false);
    expect(announcementMatches({ ...base, tenantIds: ['t1'] }, audience)).toBe(true);
    expect(announcementMatches({ ...base, plans: ['PRO'] }, audience)).toBe(false);
    expect(announcementMatches({ ...base, plans: ['GROWTH'] }, audience)).toBe(true);
    expect(announcementMatches({ ...base, permission: 'billing:manage' }, audience)).toBe(false);
    expect(announcementMatches({ ...base, permission: 'candidates:read' }, audience)).toBe(true);
  });
});
