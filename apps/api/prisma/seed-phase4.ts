/**
 * Phase 4 demo data: twelve months of closed pipeline history, deals and
 * exchange rates, commission splits, goals, a published dashboard, saved
 * custom reports, a report schedule and a rollup backfill request.
 *
 * Called from `seed.ts` after the Phase 1–3 data exists. Deterministic: its
 * own PRNG with a fixed seed, so two runs on the same day match.
 */
import type { Prisma, PrismaClient } from '@prisma/client';
import { Queue } from 'bullmq';

import {
  builderDefinitionSchema,
  dashboardFiltersSchema,
  goalPeriodRange,
  nextScheduleRun,
  widgetSchema,
} from '@talentflow/types';

const DAY = 86_400_000;

function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const random = createRandom(0x9e3779b9);
const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
const pickInt = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
const chance = (probability: number) => random() < probability;

export interface Phase4SeedContext {
  tenantId: string;
  tenantSlug: string;
  /** [admin, manager, recruiter1, recruiter2, accountManager, viewer] */
  userIds: string[];
  /** [delivery, client success] */
  teamIds: string[];
  candidateIds: string[];
  jobs: { id: string; clientId: string; title: string }[];
  stageIdFor: (jobId: string, stageKey: string) => string;
  roleId: (key: string) => string;
}

export interface Phase4SeedResult {
  historicalApplications: number;
  historicalPlacements: number;
  activities: number;
  deals: number;
  exchangeRates: number;
  commissionSplits: number;
  goals: number;
  dashboards: number;
  savedReports: number;
  schedules: number;
  backfillQueued: boolean;
}

const FUNNEL = ['sourced', 'screening', 'submitted', 'client-review', 'interview', 'offer', 'placed'] as const;
const ACTIVITY_SUBJECTS: Record<'CALL' | 'EMAIL' | 'MEETING' | 'NOTE', readonly string[]> = {
  CALL: ['Screening call', 'Follow-up call', 'Reference check', 'Offer debrief'],
  EMAIL: ['Shared the job brief', 'Interview prep notes', 'Checked in on availability'],
  MEETING: ['Client intake meeting', 'Quarterly account review', 'Candidate coffee chat'],
  NOTE: ['Market feedback', 'Salary expectations updated', 'Prefers hybrid roles'],
};

/** A date inside the month `monthsAgo` back, never in the last two days. */
function dayInMonth(monthsAgo: number): Date {
  const now = new Date();
  const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsAgo, 1);
  const end = Math.min(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsAgo + 1, 1), now.getTime() - 2 * DAY);
  return new Date(start + Math.floor(random() * Math.max(end - start, DAY)) + pickInt(8, 17) * 3_600_000);
}

const plus = (date: Date, days: number) => new Date(date.getTime() + days * DAY);
const isoDay = (date: Date) => date.toISOString().slice(0, 10);

