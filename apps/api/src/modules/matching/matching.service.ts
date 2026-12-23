import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type {
  AiProvenance,
  MatchEntityType,
  MatchResultItem,
  MatchRunView,
  RunMatchInput,
  SemanticSearchHit,
  SemanticSearchQuery,
  SemanticSearchResponse,
} from '@talentflow/types';

import { NotFoundError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { AiService } from '@/modules/ai/ai.service';
import { embeddingTokens, toVectorLiteral } from '@/modules/ai/embedding-provider';

import { EmbeddingsService } from './embeddings.service';
import { matchedTerms, scoreMatch, semanticScore, type ScoreCandidate, type ScoreJob } from './match-scoring';

/** Nearest neighbours taken from the vector index before scoring. */
const VECTOR_POOL = 150;
/** Records taken by skill overlap (catches anything not embedded yet). */
const SKILL_POOL = 100;
/** Match runs kept per record. */
const RUNS_KEPT = 5;
const ACTIVE_JOB_STATUSES = ['OPEN', 'ON_HOLD'] as const;

const SCORE_CANDIDATE_SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  currentTitle: true,
  currentCompany: true,
  locationCity: true,
  locationState: true,
  locationCountry: true,
  willingToRelocate: true,
  totalExperienceMonths: true,
  workAuthorization: true,
  candidateSkills: { select: { years: true, skill: { select: { name: true } } } },
} satisfies Prisma.CandidateSelect;

const SCORE_JOB_SELECT = {
  id: true,
  title: true,
  referenceCode: true,
  status: true,
  remoteType: true,
  locationCity: true,
  locationState: true,
  locationCountry: true,
  minExperienceYears: true,
  maxExperienceYears: true,
  workAuthorizations: true,
  client: { select: { name: true } },
  jobSkills: { select: { skillId: true, required: true, minYears: true, skill: { select: { name: true } } } },
} satisfies Prisma.JobSelect;

type CandidateRow = Prisma.CandidateGetPayload<{ select: typeof SCORE_CANDIDATE_SELECT }>;
type JobRow = Prisma.JobGetPayload<{ select: typeof SCORE_JOB_SELECT }>;

interface Computed {
  items: MatchResultItem[];
  considered: number;
  usedVectors: boolean;
}

const place = (city: string | null, country: string | null) => [city, country].filter(Boolean).join(', ') || null;

function toScoreJob(job: JobRow): ScoreJob {
  return {
    ...job,
    workAuthorizations: job.workAuthorizations,
    skills: job.jobSkills.map((link) => ({ name: link.skill.name, required: link.required, minYears: link.minYears })),
  };
}

function toScoreCandidate(candidate: CandidateRow): ScoreCandidate {
  return {
    ...candidate,
    workAuthorization: candidate.workAuthorization ?? null,
    skills: candidate.candidateSkills.map((link) => ({ name: link.skill.name, years: link.years })),
  };
}

function candidateSummary(candidate: CandidateRow): NonNullable<MatchResultItem['candidate']> {
  return {
    id: candidate.id,
    name: `${candidate.firstName} ${candidate.lastName}`.trim(),
    currentTitle: candidate.currentTitle,
    currentCompany: candidate.currentCompany,
    location: place(candidate.locationCity, candidate.locationCountry),
    experienceYears: candidate.totalExperienceMonths !== null ? Math.round(candidate.totalExperienceMonths / 12) : null,
  };
}

function jobSummary(job: JobRow): NonNullable<MatchResultItem['job']> {
  return {
    id: job.id,
    title: job.title,
    referenceCode: job.referenceCode,
    clientName: job.client?.name ?? null,
    location: job.remoteType === 'REMOTE' ? 'Remote' : place(job.locationCity, job.locationCountry),
    status: job.status,
  };
}

/**
 * Explainable matching and semantic search (Phase 6 / Module 1).
 *
 * The pool to score is the union of the record's nearest neighbours in the
 * vector index and the records sharing its skills, so a candidate the sweep has
 * not embedded yet still shows up. Every pooled record is scored by
 * `scoreMatch` (semantic fit + skills + experience + location + work
 * authorisation). When embeddings cannot be used (an external model with no
 * credits left, or it failed), only the rules run, and the provenance says so.
 */
