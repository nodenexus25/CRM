import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import {
  DEFAULT_PRIVACY_NOTICE,
  JOB_BOARD_KINDS,
  JOB_BOARD_LABELS,
  JOB_FEED_FILES,
  type CareersSettingsView,
  type JobBoard,
  type JobPostingView,
  type JobPublishingView,
  type PostingStatus,
  type PublicCareersSite,
  type PublicCareersTenant,
  type PublicJobDetail,
  type UpdateCareersSettingsRequest,
  type UpdateJobPublishingRequest,
} from '@talentflow/types';
import type { Queue } from 'bullmq';

import { ConflictError, NotFoundError, ValidationError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { QUEUE_NAMES, type JobBoardsJob } from '@/infra/queue/queue.constants';

import {
  experienceText,
  indeedFeed,
  jobHtml,
  jobPostingJsonLd,
  jobUrl,
  linkedinFeed,
  locationText,
  payText,
  postedAt,
  rssFeed,
  slugify,
  type FeedContext,
  type PublicJobSource,
} from './careers-format';
import { boardOptions, JobBoardError, type BoardJob, type JobBoardPublisher } from './job-boards';

export const JOB_BOARD_PUBLISHERS = Symbol('JOB_BOARD_PUBLISHERS');

const PUBLIC_JOB_SELECT = {
  id: true,
  slug: true,
  title: true,
  referenceCode: true,
  description: true,
  requirements: true,
  responsibilities: true,
  jobType: true,
  remoteType: true,
  locationCity: true,
  locationState: true,
  locationCountry: true,
  minExperienceYears: true,
  maxExperienceYears: true,
  currency: true,
  payRateMinCents: true,
  payRateMaxCents: true,
  rateType: true,
  publishedAt: true,
  openedAt: true,
  createdAt: true,
  targetFillAt: true,
} satisfies Prisma.JobSelect;

/** A job is public when it is open, published and not deleted. */
const PUBLIC_JOB_WHERE = { status: 'OPEN', publishOnCareers: true, deletedAt: null, slug: { not: null } } satisfies Prisma.JobWhereInput;

const FEED_LIMIT = 1000;

export interface ResolvedSite {
  tenantId: string;
  tenant: PublicCareersTenant;
  settings: { headline: string; intro: string; privacyNotice: string; privacyPolicyUrl: string | null; showPay: boolean };
}

/**
 * Careers page, job feeds and board postings (Phase 6 / Module 3).
 *
 * Public reads resolve the workspace by slug (the one `asSystem` read, of the
 * platform `tenants` table) and then run inside `runInTenant`, so RLS holds
 * for every job, setting and posting row they touch.
 */
@Injectable()
export class CareersService {
  private readonly logger = new Logger(CareersService.name);
  private readonly webOrigin: string;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService<AppConfig, true>,
    @Inject(JOB_BOARD_PUBLISHERS) private readonly publishers: Map<JobBoard, JobBoardPublisher>,
    @InjectQueue(QUEUE_NAMES.jobBoards) private readonly queue: Queue<JobBoardsJob>,
  ) {
    // `appUrl` is the one canonical web address (`WEB_ORIGIN` may list several, with wildcards).
    this.webOrigin = config.get('appUrl', { infer: true }).replace(/\/+$/, '');
  }

  // ---------------------------------------------------------------------------
  // Settings
  // ---------------------------------------------------------------------------

  async settings(tenantId: string): Promise<CareersSettingsView> {
    return requestContext.runInTenant(tenantId, async () => {
      const [tenant, row, publishedJobs] = await Promise.all([
        this.prisma.asSystem(() => this.prisma.client.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { slug: true } })),
        this.prisma.client.careersSettings.findUnique({ where: { tenantId } }),
        this.prisma.client.job.count({ where: PUBLIC_JOB_WHERE }),
      ]);
      return {
        enabled: row?.enabled ?? false,
        headline: row?.headline ?? '',
        intro: row?.intro ?? '',
        privacyNotice: row?.privacyNotice || DEFAULT_PRIVACY_NOTICE,
        privacyPolicyUrl: row?.privacyPolicyUrl ?? null,
        showPay: row?.showPay ?? false,
        slug: tenant.slug,
        careersPath: `/careers/${tenant.slug}`,
        feeds: (Object.entries(JOB_FEED_FILES) as [JobBoard, string][]).map(([board, file]) => ({ board, path: `/public/feeds/${tenant.slug}/${file}` })),
        boards: boardOptions(this.publishers),
        publishedJobs,
      };
    });
  }

  async updateSettings(tenantId: string, input: UpdateCareersSettingsRequest): Promise<CareersSettingsView> {
    await requestContext.runInTenant(tenantId, async () => {
      const data = {
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(input.headline !== undefined ? { headline: input.headline } : {}),
        ...(input.intro !== undefined ? { intro: input.intro } : {}),
        ...(input.privacyNotice !== undefined ? { privacyNotice: input.privacyNotice } : {}),
        ...(input.privacyPolicyUrl !== undefined ? { privacyPolicyUrl: input.privacyPolicyUrl || null } : {}),
        ...(input.showPay !== undefined ? { showPay: input.showPay } : {}),
      };
      await this.prisma.client.careersSettings.upsert({ where: { tenantId }, create: { tenantId, ...data }, update: data });
    });
    return this.settings(tenantId);
  }

  // ---------------------------------------------------------------------------
  // Publishing a job
  // ---------------------------------------------------------------------------

  async publishing(tenantId: string, jobId: string): Promise<JobPublishingView> {
    return requestContext.runInTenant(tenantId, async () => {
      const job = await this.prisma.client.job.findFirst({
        where: { id: jobId, deletedAt: null },
        select: { id: true, status: true, publishOnCareers: true, slug: true, postings: { orderBy: { createdAt: 'asc' } } },
      });
      if (!job) throw new NotFoundError('Job', jobId);
      const [settings, tenant] = await Promise.all([
        this.prisma.client.careersSettings.findUnique({ where: { tenantId }, select: { enabled: true } }),
        this.prisma.asSystem(() => this.prisma.client.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { slug: true } })),
      ]);
      const careersEnabled = settings?.enabled ?? false;
      const blockers = [
        careersEnabled ? null : 'The careers page is off. Turn it on in Settings → Careers page.',
        job.status === 'OPEN' ? null : 'Only open jobs are published.',
        job.publishOnCareers ? null : 'The job is not on the careers page.',
      ].filter((line): line is string => Boolean(line));
      return {
        jobId: job.id,
        jobStatus: job.status,
        publishOnCareers: job.publishOnCareers,
        slug: job.slug,
        careersPath: job.slug && !blockers.length ? `/careers/${tenant.slug}/${job.slug}` : null,
        careersEnabled,
        postings: job.postings.map(toPostingView),
        boards: boardOptions(this.publishers),
        blockers,
      };
    });
  }

  async updatePublishing(tenantId: string, jobId: string, input: UpdateJobPublishingRequest): Promise<JobPublishingView> {
    await requestContext.runInTenant(tenantId, async () => {
      const job = await this.prisma.client.job.findFirst({
        where: { id: jobId, deletedAt: null },
        select: { id: true, title: true, slug: true, referenceCode: true, publishedAt: true },
      });
      if (!job) throw new NotFoundError('Job', jobId);

      let slug = job.slug;
      if (input.slug && input.slug !== job.slug) {
        const taken = await this.prisma.client.job.findFirst({ where: { slug: input.slug, id: { not: job.id } }, select: { id: true } });
        if (taken) throw new ConflictError('Another job already uses that web address.', { field: 'slug' });
        slug = input.slug;
      } else if (!slug && input.publishOnCareers) {
        slug = await this.freeSlug(job.title, job.referenceCode, job.id);
      }

      await this.prisma.client.job.update({
        where: { id: job.id },
        data: { publishOnCareers: input.publishOnCareers, slug, ...(input.publishOnCareers && !job.publishedAt ? { publishedAt: new Date() } : {}) },
      });
      if (!input.publishOnCareers) await this.takeDown(tenantId, job.id);
    });
    return this.publishing(tenantId, jobId);
  }

  async post(tenantId: string, jobId: string, board: JobBoard): Promise<JobPublishingView> {
    const view = await this.publishing(tenantId, jobId);
    if (view.blockers.length) throw new ValidationError(view.blockers.join(' '), { blockers: view.blockers });
    const kind = JOB_BOARD_KINDS[board];
    if (kind === 'api' && !this.publishers.has(board)) {
      throw new ValidationError(`${JOB_BOARD_LABELS[board]} is not connected on this installation.`);
    }

    const posting = await requestContext.runInTenant(tenantId, async () => {
      const now = new Date();
      const data =
        kind === 'feed'
          ? { status: 'LIVE', postedAt: now, removedAt: null, error: null, attempts: 0 }
          : { status: 'PENDING', removedAt: null, error: null, attempts: 0 };
      return this.prisma.client.jobPosting.upsert({
        where: { jobId_board: { jobId, board } },
        create: { tenantId, jobId, board, ...data, createdById: requestContext.get()?.userId ?? null },
        update: data,
        select: { id: true },
      });
    });
    if (kind === 'api') await this.enqueue(tenantId, posting.id);
    return this.publishing(tenantId, jobId);
  }

  async remove(tenantId: string, jobId: string, board: JobBoard): Promise<JobPublishingView> {
    const postingId = await requestContext.runInTenant(tenantId, async () => {
      const posting = await this.prisma.client.jobPosting.findUnique({ where: { jobId_board: { jobId, board } } });
      if (!posting) throw new NotFoundError('Posting', board);
      return this.markRemoved(posting);
    });
    if (postingId) await this.enqueue(tenantId, postingId);
    return this.publishing(tenantId, jobId);
  }

  /** Takes a job off every board (careers unpublished, job closed) and queues the API removals. */
  private async takeDown(tenantId: string, jobId: string): Promise<void> {
    const postings = await this.prisma.client.jobPosting.findMany({ where: { jobId, status: { in: ['LIVE', 'PENDING', 'FAILED'] }, removedAt: null } });
    const pending: string[] = [];
    for (const posting of postings) {
      const id = await this.markRemoved(posting);
      if (id) pending.push(id);
    }
    for (const id of pending) await this.enqueue(tenantId, id);
  }

  /** Feed postings are removed at once; API postings wait for the board to confirm. */
  private async markRemoved(posting: { id: string; board: string; externalId: string | null }): Promise<string | null> {
    const now = new Date();
    if (JOB_BOARD_KINDS[posting.board as JobBoard] === 'feed' || !posting.externalId) {
      await this.prisma.client.jobPosting.update({ where: { id: posting.id }, data: { status: 'REMOVED', removedAt: now, error: null } });
      return null;
    }
    await this.prisma.client.jobPosting.update({ where: { id: posting.id }, data: { status: 'PENDING', removedAt: now, error: null, attempts: 0 } });
    return posting.id;
  }

  private async freeSlug(title: string, referenceCode: string, jobId: string): Promise<string> {
    const base = slugify(title);
    const taken = await this.prisma.client.job.findFirst({ where: { slug: base, id: { not: jobId } }, select: { id: true } });
    return taken ? `${base}-${referenceCode.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`.slice(0, 80) : base;
  }

  private async enqueue(tenantId: string, postingId: string): Promise<void> {
    await this.queue.add('sync', { kind: 'sync', tenantId, postingId }, { attempts: 5, backoff: { type: 'exponential', delay: 30_000 }, removeOnComplete: 200, removeOnFail: 500 });
  }

  // ---------------------------------------------------------------------------
  // Queue work
  // ---------------------------------------------------------------------------

  /**
   * Pushes one API posting to its board, or removes it. Throws on a retryable
   * failure so the queue tries again; records anything final on the row.
   */
  async syncPosting(tenantId: string, postingId: string, finalAttempt: boolean): Promise<PostingStatus | null> {
    return requestContext.runInTenant(tenantId, async () => {
      const posting = await this.prisma.client.jobPosting.findUnique({ where: { id: postingId } });
      if (!posting || posting.status !== 'PENDING') return null;
      const publisher = this.publishers.get(posting.board as JobBoard);
      if (!publisher) {
        await this.prisma.client.jobPosting.update({ where: { id: posting.id }, data: { status: 'FAILED', error: 'This board is not connected on this installation.' } });
        return 'FAILED';
      }
      try {
        if (posting.removedAt) {
          if (posting.externalId) await publisher.unpublish(posting.externalId);
          await this.prisma.client.jobPosting.update({ where: { id: posting.id }, data: { status: 'REMOVED', error: null, attempts: { increment: 1 } } });
          return 'REMOVED';
        }
        const job = await this.boardJob(tenantId, posting.jobId);
        if (!job) {
          await this.prisma.client.jobPosting.update({ where: { id: posting.id }, data: { status: 'REMOVED', removedAt: new Date(), error: null } });
          return 'REMOVED';
        }
        const result = await publisher.publish(job, posting.externalId);
        await this.prisma.client.jobPosting.update({
          where: { id: posting.id },
          data: { status: 'LIVE', externalId: result.externalId, externalUrl: result.externalUrl, postedAt: posting.postedAt ?? new Date(), error: null, attempts: { increment: 1 } },
        });
        return 'LIVE';
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const retryable = error instanceof JobBoardError ? error.retryable : true;
        await this.prisma.client.jobPosting.update({
          where: { id: posting.id },
          data: { attempts: { increment: 1 }, error: message.slice(0, 500), ...(retryable && !finalAttempt ? {} : { status: 'FAILED' }) },
        });
        if (retryable && !finalAttempt) throw error;
        return 'FAILED';
      }
    });
  }

  /**
   * Every few minutes: postings whose job is no longer public come down
   * (closed, unpublished, deleted). Feeds already leave such jobs out; this
   * keeps the posting rows honest and clears API boards.
   */
  async sweep(): Promise<{ removed: number }> {
    // asSystem: find postings to retire across workspaces (SECURITY.md §3); each change runs inside its tenant.
    const stale = await this.prisma.asSystem(() =>
      this.prisma.client.jobPosting.findMany({
        where: {
          status: { in: ['LIVE', 'PENDING', 'FAILED'] },
          removedAt: null,
          job: { OR: [{ status: { not: 'OPEN' } }, { publishOnCareers: false }, { deletedAt: { not: null } }] },
        },
        select: { tenantId: true, jobId: true },
        take: 500,
      }),
    );
    const jobs = new Map(stale.map((row) => [row.jobId, row.tenantId]));
    for (const [jobId, tenantId] of jobs) {
      try {
        await requestContext.runInTenant(tenantId, () => this.takeDown(tenantId, jobId));
      } catch (error) {
        this.logger.warn(`Could not take job ${jobId} off its boards: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return { removed: stale.length };
  }

  private async boardJob(tenantId: string, jobId: string): Promise<BoardJob | null> {
    const site = await this.siteById(tenantId);
    const job = await this.prisma.client.job.findFirst({ where: { id: jobId, ...PUBLIC_JOB_WHERE }, select: PUBLIC_JOB_SELECT });
    if (!site || !job) return null;
    const source = job as PublicJobSource;
    return {
      id: source.id,
      referenceCode: source.referenceCode,
      title: source.title,
      descriptionHtml: jobHtml(source),
      location: locationText(source),
      city: source.locationCity,
      state: source.locationState,
      country: source.locationCountry,
      jobType: source.jobType,
      remoteType: source.remoteType,
      experience: experienceText(source),
      applyUrl: jobUrl(this.feedContext(site), source),
      company: site.tenant.name,
    };
  }

  // ---------------------------------------------------------------------------
  // Public
  // ---------------------------------------------------------------------------

  /** The workspace behind a careers URL, if its careers page is on. */
  async resolveSite(tenantSlug: string): Promise<ResolvedSite> {
    // asSystem: resolve a public careers URL to its workspace (SECURITY.md §3); everything after runs in that tenant.
    const tenant = await this.prisma.asSystem(() =>
      this.prisma.client.tenant.findFirst({
        where: { slug: tenantSlug.toLowerCase(), deletedAt: null, isPlatform: false, status: { notIn: ['SUSPENDED', 'CANCELLED'] } },
        select: { id: true },
      }),
    );
    const site = tenant ? await requestContext.runInTenant(tenant.id, () => this.siteById(tenant.id)) : null;
    if (!site) throw new NotFoundError('Careers page', tenantSlug);
    return site;
  }

  async publicSite(tenantSlug: string): Promise<PublicCareersSite> {
    const site = await this.resolveSite(tenantSlug);
    const jobs = await requestContext.runInTenant(site.tenantId, () =>
      this.prisma.client.job.findMany({ where: PUBLIC_JOB_WHERE, select: PUBLIC_JOB_SELECT, orderBy: [{ publishedAt: 'desc' }, { createdAt: 'desc' }], take: 500 }),
    );
    return {
      tenant: site.tenant,
      headline: site.settings.headline || `Careers at ${site.tenant.name}`,
      intro: site.settings.intro,
      jobs: (jobs as PublicJobSource[]).map((job) => ({
        slug: job.slug,
        title: job.title,
        referenceCode: job.referenceCode,
        location: locationText(job),
        jobType: job.jobType,
        remoteType: job.remoteType,
        postedAt: postedAt(job).toISOString(),
      })),
    };
  }

  async publicJob(tenantSlug: string, jobSlug: string): Promise<PublicJobDetail> {
    const site = await this.resolveSite(tenantSlug);
    const job = await this.findPublicJob(site.tenantId, jobSlug);
    const context = this.feedContext(site);
    return {
      tenant: site.tenant,
      slug: job.slug,
      title: job.title,
      referenceCode: job.referenceCode,
      location: locationText(job),
      jobType: job.jobType,
      remoteType: job.remoteType,
      postedAt: postedAt(job).toISOString(),
      description: job.description,
      responsibilities: job.responsibilities,
      requirements: job.requirements,
      experience: experienceText(job),
      pay: site.settings.showPay ? payText(job) : null,
      privacyNotice: site.settings.privacyNotice || DEFAULT_PRIVACY_NOTICE,
      privacyPolicyUrl: site.settings.privacyPolicyUrl,
      jsonLd: jobPostingJsonLd(job, context),
    };
  }

  async findPublicJob(tenantId: string, jobSlug: string): Promise<PublicJobSource> {
    const job = await requestContext.runInTenant(tenantId, () =>
      this.prisma.client.job.findFirst({ where: { ...PUBLIC_JOB_WHERE, slug: jobSlug.toLowerCase() }, select: PUBLIC_JOB_SELECT }),
    );
    if (!job) throw new NotFoundError('Job', jobSlug);
    return job as PublicJobSource;
  }

  /** A feed's XML. Lists the jobs posted to that board that are still public. */
  async feed(tenantSlug: string, file: string): Promise<string> {
    const board = (Object.entries(JOB_FEED_FILES) as [JobBoard, string][]).find(([, name]) => name === file)?.[0];
    if (!board) throw new NotFoundError('Feed', file);
    const site = await this.resolveSite(tenantSlug);
    const jobs = (await requestContext.runInTenant(site.tenantId, () =>
      this.prisma.client.job.findMany({
        where: { ...PUBLIC_JOB_WHERE, postings: { some: { board, status: 'LIVE', removedAt: null } } },
        select: PUBLIC_JOB_SELECT,
        orderBy: { createdAt: 'desc' },
        take: FEED_LIMIT,
      }),
    )) as PublicJobSource[];
    const context = this.feedContext(site);
    return board === 'INDEED' ? indeedFeed(jobs, context) : board === 'LINKEDIN' ? linkedinFeed(jobs, context) : rssFeed(jobs, context);
  }

  private async siteById(tenantId: string): Promise<ResolvedSite | null> {
    const [tenant, settings] = await Promise.all([
      this.prisma.asSystem(() =>
        this.prisma.client.tenant.findUnique({ where: { id: tenantId }, select: { id: true, name: true, slug: true, logoUrl: true, brandColor: true, settings: true } }),
      ),
      this.prisma.client.careersSettings.findUnique({ where: { tenantId } }),
    ]);
    if (!tenant || !settings?.enabled) return null;
    const website = (tenant.settings as { website?: unknown } | null)?.website;
    return {
      tenantId: tenant.id,
      tenant: {
        name: tenant.name,
        slug: tenant.slug,
        logoUrl: tenant.logoUrl,
        brandColor: tenant.brandColor,
        website: typeof website === 'string' && /^https?:\/\//.test(website) ? website : null,
      },
      settings: {
        headline: settings.headline,
        intro: settings.intro,
        privacyNotice: settings.privacyNotice,
        privacyPolicyUrl: settings.privacyPolicyUrl,
        showPay: settings.showPay,
      },
    };
  }

  private feedContext(site: ResolvedSite): FeedContext {
    return { tenant: site.tenant, careersUrl: `${this.webOrigin}/careers/${site.tenant.slug}`, showPay: site.settings.showPay, now: new Date() };
  }
}

function toPostingView(row: {
  board: string;
  status: string;
  externalId: string | null;
  externalUrl: string | null;
  error: string | null;
  postedAt: Date | null;
  removedAt: Date | null;
  updatedAt: Date;
}): JobPostingView {
  return {
    board: row.board as JobBoard,
    status: row.status as PostingStatus,
    externalId: row.externalId,
    externalUrl: row.externalUrl,
    error: row.error,
    postedAt: row.postedAt?.toISOString() ?? null,
    removedAt: row.removedAt?.toISOString() ?? null,
    updatedAt: row.updatedAt.toISOString(),
  };
}
