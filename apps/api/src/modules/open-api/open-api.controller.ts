import { Controller, Get, HttpCode, Patch, Post, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  duplicateCheckSchema,
  openDuplicateCheckSchema,
  type OpenDuplicateCheckRequest,
  type OpenDuplicateMatch,
  applicationQuerySchema,
  candidateQuerySchema,
  clientQuerySchema,
  createCandidateSchema,
  idSchema,
  jobQuerySchema,
  openApplicationQuerySchema,
  openCandidateQuerySchema,
  openClientQuerySchema,
  openCreateApplicationSchema,
  openCreateCandidateSchema,
  openJobQuerySchema,
  openMoveApplicationSchema,
  openUpdateCandidateSchema,
  type ApiScope,
  type OpenApplication,
  type OpenApplicationQuery,
  type OpenCandidate,
  type OpenCandidateDetail,
  type OpenCandidateQuery,
  type OpenClient,
  type OpenClientQuery,
  type OpenCreateApplicationRequest,
  type OpenCreateCandidateRequest,
  type OpenJob,
  type OpenJobDetail,
  type OpenJobQuery,
  type OpenMoveApplicationRequest,
  type OpenUpdateCandidateRequest,
  type OpenUser,
  type PaginationMeta,
} from '@talentflow/types';
import { z } from 'zod';

