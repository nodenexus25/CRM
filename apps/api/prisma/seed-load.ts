/**
 * TalentFlow — bulk load for search and reporting performance.
 *
 * Run with:  pnpm db:seed:load   (or `pnpm --filter @talentflow/api prisma:seed:load`)
 *
 * Phase 4 adds the reporting volume (`SEED_LOAD_PIPELINE=false` skips it): for
 * the default 100 000 candidates, 300 000 applications, 50 000 submissions,
 * 20 000 interviews and 5 000 placements spread over three years, so the
 * metrics layer, dashboards, reports and exports can be timed against a
 * production-sized workspace. Request a rollup backfill afterwards
 * (`POST /metrics/backfill`) and see `docs/PHASE-4-VERIFICATION.md` for targets.
 *
 * The demo seed (`seed.ts`) produces a realistic but small workspace (~100
 * candidates). Search, duplicate detection and the list filters all rely on
 * `pg_trgm` and GIN indexes, and those only start behaving like production once
 * the table has a real volume of rows — a missing or unused index is invisible
 * at 100 rows and a full scan at 100k.
 *
 * This script tops the demo workspace up to `SEED_LOAD_COUNT` (default 100 000)
 * candidates using a single `INSERT ... SELECT FROM generate_series`, so it is
 * bounded by Postgres rather than by Node round-trips. Load rows are prefixed
 * `load_` and deleted before each run, which keeps the script idempotent and
 * leaves the curated demo data untouched.
 *
 * After running it, check a filter plan with:
 *   EXPLAIN (ANALYZE, BUFFERS) SELECT id FROM candidates
 *     WHERE "tenantId" = '...' AND "searchVector" @@ websearch_to_tsquery('simple', 'engineer')
 *     ORDER BY "createdAt" DESC LIMIT 25;
 */
import { resolve } from 'node:path';

import { PrismaClient } from '@prisma/client';
import { config as loadEnv } from 'dotenv';

loadEnv({ path: resolve(process.cwd(), '../../.env'), quiet: true });
loadEnv({ path: resolve(process.cwd(), '.env.local'), quiet: true });
loadEnv({ path: resolve(process.cwd(), '.env'), quiet: true });

const prisma = new PrismaClient();

const DEMO_TENANT_SLUG = 'acme-demo';

const FIRST_NAMES = [
  'Aarav', 'Sofia', 'Liam', 'Mei', 'Noah', 'Amara', 'Ethan', 'Priya',
  'Lucas', 'Zara', 'Mateo', 'Hana', 'Omar', 'Elena', 'Kai', 'Isabel',
  'Ravi', 'Nina', 'Diego', 'Leila', 'Tomas', 'Anya', 'Marco', 'Yuki',
];

const LAST_NAMES = [
  'Sharma', 'Rossi', 'Nakamura', 'Okafor', 'Silva', 'Kowalski', 'Haddad',
  'Nguyen', 'Petrov', 'Almeida', 'Fischer', 'Novak', 'Ibrahim', 'Fernandez',
  'Kaur', 'Larsen', 'Moretti', 'Chen', 'Abadi', 'Duarte',
];

const TITLES = [
  'Backend Engineer', 'Frontend Engineer', 'Full Stack Engineer', 'Platform Engineer',
  'Site Reliability Engineer', 'Data Engineer', 'Machine Learning Engineer',
  'DevOps Engineer', 'Mobile Engineer', 'Engineering Manager', 'Product Designer',
  'QA Engineer', 'Security Engineer', 'Solutions Architect', 'Technical Lead',
];

const COMPANIES = [
  'Northwind Retail Group', 'Globex Financial', 'Initech Payments', 'Umbrella Health',
  'Acme Industrial', 'Stark Logistics', 'Wayne Manufacturing', 'Soylent Foods',
  'Hooli Cloud', 'Vandelay Imports', 'Pied Piper', 'Cyberdyne Robotics',
];

const CITIES = [
  'Austin', 'Seattle', 'Denver', 'Boston', 'Chicago', 'Atlanta', 'Portland',
  'San Diego', 'Minneapolis', 'Phoenix', 'Raleigh', 'Nashville',
];

