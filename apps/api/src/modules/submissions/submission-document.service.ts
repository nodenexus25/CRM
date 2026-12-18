import { Injectable, Logger } from '@nestjs/common';
import { formatZonedDate, isValidTimezone, type Availability } from '@talentflow/types';

import { NotFoundError } from '@/common/errors/domain-errors';
import { PdfRendererService } from '@/infra/pdf/pdf-renderer.service';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { StorageService } from '@/infra/storage/storage.service';

import { renderSubmissionDocumentHtml, type SubmissionDocumentData } from './submission-document';

const STORAGE_PREFIX = 'submissions';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Generates and stores the branded PDF a client receives with a submission.
 * Runs on the tenant-scoped client, so it must be called inside a request or
 * a tenant context.
 */
@Injectable()
export class SubmissionDocumentService {
  private readonly logger = new Logger(SubmissionDocumentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly pdf: PdfRendererService,
    private readonly storage: StorageService,
  ) {}

  /**
   * Renders, uploads and records the document; returns its storage key.
   * Replaces (and deletes) any previous document for the application.
   */
  async generate(applicationId: string, note: string | null = null): Promise<string> {
    const data = await this.load(applicationId, note);
    const html = renderSubmissionDocumentHtml(data.document);
    const pdf = await this.pdf.render(html, { footerText: `${data.document.workspace.name} · Confidential` });

    const fileName = `${slug(data.document.candidate.fullName)}-${slug(data.document.job.referenceCode)}.pdf`;
    const key = this.storage.buildKey(STORAGE_PREFIX, data.tenantId, fileName);
    await this.storage.upload({ key, body: pdf, contentType: 'application/pdf' });
    await this.prisma.client.application.update({
      where: { id: applicationId },
      data: { submissionDocumentKey: key },
    });

    if (data.previousKey && data.previousKey !== key) {
      await this.storage.remove(data.previousKey).catch(() => undefined);
    }
    return key;
  }

