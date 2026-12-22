import { Injectable, Logger, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  countryPreset,
  tenantOnboardingSchema,
  uiStateSchema,
  type ChecklistItem,
  type ChecklistItemKey,
  type OnboardingProfileRequest,
  type OnboardingState,
  type OnboardingStep,
  type SampleDataCounts,
  type TenantOnboarding,
  type TourKey,
  type UiState,
} from '@talentflow/types';

import { AuditService } from '@/common/audit/audit.service';
import { ConflictError, ForbiddenError, NotFoundError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import { PrismaService } from '@/infra/prisma/prisma.service';
import type { TenantScopedClient } from '@/infra/prisma/tenancy.extension';
import { EntitlementService } from '@/modules/entitlements/entitlement.service';
import { normalizeEmail } from '@/modules/candidates/candidate-search';

import {
  SAMPLE_CANDIDATES,
  SAMPLE_CLIENTS,
  SAMPLE_JOBS,
  SAMPLE_NOTES,
  SAMPLE_REMOVAL_ORDER,
  SAMPLE_TAG,
  SAMPLE_TASKS,
  type SampleEntity,
} from './sample-data';

type TxClient = Omit<TenantScopedClient, '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'>;

const CHECKLIST: Record<ChecklistItemKey, { label: string; description: string; href: string }> = {
  profile: { label: 'Set up your workspace', description: 'Country, time zone and currency.', href: '/onboarding' },
  invite: { label: 'Invite a teammate', description: 'Recruiters, account managers or an admin.', href: '/users' },
  client: { label: 'Add your first client', description: 'The company you recruit for.', href: '/clients/new' },
  job: { label: 'Open a requisition', description: 'A job you are working on.', href: '/jobs/new' },
  candidate: { label: 'Add a candidate', description: 'Upload a resume or import a list.', href: '/candidates/new' },
  submission: { label: 'Submit a candidate', description: 'Send a profile to the client.', href: '/submissions' },
  email: { label: 'Send your first email', description: 'From a candidate or contact page.', href: '/candidates' },
  billing: { label: 'Add billing details', description: 'Needed before your trial ends.', href: '/settings/billing' },
};

/**
 * Self-serve onboarding (Phase 5 / Module 3): the first-run wizard, the
 * getting-started checklist, the sample dataset and per-user product tours.
 *
 * The checklist is computed from real rows every time instead of being ticked
 * off by events, so it can never drift from what the workspace contains, and
 * rows created by "Load sample data" never count as the customer's own.
 */
@Injectable()
export class OnboardingService {
  private readonly logger = new Logger(OnboardingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Optional() private readonly entitlements?: EntitlementService,
  ) {}

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------

  async state(): Promise<OnboardingState> {
    const tenantId = requireTenant();
    const tenant = await this.prisma.client.tenant.findFirst({
      where: { id: tenantId, deletedAt: null },
      select: { onboarding: true, sampleDataLoadedAt: true },
    });
    if (!tenant) throw new NotFoundError('Workspace', tenantId);

    const onboarding = parseOnboarding(tenant.onboarding);
    const sample = await this.sampleIds();
    const done = await this.checklistDone(tenantId, onboarding, sample);

    const items: ChecklistItem[] = (Object.keys(CHECKLIST) as ChecklistItemKey[]).map((key) => ({
      key,
      ...CHECKLIST[key],
      done: done[key],
    }));

    return {
      wizard: onboarding.wizard,
      profile: onboarding.profile,
      showWizard: !onboarding.wizard.completedAt && !onboarding.wizard.skippedAt,
      checklist: {
        items,
        completed: items.filter((item) => item.done).length,
        total: items.length,
        dismissedAt: onboarding.checklist.dismissedAt,
      },
      sampleData: {
        loadedAt: tenant.sampleDataLoadedAt?.toISOString() ?? null,
        counts: tenant.sampleDataLoadedAt ? countsOf(sample) : null,
      },
    };
  }

  /** Wizard step 1: who the workspace is, plus its country's locale preset. */
  async saveProfile(input: OnboardingProfileRequest): Promise<OnboardingState> {
    const tenantId = requireTenant();
    const preset = countryPreset(input.country);

    await this.updateTenant(tenantId, (onboarding, settings) => {
      onboarding.profile = {
        country: input.country,
        companySize: input.companySize,
        hiringModel: input.hiringModel,
      };
      if (onboarding.wizard.step === 'profile') onboarding.wizard.step = 'team';
      return {
        ...settings,
        timezone: input.timezone,
        currency: input.currency,
        dateFormat: input.dateFormat,
        country: preset?.name ?? input.country,
      };
    });

    // Billing currency follows the country until the first payment fixes it.
    if (preset) {
      await this.prisma.client.subscription.updateMany({
        where: { tenantId, providerSubscriptionId: null, status: 'TRIALING' },
        data: { currency: preset.billingCurrency },
      });
    }

    await this.audit.record({
      action: 'UPDATE',
      entity: 'Tenant',
      entityId: tenantId,
      description: 'Completed the workspace profile step of onboarding',
      changes: { profile: input },
    });
    return this.state();
  }

  async setStep(step: OnboardingStep): Promise<OnboardingState> {
    const tenantId = requireTenant();
    await this.updateTenant(tenantId, (onboarding) => {
      onboarding.wizard.step = step;
      if (step === 'done' && !onboarding.wizard.completedAt) {
        onboarding.wizard.completedAt = new Date().toISOString();
      }
    });
    if (step === 'done') {
      await this.prisma.client.tenant.updateMany({
        where: { id: tenantId, onboardedAt: null },
        data: { onboardedAt: new Date() },
      });
    }
    return this.state();
  }

  async skipWizard(): Promise<OnboardingState> {
    const tenantId = requireTenant();
    await this.updateTenant(tenantId, (onboarding) => {
      onboarding.wizard.skippedAt ??= new Date().toISOString();
    });
    return this.state();
  }

  async setChecklistDismissed(dismissed: boolean): Promise<OnboardingState> {
    const tenantId = requireTenant();
    await this.updateTenant(tenantId, (onboarding) => {
      onboarding.checklist.dismissedAt = dismissed ? new Date().toISOString() : null;
    });
    return this.state();
  }

  // ---------------------------------------------------------------------------
  // Sample data
  // ---------------------------------------------------------------------------

  /**
   * Loads the sample dataset once. Every created row is registered in
   * `sample_records` inside the same transaction, so removal can delete exactly
   * these rows even after the user has added their own around them.
   */
  async loadSampleData(): Promise<OnboardingState> {
    const tenantId = requireTenant();
    const userId = requestContext.userId ?? null;

    const tenant = await this.prisma.client.tenant.findFirstOrThrow({
      where: { id: tenantId },
      select: { sampleDataLoadedAt: true, settings: true },
    });
    if (tenant.sampleDataLoadedAt) {
      throw new ConflictError('Sample data is already loaded. Remove it before loading it again.');
    }

    // Sample rows are real rows: they take plan slots like any other.
    await this.entitlements?.assertWithinLimit(tenantId, 'candidates', SAMPLE_CANDIDATES.length);
    await this.entitlements?.assertWithinLimit(tenantId, 'activeJobs', SAMPLE_JOBS.length);

    const stages = await this.prisma.client.jobPipelineStage.findMany({
      where: { jobId: null, deletedAt: null, isTerminal: false },
      orderBy: { order: 'asc' },
      select: { id: true, type: true },
    });
    if (stages.length === 0) throw new ConflictError('Set up a pipeline before loading sample data.');

    const currency = readString(tenant.settings, 'currency') ?? 'USD';
    const now = Date.now();

    await this.prisma.client.$transaction(async (tx) => {
      const records: { entity: SampleEntity; recordId: string }[] = [];
      const track = (entity: SampleEntity, recordId: string) => records.push({ entity, recordId });

      const clientIds = new Map<string, { id: string; contactId: string }>();
      for (const sample of SAMPLE_CLIENTS) {
        const client = await tx.client.create({
          data: {
            tenantId,
            name: sample.name,
            status: 'ACTIVE',
            industry: sample.industry,
            website: sample.website,
            city: sample.city,
            country: sample.country,
            ownerId: userId,
          },
        });
        const contact = await tx.clientContact.create({
          data: { tenantId, clientId: client.id, ...sample.contact },
        });
        track('Client', client.id);
        track('ClientContact', contact.id);
        clientIds.set(sample.ref, { id: client.id, contactId: contact.id });
      }

      const jobIds = new Map<string, string>();
      for (const sample of SAMPLE_JOBS) {
        const client = clientIds.get(sample.client);
        const sequence = await nextSequence(tx, tenantId, 'JOB');
        const job = await tx.job.create({
          data: {
            tenantId,
            title: sample.title,
            referenceCode: `JOB-${String(sequence).padStart(4, '0')}`,
            jobCodeSeq: sequence,
            status: 'OPEN',
            priority: sample.priority,
            remoteType: sample.remoteType,
            clientId: client?.id ?? null,
            contactId: client?.contactId ?? null,
            description: sample.description,
            locationCity: sample.locationCity,
            openings: sample.openings,
            currency,
            ownerId: userId,
          },
        });
        track('Job', job.id);
        jobIds.set(sample.ref, job.id);
      }

      const candidateIds = new Map<string, string>();
      for (const [index, sample] of SAMPLE_CANDIDATES.entries()) {
        const email = `${sample.firstName}.${sample.lastName}@candidate.example`.toLowerCase();
        const candidate = await tx.candidate.create({
          data: {
            tenantId,
            firstName: sample.firstName,
            lastName: sample.lastName,
            email,
            emailNormalized: normalizeEmail(email),
            currentTitle: sample.currentTitle,
            currentCompany: sample.currentCompany,
            locationCity: sample.locationCity,
            totalExperienceMonths: sample.totalExperienceMonths,
            source: sample.source,
            tags: [...sample.tags, SAMPLE_TAG],
            ownerId: userId,
            createdAt: new Date(now - (SAMPLE_CANDIDATES.length - index) * 86_400_000),
          },
        });
        track('Candidate', candidate.id);
        candidateIds.set(sample.ref, candidate.id);

        for (const application of sample.applications) {
          const jobId = jobIds.get(application.job);
          if (!jobId) continue;
          const stage = stages[Math.min(application.stageIndex, stages.length - 1)]!;
          const enteredAt = new Date(now - (application.stageIndex + 1) * 2 * 86_400_000);
          const created = await tx.application.create({
            data: {
              tenantId,
              jobId,
              candidateId: candidate.id,
              stageId: stage.id,
              source: sample.source,
              ownerId: userId,
              stageEnteredAt: enteredAt,
              lastStageChangedAt: enteredAt,
              ...(application.submitted
                ? { submissionStatus: 'SUBMITTED' as const, submittedAt: enteredAt, submittedById: userId }
                : {}),
            },
          });
          track('Application', created.id);
        }
      }

      for (const sample of SAMPLE_TASKS) {
        const candidateId = sample.candidate ? (candidateIds.get(sample.candidate) ?? null) : null;
        const task = await tx.task.create({
          data: {
            tenantId,
            title: sample.title,
            priority: sample.priority,
            dueAt: new Date(now + sample.dueInDays * 86_400_000),
            assigneeId: userId,
            candidateId,
            jobId: sample.job ? (jobIds.get(sample.job) ?? null) : null,
            createdById: userId,
          },
        });
        track('Task', task.id);
      }

      for (const sample of SAMPLE_NOTES) {
        const candidateId = candidateIds.get(sample.candidate);
        if (!candidateId) continue;
        const note = await tx.note.create({
          data: {
            tenantId,
            body: sample.body,
            entityType: 'CANDIDATE',
            entityId: candidateId,
            candidateId,
            createdById: userId,
          },
        });
        track('Note', note.id);
      }

      await tx.sampleRecord.createMany({
        data: records.map((record) => ({ tenantId, ...record })),
      });
      await tx.tenant.update({ where: { id: tenantId }, data: { sampleDataLoadedAt: new Date() } });
    });

    await this.entitlements?.invalidate(tenantId);
    await this.audit.record({
      action: 'CREATE',
      entity: 'Tenant',
      entityId: tenantId,
      description: 'Loaded the sample dataset',
    });
    return this.state();
  }

  /**
   * Removes exactly the rows the sample load created. A sample row the user
   * has since linked their own data to (their candidate applied to a sample
   * job, say) is archived instead of deleted, so nothing of theirs breaks.
   */
  async removeSampleData(): Promise<OnboardingState> {
    const tenantId = requireTenant();
    const sample = await this.sampleIds();
    if (Object.values(sample).every((ids) => ids.length === 0)) {
      await this.prisma.client.tenant.update({ where: { id: tenantId }, data: { sampleDataLoadedAt: null } });
      return this.state();
    }

    let archived: string[];
    try {
      archived = await this.prisma.client.$transaction((tx) => this.removeSample(tx, tenantId, sample, false));
    } catch (error) {
      // A reference this code does not know about (a resume uploaded to a
      // sample candidate, say) blocks a hard delete; archive everything instead.
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2003') throw error;
      this.logger.warn(`Sample data removal fell back to archiving for tenant ${tenantId}: ${error.message}`);
      archived = await this.prisma.client.$transaction((tx) => this.removeSample(tx, tenantId, sample, true));
    }

    await this.entitlements?.invalidate(tenantId);
    await this.audit.record({
      action: 'DELETE',
      entity: 'Tenant',
      entityId: tenantId,
      description: archived.length
        ? `Removed the sample dataset (archived because still referenced: ${archived.join(', ')})`
        : 'Removed the sample dataset',
    });
    return this.state();
  }

  /** Returns what was archived instead of deleted, for the audit line. */
  private async removeSample(
    tx: TxClient,
    tenantId: string,
    sample: Record<SampleEntity, string[]>,
    archiveAll: boolean,
  ): Promise<string[]> {
    const archived: string[] = [];
    const deletedAt = new Date();
    // Ids actually deleted so far; a kept child still references its parent.
    const removed = emptyIds();
    for (const entity of SAMPLE_REMOVAL_ORDER) {
      const ids = sample[entity];
      if (ids.length === 0) continue;
      const keep = archiveAll ? new Set(ids) : await this.referencedElsewhere(tx, entity, ids, removed);
      const remove = ids.filter((id) => !keep.has(id));
      await hardDelete(tx, entity, remove);
      removed[entity] = remove;
      if (keep.size > 0) {
        archived.push(`${keep.size} ${entity}`);
        await softDelete(tx, entity, [...keep], deletedAt);
      }
    }
    await tx.sampleRecord.deleteMany({ where: { tenantId } });
    await tx.tenant.update({ where: { id: tenantId }, data: { sampleDataLoadedAt: null } });
    return archived;
  }

  // ---------------------------------------------------------------------------
  // Product tours (per user)
  // ---------------------------------------------------------------------------

  async uiState(): Promise<UiState> {
    const userId = requireUser();
    const user = await this.prisma.client.user.findFirst({ where: { id: userId }, select: { uiState: true } });
    return parseUiState(user?.uiState);
  }

  async markTourSeen(tour: TourKey): Promise<UiState> {
    const userId = requireUser();
    const current = await this.uiState();
    const next: UiState = { ...current, tours: { ...current.tours, [tour]: new Date().toISOString() } };
    await this.prisma.client.user.update({
      where: { id: userId },
      data: { uiState: next as unknown as Prisma.InputJsonValue },
    });
    return next;
  }

  async resetTours(): Promise<UiState> {
    const userId = requireUser();
    const current = await this.uiState();
    const next: UiState = { ...current, tours: {} };
    await this.prisma.client.user.update({
      where: { id: userId },
      data: { uiState: next as unknown as Prisma.InputJsonValue },
    });
    return next;
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  private async sampleIds(): Promise<Record<SampleEntity, string[]>> {
    const rows = await this.prisma.client.sampleRecord.findMany({ select: { entity: true, recordId: true } });
    const ids = emptyIds();
    for (const row of rows) {
      if (row.entity in ids) ids[row.entity as SampleEntity].push(row.recordId);
    }
    return ids;
  }

  private async checklistDone(
    tenantId: string,
    onboarding: TenantOnboarding,
    sample: Record<SampleEntity, string[]>,
  ): Promise<Record<ChecklistItemKey, boolean>> {
    const notSample = (ids: string[]) => (ids.length ? { id: { notIn: ids } } : {});
    const db = this.prisma.client;
    const [users, client, job, candidate, submission, email, billing] = await Promise.all([
      db.user.count({ where: { deletedAt: null } }),
      db.client.findFirst({ where: { deletedAt: null, ...notSample(sample.Client) }, select: { id: true } }),
      db.job.findFirst({ where: { deletedAt: null, ...notSample(sample.Job) }, select: { id: true } }),
      db.candidate.findFirst({ where: { deletedAt: null, ...notSample(sample.Candidate) }, select: { id: true } }),
      db.application.findFirst({
        where: { submissionStatus: { not: 'DRAFT' }, ...notSample(sample.Application) },
        select: { id: true },
      }),
      db.emailMessage.findFirst({ where: { direction: 'OUTBOUND' }, select: { id: true } }),
      db.billingDetails.findFirst({ where: { tenantId }, select: { id: true } }),
    ]);
    return {
      profile: Boolean(onboarding.profile.country),
      invite: users > 1,
      client: Boolean(client),
      job: Boolean(job),
      candidate: Boolean(candidate),
      submission: Boolean(submission),
      email: Boolean(email),
      billing: Boolean(billing),
    };
  }

  /** Sample rows that a row not (yet) deleted still points at. */
  private async referencedElsewhere(
    tx: TxClient,
    entity: SampleEntity,
    ids: string[],
    sample: Record<SampleEntity, string[]>,
  ): Promise<Set<string>> {
    // `sample` here holds the ids already deleted, children first.
    const notIn = (list: string[]) => (list.length ? { notIn: list } : undefined);
    switch (entity) {
      case 'Job': {
        const rows = await tx.application.findMany({
          where: { jobId: { in: ids }, id: notIn(sample.Application) },
          select: { jobId: true },
        });
        return new Set(rows.map((row) => row.jobId));
      }
      case 'Candidate': {
        const rows = await tx.application.findMany({
          where: { candidateId: { in: ids }, id: notIn(sample.Application) },
          select: { candidateId: true },
        });
        return new Set(rows.map((row) => row.candidateId));
      }
      case 'Client': {
        const [jobs, contacts] = await Promise.all([
          tx.job.findMany({ where: { clientId: { in: ids }, id: notIn(sample.Job) }, select: { clientId: true } }),
          tx.clientContact.findMany({
            where: { clientId: { in: ids }, id: notIn(sample.ClientContact) },
            select: { clientId: true },
          }),
        ]);
        return new Set([...jobs, ...contacts].map((row) => row.clientId).filter((id): id is string => Boolean(id)));
      }
      case 'ClientContact': {
        const rows = await tx.job.findMany({
          where: { contactId: { in: ids }, id: notIn(sample.Job) },
          select: { contactId: true },
        });
        return new Set(rows.map((row) => row.contactId).filter((id): id is string => Boolean(id)));
      }
      case 'Application': {
        // Interviews, offers and placements hang off an application; any of
        // them means the user has worked the record, so it is kept.
        const [interviews, offers, placements] = await Promise.all([
          tx.interview.findMany({ where: { applicationId: { in: ids } }, select: { applicationId: true } }),
          tx.offer.findMany({ where: { applicationId: { in: ids } }, select: { applicationId: true } }),
          tx.placement.findMany({ where: { applicationId: { in: ids } }, select: { applicationId: true } }),
        ]);
        return new Set([...interviews, ...offers, ...placements].map((row) => row.applicationId));
      }
      default:
        return new Set();
    }
  }

  private async updateTenant(
    tenantId: string,
    mutate: (onboarding: TenantOnboarding, settings: Record<string, unknown>) => Record<string, unknown> | void,
  ): Promise<void> {
    const tenant = await this.prisma.client.tenant.findFirst({
      where: { id: tenantId, deletedAt: null },
      select: { onboarding: true, settings: true },
    });
    if (!tenant) throw new NotFoundError('Workspace', tenantId);
    const onboarding = parseOnboarding(tenant.onboarding);
    const settings = asRecord(tenant.settings);
    const nextSettings = mutate(onboarding, settings);
    await this.prisma.client.tenant.update({
      where: { id: tenantId },
      data: {
        onboarding: onboarding as unknown as Prisma.InputJsonValue,
        ...(nextSettings ? { settings: nextSettings as Prisma.InputJsonValue } : {}),
      },
    });
  }
}

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

export function parseOnboarding(value: unknown): TenantOnboarding {
  const parsed = tenantOnboardingSchema.safeParse(asRecord(value));
  return parsed.success ? parsed.data : tenantOnboardingSchema.parse({});
}

function parseUiState(value: unknown): UiState {
  const parsed = uiStateSchema.safeParse(asRecord(value));
  return parsed.success ? (parsed.data as UiState) : { tours: {} };
}

function emptyIds(): Record<SampleEntity, string[]> {
  return Object.fromEntries(SAMPLE_REMOVAL_ORDER.map((entity) => [entity, [] as string[]])) as Record<
    SampleEntity,
    string[]
  >;
}

function countsOf(sample: Record<SampleEntity, string[]>): SampleDataCounts {
  return {
    clients: sample.Client.length,
    jobs: sample.Job.length,
    candidates: sample.Candidate.length,
    applications: sample.Application.length,
    tasks: sample.Task.length,
    notes: sample.Note.length,
  };
}

async function nextSequence(tx: TxClient, tenantId: string, key: string): Promise<number> {
  await tx.tenantSequence.upsert({
    where: { tenantId_key: { tenantId, key } },
    update: {},
    create: { tenantId, key, value: 0 },
  });
  const next = await tx.tenantSequence.update({
    where: { tenantId_key: { tenantId, key } },
    data: { value: { increment: 1 } },
    select: { value: true },
  });
  return next.value;
}

async function hardDelete(tx: TxClient, entity: SampleEntity, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const where = { id: { in: ids } };
  switch (entity) {
    case 'Note':
      await tx.note.deleteMany({ where });
      return;
    case 'Task':
      await tx.task.deleteMany({ where });
      return;
    case 'Application':
      await tx.stageHistory.deleteMany({ where: { applicationId: { in: ids } } });
      await tx.application.deleteMany({ where });
      return;
    case 'ClientContact':
      await tx.clientContact.deleteMany({ where });
      return;
    case 'Job':
      await tx.job.deleteMany({ where });
      return;
    case 'Candidate':
      await tx.candidate.deleteMany({ where });
      return;
    case 'Client':
      await tx.client.deleteMany({ where });
      return;
  }
}

async function softDelete(
  tx: TxClient,
  entity: SampleEntity,
  ids: string[],
  deletedAt: Date,
): Promise<void> {
  const where = { id: { in: ids } };
  switch (entity) {
    case 'Application':
      // Applications have no archive state of their own; a worked one stays.
      return;
    case 'ClientContact':
      await tx.clientContact.updateMany({ where, data: { deletedAt } });
      return;
    case 'Job':
      await tx.job.updateMany({ where, data: { deletedAt, status: 'CLOSED' } });
      return;
    case 'Candidate':
      await tx.candidate.updateMany({ where, data: { deletedAt } });
      return;
    case 'Client':
      await tx.client.updateMany({ where, data: { deletedAt } });
      return;
    default:
      return;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : {};
}

function readString(value: unknown, key: string): string | null {
  const record = asRecord(value);
  return typeof record[key] === 'string' ? (record[key] as string) : null;
}

function requireTenant(): string {
  const tenantId = requestContext.tenantId;
  if (!tenantId) throw new ForbiddenError('This action must run inside a workspace.');
  return tenantId;
}

function requireUser(): string {
  const userId = requestContext.userId;
  if (!userId) throw new ForbiddenError('This action requires an authenticated user.');
  return userId;
}
