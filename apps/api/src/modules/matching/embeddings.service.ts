import { randomUUID } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { EmbeddingCoverage, MatchEntityType } from '@talentflow/types';

import { requestContext } from '@/common/request-context';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { AiService } from '@/modules/ai/ai.service';
import { toVectorLiteral, type EmbeddingProvider } from '@/modules/ai/embedding-provider';

import { candidateDocument, contentHash, jobDocument } from './match-scoring';

const BATCH = 32;
const SWEEP_LIMIT_PER_TENANT = 200;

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
    take: 6,
    select: { title: true, company: true, description: true },
  },
  educations: { where: { deletedAt: null }, take: 3, select: { degree: true, fieldOfStudy: true, institution: true } },
  resumes: {
    where: { deletedAt: null, parseStatus: 'COMPLETED' },
    orderBy: { createdAt: 'desc' },
    take: 1,
    select: { extractedText: true },
  },
} satisfies Prisma.CandidateSelect;

const JOB_SELECT = {
  id: true,
  title: true,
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
  jobSkills: { select: { required: true, skill: { select: { name: true } } } },
} satisfies Prisma.JobSelect;

/**
 * Keeps `candidate_embeddings` current (Phase 6 / Module 1).
 *
 * Candidates and jobs are embedded from a profile document that leaves out
 * contact details. A document whose hash (content + model) is unchanged is
 * never re-sent. A two-minute sweep picks up anything edited since its last
 * embedding (or embedded with another model). Matching refreshes the record it
 * ranks for before it queries. Workspaces with AI off are skipped: nothing
 * of theirs is sent.
 */
@Injectable()
export class EmbeddingsService {
  private readonly logger = new Logger(EmbeddingsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: AiService,
  ) {}

  get provider(): EmbeddingProvider {
    return this.ai.embeddings;
  }

  /** Embeds the given records when their document changed. Returns how many were (re)embedded. */
  async refresh(tenantId: string, entityType: MatchEntityType, ids: string[]): Promise<number> {
    if (!ids.length) return 0;
    return requestContext.runInTenant(tenantId, async () => {
      const documents = entityType === 'CANDIDATE' ? await this.candidateDocuments(ids) : await this.jobDocuments(ids);
      const model = this.provider.model;
      const existing = await this.prisma.client.candidateEmbedding.findMany({
        where: { entityType, entityId: { in: [...documents.keys()] } },
        select: { entityId: true, contentHash: true },
      });
      const known = new Map(existing.map((row) => [row.entityId, row.contentHash]));

      const changed: { id: string; document: string; hash: string }[] = [];
      const unchanged: string[] = [];
      for (const [id, document] of documents) {
        const hash = contentHash(document, model);
        if (known.get(id) === hash) unchanged.push(id);
        else changed.push({ id, document, hash });
      }
      if (unchanged.length) {
        // Touch them so the sweep stops picking them up.
        await this.prisma.client.candidateEmbedding.updateMany({
          where: { entityType, entityId: { in: unchanged } },
          data: { updatedAt: new Date() },
        });
      }

      for (let start = 0; start < changed.length; start += BATCH) {
        const batch = changed.slice(start, start + BATCH);
        const vectors = await this.provider.embed(batch.map((item) => item.document || ' '));
        for (const [index, item] of batch.entries()) {
          const vector = vectors[index];
          if (!vector) continue;
          await this.prisma.client.$executeRaw(Prisma.sql`
            INSERT INTO "candidate_embeddings"
              ("id", "tenantId", "entityType", "entityId", "content", "contentHash", "model", "dimensions", "embedding", "createdAt", "updatedAt")
            VALUES
              (${randomUUID()}, ${tenantId}, ${entityType}, ${item.id}, ${item.document}, ${item.hash}, ${model}, ${vector.length},
               ${toVectorLiteral(vector)}::vector, now(), now())
            ON CONFLICT ("tenantId", "entityType", "entityId") DO UPDATE SET
              "content" = EXCLUDED."content",
              "contentHash" = EXCLUDED."contentHash",
              "model" = EXCLUDED."model",
              "dimensions" = EXCLUDED."dimensions",
              "embedding" = EXCLUDED."embedding",
              "updatedAt" = now()`);
        }
      }
      return changed.length;
    });
  }

