import { builderDefinitionSchema, builderExportSchema } from '@talentflow/types';

import { compileDefinition } from './compile';
import { registryProblems } from './registry';

const CONTEXT = {
  tenantId: 'tenant-1',
  calendar: { timezone: 'UTC', weekStartsOn: 1 as const, fiscalYearStartMonth: 1 },
  scopeUserIds: ['user-1'],
  ownerId: null,
  limit: 100,
  now: new Date('2026-12-19T10:00:00Z'),
};

describe('report builder registry', () => {
  it('maps every catalogue field to SQL and nothing else', () => {
    expect(registryProblems()).toEqual([]);
  });
});

describe('report builder definitions', () => {
  it('rejects unknown fields, wrong operators and impossible aggregates', () => {
    const base = { entity: 'placements', columns: ['candidate'] };
    expect(builderDefinitionSchema.safeParse(base).success).toBe(true);
    expect(builderDefinitionSchema.safeParse({ ...base, columns: ['"; DROP TABLE users; --'] }).success).toBe(false);
    expect(builderDefinitionSchema.safeParse({ ...base, columns: ['nope'] }).success).toBe(false);
    expect(builderDefinitionSchema.safeParse({ ...base, filters: [{ field: 'fee', op: 'contains', value: 'x' }] }).success).toBe(false);
    expect(
      builderDefinitionSchema.safeParse({ entity: 'placements', groupBy: { field: 'client' }, measures: [{ fn: 'sum', field: 'client' }] }).success,
    ).toBe(false);
    expect(builderDefinitionSchema.safeParse({ ...base, filters: [{ field: 'status', op: 'eq', value: 'BOGUS' }] }).success).toBe(false);
    expect(builderDefinitionSchema.safeParse({ ...base, measures: [{ fn: 'count' }] }).success).toBe(false);
  });

  it('parses a definition carried as JSON in an export query', () => {
    const parsed = builderExportSchema.safeParse({ format: 'csv', definition: JSON.stringify({ entity: 'jobs', columns: ['title'] }) });
    expect(parsed.success).toBe(true);
    expect(builderExportSchema.safeParse({ format: 'csv', definition: '{not json' }).success).toBe(false);
  });
});

describe('report builder SQL', () => {
  it('binds every value and keeps tenant predicates on the base table and each join', () => {
    const definition = builderDefinitionSchema.parse({
      entity: 'applications',
      columns: ['candidate', 'client', 'stage'],
      filters: [
        { field: 'client', op: 'contains', value: "Acme'; DROP TABLE users; --" },
        { field: 'created_at', op: 'in_period', value: 'this_month' },
        { field: 'status', op: 'in', value: ['ACTIVE'] },
      ],
    });
    const { sql, keys } = compileDefinition(definition, CONTEXT);
    expect(keys).toEqual(['candidate', 'client', 'stage']);
    expect(sql.text).not.toContain('DROP TABLE');
    expect(sql.values).toContain("%Acme'; DROP TABLE users; --%");
    expect(sql.values).toContain('tenant-1');
    // Base table, candidates, jobs (required by client), clients and stages.
    expect(sql.text.match(/"tenantId" = \$\d+/g)?.length).toBe(5);
    expect(sql.text).toContain('t."deletedAt" IS NULL');
    expect(sql.text).toMatch(/COALESCE\(t\."ownerId", t\."createdById"\) = ANY\(\$\d+::text\[\]\)/);
    // The jobs join precedes the clients join that depends on it.
    expect(sql.text.indexOf('"jobs" j')).toBeLessThan(sql.text.indexOf('"clients" c'));
  });

  it('groups dates into tenant-local buckets with aggregates', () => {
    const definition = builderDefinitionSchema.parse({
      entity: 'placements',
      groupBy: { field: 'start_date', granularity: 'quarter' },
      measures: [{ fn: 'count' }, { fn: 'sum', field: 'fee' }],
    });
    const { sql, keys } = compileDefinition(definition, { ...CONTEXT, scopeUserIds: null, calendar: { ...CONTEXT.calendar, timezone: 'Asia/Kolkata' } });
    expect(keys).toEqual(['group', 'measure:0', 'measure:1']);
    expect(sql.text).toContain("date_trunc('quarter'");
    expect(sql.text).toContain('SUM(t."feeCents")');
    expect(sql.text).toContain('GROUP BY 1');
    expect(sql.values).toContain('Asia/Kolkata');
    expect(sql.text).not.toContain('= ANY(');
  });

  it('matches nothing for an empty scope', () => {
    const definition = builderDefinitionSchema.parse({ entity: 'deals', columns: ['name'] });
    expect(compileDefinition(definition, { ...CONTEXT, scopeUserIds: [] }).sql.text).toContain('FALSE');
  });
});
