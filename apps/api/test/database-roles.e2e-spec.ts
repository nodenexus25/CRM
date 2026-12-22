import { createRequestContext, requestContext } from '@/common/request-context';

import { createCandidate, createTenantScenario, type TenantScenario } from './factories';
import { disconnectTestDatabases, resetDatabase } from './utils/db';
import { createTestApp, type TestApp } from './utils/test-app';
import { TEST_ROLE, TEST_SYSTEM_ROLE } from './utils/test-env';

/**
 * Phase 5 / Module 0: the API itself runs as the restricted runtime role, and
 * Postgres RLS is the backstop if layer 2 is ever bypassed.
 *
 * These assertions go through the application's own `PrismaService`, not a
 * hand-built connection, so they prove what production does.
 */
describe('Database roles and RLS binding (e2e)', () => {
  let testApp: TestApp;
  let alpha: TenantScenario;
  let beta: TenantScenario;

  beforeAll(async () => {
    testApp = await createTestApp();
  });

  beforeEach(async () => {
    await resetDatabase();
    alpha = await createTenantScenario({ name: 'Alpha Roles' });
    beta = await createTenantScenario({ name: 'Beta Roles' });
    await createCandidate(alpha.tenant.id);
    await createCandidate(alpha.tenant.id);
    await createCandidate(beta.tenant.id);
  });

  afterAll(async () => {
    await testApp.close();
    await disconnectTestDatabases();
  });

  const inTenant = <T>(tenantId: string, work: () => Promise<T>) =>
    // Await inside the scope: a Prisma query is a lazy thenable.
    requestContext.run(createRequestContext({ tenantId }), async () => await work());

  it('connects as the restricted runtime role, which is neither owner, superuser nor BYPASSRLS', async () => {
    const [who] = await testApp.prisma.raw.$queryRaw<
      { user: string; superuser: boolean; bypass: boolean; owned: number }[]
    >`
      SELECT current_user AS user, r.rolsuper AS superuser, r.rolbypassrls AS bypass,
             (SELECT count(*)::int FROM pg_class c WHERE c.relowner = r.oid) AS owned
        FROM pg_roles r WHERE r.rolname = current_user`;

    expect(who).toEqual({ user: TEST_ROLE, superuser: false, bypass: false, owned: 0 });
  });

  it('cannot run DDL', async () => {
    await expect(testApp.prisma.raw.$executeRawUnsafe('CREATE TABLE rls_probe (id int)')).rejects.toThrow(
      /permission denied/i,
    );
  });

  it('returns zero rows for a raw query without app.tenant_id', async () => {
    const rows = await testApp.prisma.raw.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM candidates`;
    expect(rows[0]?.n).toBe(0);
  });

  it('returns only the current tenant’s rows for a raw query in a tenant context, even with no WHERE', async () => {
    const rows = await inTenant(alpha.tenant.id, () =>
      testApp.prisma.client.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM candidates`,
    );
    expect(rows[0]?.n).toBe(2);
  });

  it('binds interactive and batch transactions to the tenant', async () => {
    const interactive = await inTenant(beta.tenant.id, () =>
      testApp.prisma.client.$transaction(async (tx) => {
        const [row] = await tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM candidates`;
        const [guc] = await tx.$queryRaw<{ t: string }[]>`SELECT current_setting('app.tenant_id', true) AS t`;
        return { n: row?.n, t: guc?.t };
      }),
    );
    expect(interactive).toEqual({ n: 1, t: beta.tenant.id });

    const [count, raw] = await inTenant(alpha.tenant.id, () =>
      testApp.prisma.client.$transaction([
        testApp.prisma.client.candidate.count(),
        testApp.prisma.client.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM candidates`,
      ]),
    );
    expect(count).toBe(2);
    expect(raw[0]?.n).toBe(2);
  });

  it('keeps statements inside an interactive transaction on its connection (rollback is atomic)', async () => {
    // Pins Prisma's `__internalParams.transaction`: if detection broke, the
    // extension would send each statement on its own batch and the insert would
    // escape the rollback.
    await expect(
      inTenant(alpha.tenant.id, () =>
        testApp.prisma.client.$transaction(async (tx) => {
          await tx.candidate.create({ data: { firstName: 'Rolled', lastName: 'Back' } as never });
          throw new Error('abort');
        }),
      ),
    ).rejects.toThrow('abort');

    const count = await inTenant(alpha.tenant.id, () =>
      testApp.prisma.client.candidate.count({ where: { firstName: 'Rolled' } }),
    );
    expect(count).toBe(0);
  });

  it('cannot insert a row for another tenant even through raw SQL', async () => {
    await expect(
      inTenant(alpha.tenant.id, () =>
        testApp.prisma.client.$executeRaw`
          INSERT INTO candidates (id, "tenantId", "firstName", "lastName", "updatedAt")
          VALUES (gen_random_uuid()::text, ${beta.tenant.id}, 'Mallory', 'Cross', now())`,
      ),
    ).rejects.toThrow(/row-level security/i);
  });

  it('asSystem uses the audited system role, which sees every tenant by policy', async () => {
    const result = await testApp.prisma.asSystem(async () => {
      const [who] = await testApp.prisma.raw.$queryRaw<{ user: string }[]>`SELECT current_user AS user`;
      const total = await testApp.prisma.client.candidate.count();
      return { user: who?.user, total };
    });
    expect(result).toEqual({ user: TEST_SYSTEM_ROLE, total: 3 });
  });

  it('re-dispatches a client reference captured before asSystem to the system role', async () => {
    const captured = testApp.prisma.client;
    const total = await testApp.prisma.asSystem(() => captured.candidate.count());
    expect(total).toBe(3);
  });

  it('the GUC never leaks onto a pooled connection after the statement', async () => {
    await inTenant(alpha.tenant.id, () => testApp.prisma.client.candidate.findMany());
    const rows = await testApp.prisma.raw.$queryRaw<{ t: string | null }[]>`
      SELECT nullif(current_setting('app.tenant_id', true), '') AS t`;
    expect(rows[0]?.t ?? null).toBeNull();
  });
});