export async function seedPhase4(prisma: PrismaClient, context: Phase4SeedContext): Promise<Phase4SeedResult> {
  const { tenantId, userIds } = context;
  const [admin, manager, recruiter1, recruiter2, accountManager] = userIds as [string, string, string, string, string];
  const recruiters = [manager, recruiter1, recruiter2] as const;

  // Exchange rates first: deals and placements below use EUR and GBP.
  const exchangeRates = await seedExchangeRates(prisma, tenantId, admin);

  // ---------------------------------------------------------------------------
  // Twelve months of closed pipeline (rejected, withdrawn, placed)
  // ---------------------------------------------------------------------------
  const taken = new Set(
    (await prisma.application.findMany({ where: { tenantId }, select: { jobId: true, candidateId: true } })).map(
      (row) => `${row.jobId}:${row.candidateId}`,
    ),
  );
  const applications: Prisma.ApplicationCreateManyInput[] = [];
  const history: Prisma.StageHistoryCreateManyInput[] = [];
  const interviews: Prisma.InterviewCreateManyInput[] = [];
  const offers: Prisma.OfferCreateManyInput[] = [];
  const placements: Prisma.PlacementCreateManyInput[] = [];
  const splits: Prisma.CommissionSplitCreateManyInput[] = [];
  let counter = 0;

  for (let monthsAgo = 12; monthsAgo >= 1; monthsAgo -= 1) {
    const perMonth = pickInt(14, 20);
    for (let index = 0; index < perMonth; index += 1) {
      let job = pick(context.jobs);
      let candidateId = pick(context.candidateIds);
      for (let attempt = 0; attempt < 20 && taken.has(`${job.id}:${candidateId}`); attempt += 1) {
        job = pick(context.jobs);
        candidateId = pick(context.candidateIds);
      }
      if (taken.has(`${job.id}:${candidateId}`)) continue;
      taken.add(`${job.id}:${candidateId}`);

      counter += 1;
      const id = `seed_hist_app_${String(counter).padStart(4, '0')}`;
      const ownerId = pick(recruiters);
      const appliedAt = dayInMonth(monthsAgo);

      // How far down the funnel it got, then how it ended.
      let reached = 1;
      const odds = [1, 0.9, 0.8, 0.7, 0.6, 0.55];
      while (reached < FUNNEL.length - 1 && chance(odds[reached] ?? 0.3)) reached += 1;
      const placed = FUNNEL[reached] === 'offer' && chance(0.75);
      const path: string[] = [...FUNNEL.slice(0, reached + 1)];
      if (placed) path.push('placed');
      const outcome = placed ? 'placed' : chance(0.85) ? 'rejected' : 'withdrawn';
      if (!placed) path.push(outcome);

      let cursor = appliedAt;
      const steps: { from: string | null; to: string; at: Date }[] = [];
      for (let step = 0; step < path.length; step += 1) {
        steps.push({ from: step === 0 ? null : path[step - 1]!, to: path[step]!, at: cursor });
        cursor = plus(cursor, pickInt(1, 6));
      }
      const last = steps[steps.length - 1]!;
      const submittedStep = steps.find((step) => step.to === 'submitted');

      applications.push({
        id,
        tenantId,
        jobId: job.id,
        candidateId,
        stageId: context.stageIdFor(job.id, last.to),
        status: placed ? 'PLACED' : outcome === 'rejected' ? 'REJECTED' : 'WITHDRAWN',
        submissionStatus: submittedStep
          ? placed
            ? 'OFFERED'
            : outcome === 'rejected'
              ? 'REJECTED'
              : 'WITHDRAWN'
          : 'DRAFT',
        submittedAt: submittedStep?.at ?? null,
        submittedById: submittedStep ? ownerId : null,
        source: pick(['LINKEDIN', 'REFERRAL', 'JOB_BOARD', 'WEBSITE']),
        rating: pick([3, 4, 4, 5, null]),
        isRejected: outcome === 'rejected',
        rejectedReason: outcome === 'rejected' ? pick(['Client chose another profile', 'Rate too high', 'Skills mismatch']) : null,
        rejectedAt: outcome === 'rejected' ? last.at : null,
        rejectedStageId: outcome === 'rejected' ? context.stageIdFor(job.id, path[path.length - 2] ?? 'screening') : null,
        appliedAt,
        stageEnteredAt: last.at,
        lastStageChangedAt: last.at,
        ownerId,
        createdById: ownerId,
        createdAt: appliedAt,
      });
      for (const step of steps) {
        history.push({
          tenantId,
          applicationId: id,
          fromStageId: step.from ? context.stageIdFor(job.id, step.from) : null,
          toStageId: context.stageIdFor(job.id, step.to),
          note: step.from ? `Moved to ${step.to.replace('-', ' ')}` : 'Added to pipeline',
          changedById: ownerId,
          createdAt: step.at,
        });
      }

      const interviewStep = steps.find((step) => step.to === 'interview');
      if (interviewStep) {
        const start = plus(interviewStep.at, 1);
        interviews.push({
          id: `seed_hist_interview_${String(counter).padStart(4, '0')}`,
          tenantId,
          applicationId: id,
          type: pick(['VIDEO', 'ONSITE', 'TECHNICAL'] as const),
          status: 'COMPLETED',
          round: 1,
          title: 'Hiring manager interview',
          scheduledStart: start,
          scheduledEnd: new Date(start.getTime() + 60 * 60_000),
          timezone: 'America/Chicago',
          durationMinutes: 60,
          feedback: pick(['Strong systems knowledge.', 'Good communication.', 'Excellent domain fit.']),
          rating: pickInt(3, 5),
          feedbackAt: start,
          submittedById: ownerId,
          createdById: ownerId,
          createdAt: interviewStep.at,
        });
      }

      const offerStep = steps.find((step) => step.to === 'offer');
      if (offerStep && placed) {
        const placedAt = last.at;
        const offerId = `seed_hist_offer_${String(counter).padStart(4, '0')}`;
        const placementId = `seed_hist_placement_${String(counter).padStart(4, '0')}`;
        const permanent = chance(0.55);
        const currency = chance(0.15) ? pick(['EUR', 'GBP']) : 'USD';
        const startDate = plus(placedAt, pickInt(10, 28));
        const salaryCents = pickInt(9_000_000, 18_000_000);
        const billRateCents = pickInt(9_500, 16_500);
        const payRateCents = billRateCents - pickInt(2_000, 3_800);
        const feePercent = pick([18, 20, 22, 25]);
        const fellOff = chance(0.08);
        const endDate = permanent
          ? fellOff
            ? plus(startDate, pickInt(10, 60))
            : null
          : plus(startDate, fellOff ? pickInt(10, 40) : 180);
        offers.push({
          id: offerId,
          tenantId,
          applicationId: id,
          status: 'ACCEPTED',
          title: job.title,
          salaryCents: permanent ? salaryCents : null,
          payRateCents: permanent ? null : payRateCents,
          billRateCents: permanent ? null : billRateCents,
          ratePeriod: permanent ? 'ANNUAL' : 'HOURLY',
          currency,
          startDate,
          sentAt: offerStep.at,
          respondedAt: plus(offerStep.at, 2),
          expiresAt: plus(offerStep.at, 7),
          createdById: ownerId,
          createdAt: offerStep.at,
        });
        placements.push({
          id: placementId,
          tenantId,
          applicationId: id,
          offerId,
          status: fellOff ? 'TERMINATED' : endDate && endDate.getTime() < Date.now() ? 'COMPLETED' : 'ACTIVE',
          startDate,
          endDate,
          payRateCents: permanent ? null : payRateCents,
          billRateCents: permanent ? null : billRateCents,
          ratePeriod: permanent ? 'ANNUAL' : 'HOURLY',
          currency,
          marginCents: permanent ? null : billRateCents - payRateCents,
          marginPercentage: permanent ? null : Number((((billRateCents - payRateCents) / billRateCents) * 100).toFixed(2)),
          feePercentage: permanent ? feePercent : null,
          feeCents: permanent ? Math.round((salaryCents * feePercent) / 100) : null,
          guaranteeDays: 90,
          recruiterId: ownerId,
          clientId: job.clientId,
          jobId: job.id,
          invoiceRef: `PL-H-${String(counter).padStart(4, '0')}`,
          notes: fellOff ? 'Left during the guarantee period.' : null,
          createdById: ownerId,
          createdAt: placedAt,
        });
        splits.push(
          { tenantId, placementId, userId: ownerId, role: 'RECRUITER', percentage: 70, createdById: admin },
          { tenantId, placementId, userId: accountManager, role: 'ACCOUNT_MANAGER', percentage: 30, createdById: admin },
        );
      }
    }
  }

  await prisma.application.createMany({ data: applications });
  await prisma.stageHistory.createMany({ data: history });
  await prisma.interview.createMany({ data: interviews });
  await prisma.interviewInterviewer.createMany({
    data: interviews.map((interview) => ({ tenantId, interviewId: interview.id!, userId: interview.createdById!, isLead: true })),
  });
  await prisma.offer.createMany({ data: offers });
  await prisma.placement.createMany({ data: placements });

  // Commission splits for the current (Phase 1–3) placements too.
  const current = await prisma.placement.findMany({
    where: { tenantId, id: { notIn: placements.map((placement) => placement.id!) } },
    select: { id: true, recruiterId: true },
  });
  for (const placement of current) {
    if (placement.recruiterId) {
      splits.push({ tenantId, placementId: placement.id, userId: placement.recruiterId, role: 'RECRUITER', percentage: 100, createdById: admin });
    }
  }
  await prisma.commissionSplit.createMany({ data: splits });

  // ---------------------------------------------------------------------------
  // Activities across the year
  // ---------------------------------------------------------------------------
  const activities: Prisma.ActivityCreateManyInput[] = [];
  for (let monthsAgo = 12; monthsAgo >= 0; monthsAgo -= 1) {
    for (const userId of [...recruiters, accountManager]) {
      const count = pickInt(18, 34);
      for (let index = 0; index < count; index += 1) {
        const type = pick(['CALL', 'CALL', 'EMAIL', 'MEETING', 'NOTE'] as const);
        const occurredAt = monthsAgo === 0 ? new Date(Date.now() - pickInt(1, 18) * DAY + pickInt(0, 8) * 3_600_000) : dayInMonth(monthsAgo);
        if (occurredAt.getTime() > Date.now()) continue;
        const candidateId = pick(context.candidateIds);
        activities.push({
          tenantId,
          type,
          direction: type === 'CALL' || type === 'EMAIL' ? pick(['OUTBOUND', 'OUTBOUND', 'INBOUND'] as const) : null,
          subject: pick(ACTIVITY_SUBJECTS[type]),
          occurredAt,
          durationMinutes: type === 'CALL' ? pickInt(5, 30) : type === 'MEETING' ? pick([30, 45, 60]) : null,
          entityType: 'CANDIDATE',
          entityId: candidateId,
          candidateId,
          createdById: userId,
          createdAt: occurredAt,
        });
      }
    }
  }
  await prisma.activity.createMany({ data: activities });

  // ---------------------------------------------------------------------------
  // Deals
  // ---------------------------------------------------------------------------
  const clients = [...new Set(context.jobs.map((job) => job.clientId))];
  const deals: Prisma.DealCreateManyInput[] = [];
  for (let monthsAgo = 12; monthsAgo >= 0; monthsAgo -= 1) {
    const count = pickInt(2, 4);
    for (let index = 0; index < count; index += 1) {
      const createdAt = monthsAgo === 0 ? new Date(Date.now() - pickInt(1, 15) * DAY) : dayInMonth(monthsAgo);
      const closed = monthsAgo >= 2 ? chance(0.85) : chance(0.3);
      const won = closed && chance(0.45);
      const stage: Prisma.DealCreateManyInput['stage'] = closed
        ? won
          ? 'WON'
          : 'LOST'
        : pick(['LEAD', 'QUALIFIED', 'PROPOSAL', 'NEGOTIATION'] as const);
      const closedAt = closed ? new Date(Math.min(plus(createdAt, pickInt(14, 60)).getTime(), Date.now() - DAY)) : null;
      deals.push({
        tenantId,
        name: `${pick(['Q', 'Annual', 'Pilot', 'Expansion', 'Retained search'])} — ${pick(['engineering', 'data', 'platform', 'leadership', 'contract bench'])} hiring`,
        clientId: pick(clients),
        ownerId: pick([accountManager, accountManager, manager, admin]),
        stage,
        valueCents: pickInt(20, 120) * 100_000,
        currency: chance(0.15) ? pick(['EUR', 'GBP']) : 'USD',
        probability: stage === 'WON' ? 100 : stage === 'LOST' ? 0 : { LEAD: 10, QUALIFIED: 25, PROPOSAL: 50, NEGOTIATION: 75 }[stage as 'LEAD'],
        expectedCloseDate: plus(createdAt, 45),
        closedAt,
        lostReason: stage === 'LOST' ? pick(['Went with an incumbent agency', 'Hiring freeze', 'Fee too high']) : null,
        source: pick(['Referral', 'Outbound', 'Inbound', 'Event']),
        createdById: admin,
        createdAt,
      });
    }
  }
  await prisma.deal.createMany({ data: deals });

  // ---------------------------------------------------------------------------
  // Goals for this month and this quarter
  // ---------------------------------------------------------------------------
  const now = new Date();
  const calendar = { timezone: 'America/Chicago', weekStartsOn: 1 as const, fiscalYearStartMonth: 1 };
  const month = goalPeriodRange('month', now, calendar);
  const quarter = goalPeriodRange('quarter', now, calendar);
  const goals: Prisma.GoalCreateManyInput[] = [];
  const goal = (metricId: string, range: { start: Date; end: Date }, period: string, target: number, assignee: { userId?: string; teamId?: string }) =>
    goals.push({
      tenantId,
      metricId,
      period,
      periodStart: range.start,
      periodEnd: range.end,
      userId: assignee.userId ?? null,
      teamId: assignee.teamId ?? null,
      assigneeKey: assignee.userId ? `user:${assignee.userId}` : `team:${assignee.teamId}`,
      target,
      createdById: admin,
      updatedById: admin,
    });
  for (const userId of recruiters) {
    goal('submissions', month, 'month', 12, { userId });
    goal('calls_logged', month, 'month', 30, { userId });
    goal('placements', quarter, 'quarter', 4, { userId });
  }
  goal('deals_won', quarter, 'quarter', 3, { userId: accountManager });
  goal('submissions', month, 'month', 30, { teamId: context.teamIds[0]! });
  await prisma.goal.createMany({ data: goals });

  // ---------------------------------------------------------------------------
  // A published dashboard, saved reports and a schedule
  // ---------------------------------------------------------------------------
  await prisma.dashboard.create({
    data: {
      tenantId,
      name: 'Delivery weekly',
      description: 'Submissions, interviews and placements for the delivery team, week by week.',
      ownerId: manager,
      visibility: 'shared',
      publishedToRoles: [context.roleId('RECRUITER'), context.roleId('RECRUITER_MANAGER')],
      publishedToTeams: [context.teamIds[0]!],
      filters: dashboardFiltersSchema.parse({ period: 'last_90_days', compare: 'previous_period' }),
      widgets: widgetSchema.array().parse([
        { id: 'kpi_subs', type: 'kpi', title: 'Submissions', metrics: ['submissions'], layout: { x: 0, y: 0, w: 3, h: 2 } },
        { id: 'kpi_int', type: 'kpi', title: 'Interviews', metrics: ['interviews_scheduled'], layout: { x: 3, y: 0, w: 3, h: 2 } },
        { id: 'kpi_place', type: 'kpi', title: 'Placements', metrics: ['placements'], layout: { x: 6, y: 0, w: 3, h: 2 } },
        { id: 'kpi_rate', type: 'kpi', title: 'Submission → placement', metrics: ['submission_to_placement_rate'], layout: { x: 9, y: 0, w: 3, h: 2 } },
        { id: 'trend', type: 'trend', title: 'Weekly output', metrics: ['submissions', 'placements'], granularity: 'week', layout: { x: 0, y: 2, w: 8, h: 4 } },
        { id: 'leaders', type: 'leaderboard', title: 'Submissions by recruiter', metrics: ['submissions'], groupBy: 'user', limit: 10, layout: { x: 8, y: 2, w: 4, h: 4 } },
      ]) as Prisma.InputJsonValue,
      createdById: manager,
      updatedById: manager,
    },
  });

  await prisma.savedReport.create({
    data: {
      tenantId,
      name: 'Placement fees by client',
      description: 'Permanent fees and placement count per client, all time.',
      entity: 'placements',
      definition: builderDefinitionSchema.parse({
        entity: 'placements',
        groupBy: { field: 'client' },
        measures: [{ fn: 'count' }, { fn: 'sum', field: 'fee' }],
        sort: { by: 'measure:1', direction: 'desc' },
      }) as Prisma.InputJsonValue,
      visibility: 'workspace',
      ownerId: admin,
      pinnedBy: [admin],
      createdById: admin,
      updatedById: admin,
    },
  });
  await prisma.savedReport.create({
    data: {
      tenantId,
      name: 'My candidates by source',
      description: 'Where my candidates come from.',
      entity: 'candidates',
      definition: builderDefinitionSchema.parse({
        entity: 'candidates',
        groupBy: { field: 'source' },
        measures: [{ fn: 'count' }],
      }) as Prisma.InputJsonValue,
      visibility: 'private',
      ownerId: recruiter1,
      createdById: recruiter1,
      updatedById: recruiter1,
    },
  });

  const owner = await prisma.user.findUniqueOrThrow({ where: { id: admin }, select: { timezone: true, email: true } });
  const managerUser = await prisma.user.findUniqueOrThrow({ where: { id: manager }, select: { email: true } });
  const timing = { frequency: 'weekly' as const, hour: 8, minute: 0, dayOfWeek: 1, dayOfMonth: null, timezone: owner.timezone || 'UTC' };
  await prisma.reportSchedule.create({
    data: {
      tenantId,
      ownerId: admin,
      name: 'Monday recruiter scorecard',
      source: 'standard',
      reportKey: 'recruiter_scorecard',
      params: { period: 'last_week', compare: 'previous_period', clientSafe: false },
      format: 'pdf',
      ...timing,
      recipients: [owner.email, managerUser.email],
      skipIfEmpty: true,
      nextRunAt: nextScheduleRun(timing),
      createdById: admin,
      updatedById: admin,
    },
  });

  // ---------------------------------------------------------------------------
  // Rollups: ask the API's metrics worker to backfill the last 400 days.
  // ---------------------------------------------------------------------------
  const backfillQueued = await queueBackfill(tenantId);

  return {
    historicalApplications: applications.length,
    historicalPlacements: placements.length,
    activities: activities.length,
    deals: deals.length,
    exchangeRates,
    commissionSplits: splits.length,
    goals: goals.length,
    dashboards: 1,
    savedReports: 2,
    schedules: 1,
    backfillQueued,
  };
}