  /** Records edited since their embedding, never embedded, or embedded with another model. */
  async staleIds(tenantId: string, entityType: MatchEntityType, limit = SWEEP_LIMIT_PER_TENANT): Promise<string[]> {
    const model = this.provider.model;
    return requestContext.runInTenant(tenantId, async () => {
      const rows =
        entityType === 'CANDIDATE'
          ? await this.prisma.client.$queryRaw<{ id: string }[]>(Prisma.sql`
              SELECT c."id" FROM "candidates" c
              LEFT JOIN "candidate_embeddings" e
                ON e."tenantId" = c."tenantId" AND e."entityType" = 'CANDIDATE' AND e."entityId" = c."id"
              WHERE c."tenantId" = ${tenantId} AND c."deletedAt" IS NULL AND c."status" <> 'ERASED'
                AND (e."id" IS NULL OR e."updatedAt" < c."updatedAt" OR e."model" <> ${model}
                  OR EXISTS (SELECT 1 FROM "candidate_resumes" r
                              WHERE r."candidateId" = c."id" AND r."parsedAt" > e."updatedAt"))
              ORDER BY c."updatedAt" DESC
              LIMIT ${limit}`)
          : await this.prisma.client.$queryRaw<{ id: string }[]>(Prisma.sql`
              SELECT j."id" FROM "jobs" j
              LEFT JOIN "candidate_embeddings" e
                ON e."tenantId" = j."tenantId" AND e."entityType" = 'JOB' AND e."entityId" = j."id"
              WHERE j."tenantId" = ${tenantId} AND j."deletedAt" IS NULL
                AND j."status" IN ('DRAFT', 'OPEN', 'ON_HOLD')
                AND (e."id" IS NULL OR e."updatedAt" < j."updatedAt" OR e."model" <> ${model})
              ORDER BY j."updatedAt" DESC
              LIMIT ${limit}`);
      return rows.map((row) => row.id);
    });
  }

  /** One pass for one workspace. Returns how many records were embedded. */
  async sweepTenant(tenantId: string, limit = SWEEP_LIMIT_PER_TENANT): Promise<number> {
    if (!(await this.ai.isEnabled(tenantId))) return 0;
    let embedded = 0;
    for (const entityType of ['JOB', 'CANDIDATE'] as const) {
      const ids = await this.staleIds(tenantId, entityType, limit);
      embedded += await this.refresh(tenantId, entityType, ids);
    }
    return embedded;
  }

  /** The two-minute sweep over every active workspace. */
  async sweep(): Promise<{ tenants: number; embedded: number }> {
    // asSystem: list workspaces to sweep (SECURITY.md §3); all reads and writes then run inside each tenant.
    const tenants = await this.prisma.asSystem(() =>
      this.prisma.client.tenant.findMany({
        where: { deletedAt: null, status: { notIn: ['SUSPENDED', 'CANCELLED'] } },
        select: { id: true },
      }),
    );
    let embedded = 0;
    for (const tenant of tenants) {
      try {
        embedded += await this.sweepTenant(tenant.id);
      } catch (error) {
        this.logger.warn(`Embedding sweep failed for ${tenant.id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return { tenants: tenants.length, embedded };
  }

  async coverage(tenantId: string): Promise<EmbeddingCoverage> {
    return requestContext.runInTenant(tenantId, async () => {
      const db = this.prisma.client;
      const model = this.provider.model;
      const [candidates, jobs, embeddedCandidates, embeddedJobs] = await Promise.all([
        db.candidate.count({ where: { deletedAt: null, status: { not: 'ERASED' } } }),
        db.job.count({ where: { deletedAt: null, status: { in: ['DRAFT', 'OPEN', 'ON_HOLD'] } } }),
        db.candidateEmbedding.count({ where: { entityType: 'CANDIDATE', model } }),
        db.candidateEmbedding.count({ where: { entityType: 'JOB', model } }),
      ]);
      return {
        candidates: { total: candidates, embedded: Math.min(embeddedCandidates, candidates) },
        jobs: { total: jobs, embedded: Math.min(embeddedJobs, jobs) },
        model,
      };
    });
  }

  // ---------------------------------------------------------------------------

  private async candidateDocuments(ids: string[]): Promise<Map<string, string>> {
    const rows = await this.prisma.client.candidate.findMany({
      where: { id: { in: ids }, deletedAt: null, status: { not: 'ERASED' } },
      select: CANDIDATE_SELECT,
    });
    return new Map(
      rows.map((row) => [
        row.id,
        candidateDocument({
          ...row,
          skills: row.candidateSkills.map((link) => ({ name: link.skill.name, years: link.years })),
          resumeText: row.resumes[0]?.extractedText ?? null,
        }),
      ]),
    );
  }

  private async jobDocuments(ids: string[]): Promise<Map<string, string>> {
    const rows = await this.prisma.client.job.findMany({ where: { id: { in: ids }, deletedAt: null }, select: JOB_SELECT });
    return new Map(
      rows.map((row) => [
        row.id,
        jobDocument({ ...row, skills: row.jobSkills.map((link) => ({ name: link.skill.name, required: link.required })) }),
      ]),
    );
  }
}
