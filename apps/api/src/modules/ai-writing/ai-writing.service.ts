import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type {
  AiProvenance,
  CandidateSummaryContent,
  CandidateSummaryView,
  GeneratedJobDescription,
  GenerateJobDescriptionRequest,
  JobDescriptionDraft,
} from '@talentflow/types';

import { NotFoundError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { AiService } from '@/modules/ai/ai.service';

import {
  heuristicSummary,
  parseSummaryAnswer,
  SUMMARY_JSON_SCHEMA,
  SUMMARY_SYSTEM_PROMPT,
  summaryHash,
  summaryPrompt,
  type CandidateSummaryInput,
} from './candidate-summary';
import { inclusiveLanguageWarnings, JD_JSON_SCHEMA, jdFields, jdPrompt, jdSystemPrompt, parseJdAnswer, templateJd, type JdBrief } from './jd-writer';

const CANDIDATE_SELECT = {
  id: true,
  headline: true,
  summary: true,
  currentTitle: true,
  currentCompany: true,
  locationCity: true,
  locationState: true,
  locationCountry: true,
  totalExperienceMonths: true,
  candidateSkills: { select: { years: true, skill: { select: { name: true } } } },
  experiences: {
    where: { deletedAt: null },
    orderBy: { startDate: 'desc' },
    take: 10,
    select: { title: true, company: true, startDate: true, endDate: true, isCurrent: true, description: true },
  },
  educations: { where: { deletedAt: null }, take: 3, select: { degree: true, fieldOfStudy: true, institution: true } },
  certifications: { where: { deletedAt: null }, take: 10, select: { name: true } },
  resumes: {
    where: { deletedAt: null, parseStatus: 'COMPLETED' },
    orderBy: { createdAt: 'desc' },
    take: 1,
    select: { extractedText: true },
  },
} satisfies Prisma.CandidateSelect;

type CandidateRow = Prisma.CandidateGetPayload<{ select: typeof CANDIDATE_SELECT }>;

const userSelect = { id: true, firstName: true, lastName: true } as const;

/**
 * AI writing (Phase 6 / Module 2): job-description drafts and candidate
 * summaries. Both run through `AiService.run`, so they work offline (a
 * template) and fall back to it when a model fails or credits run out.
 */
@Injectable()
export class AiWritingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: AiService,
  ) {}

  // ---------------------------------------------------------------------------
  // Job description
  // ---------------------------------------------------------------------------

  async draftJobDescription(tenantId: string, input: GenerateJobDescriptionRequest): Promise<JobDescriptionDraft> {
    const brief = input.jobId ? await this.withJobDefaults(tenantId, input) : input;
    const result = await this.ai.run<GeneratedJobDescription>({
      tenantId,
      feature: 'job_description',
      entityType: input.jobId ? 'JOB' : undefined,
      entityId: input.jobId,
      model: async ({ llm }) => {
        const completion = await llm.complete({
          system: jdSystemPrompt(brief.tone),
          prompt: jdPrompt(brief),
          jsonSchema: JD_JSON_SCHEMA,
          maxTokens: 4000,
        });
        return { data: parseJdAnswer(completion.text), model: completion.model, inputTokens: completion.inputTokens, outputTokens: completion.outputTokens };
      },
      heuristic: async () => templateJd(brief),
    });
    const fields = jdFields(result.data);
    return {
      draft: result.data,
      fields,
      warnings: inclusiveLanguageWarnings(`${brief.notes ?? ''}\n${fields.description}\n${fields.requirements}\n${fields.responsibilities}`),
      provenance: result.provenance,
    };
  }

  /** Fills gaps in the brief from the job being edited. What the user typed wins. */
  private async withJobDefaults(tenantId: string, input: GenerateJobDescriptionRequest): Promise<JdBrief> {
    const job = await requestContext.runInTenant(tenantId, () =>
      this.prisma.client.job.findFirst({
        where: { id: input.jobId, deletedAt: null },
        select: {
          jobType: true,
          remoteType: true,
          locationCity: true,
          locationState: true,
          locationCountry: true,
          minExperienceYears: true,
          maxExperienceYears: true,
          jobSkills: { select: { required: true, skill: { select: { name: true } } } },
        },
      }),
    );
    if (!job) throw new NotFoundError('Job', input.jobId as string);
    const location = [job.locationCity, job.locationState, job.locationCountry].filter(Boolean).join(', ');
    return {
      ...input,
      jobType: input.jobType ?? job.jobType,
      remoteType: input.remoteType ?? job.remoteType,
      location: input.location ?? (location || undefined),
      minExperienceYears: input.minExperienceYears ?? job.minExperienceYears ?? undefined,
      maxExperienceYears: input.maxExperienceYears ?? job.maxExperienceYears ?? undefined,
      skills: input.skills.length ? input.skills : job.jobSkills.filter((link) => link.required).map((link) => link.skill.name),
      niceToHave: input.niceToHave.length ? input.niceToHave : job.jobSkills.filter((link) => !link.required).map((link) => link.skill.name),
    };
  }

  // ---------------------------------------------------------------------------
  // Candidate summary
  // ---------------------------------------------------------------------------

  async candidateSummary(tenantId: string, candidateId: string): Promise<CandidateSummaryView | null> {
    return requestContext.runInTenant(tenantId, async () => {
      const candidate = await this.loadCandidate(candidateId);
      const row = await this.prisma.client.aiSummary.findUnique({
        where: { tenantId_entityType_entityId: { tenantId, entityType: 'CANDIDATE', entityId: candidateId } },
        include: { createdBy: { select: userSelect } },
      });
      if (!row) return null;
      return toView(row, summaryHash(toSummaryInput(candidate)));
    });
  }

  async summariseCandidate(tenantId: string, candidateId: string): Promise<CandidateSummaryView> {
    const candidate = await requestContext.runInTenant(tenantId, () => this.loadCandidate(candidateId));
    const input = toSummaryInput(candidate);
    const result = await this.ai.run<CandidateSummaryContent>({
      tenantId,
      feature: 'candidate_summary',
      entityType: 'CANDIDATE',
      entityId: candidateId,
      model: async ({ llm }) => {
        const completion = await llm.complete({
          system: SUMMARY_SYSTEM_PROMPT,
          prompt: summaryPrompt(input),
          jsonSchema: SUMMARY_JSON_SCHEMA,
          maxTokens: 2000,
        });
        return { data: parseSummaryAnswer(completion.text), model: completion.model, inputTokens: completion.inputTokens, outputTokens: completion.outputTokens };
      },
      heuristic: async () => heuristicSummary(input),
    });

    const hash = summaryHash(input);
    return requestContext.runInTenant(tenantId, async () => {
      const data = {
        contentHash: hash,
        content: result.data as unknown as Prisma.InputJsonValue,
        provenance: result.provenance as unknown as Prisma.InputJsonValue,
        createdById: requestContext.get()?.userId ?? null,
      };
      const row = await this.prisma.client.aiSummary.upsert({
        where: { tenantId_entityType_entityId: { tenantId, entityType: 'CANDIDATE', entityId: candidateId } },
        create: { tenantId, entityType: 'CANDIDATE', entityId: candidateId, ...data },
        update: data,
        include: { createdBy: { select: userSelect } },
      });
      return toView(row, hash);
    });
  }

  private async loadCandidate(candidateId: string): Promise<CandidateRow> {
    const candidate = await this.prisma.client.candidate.findFirst({
      where: { id: candidateId, deletedAt: null, status: { not: 'ERASED' } },
      select: CANDIDATE_SELECT,
    });
    if (!candidate) throw new NotFoundError('Candidate', candidateId);
    return candidate;
  }
}

function toSummaryInput(row: CandidateRow): CandidateSummaryInput {
  return {
    ...row,
    skills: row.candidateSkills.map((link) => ({ name: link.skill.name, years: link.years })),
    certifications: row.certifications.map((certification) => certification.name),
    resumeText: row.resumes[0]?.extractedText ?? null,
  };
}

function toView(
  row: {
    entityId: string;
    contentHash: string;
    content: Prisma.JsonValue;
    provenance: Prisma.JsonValue;
    updatedAt: Date;
    createdBy: { id: string; firstName: string; lastName: string } | null;
  },
  currentHash: string,
): CandidateSummaryView {
  return {
    candidateId: row.entityId,
    content: row.content as unknown as CandidateSummaryContent,
    provenance: row.provenance as unknown as AiProvenance,
    stale: row.contentHash !== currentHash,
    createdAt: row.updatedAt.toISOString(),
    createdBy: row.createdBy ? { id: row.createdBy.id, name: `${row.createdBy.firstName} ${row.createdBy.lastName}`.trim() } : null,
  };
}
