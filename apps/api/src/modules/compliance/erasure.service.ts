import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import type { CandidateEraseRequest, ErasureRecordItem, ErasureResult } from '@talentflow/types';

import { AuditService } from '@/common/audit/audit.service';
import { ForbiddenError, NotFoundError, ValidationError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { StorageService } from '@/infra/storage/storage.service';
import { normalizeEmail, normalizePhone } from '@/modules/candidates/candidate-search';
import { keyedHash } from '@/modules/security/crypto.util';

export type ErasureSource = 'request' | 'retention' | 'admin';

/**
 * Right to erasure (DPDP Act 2023 §12, GDPR Art. 17) for one candidate.
 *
 * Personal data is deleted; the candidate row stays as an anonymous shell
 * ("Erased candidate") so pipelines, placements and fee reports keep adding
 * up. Deleted: contact details, resume files, work history, notes, emails,
 * activities, tasks, attachments, submitted PDFs, custom-field values, the
 * search embedding, and the field-level diffs in the audit log. Kept: that an
 * erasure happened, why, by whom, and keyed hashes of the email/phone so a
 * later import can warn before re-adding the person.
 */
@Injectable()
export class ErasureService {
  private readonly logger = new Logger(ErasureService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  async eraseCandidate(
    candidateId: string,
    input: Partial<CandidateEraseRequest> & { reason: string },
    source: ErasureSource = 'request',
  ): Promise<ErasureResult> {
    const tenantId = requestContext.tenantId;
    if (!tenantId) throw new ForbiddenError('This action must run inside a workspace.');

    const candidate = await this.prisma.client.candidate.findFirst({
      where: { id: candidateId },
      include: { emails: true, phones: true, resumes: { select: { storageKey: true } } },
    });
    if (!candidate) throw new NotFoundError('Candidate', candidateId);
    if (candidate.status === 'ERASED') {
      throw new ValidationError('This candidate was already erased.');
    }
    if (source === 'request') {
      const expected = `${candidate.firstName} ${candidate.lastName}`.trim().toLowerCase();
      if ((input.confirmName ?? '').trim().toLowerCase() !== expected) {
        throw new ValidationError('Type the candidate’s full name exactly to confirm.', [
          { path: 'confirmName', message: 'Does not match the candidate’s name', code: 'mismatch' },
        ]);
      }
    }

    const key = this.config.get('security', { infer: true }).encryptionKey;
    const identifiers = new Set<string>();
    for (const email of [candidate.email, ...candidate.emails.map((row) => row.address)]) {
      const normalized = normalizeEmail(email);
      if (normalized) identifiers.add(`email:${normalized}`);
    }
    for (const phone of [candidate.phone, candidate.alternatePhone, ...candidate.phones.map((row) => row.number)]) {
      const normalized = normalizePhone(phone);
      if (normalized) identifiers.add(`phone:${normalized}`);
    }
    const subjectHashes = [...identifiers].map((value) => keyedHash(value, key));

    const attachments = await this.prisma.client.attachment.findMany({
      where: { OR: [{ candidateId }, { entityType: 'CANDIDATE', entityId: candidateId }] },
      select: { storageKey: true },
    });
    const applications = await this.prisma.client.application.findMany({
      where: { candidateId },
      select: { id: true, submissionDocumentKey: true },
    });
    const fileKeys = [
      ...candidate.resumes.map((row) => row.storageKey),
      ...attachments.map((row) => row.storageKey),
      ...applications.map((row) => row.submissionDocumentKey).filter((value): value is string => Boolean(value)),
    ];
    const applicationIds = applications.map((row) => row.id);

    const counts = await this.prisma.client.$transaction(async (tx) => {
      const byCandidate = { candidateId };
      const entity = { entityType: 'CANDIDATE' as const, entityId: candidateId };
      const result: Record<string, number> = {};
      const count = (name: string, value: { count: number }) => {
        if (value.count) result[name] = value.count;
      };

      count('emails', await tx.candidateEmail.deleteMany({ where: byCandidate }));
      count('phones', await tx.candidatePhone.deleteMany({ where: byCandidate }));
      count('experience', await tx.candidateExperience.deleteMany({ where: byCandidate }));
      count('education', await tx.candidateEducation.deleteMany({ where: byCandidate }));
      count('skills', await tx.candidateSkill.deleteMany({ where: byCandidate }));
      count('certifications', await tx.candidateCertification.deleteMany({ where: byCandidate }));
      count('languages', await tx.candidateLanguage.deleteMany({ where: byCandidate }));
      count('resumes', await tx.candidateResume.deleteMany({ where: byCandidate }));
      count('listMemberships', await tx.candidateListMember.deleteMany({ where: byCandidate }));
      count('embeddings', await tx.candidateEmbedding.deleteMany({ where: { entityId: candidateId } }));
      count('matchRuns', await tx.matchRun.deleteMany({ where: entity }));
      count('aiSummaries', await tx.aiSummary.deleteMany({ where: entity }));
      // A job's stored rankings name the candidate; drop them from those lists.
      const scrubbedRuns = await tx.$executeRaw`
        UPDATE "match_runs"
        SET "results" = COALESCE(
          (SELECT jsonb_agg(item) FROM jsonb_array_elements("results") AS item WHERE item->'candidate'->>'id' IS DISTINCT FROM ${candidateId}),
          '[]'::jsonb)
        WHERE "entityType" = 'JOB'
          AND "results" @> jsonb_build_array(jsonb_build_object('candidate', jsonb_build_object('id', ${candidateId}::text)))`;
      if (scrubbedRuns) result.jobRankingsScrubbed = scrubbedRuns;
      count('tags', await tx.tagLink.deleteMany({ where: entity }));
      count('customFieldValues', await tx.customFieldValue.deleteMany({ where: { recordId: candidateId } }));
      count('notes', await tx.note.deleteMany({ where: { OR: [byCandidate, entity] } }));
      count('attachments', await tx.attachment.deleteMany({ where: { OR: [byCandidate, entity] } }));
      count('activities', await tx.activity.deleteMany({ where: { OR: [byCandidate, entity] } }));
      count('emailMessages', await tx.emailMessage.deleteMany({ where: { OR: [byCandidate, entity] } }));
      count('tasks', await tx.task.deleteMany({ where: byCandidate }));
      if (applicationIds.length) {
        await tx.application.updateMany({
          where: { id: { in: applicationIds } },
          data: { submissionDocumentKey: null, resumeId: null, clientFeedback: null, rejectedReason: null },
        });
      }
      // The audit trail keeps *that* the record changed, not *what* it held.
      count(
        'auditEntriesScrubbed',
        await tx.auditLog.updateMany({
          where: { entityId: { in: [candidateId, ...applicationIds] } },
          data: { changes: Prisma.DbNull, snapshot: Prisma.DbNull },
        }),
      );

      await tx.candidate.update({
        where: { id: candidateId },
        data: {
          firstName: 'Erased',
          lastName: 'candidate',
          email: null,
          phone: null,
          alternatePhone: null,
          headline: null,
          summary: null,
          currentTitle: null,
          currentCompany: null,
          locationCity: null,
          locationState: null,
          locationCountry: null,
          timezone: null,
          linkedinUrl: null,
          githubUrl: null,
          portfolioUrl: null,
          websiteUrl: null,
          sourceDetail: null,
          externalId: null,
          dedupeKey: null,
          emailNormalized: null,
          phoneNormalized: null,
          linkedinNormalized: null,
          expectedSalaryCents: null,
          tags: [],
          customFields: {},
          rating: null,
          status: 'ERASED',
          deletedAt: candidate.deletedAt ?? new Date(),
        },
      });

      await tx.erasureRecord.create({
        data: {
          tenantId,
          candidateId,
          subjectHashes,
          reason: input.reason,
          source,
          requestedById: requestContext.userId ?? null,
          counts: { ...result, files: fileKeys.length },
        },
      });
      return result;
    });

    // Files go after the commit; a failure is logged, and the object is
    // unreachable anyway because nothing references its key any more.
    let filesRemoved = 0;
    for (const fileKey of fileKeys) {
      try {
        await this.storage.remove(fileKey);
        filesRemoved += 1;
      } catch (error) {
        this.logger.warn(`Erasure of ${candidateId}: could not delete ${fileKey}: ${(error as Error).message}`);
      }
    }

    await this.audit.record({
      action: 'DELETE',
      entity: 'Candidate',
      entityId: candidateId,
      description: `Erased a candidate's personal data (${source}): ${input.reason}`,
    });

    return { candidateId, erasedAt: new Date().toISOString(), counts: { ...counts, files: filesRemoved } };
  }

  /** True when an email or phone belongs to someone erased before (import / create warning). */
  async wasErased(identifiers: { email?: string | null; phone?: string | null }): Promise<boolean> {
    const key = this.config.get('security', { infer: true }).encryptionKey;
    const hashes: string[] = [];
    const email = normalizeEmail(identifiers.email ?? null);
    const phone = normalizePhone(identifiers.phone ?? null);
    if (email) hashes.push(keyedHash(`email:${email}`, key));
    if (phone) hashes.push(keyedHash(`phone:${phone}`, key));
    if (hashes.length === 0) return false;
    const match = await this.prisma.client.erasureRecord.findFirst({
      where: { subjectHashes: { hasSome: hashes } },
      select: { id: true },
    });
    return Boolean(match);
  }

  async list(): Promise<ErasureRecordItem[]> {
    const rows = await this.prisma.client.erasureRecord.findMany({ orderBy: { erasedAt: 'desc' }, take: 200 });
    return rows.map((row) => ({
      id: row.id,
      candidateId: row.candidateId,
      reason: row.reason,
      source: row.source,
      requestedBy: row.requestedById,
      counts: (row.counts ?? {}) as Record<string, number>,
      erasedAt: row.erasedAt.toISOString(),
    }));
  }
}