  /** Like `generate`, but never throws: a failed render must not undo a submission. */
  async tryGenerate(applicationId: string, note: string | null): Promise<string | null> {
    try {
      return await this.generate(applicationId, note);
    } catch (error) {
      this.logger.warn(
        `Submission document for application ${applicationId} was not generated; it will be on download: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }

  /** Best-effort removal of a document that no longer describes the submission. */
  async discard(key: string): Promise<void> {
    await this.storage.remove(key).catch((error: unknown) => {
      this.logger.warn(`Could not delete stale submission document ${key}: ${String(error)}`);
    });
  }

  /** A short-lived download link, rendering the document first if it is missing. */
  async downloadUrl(applicationId: string): Promise<{ url: string; fileName: string }> {
    const application = await this.prisma.client.application.findFirst({
      where: { id: applicationId, deletedAt: null },
      select: { submittedAt: true, submissionDocumentKey: true },
    });
    if (!application?.submittedAt) throw new NotFoundError('Submission document', applicationId);

    const key = application.submissionDocumentKey ?? (await this.generate(applicationId, await this.lastNote(applicationId)));
    const fileName = key.split('/').pop()?.replace(/^[0-9a-f-]{36}-/, '') ?? 'candidate.pdf';
    return { url: await this.storage.getSignedUrl(key), fileName };
  }

  /** The note sent with the latest submission, so a re-render matches what went out. */
  private async lastNote(applicationId: string): Promise<string | null> {
    const activity = await this.prisma.client.activity.findFirst({
      where: { applicationId, type: 'SUBMISSION', deletedAt: null },
      orderBy: { createdAt: 'desc' },
      select: { body: true },
    });
    return activity?.body ?? null;
  }

  private async load(
    applicationId: string,
    note: string | null,
  ): Promise<{ tenantId: string; previousKey: string | null; document: SubmissionDocumentData }> {
    const application = await this.prisma.client.application.findFirst({
      where: { id: applicationId, deletedAt: null },
      select: {
        tenantId: true,
        submittedAt: true,
        submittedById: true,
        submissionHideContact: true,
        submissionDocumentKey: true,
        job: { select: { title: true, referenceCode: true, client: { select: { name: true } } } },
        candidate: {
          select: {
            firstName: true,
            lastName: true,
            email: true,
            phone: true,
            headline: true,
            summary: true,
            currentTitle: true,
            currentCompany: true,
            locationCity: true,
            locationState: true,
            locationCountry: true,
            totalExperienceMonths: true,
            availability: true,
            noticePeriodDays: true,
            linkedinUrl: true,
            githubUrl: true,
            portfolioUrl: true,
            emails: { where: { deletedAt: null }, select: { address: true } },
            phones: { where: { deletedAt: null }, select: { number: true } },
            experiences: {
              where: { deletedAt: null },
              orderBy: [{ isCurrent: 'desc' }, { startDate: 'desc' }],
              select: {
                title: true,
                company: true,
                location: true,
                startDate: true,
                endDate: true,
                isCurrent: true,
                description: true,
              },
            },
            educations: {
              where: { deletedAt: null },
              orderBy: { endDate: 'desc' },
              select: { institution: true, degree: true, fieldOfStudy: true, startDate: true, endDate: true },
            },
            candidateSkills: {
              orderBy: [{ isPrimary: 'desc' }, { years: 'desc' }],
              select: { skill: { select: { name: true } } },
              take: 40,
            },
            certifications: { where: { deletedAt: null }, select: { name: true, issuer: true } },
            languages: { where: { deletedAt: null }, select: { name: true } },
          },
        },
      },
    });
    if (!application?.submittedAt) throw new NotFoundError('Submission', applicationId);

    const [tenant, submitter] = await Promise.all([
      this.prisma.client.tenant.findUnique({
        where: { id: application.tenantId },
        select: { name: true, brandColor: true, settings: true },
      }),
      application.submittedById
        ? this.prisma.client.user.findFirst({
            where: { id: application.submittedById },
            select: { firstName: true, lastName: true },
          })
        : Promise.resolve(null),
    ]);
    const configuredZone = (tenant?.settings as { timezone?: unknown } | null)?.timezone;
    const zone = typeof configuredZone === 'string' && isValidTimezone(configuredZone) ? configuredZone : 'UTC';

    const c = application.candidate;
    const unique = (values: (string | null | undefined)[]) =>
      [...new Set(values.filter((v): v is string => Boolean(v && v.trim())).map((v) => v.trim()))];

    return {
      tenantId: application.tenantId,
      previousKey: application.submissionDocumentKey,
      document: {
        workspace: { name: tenant?.name ?? 'Recruitment', brandColor: tenant?.brandColor ?? '#4F46E5' },
        job: { title: application.job.title, referenceCode: application.job.referenceCode },
        clientName: application.job.client?.name ?? null,
        submittedBy: submitter ? `${submitter.firstName} ${submitter.lastName}`.trim() : null,
        submittedOn: formatZonedDate(application.submittedAt, zone),
        note,
        hideContact: application.submissionHideContact,
        candidate: {
          fullName: `${c.firstName} ${c.lastName}`.trim(),
          headline: c.headline,
          currentTitle: c.currentTitle,
          currentCompany: c.currentCompany,
          location: unique([c.locationCity, c.locationState, c.locationCountry]).join(', ') || null,
          totalExperienceMonths: c.totalExperienceMonths,
          availability: (c.availability as Availability | null) ?? null,
          noticePeriodDays: c.noticePeriodDays,
          summary: c.summary,
          emails: unique([c.email, ...c.emails.map((e) => e.address)]),
          phones: unique([c.phone, ...c.phones.map((p) => p.number)]),
          links: unique([c.linkedinUrl, c.githubUrl, c.portfolioUrl]),
        },
        experiences: c.experiences.map((e) => ({
          title: e.title,
          company: e.company,
          location: e.location,
          period: period(e.startDate, e.isCurrent ? null : e.endDate, e.isCurrent),
          description: e.description,
        })),
        educations: c.educations.map((e) => ({
          institution: e.institution,
          qualification: unique([e.degree, e.fieldOfStudy]).join(', ') || null,
          period: period(e.startDate, e.endDate, false),
        })),
        skills: unique(c.candidateSkills.map((s) => s.skill.name)),
        certifications: c.certifications,
        languages: unique(c.languages.map((l) => l.name)),
      },
    };
  }
}

/** `Mar 2021 – Present`, `2019 – 2021`-style ranges; month precision is all a CV needs. */
function period(start: Date | null, end: Date | null, current: boolean): string {
  const month = (date: Date) => `${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
  if (!start && !end) return current ? 'Present' : '';
  if (!start) return end ? month(end) : '';
  return `${month(start)} – ${current || !end ? (current ? 'Present' : '') : month(end)}`.replace(/ – $/, '');
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'candidate';
}
