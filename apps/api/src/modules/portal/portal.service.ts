import { createHmac } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma, StageCategory, StageType, SubmissionStatus } from '@prisma/client';
import {
  CLIENT_FEEDBACK_DECISION_LABELS,
  type ClientFeedbackDecision,
  type ClientFeedbackRequest,
  type ClientFeedbackView,
  type PortalApplication,
  type PortalApplicationState,
  type PortalCandidateOverview,
  type PortalClientOverview,
  type PortalInterview,
  type PortalResumeUpload,
  type PortalResumeUploadRequest,
  type PortalSession,
  type PortalSubmission,
  type UpdatePortalProfileRequest,
} from '@talentflow/types';

import { AuditService } from '@/common/audit/audit.service';
import { NotFoundError, ValidationError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { ApplicationsService } from '@/modules/applications/applications.service';
import { normalizeLinkedin, normalizePhone } from '@/modules/candidates/candidate-search';
import { ResumesService } from '@/modules/resumes/resumes.service';
import { constantTimeEqual } from '@/modules/security/crypto.util';
import { SubmissionDocumentService } from '@/modules/submissions/submission-document.service';

import type { PortalPrincipal } from './portal-access.service';

const UPLOAD_TOKEN_TTL_MS = 30 * 60_000;

/** The candidate's view of where an application stands. Internal stage names never leave. */
export function portalState(application: {
  status: string;
  isRejected: boolean;
  stage: { type: StageType; category: StageCategory };
}): PortalApplicationState {
  if (application.status === 'WITHDRAWN' || application.stage.category === 'WITHDRAWN') return 'WITHDRAWN';
  if (application.status === 'REJECTED' || application.isRejected || application.stage.category === 'REJECTED') return 'NOT_SELECTED';
  if (application.status === 'PLACED' || application.stage.category === 'HIRED') return 'HIRED';
  if (application.status === 'ON_HOLD') return 'ON_HOLD';
  switch (application.stage.type) {
    case 'SOURCING':
      return 'RECEIVED';
    case 'INTERVIEW':
      return 'INTERVIEWING';
    case 'OFFER':
      return 'OFFER';
    case 'PLACEMENT':
      return 'HIRED';
    default:
      return 'IN_REVIEW';
  }
}

/** Where the client-facing status moves when the client says something. */
export function nextSubmissionStatus(current: SubmissionStatus, decision: ClientFeedbackDecision): SubmissionStatus {
  const early: SubmissionStatus[] = ['SUBMITTED', 'CLIENT_VIEWED'];
  switch (decision) {
    case 'INTERESTED':
    case 'INTERVIEW_REQUESTED':
      return early.includes(current) ? 'SHORTLISTED' : current;
    case 'NOT_INTERESTED':
      return current === 'OFFERED' || current === 'WITHDRAWN' ? current : 'REJECTED';
    case 'QUESTION':
      return current === 'SUBMITTED' ? 'CLIENT_VIEWED' : current;
  }
}

function location(...parts: (string | null | undefined)[]): string | null {
  return parts.filter(Boolean).join(', ') || null;
}

const SUBMISSION_INCLUDE = {
  job: { select: { id: true, title: true } },
  candidate: { select: { firstName: true, lastName: true, currentTitle: true, locationCity: true, locationCountry: true, totalExperienceMonths: true } },
  portalFeedback: { orderBy: { createdAt: 'desc' }, take: 20, include: { clientContact: { select: { firstName: true, lastName: true } } } },
} satisfies Prisma.ApplicationInclude;

type FeedbackRow = Prisma.ClientFeedbackGetPayload<{ include: { clientContact: { select: { firstName: true; lastName: true } } } }>;

export function toFeedbackView(row: FeedbackRow): ClientFeedbackView {
  return {
    id: row.id,
    applicationId: row.applicationId,
    decision: row.decision as ClientFeedbackDecision,
    comment: row.comment,
    availability: row.availability,
    contactName: row.clientContact ? `${row.clientContact.firstName} ${row.clientContact.lastName}`.trim() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * What a portal visitor can see and do (Phase 6 / Module 6). Every method runs
 * inside the token's tenant and is scoped to the token's candidate or client:
 * a candidate reaches only their own applications, a client contact only the
 * submissions to their own company's jobs. Nothing here returns another
 * candidate's contact details, internal notes, pay, margins or stage names.
 */
@Injectable()
export class PortalService {
  private readonly key: Buffer;

  constructor(
    private readonly prisma: PrismaService,
    private readonly applications: ApplicationsService,
    private readonly resumes: ResumesService,
    private readonly documents: SubmissionDocumentService,
    private readonly audit: AuditService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.key = config.get('security', { infer: true }).encryptionKey;
  }

  run<T>(principal: PortalPrincipal, fn: () => Promise<T>): Promise<T> {
    return requestContext.runInTenant(principal.tenantId, fn);
  }

  async session(principal: PortalPrincipal): Promise<PortalSession> {
    return this.run(principal, async () => {
      const tenant = await this.prisma.client.tenant.findUniqueOrThrow({ where: { id: principal.tenantId }, select: { name: true, logoUrl: true, brandColor: true } });
      const person = principal.candidateId
        ? await this.prisma.client.candidate.findFirst({ where: { id: principal.candidateId }, select: { firstName: true, lastName: true } })
        : await this.prisma.client.clientContact.findFirst({ where: { id: principal.clientContactId ?? '' }, select: { firstName: true, lastName: true } });
      return {
        kind: principal.kind,
        name: person ? `${person.firstName} ${person.lastName}`.trim() : principal.email,
        email: principal.email,
        expiresAt: principal.expiresAt.toISOString(),
        workspace: { name: tenant.name, logoUrl: tenant.logoUrl, brandColor: tenant.brandColor },
      };
    });
  }

  // ---------------------------------------------------------------------------
  // Candidate portal
  // ---------------------------------------------------------------------------

  async candidateOverview(principal: PortalPrincipal): Promise<PortalCandidateOverview> {
    const candidateId = this.candidateOf(principal);
    return this.run(principal, async () => {
      const candidate = await this.prisma.client.candidate.findFirstOrThrow({
        where: { id: candidateId },
        include: { resumes: { where: { deletedAt: null }, orderBy: { createdAt: 'desc' }, take: 1, select: { fileName: true, createdAt: true } } },
      });
      const applications = await this.visibleApplications(candidateId);
      const interviews = await this.prisma.client.interview.findMany({
        where: {
          deletedAt: null,
          status: { not: 'CANCELLED' },
          scheduledEnd: { gte: new Date(Date.now() - 86_400_000) },
          applicationId: { in: applications.map((application) => application.id) },
        },
        include: { application: { select: { job: { select: { title: true } } } } },
        orderBy: { scheduledStart: 'asc' },
        take: 50,
      });
      const latest = candidate.resumes[0];

      return {
        profile: {
          firstName: candidate.firstName,
          lastName: candidate.lastName,
          email: candidate.email,
          phone: candidate.phone,
          headline: candidate.headline,
          currentTitle: candidate.currentTitle,
          currentCompany: candidate.currentCompany,
          locationCity: candidate.locationCity,
          locationCountry: candidate.locationCountry,
          linkedinUrl: candidate.linkedinUrl,
          noticePeriodDays: candidate.noticePeriodDays,
          resume: latest ? { fileName: latest.fileName, uploadedAt: latest.createdAt.toISOString() } : null,
        },
        applications: applications.map((application): PortalApplication => {
          const state = portalState(application);
          return {
            id: application.id,
            jobTitle: application.job.title,
            jobLocation: location(application.job.locationCity, application.job.locationCountry),
            appliedAt: application.appliedAt.toISOString(),
            state,
            updatedAt: application.lastStageChangedAt.toISOString(),
            canWithdraw: this.canWithdraw(application, state),
          };
        }),
        interviews: interviews.map(
          (interview): PortalInterview => ({
            id: interview.id,
            applicationId: interview.applicationId,
            jobTitle: interview.application.job.title,
            type: interview.type,
            round: interview.round,
            title: interview.title,
            start: interview.scheduledStart.toISOString(),
            end: interview.scheduledEnd.toISOString(),
            timezone: interview.timezone,
            location: interview.location,
            meetingUrl: interview.meetingUrl,
          }),
        ),
      };
    });
  }

  async updateProfile(principal: PortalPrincipal, input: UpdatePortalProfileRequest): Promise<PortalCandidateOverview> {
    const candidateId = this.candidateOf(principal);
    await this.run(principal, async () => {
      const data: Prisma.CandidateUncheckedUpdateInput = {};
      const changed: string[] = [];
      for (const [key, value] of Object.entries(input) as [keyof UpdatePortalProfileRequest, unknown][]) {
        if (value === undefined) continue;
        (data as Record<string, unknown>)[key] = value;
        changed.push(key);
      }
      if (changed.length === 0) return;
      if (input.phone !== undefined) data.phoneNormalized = normalizePhone(input.phone);
      if (input.linkedinUrl !== undefined) data.linkedinNormalized = normalizeLinkedin(input.linkedinUrl);

      await this.prisma.client.$transaction(async (tx) => {
        await tx.candidate.update({ where: { id: candidateId }, data });
        await tx.activity.create({
          data: {
            tenantId: principal.tenantId,
            type: 'NOTE',
            subject: 'Updated their details in the candidate portal',
            body: `Changed: ${changed.join(', ')}`,
            entityType: 'CANDIDATE',
            entityId: candidateId,
            candidateId,
          },
        });
      });
      await this.audit.record({ action: 'UPDATE', entity: 'Candidate', entityId: candidateId, description: 'Candidate updated their details in the portal' });
    });
    return this.candidateOverview(principal);
  }

  async startResumeUpload(principal: PortalPrincipal, input: PortalResumeUploadRequest): Promise<PortalResumeUpload> {
    const candidateId = this.candidateOf(principal);
    return this.run(principal, async () => {
      const upload = await this.resumes.reserveCareersUpload({ candidateId, ...input });
      return { url: upload.uploadUrl, method: 'PUT', headers: upload.headers, token: this.signUpload(principal.tenantId, candidateId, upload.resumeId) };
    });
  }

  async completeResumeUpload(principal: PortalPrincipal, token: string): Promise<{ received: true }> {
    const candidateId = this.candidateOf(principal);
    const claim = this.verifyUpload(token);
    if (!claim || claim.tenantId !== principal.tenantId || claim.candidateId !== candidateId) {
      throw new ValidationError('This upload has expired. Please choose the file again.');
    }
    await this.run(principal, async () => {
      await this.resumes.completeCareersUpload(claim.resumeId);
      await this.prisma.client.activity.create({
        data: {
          tenantId: principal.tenantId,
          type: 'NOTE',
          subject: 'Sent a new résumé through the candidate portal',
          entityType: 'CANDIDATE',
          entityId: candidateId,
          candidateId,
        },
      });
    });
    return { received: true };
  }

  async withdraw(principal: PortalPrincipal, applicationId: string, reason: string | undefined): Promise<PortalCandidateOverview> {
    const candidateId = this.candidateOf(principal);
    await this.run(principal, async () => {
      const application = (await this.visibleApplications(candidateId)).find((entry) => entry.id === applicationId);
      if (!application) throw new NotFoundError('Application', applicationId);
      if (!this.canWithdraw(application, portalState(application))) throw new ValidationError('This application can no longer be withdrawn here. Please contact your recruiter.');
      const note = `Withdrawn by the candidate in the portal${reason ? `: ${reason}` : '.'}`.slice(0, 600);
      await this.applications.withdraw(applicationId, { note });
    });
    return this.candidateOverview(principal);
  }

  // ---------------------------------------------------------------------------
  // Client portal
  // ---------------------------------------------------------------------------

  async clientOverview(principal: PortalPrincipal): Promise<PortalClientOverview> {
    const clientId = this.clientOf(principal);
    return this.run(principal, async () => {
      const client = await this.prisma.client.client.findFirstOrThrow({ where: { id: clientId }, select: { name: true } });
      const [jobs, rows] = await Promise.all([
        this.prisma.client.job.findMany({
          where: { clientId, deletedAt: null, applications: { some: { deletedAt: null, submissionStatus: { not: 'DRAFT' } } } },
          select: { id: true, title: true, status: true, _count: { select: { applications: { where: { deletedAt: null, submissionStatus: { not: 'DRAFT' } } } } } },
          orderBy: { createdAt: 'desc' },
          take: 100,
        }),
        this.prisma.client.application.findMany({
          where: this.submissionWhere(clientId),
          include: SUBMISSION_INCLUDE,
          orderBy: { submittedAt: 'desc' },
          take: 200,
        }),
      ]);
      return {
        client: { name: client.name },
        jobs: jobs.map((job) => ({ id: job.id, title: job.title, status: job.status, submissions: job._count.applications })),
        submissions: rows.map((row): PortalSubmission => ({
          applicationId: row.id,
          job: { id: row.job.id, title: row.job.title },
          candidate: {
            name: `${row.candidate.firstName} ${row.candidate.lastName}`.trim(),
            currentTitle: row.candidate.currentTitle,
            location: location(row.candidate.locationCity, row.candidate.locationCountry),
            experienceYears: row.candidate.totalExperienceMonths === null ? null : Math.round(row.candidate.totalExperienceMonths / 12),
          },
          submittedAt: (row.submittedAt ?? row.createdAt).toISOString(),
          status: row.submissionStatus,
          hasDocument: Boolean(row.submittedAt),
          feedback: row.portalFeedback.map(toFeedbackView),
        })),
      };
    });
  }

  /** A short-lived link to the submission PDF (contact details hidden as the recruiter chose). */
  async submissionDocument(principal: PortalPrincipal, applicationId: string): Promise<{ url: string; fileName: string }> {
    const clientId = this.clientOf(principal);
    return this.run(principal, async () => {
      const application = await this.findSubmission(clientId, applicationId);
      const document = await this.documents.downloadUrl(application.id);
      if (application.submissionStatus === 'SUBMITTED') {
        await this.prisma.client.$transaction([
          this.prisma.client.application.update({ where: { id: application.id }, data: { submissionStatus: 'CLIENT_VIEWED' } }),
          this.prisma.client.activity.create({
            data: {
              tenantId: principal.tenantId,
              type: 'SUBMISSION',
              subject: 'Client viewed the submission in the client portal',
              entityType: 'APPLICATION',
              entityId: application.id,
              applicationId: application.id,
              jobId: application.jobId,
              candidateId: application.candidateId,
              clientId,
            },
          }),
        ]);
      }
      return document;
    });
  }

  async leaveFeedback(principal: PortalPrincipal, applicationId: string, input: ClientFeedbackRequest): Promise<ClientFeedbackView> {
    const clientId = this.clientOf(principal);
    return this.run(principal, async () => {
      const application = await this.findSubmission(clientId, applicationId);
      if (application.submissionStatus === 'WITHDRAWN') throw new ValidationError('This candidate has been withdrawn.');
      const label = CLIENT_FEEDBACK_DECISION_LABELS[input.decision];
      const status = nextSubmissionStatus(application.submissionStatus, input.decision);
      const now = new Date();
      const body = [input.comment, input.availability ? `Availability: ${input.availability}` : null].filter(Boolean).join('\n\n') || null;
      const notify = application.ownerId ?? application.submittedById ?? application.job.ownerId;
      const contact = await this.prisma.client.clientContact.findFirst({ where: { id: principal.clientContactId ?? '' }, select: { firstName: true, lastName: true } });
      const who = contact ? `${contact.firstName} ${contact.lastName}`.trim() : 'The client';

      const feedback = await this.prisma.client.$transaction(async (tx) => {
        const created = await tx.clientFeedback.create({
          data: {
            tenantId: principal.tenantId,
            applicationId,
            clientContactId: principal.clientContactId,
            accessTokenId: principal.tokenId,
            decision: input.decision,
            comment: input.comment ?? null,
            availability: input.availability ?? null,
          },
          include: { clientContact: { select: { firstName: true, lastName: true } } },
        });
        await tx.application.update({
          where: { id: applicationId },
          data: {
            submissionStatus: status,
            ...(body ? { clientFeedback: `${label}: ${body}`.slice(0, 4000), clientFeedbackAt: now } : {}),
          },
        });
        await tx.activity.create({
          data: {
            tenantId: principal.tenantId,
            type: 'SUBMISSION',
            direction: 'INBOUND',
            subject: `Client portal: ${label}`,
            body: body ? `${who}: ${body}` : `${who} marked this submission "${label}".`,
            occurredAt: now,
            entityType: 'APPLICATION',
            entityId: applicationId,
            applicationId,
            jobId: application.jobId,
            candidateId: application.candidateId,
            clientId,
          },
        });
        if (notify) {
          await tx.notification.create({
            data: {
              tenantId: principal.tenantId,
              userId: notify,
              type: 'submission.feedback',
              channel: 'IN_APP',
              title: input.decision === 'INTERVIEW_REQUESTED' ? `${who} asked to interview ${application.candidate.firstName}` : `${who}: ${label}`,
              body: `${application.candidate.firstName} ${application.candidate.lastName} for ${application.job.title}${input.comment ? ` — ${input.comment.slice(0, 200)}` : ''}`,
              link: `/jobs/${application.jobId}`,
              entityType: 'APPLICATION',
              entityId: applicationId,
            },
          });
        }
        return created;
      });
      await this.audit.record({ action: 'UPDATE', entity: 'Application', entityId: applicationId, description: `Client feedback from the portal: ${label}` });
      return toFeedbackView(feedback);
    });
  }

  // ---------------------------------------------------------------------------

  private candidateOf(principal: PortalPrincipal): string {
    if (principal.kind !== 'CANDIDATE' || !principal.candidateId) throw new NotFoundError('Candidate portal', principal.tokenId);
    return principal.candidateId;
  }

  private clientOf(principal: PortalPrincipal): string {
    if (principal.kind !== 'CLIENT' || !principal.clientId) throw new NotFoundError('Client portal', principal.tokenId);
    return principal.clientId;
  }

  /**
   * Applications a candidate sees: ones they applied for themselves, and ones a
   * recruiter has moved past sourcing. A job they were only sourced for, and
   * never told about, stays private to the agency.
   */
  private visibleApplications(candidateId: string) {
    return this.prisma.client.application.findMany({
      where: {
        candidateId,
        deletedAt: null,
        job: { deletedAt: null },
        OR: [{ source: 'WEBSITE' }, { stage: { type: { not: 'SOURCING' } } }],
      },
      include: {
        job: { select: { title: true, locationCity: true, locationCountry: true } },
        stage: { select: { type: true, category: true } },
      },
      orderBy: { appliedAt: 'desc' },
      take: 100,
    });
  }

  private canWithdraw(application: { status: string }, state: PortalApplicationState): boolean {
    return (application.status === 'ACTIVE' || application.status === 'ON_HOLD') && !['HIRED', 'NOT_SELECTED', 'WITHDRAWN'].includes(state);
  }

  private submissionWhere(clientId: string): Prisma.ApplicationWhereInput {
    return { deletedAt: null, submissionStatus: { not: 'DRAFT' }, job: { clientId, deletedAt: null } };
  }

  private async findSubmission(clientId: string, applicationId: string) {
    const application = await this.prisma.client.application.findFirst({
      where: { id: applicationId, ...this.submissionWhere(clientId) },
      include: { job: { select: { title: true, ownerId: true } }, candidate: { select: { firstName: true, lastName: true } } },
    });
    if (!application) throw new NotFoundError('Submission', applicationId);
    return application;
  }

  private signUpload(tenantId: string, candidateId: string, resumeId: string): string {
    const payload = Buffer.from(JSON.stringify({ t: tenantId, c: candidateId, r: resumeId, e: Date.now() + UPLOAD_TOKEN_TTL_MS })).toString('base64url');
    return `${payload}.${this.mac(payload)}`;
  }

  private verifyUpload(token: string): { tenantId: string; candidateId: string; resumeId: string } | null {
    const [payload, mac, extra] = token.split('.');
    if (!payload || !mac || extra !== undefined || !constantTimeEqual(mac, this.mac(payload))) return null;
    try {
      const claim = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
      if (typeof claim.t !== 'string' || typeof claim.c !== 'string' || typeof claim.r !== 'string' || typeof claim.e !== 'number' || claim.e < Date.now()) return null;
      return { tenantId: claim.t, candidateId: claim.c, resumeId: claim.r };
    } catch {
      return null;
    }
  }

  private mac(payload: string): string {
    return createHmac('sha256', this.key).update(`portal-upload:${payload}`).digest('base64url');
  }
}