const STATES = [
  'TX', 'WA', 'CO', 'MA', 'IL', 'GA', 'OR', 'CA', 'MN', 'AZ', 'NC', 'TN',
];

async function main(): Promise<void> {
  const startedAt = Date.now();
  const target = Number(process.env.SEED_LOAD_COUNT ?? 100_000);

  if (!Number.isFinite(target) || target <= 0) {
    throw new Error(`SEED_LOAD_COUNT must be a positive integer (received "${process.env.SEED_LOAD_COUNT}")`);
  }

  const tenant = await prisma.tenant.findFirst({
    where: { slug: DEMO_TENANT_SLUG },
    select: { id: true, name: true },
  });

  if (!tenant) {
    throw new Error(`Workspace "${DEMO_TENANT_SLUG}" not found — run \`pnpm db:seed\` first.`);
  }

  const recruiter = await prisma.user.findFirst({
    where: { tenantId: tenant.id, email: { endsWith: '@acme-demo.test' } },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });

  console.log('\nTalentFlow bulk load\n--------------------');
  console.log(`  workspace        ${tenant.name} (${tenant.id})`);
  console.log(`  target           ${target.toLocaleString()} candidates`);

  console.log('  clearing previous load rows…');
  for (const table of ['placements', 'interviews', 'stage_history', 'applications']) {
    await prisma.$executeRawUnsafe(`DELETE FROM ${table} WHERE "tenantId" = $1 AND id LIKE $2`, tenant.id, 'load_%');
  }
  const removed = await prisma.$executeRawUnsafe(
    'DELETE FROM candidates WHERE "tenantId" = $1 AND id LIKE $2',
    tenant.id,
    'load_%',
  );
  if (removed > 0) console.log(`  removed          ${removed.toLocaleString()} rows`);

  const inserted = await prisma.$executeRawUnsafe(
    `
    INSERT INTO candidates (
      id, "tenantId",
      "firstName", "lastName", email, phone,
      "currentTitle", "currentCompany",
      "locationCity", "locationState", "locationCountry",
      "totalExperienceMonths", "relevantExperienceMonths", "experienceLevel",
      "workAuthorization", availability, "noticePeriodDays",
      "expectedSalaryCents", "expectedSalaryCurrency",
      source, status, "isHot", tags, "customFields",
      "dedupeKey", "emailNormalized", "phoneNormalized",
      "ownerId", "createdAt", "updatedAt"
    )
    SELECT
      'load_' || lpad(i::text, 6, '0'),
      $1::text,
      ($2::text[])[1 + (i % array_length($2::text[], 1))],
      ($3::text[])[1 + ((i * 7) % array_length($3::text[], 1))],
      lower(($2::text[])[1 + (i % array_length($2::text[], 1))]) || '.' ||
        lower(($3::text[])[1 + ((i * 7) % array_length($3::text[], 1))]) || i || '@load-mail.test',
      '+1 ' || (200 + (i % 790)) || ' 555 ' || lpad((1000 + (i % 9000))::text, 4, '0'),
      ($4::text[])[1 + ((i * 3) % array_length($4::text[], 1))],
      ($5::text[])[1 + ((i * 5) % array_length($5::text[], 1))],
      ($6::text[])[1 + ((i * 11) % array_length($6::text[], 1))],
      ($7::text[])[1 + ((i * 13) % array_length($7::text[], 1))],
      'United States',
      24 + (i % 192),
      24 + (i % 192) - (i % 12),
      (ARRAY['JUNIOR','MID','SENIOR','LEAD','PRINCIPAL'])[1 + (i % 5)]::"ExperienceLevel",
      'UNKNOWN'::"WorkAuthorization",
      (ARRAY['IMMEDIATE','TWO_WEEKS','ONE_MONTH','TWO_MONTHS','THREE_MONTHS'])[1 + (i % 5)]::"Availability",
      (ARRAY[0,14,30,60])[1 + (i % 4)],
      12000000 + (i % 9000000),
      'USD',
      (ARRAY['LINKEDIN','INDEED','JOB_BOARD','REFERRAL','WEBSITE','AGENCY','MANUAL'])[1 + (i % 7)]::"CandidateSource",
      'ACTIVE',
      (i % 9 = 0),
      ARRAY['load-test'],
      '{}'::jsonb,
      lower(($2::text[])[1 + (i % array_length($2::text[], 1))]) || ' ' ||
        lower(($3::text[])[1 + ((i * 7) % array_length($3::text[], 1))]) || '|' || i,
      lower(($2::text[])[1 + (i % array_length($2::text[], 1))]) || '.' ||
        lower(($3::text[])[1 + ((i * 7) % array_length($3::text[], 1))]) || i || '@load-mail.test',
      (200 + (i % 790))::text || '555' || lpad((1000 + (i % 9000))::text, 4, '0'),
      $8::text,
      now() - (((i * 7919) % 1095) * interval '1 day'),
      now() - (((i * 7919) % 1095) * interval '1 day')
    FROM generate_series(1, $9::int) AS i
    `,
    tenant.id,
    FIRST_NAMES,
    LAST_NAMES,
    TITLES,
    COMPANIES,
    CITIES,
    STATES,
    recruiter?.id ?? null,
    target,
  );

  const total = await prisma.candidate.count({ where: { tenantId: tenant.id } });

  console.log(`  inserted         ${inserted.toLocaleString()} rows`);
  console.log(`  tenant total     ${total.toLocaleString()} candidates`);

  if (process.env.SEED_LOAD_PIPELINE !== 'false') {
    const pipeline = await loadPipeline(tenant.id, target);
    console.log(`  applications     ${pipeline.applications.toLocaleString()} (${pipeline.submissions.toLocaleString()} submitted)`);
    console.log(`  interviews       ${pipeline.interviews.toLocaleString()}`);
    console.log(`  placements       ${pipeline.placements.toLocaleString()}`);
  }
  console.log(`\n  done in ${((Date.now() - startedAt) / 1000).toFixed(1)}s\n`);
}