@Injectable()
export class MatchingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: AiService,
    private readonly embeddings: EmbeddingsService,
  ) {}

  async latest(tenantId: string, entityType: MatchEntityType, entityId: string): Promise<MatchRunView | null> {
    return requestContext.runInTenant(tenantId, async () => {
      const row = await this.prisma.client.matchRun.findFirst({
        where: { entityType, entityId },
        orderBy: { createdAt: 'desc' },
        include: { createdBy: { select: { id: true, firstName: true, lastName: true } } },
      });
      if (!row) return null;
      const items = await this.refreshApplications(entityType, entityId, row.results as unknown as MatchResultItem[]);
      return this.toView(row, items);
    });
  }

  async runForJob(tenantId: string, jobId: string, input: RunMatchInput): Promise<MatchRunView> {
    const job = await requestContext.runInTenant(tenantId, () =>
      this.prisma.client.job.findFirst({ where: { id: jobId, deletedAt: null }, select: SCORE_JOB_SELECT }),
    );
    if (!job) throw new NotFoundError('Job', jobId);

    const result = await this.ai.run<Computed>({
      tenantId,
      feature: 'job_matching',
      uses: 'embeddings',
      entityType: 'JOB',
      entityId: jobId,
      model: async () => ({ data: await this.candidatesForJob(tenantId, job, input, true) }),
      heuristic: () => this.candidatesForJob(tenantId, job, input, !this.ai.embeddings.external),
    });
    return this.save(tenantId, 'JOB', jobId, result.data, result.provenance);
  }

  async runForCandidate(tenantId: string, candidateId: string, input: RunMatchInput): Promise<MatchRunView> {
    const candidate = await requestContext.runInTenant(tenantId, () =>
      this.prisma.client.candidate.findFirst({
        where: { id: candidateId, deletedAt: null, status: { not: 'ERASED' } },
        select: SCORE_CANDIDATE_SELECT,
      }),
    );
    if (!candidate) throw new NotFoundError('Candidate', candidateId);

    const result = await this.ai.run<Computed>({
      tenantId,
      feature: 'candidate_matching',
      uses: 'embeddings',
      entityType: 'CANDIDATE',
      entityId: candidateId,
      model: async () => ({ data: await this.jobsForCandidate(tenantId, candidate, input, true) }),
      heuristic: () => this.jobsForCandidate(tenantId, candidate, input, !this.ai.embeddings.external),
    });
    return this.save(tenantId, 'CANDIDATE', candidateId, result.data, result.provenance);
  }

  async semanticSearch(tenantId: string, query: SemanticSearchQuery): Promise<SemanticSearchResponse> {
    const result = await this.ai.run<{ items: SemanticSearchHit[]; usedVectors: boolean }>({
      tenantId,
      feature: 'semantic_search',
      uses: 'embeddings',
      model: async () => ({ data: await this.search(tenantId, query, true) }),
      heuristic: () => this.search(tenantId, query, !this.ai.embeddings.external),
    });
    return { query: query.q, items: result.data.items, usedVectors: result.data.usedVectors, provenance: result.provenance };
  }

  // ---------------------------------------------------------------------------
  // Job → candidates
  // ---------------------------------------------------------------------------

  private async candidatesForJob(tenantId: string, job: JobRow, input: RunMatchInput, useVectors: boolean): Promise<Computed> {
    return requestContext.runInTenant(tenantId, async () => {
      const similarity = new Map<string, number>();
      let usedVectors = false;
      if (useVectors) {
        await this.embeddings.refresh(tenantId, 'JOB', [job.id]);
        const rows = await this.nearest(tenantId, 'JOB', job.id, 'CANDIDATE', VECTOR_POOL);
        for (const row of rows) similarity.set(row.id, row.similarity);
        usedVectors = rows.length > 0;
      }

      const skillIds = job.jobSkills.map((link) => link.skillId);
      const bySkills = skillIds.length
        ? await this.prisma.client.$queryRaw<{ id: string }[]>(Prisma.sql`
            SELECT cs."candidateId" AS id FROM "candidate_skills" cs
            WHERE cs."tenantId" = ${tenantId} AND cs."skillId" IN (${Prisma.join(skillIds)})
            GROUP BY cs."candidateId" ORDER BY count(*) DESC LIMIT ${SKILL_POOL}`)
        : await this.byText(tenantId, 'CANDIDATE', job.title, SKILL_POOL);

      const pool = [...new Set([...similarity.keys(), ...bySkills.map((row) => row.id)])];
      const [candidates, applications] = await Promise.all([
        this.prisma.client.candidate.findMany({
          where: { id: { in: pool }, deletedAt: null, isArchived: false, status: { not: 'ERASED' } },
          select: SCORE_CANDIDATE_SELECT,
        }),
        this.prisma.client.application.findMany({ where: { jobId: job.id, candidateId: { in: pool } }, select: { id: true, candidateId: true } }),
      ]);
      const applied = new Map(applications.map((application) => [application.candidateId, application.id]));
      const scoreJob = toScoreJob(job);
      const provider = this.embeddings.provider.name;

      const items = candidates
        .filter((candidate) => input.includeInPipeline || !applied.has(candidate.id))
        .map((candidate): MatchResultItem => {
          const sim = similarity.get(candidate.id);
          const scored = scoreMatch(scoreJob, toScoreCandidate(candidate), usedVectors ? { similarity: sim ?? 0, provider } : null);
          return { candidate: candidateSummary(candidate), job: null, ...scored, applicationId: applied.get(candidate.id) ?? null };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, input.limit);
      return { items, considered: candidates.length, usedVectors };
    });
  }

  // ---------------------------------------------------------------------------
  // Candidate → jobs
  // ---------------------------------------------------------------------------

  private async jobsForCandidate(tenantId: string, candidate: CandidateRow, input: RunMatchInput, useVectors: boolean): Promise<Computed> {
    return requestContext.runInTenant(tenantId, async () => {
      const similarity = new Map<string, number>();
      let usedVectors = false;
      if (useVectors) {
        await this.embeddings.refresh(tenantId, 'CANDIDATE', [candidate.id]);
        const rows = await this.nearest(tenantId, 'CANDIDATE', candidate.id, 'JOB', VECTOR_POOL);
        for (const row of rows) similarity.set(row.id, row.similarity);
        usedVectors = rows.length > 0;
      }

      const skillNames = candidate.candidateSkills.map((link) => link.skill.name);
      const bySkills = skillNames.length
        ? await this.prisma.client.$queryRaw<{ id: string }[]>(Prisma.sql`
            SELECT js."jobId" AS id FROM "job_skills" js
            JOIN "skills" s ON s."id" = js."skillId"
            WHERE js."tenantId" = ${tenantId} AND s."name" IN (${Prisma.join(skillNames)})
            GROUP BY js."jobId" ORDER BY count(*) DESC LIMIT ${SKILL_POOL}`)
        : [];
      // Small workspaces: every active job is worth scoring.
      const recent = await this.prisma.client.job.findMany({
        where: { deletedAt: null, status: { in: [...ACTIVE_JOB_STATUSES] } },
        orderBy: { updatedAt: 'desc' },
        take: 50,
        select: { id: true },
      });

      const pool = [...new Set([...similarity.keys(), ...bySkills.map((row) => row.id), ...recent.map((row) => row.id)])];
      const [jobs, applications] = await Promise.all([
        this.prisma.client.job.findMany({
          where: { id: { in: pool }, deletedAt: null, status: { in: [...ACTIVE_JOB_STATUSES] } },
          select: SCORE_JOB_SELECT,
        }),
        this.prisma.client.application.findMany({ where: { candidateId: candidate.id, jobId: { in: pool } }, select: { id: true, jobId: true } }),
      ]);
      const applied = new Map(applications.map((application) => [application.jobId, application.id]));
      const scoreCandidate = toScoreCandidate(candidate);
      const provider = this.embeddings.provider.name;

      const items = jobs
        .filter((job) => input.includeInPipeline || !applied.has(job.id))
        .map((job): MatchResultItem => {
          const sim = similarity.get(job.id);
          const scored = scoreMatch(toScoreJob(job), scoreCandidate, usedVectors ? { similarity: sim ?? 0, provider } : null);
          return { candidate: null, job: jobSummary(job), ...scored, applicationId: applied.get(job.id) ?? null };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, input.limit);
      return { items, considered: jobs.length, usedVectors };
    });
  }

  // ---------------------------------------------------------------------------
  // Semantic search
  // ---------------------------------------------------------------------------

  private async search(tenantId: string, query: SemanticSearchQuery, useVectors: boolean): Promise<{ items: SemanticSearchHit[]; usedVectors: boolean }> {
    return requestContext.runInTenant(tenantId, async () => {
      const k = 60;
      const fused = new Map<string, { rrf: number; similarity: number | null }>();

      let usedVectors = false;
      if (useVectors) {
        const [vector] = await this.embeddings.provider.embed([query.q]);
        if (vector) {
          const rows = await this.prisma.client.$queryRaw<{ id: string; similarity: number }[]>(Prisma.sql`
            SELECT e."entityId" AS id, 1 - (e."embedding" <=> ${toVectorLiteral(vector)}::vector) AS similarity
            FROM "candidate_embeddings" e
            WHERE e."tenantId" = ${tenantId} AND e."entityType" = 'CANDIDATE' AND e."model" = ${this.embeddings.provider.model}
            ORDER BY e."embedding" <=> ${toVectorLiteral(vector)}::vector
            LIMIT 100`);
          rows.forEach((row, index) => fused.set(row.id, { rrf: 1 / (k + index + 1), similarity: Number(row.similarity) }));
          usedVectors = rows.length > 0;
        }
      }

      const text = await this.byText(tenantId, 'CANDIDATE', query.q, 100);
      text.forEach((row, index) => {
        const current = fused.get(row.id);
        fused.set(row.id, { rrf: (current?.rrf ?? 0) + 1 / (k + index + 1), similarity: current?.similarity ?? null });
      });

      const ranked = [...fused.entries()].sort((a, b) => b[1].rrf - a[1].rrf).slice(0, query.limit * 2);
      const ids = ranked.map(([id]) => id);
      const [candidates, documents] = await Promise.all([
        this.prisma.client.candidate.findMany({
          where: { id: { in: ids }, deletedAt: null, isArchived: false, status: { not: 'ERASED' } },
          select: SCORE_CANDIDATE_SELECT,
        }),
        this.prisma.client.candidateEmbedding.findMany({
          where: { entityType: 'CANDIDATE', entityId: { in: ids } },
          select: { entityId: true, content: true },
        }),
      ]);
      const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]));
      const content = new Map(documents.map((row) => [row.entityId, row.content]));
      const best = 2 / (k + 1);
      const provider = this.embeddings.provider.name;

      const items: SemanticSearchHit[] = [];
      for (const [id, entry] of ranked) {
        const candidate = byId.get(id);
        if (!candidate) continue;
        const profile =
          content.get(id) ??
          [candidate.currentTitle, candidate.currentCompany, ...candidate.candidateSkills.map((link) => link.skill.name)].filter(Boolean).join(' ');
        const semantic = entry.similarity !== null ? semanticScore(entry.similarity, provider) : null;
        const fusion = Math.min(1, entry.rrf / best);
        const score = Math.round(100 * (semantic !== null ? 0.6 * semantic + 0.4 * fusion : fusion));
        items.push({
          candidate: candidateSummary(candidate),
          score,
          matchedTerms: matchedTerms(query.q, new Set(embeddingTokens(profile))),
        });
        if (items.length >= query.limit) break;
      }
      return { items, usedVectors };
    });
  }

  // ---------------------------------------------------------------------------

  private nearest(
    tenantId: string,
    fromType: MatchEntityType,
    fromId: string,
    toType: MatchEntityType,
    limit: number,
  ): Promise<{ id: string; similarity: number }[]> {
    return this.prisma.client
      .$queryRaw<{ id: string; similarity: number }[]>(Prisma.sql`
        WITH source AS (
          SELECT "embedding", "model" FROM "candidate_embeddings"
          WHERE "tenantId" = ${tenantId} AND "entityType" = ${fromType} AND "entityId" = ${fromId} AND "embedding" IS NOT NULL
        )
        SELECT e."entityId" AS id, 1 - (e."embedding" <=> source."embedding") AS similarity
        FROM "candidate_embeddings" e, source
        WHERE e."tenantId" = ${tenantId} AND e."entityType" = ${toType} AND e."model" = source."model"
        ORDER BY e."embedding" <=> source."embedding"
        LIMIT ${limit}`)
      .then((rows) => rows.map((row) => ({ id: row.id, similarity: Number(row.similarity) })));
  }

  /** Full-text fallback pool (websearch syntax, English stemming). */
  private byText(tenantId: string, type: MatchEntityType, text: string, limit: number): Promise<{ id: string }[]> {
    const words = text.replace(/[^\p{L}\p{N}+# ]+/gu, ' ').trim().split(/\s+/).slice(0, 12).join(' or ');
    if (!words) return Promise.resolve([]);
    const table = type === 'CANDIDATE' ? Prisma.sql`"candidates"` : Prisma.sql`"jobs"`;
    return this.prisma.client.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT t."id" FROM ${table} t
      WHERE t."tenantId" = ${tenantId} AND t."deletedAt" IS NULL
        AND t."searchVector" @@ websearch_to_tsquery('english', ${words})
      ORDER BY ts_rank(t."searchVector", websearch_to_tsquery('english', ${words})) DESC
      LIMIT ${limit}`);
  }

  private async save(tenantId: string, entityType: MatchEntityType, entityId: string, computed: Computed, provenance: AiProvenance): Promise<MatchRunView> {
    return requestContext.runInTenant(tenantId, async () => {
      const row = await this.prisma.client.matchRun.create({
        data: {
          tenantId,
          entityType,
          entityId,
          results: computed.items as unknown as Prisma.InputJsonValue,
          provenance: provenance as unknown as Prisma.InputJsonValue,
          considered: computed.considered,
          usedVectors: computed.usedVectors,
          createdById: requestContext.get()?.userId ?? null,
        },
        include: { createdBy: { select: { id: true, firstName: true, lastName: true } } },
      });
      const old = await this.prisma.client.matchRun.findMany({
        where: { entityType, entityId },
        orderBy: { createdAt: 'desc' },
        skip: RUNS_KEPT,
        select: { id: true },
      });
      if (old.length) await this.prisma.client.matchRun.deleteMany({ where: { id: { in: old.map((run) => run.id) } } });
      return this.toView(row, computed.items);
    });
  }

  /** A stored run may predate an "add to pipeline"; re-read which results now have an application. */
  private async refreshApplications(entityType: MatchEntityType, entityId: string, items: MatchResultItem[]): Promise<MatchResultItem[]> {
    if (!items.length) return items;
    const applications =
      entityType === 'JOB'
        ? await this.prisma.client.application.findMany({
            where: { jobId: entityId, candidateId: { in: items.flatMap((item) => (item.candidate ? [item.candidate.id] : [])) } },
            select: { id: true, candidateId: true },
          })
        : await this.prisma.client.application.findMany({
            where: { candidateId: entityId, jobId: { in: items.flatMap((item) => (item.job ? [item.job.id] : [])) } },
            select: { id: true, jobId: true },
          });
    const byKey = new Map(applications.map((application) => [entityType === 'JOB' ? (application as { candidateId: string }).candidateId : (application as { jobId: string }).jobId, application.id]));
    return items.map((item) => ({ ...item, applicationId: byKey.get((entityType === 'JOB' ? item.candidate?.id : item.job?.id) ?? '') ?? item.applicationId }));
  }

  private toView(
    row: {
      id: string;
      entityType: string;
      entityId: string;
      createdAt: Date;
      provenance: Prisma.JsonValue;
      considered: number;
      usedVectors: boolean;
      createdBy: { id: string; firstName: string; lastName: string } | null;
    },
    items: MatchResultItem[],
  ): MatchRunView {
    return {
      id: row.id,
      entityType: row.entityType as MatchEntityType,
      entityId: row.entityId,
      createdAt: row.createdAt.toISOString(),
      createdBy: row.createdBy ? { id: row.createdBy.id, name: `${row.createdBy.firstName} ${row.createdBy.lastName}`.trim() } : null,
      provenance: row.provenance as unknown as AiProvenance,
      usedVectors: row.usedVectors,
      considered: row.considered,
      items,
    };
  }
}