async function seedExchangeRates(prisma: PrismaClient, tenantId: string, admin: string): Promise<number> {
  const now = new Date();
  const rows: Prisma.ExchangeRateCreateManyInput[] = [];
  for (let monthsAgo = 13; monthsAgo >= 0; monthsAgo -= 1) {
    const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsAgo, 1));
    const wobble = (base: number, spread: number) => Number((base + (random() - 0.5) * spread).toFixed(6));
    rows.push(
      { tenantId, month, fromCurrency: 'EUR', toCurrency: 'USD', rate: wobble(1.08, 0.06), createdById: admin },
      { tenantId, month, fromCurrency: 'GBP', toCurrency: 'USD', rate: wobble(1.27, 0.06), createdById: admin },
    );
  }
  await prisma.exchangeRate.createMany({ data: rows });
  return rows.length;
}

/** Enqueues the same job `POST /metrics/backfill` does; the API worker runs it. */
async function queueBackfill(tenantId: string): Promise<boolean> {
  const url = new URL(process.env.REDIS_URL ?? 'redis://localhost:6380');
  const queue = new Queue('metrics', {
    connection: {
      host: url.hostname,
      port: Number(url.port || 6379),
      password: url.password || undefined,
      username: url.username || undefined,
      db: url.pathname.length > 1 ? Number(url.pathname.slice(1)) : 0,
      maxRetriesPerRequest: 1,
      connectTimeout: 3_000,
    },
  });
  try {
    const to = new Date(Date.now() + DAY);
    const from = new Date(Date.now() - 400 * DAY);
    await queue.add(
      'backfill',
      { kind: 'backfill', tenantId, from: isoDay(from), to: isoDay(to) },
      // Same dedup key as `MetricsQueueService.backfill`: re-seeding never piles up jobs.
      { deduplication: { id: `backfill-${tenantId}-${isoDay(from)}-${isoDay(to)}` }, removeOnComplete: 50, removeOnFail: 100, attempts: 2 },
    );
    return true;
  } catch {
    return false;
  } finally {
    await queue.close().catch(() => undefined);
  }
}