/**
 * Three applications per load candidate (each to a different job), over three
 * years. With `n` the application's global index: every 6th is submitted,
 * every 15th interviewed, every 60th placed, and `n % 6 = 3` rejected.
 */
async function loadPipeline(
  tenantId: string,
  candidates: number,
): Promise<{ applications: number; submissions: number; interviews: number; placements: number }> {
  const jobs = await prisma.job.findMany({
    where: { tenantId, deletedAt: null },
    orderBy: { id: 'asc' },
    select: { id: true, clientId: true, pipelineStages: { select: { id: true, key: true } } },
  });
  const recruiters = await prisma.user.findMany({
    where: { tenantId, deletedAt: null, status: 'ACTIVE' },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });
  if (jobs.length < 3 || recruiters.length === 0) throw new Error('The demo workspace needs at least 3 jobs and one user.');
  // Jobs without a private board use the tenant-default stages (`jobId` null).
  const defaults = await prisma.jobPipelineStage.findMany({ where: { tenantId, jobId: null }, select: { id: true, key: true } });
  const stage = (key: string) =>
    jobs.map((job) => {
      const own = job.pipelineStages.length ? job.pipelineStages : defaults;
      const found = own.find((entry) => entry.key === key) ?? own[0];
      if (!found) throw new Error(`No pipeline stages for job ${job.id}`);
      return found.id;
    });

  // Shared expressions: `n` is the 0-based application index, `j` its job.
  const applied = `now() - (((n::bigint * 7919) % 1095) * interval '1 day') - ((n % 24) * interval '1 hour')`;
  const params = [
    tenantId,
    jobs.map((job) => job.id),
    jobs.map((job) => job.clientId),
    stage('sourced'),
    stage('submitted'),
    stage('interview'),
    stage('placed'),
    stage('rejected'),
    recruiters.map((user) => user.id),
    candidates,
  ];
  const series = `
    FROM (
      SELECT (c - 1) * 3 + k AS n, c, k,
             1 + (((c - 1) * 3 + k) % array_length($2::text[], 1)) AS j
      FROM generate_series(1, $10::int) AS c, generate_series(0, 2) AS k
    ) AS s`;
  const owner = `($9::text[])[1 + (n % array_length($9::text[], 1))]`;

  const applications = await prisma.$executeRawUnsafe(
    `
    INSERT INTO applications (
      id, "tenantId", "jobId", "candidateId", "stageId", status, "submissionStatus",
      "submittedAt", "submittedById", "isRejected", "rejectedAt", source,
      "appliedAt", "stageEnteredAt", "lastStageChangedAt", "ownerId", "createdById", "createdAt", "updatedAt"
    )
    SELECT
      'load_app_' || n,
      $1::text,
      ($2::text[])[j],
      'load_' || lpad(c::text, 6, '0'),
      CASE WHEN n % 60 = 0 THEN ($7::text[])[j]
           WHEN n % 15 = 0 THEN ($6::text[])[j]
           WHEN n % 6 = 0 THEN ($5::text[])[j]
           WHEN n % 6 = 3 THEN ($8::text[])[j]
           ELSE ($4::text[])[j] END,
      (CASE WHEN n % 60 = 0 THEN 'PLACED' WHEN n % 6 = 3 THEN 'REJECTED' ELSE 'ACTIVE' END)::"ApplicationStatus",
      (CASE WHEN n % 60 = 0 THEN 'OFFERED' WHEN n % 15 = 0 THEN 'INTERVIEWING' WHEN n % 6 = 0 THEN 'SUBMITTED' ELSE 'DRAFT' END)::"SubmissionStatus",
      CASE WHEN n % 6 = 0 THEN ${applied} + ((n % 5 + 1) * interval '1 day') END,
      CASE WHEN n % 6 = 0 THEN ${owner} END,
      (n % 6 = 3),
      CASE WHEN n % 6 = 3 THEN ${applied} + interval '6 days' END,
      'LINKEDIN',
      ${applied},
      ${applied} + interval '6 days',
      ${applied} + interval '6 days',
      ${owner},
      ${owner},
      ${applied},
      ${applied}
    ${series}
    `,
    ...params,
  );

  const interviews = await prisma.$executeRawUnsafe(
    `
    INSERT INTO interviews (
      id, "tenantId", "applicationId", type, status, round, title,
      "scheduledStart", "scheduledEnd", timezone, "durationMinutes", "createdById", "createdAt", "updatedAt"
    )
    SELECT
      'load_int_' || n, $1::text, 'load_app_' || n, 'VIDEO', 'COMPLETED', 1, 'Hiring manager interview',
      ${applied} + interval '9 days', ${applied} + interval '9 days 1 hour', 'UTC', 60,
      ${owner}, ${applied} + interval '7 days', ${applied} + interval '7 days'
    ${series}
    WHERE n % 15 = 0
    `,
    ...params,
  );

  const placements = await prisma.$executeRawUnsafe(
    `
    INSERT INTO placements (
      id, "tenantId", "applicationId", status, "startDate", "ratePeriod", currency,
      "feeCents", "feePercentage", "guaranteeDays", "recruiterId", "clientId", "jobId", "createdById", "createdAt", "updatedAt"
    )
    SELECT
      'load_pl_' || n, $1::text, 'load_app_' || n,
      (CASE WHEN n % 1200 = 0 THEN 'TERMINATED' ELSE 'ACTIVE' END)::"PlacementStatus",
      ${applied} + interval '30 days', 'ANNUAL', 'USD',
      1500000 + (n % 2500000), 20, 90,
      ${owner}, ($3::text[])[j], ($2::text[])[j], ${owner},
      ${applied} + interval '14 days', ${applied} + interval '14 days'
    ${series}
    WHERE n % 60 = 0
    `,
    ...params,
  );

  const submissions = await prisma.application.count({ where: { tenantId, id: { startsWith: 'load_app_' }, submittedAt: { not: null } } });
  return { applications, submissions, interviews, placements };
}

main()
  .catch((error: unknown) => {
    console.error('\n  Load failed:', error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