import type { AuthenticatedUser } from '@/common/auth/principal';
import type { AppConfig } from '@/config/configuration';
import { ApiKeyRoute } from '@/common/decorators/api-key.decorator';
import { Audit } from '@/common/decorators/audit.decorator';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { RequireAnyPermission, RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { ZodBody, ZodParam, ZodQuery } from '@/common/decorators/zod.decorator';
import { ConflictError } from '@/common/errors/domain-errors';
import { ApplicationsService } from '@/modules/applications/applications.service';
import { CandidatesService } from '@/modules/candidates/candidates.service';
import { ClientsService } from '@/modules/clients/clients.service';
import { JobsService } from '@/modules/jobs/jobs.service';

import { ApiQuotaGuard } from './api-quota.guard';
import { openApplication, openCandidate, openCandidateDetail, openClient, openJob, openJobDetail } from './open-mappers';

const idParamSchema = z.object({ id: idSchema });

interface OpenList<T> {
  data: T[];
  meta: PaginationMeta;
}

/**
 * The public REST API (Phase 6 / Module 4), mounted at `/api/v1/open`.
 *
 * Authenticated by API key only (`@ApiKeyRoute`), rate-limited and metered by
 * `ApiQuotaGuard`. Every handler goes through the same service as the web app,
 * so record-level scoping (`_own` permissions), PII masking, plan limits and
 * webhooks behave identically; only the response shape is the public one.
 */
@ApiTags('open')
@ApiKeyRoute()
@UseGuards(ApiQuotaGuard)
@Controller('open')
export class OpenApiController {
  constructor(
    private readonly candidates: CandidatesService,
    private readonly jobs: JobsService,
    private readonly applications: ApplicationsService,
    private readonly clients: ClientsService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.appUrl = config.get('appUrl', { infer: true });
  }

  private readonly appUrl: string;

  @Get('me')
  @ApiOperation({ summary: 'The user and workspace this API key acts for' })
  me(@CurrentUser() user: AuthenticatedUser): OpenUser {
    return {
      id: user.id,
      name: `${user.firstName} ${user.lastName}`.trim(),
      email: user.email,
      workspace: { id: user.tenantId },
      scopes: (user.apiKey?.scopes ?? []) as ApiScope[],
      appUrl: this.appUrl,
    };
  }

  // --- Candidates --------------------------------------------------------

  @Get('candidates')
  @RequireAnyPermission('candidate:read_all', 'candidate:read_own')
  async listCandidates(@ZodQuery(openCandidateQuerySchema) query: OpenCandidateQuery): Promise<OpenList<OpenCandidate>> {
    const page = await this.candidates.list(
      candidateQuerySchema.parse({ page: query.page, pageSize: query.pageSize, q: query.q, status: query.status, jobId: query.jobId }),
    );
    return { data: page.items.map(openCandidate), meta: page.meta };
  }

  @Post('candidates/duplicates')
  @HttpCode(200)
  @RequireAnyPermission('candidate:read_all', 'candidate:read_own')
  @ApiOperation({ summary: 'Likely duplicates for a person about to be saved (no contact details returned)' })
  async duplicates(@ZodBody(openDuplicateCheckSchema) body: OpenDuplicateCheckRequest): Promise<OpenDuplicateMatch[]> {
    const result = await this.candidates.duplicates(duplicateCheckSchema.parse(body));
    const seen = new Set<string>();
    const matches: OpenDuplicateMatch[] = [];
    for (const group of result.groups) {
      for (const candidate of group.candidates) {
        if (seen.has(candidate.id)) continue;
        seen.add(candidate.id);
        matches.push({ id: candidate.id, name: candidate.fullName, currentCompany: candidate.currentCompany, matchType: group.matchType, score: group.score });
      }
    }
    return matches.slice(0, 10);
  }

  @Get('candidates/:id')
  @RequireAnyPermission('candidate:read_all', 'candidate:read_own')
  async candidate(@ZodParam(idParamSchema) params: { id: string }): Promise<OpenCandidateDetail> {
    return openCandidateDetail(await this.candidates.detail(params.id));
  }

  @Post('candidates')
  @RequirePermissions('candidate:create')
  @Audit({ action: 'CREATE', entity: 'Candidate', description: 'Created through the API' })
  async createCandidate(@ZodBody(openCreateCandidateSchema) body: OpenCreateCandidateRequest): Promise<OpenCandidateDetail> {
    const input = createCandidateSchema.parse({ ...body, sourceDetail: body.sourceDetail ?? 'Public API' });
    return openCandidateDetail(await this.candidates.create(input));
  }

  @Patch('candidates/:id')
  @RequirePermissions('candidate:update')
  @Audit({ action: 'UPDATE', entity: 'Candidate', description: 'Updated through the API' })
  async updateCandidate(
    @ZodParam(idParamSchema) params: { id: string },
    @ZodBody(openUpdateCandidateSchema) body: OpenUpdateCandidateRequest,
  ): Promise<OpenCandidateDetail> {
    return openCandidateDetail(await this.candidates.update(params.id, body));
  }

  // --- Jobs --------------------------------------------------------------

  @Get('jobs')
  @RequireAnyPermission('job:read_all', 'job:read_own')
  async listJobs(@ZodQuery(openJobQuerySchema) query: OpenJobQuery): Promise<OpenList<OpenJob>> {
    const page = await this.jobs.list(
      jobQuerySchema.parse({ page: query.page, pageSize: query.pageSize, q: query.q, status: query.status, clientId: query.clientId }),
    );
    return { data: page.items.map(openJob), meta: page.meta };
  }

  @Get('jobs/:id')
  @RequireAnyPermission('job:read_all', 'job:read_own')
  async job(@ZodParam(idParamSchema) params: { id: string }): Promise<OpenJobDetail> {
    return openJobDetail(await this.jobs.detail(params.id));
  }

  // --- Applications ------------------------------------------------------

  @Get('applications')
  @RequireAnyPermission('application:read_all', 'application:read_own')
  async listApplications(@ZodQuery(openApplicationQuerySchema) query: OpenApplicationQuery): Promise<OpenList<OpenApplication>> {
    const page = await this.applications.list(
      applicationQuerySchema.parse({
        page: query.page,
        pageSize: query.pageSize,
        jobId: query.jobId,
        candidateId: query.candidateId,
        stageId: query.stageId,
      }),
    );
    return { data: page.items.map(openApplication), meta: page.meta };
  }

  @Get('applications/:id')
  @RequireAnyPermission('application:read_all', 'application:read_own')
  async application(@ZodParam(idParamSchema) params: { id: string }): Promise<OpenApplication> {
    return openApplication(await this.applications.detail(params.id));
  }

  @Post('applications')
  @RequirePermissions('application:create')
  @Audit({ action: 'CREATE', entity: 'Application', description: 'Added to a pipeline through the API' })
  async createApplication(@ZodBody(openCreateApplicationSchema) body: OpenCreateApplicationRequest): Promise<OpenApplication> {
    const result = await this.applications.addToPipeline({
      jobId: body.jobId,
      candidateIds: [body.candidateId],
      stageId: body.stageId,
      note: body.note ?? null,
    });
    const added = result.added[0];
    if (!added) {
      throw new ConflictError(result.skipped[0]?.reason ?? 'The candidate could not be added to this job.', {
        candidateId: body.candidateId,
      });
    }
    return openApplication(added);
  }

  @Post('applications/:id/move')
  @HttpCode(200)
  @RequirePermissions('application:move_stage')
  @Audit({ action: 'UPDATE', entity: 'Application', description: 'Moved stage through the API' })
  async moveApplication(
    @ZodParam(idParamSchema) params: { id: string },
    @ZodBody(openMoveApplicationSchema) body: OpenMoveApplicationRequest,
  ): Promise<OpenApplication> {
    return openApplication(
      await this.applications.moveStage(params.id, {
        toStageId: body.stageId,
        note: body.note ?? null,
        rejectionReasonId: body.rejectionReasonId ?? null,
      }),
    );
  }

  // --- Clients -----------------------------------------------------------

  @Get('clients')
  @RequireAnyPermission('client:read_all', 'client:read_own')
  async listClients(@ZodQuery(openClientQuerySchema) query: OpenClientQuery): Promise<OpenList<OpenClient>> {
    const page = await this.clients.list(clientQuerySchema.parse({ page: query.page, pageSize: query.pageSize, q: query.q }));
    return { data: page.items.map(openClient), meta: page.meta };
  }

  @Get('clients/:id')
  @RequireAnyPermission('client:read_all', 'client:read_own')
  async client(@ZodParam(idParamSchema) params: { id: string }): Promise<OpenClient> {
    return openClient(await this.clients.detail(params.id));
  }
}
