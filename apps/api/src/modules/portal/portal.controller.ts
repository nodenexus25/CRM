import { Controller, Delete, Get, Headers, HttpCode, Ip, Patch, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  clientFeedbackSchema,
  createPortalAccessSchema,
  idSchema,
  portalResumeUploadSchema,
  portalWithdrawSchema,
  publicUploadCompleteSchema,
  requestPortalLinkSchema,
  updatePortalProfileSchema,
  type ClientFeedbackRequest,
  type ClientFeedbackView,
  type CreatePortalAccessRequest,
  type CreatedPortalAccess,
  type PortalAccessView,
  type PortalCandidateOverview,
  type PortalClientOverview,
  type PortalKind,
  type PortalResumeUpload,
  type PortalResumeUploadRequest,
  type PortalSession,
  type PortalWithdrawRequest,
  type PublicUploadCompleteRequest,
  type RequestPortalLinkRequest,
  type UpdatePortalProfileRequest,
} from '@talentflow/types';
import { z } from 'zod';

import type { AuthenticatedUser } from '@/common/auth/principal';
import { AllowNoTenant } from '@/common/decorators/allow-no-tenant.decorator';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { Public } from '@/common/decorators/public.decorator';
import { RequireAnyPermission, RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { ZodBody, ZodParam } from '@/common/decorators/zod.decorator';
import { AuthRateLimit } from '@/common/http/rate-limit';
import { PrismaService } from '@/infra/prisma/prisma.service';

import { PortalAccessService, type PortalPrincipal } from './portal-access.service';
import { PortalService, toFeedbackView } from './portal.service';

const idParamSchema = z.object({ id: idSchema });
const accessParamSchema = z.object({ id: idSchema, accessId: idSchema });
const contactParamSchema = z.object({ id: idSchema, contactId: idSchema });
const tenantParamSchema = z.object({ tenant: z.string().trim().min(1).max(63) });

const TOKEN_HEADER = 'x-portal-token';

/**
 * The portals themselves (Phase 6 / Module 6). Public routes: the
 * `X-Portal-Token` header is the only credential, checked on every call by
 * `PortalAccessService.authenticate`, and everything after it runs in the
 * token's workspace, scoped to the token's candidate or client.
 */
@ApiTags('portal')
@Controller('public/portal')
@Public()
@AllowNoTenant()
export class PublicPortalController {
  constructor(
    private readonly access: PortalAccessService,
    private readonly portal: PortalService,
  ) {}

  private principal(token: string | undefined, kind: PortalKind | null, ip: string | undefined): Promise<PortalPrincipal> {
    return this.access.authenticate(token, kind, ip ?? null);
  }

  @Post('request-link/:tenant')
  @HttpCode(202)
  @AuthRateLimit()
  @ApiOperation({ summary: 'Email a candidate a link to their portal (always answers the same way)' })
  requestLink(@ZodParam(tenantParamSchema) params: { tenant: string }, @ZodBody(requestPortalLinkSchema) body: RequestPortalLinkRequest): Promise<{ sent: true }> {
    return this.access.requestLink(params.tenant, body.email);
  }

  @Get('session')
  @ApiOperation({ summary: 'Who the portal link belongs to, and its workspace' })
  async session(@Headers(TOKEN_HEADER) token: string | undefined, @Ip() ip: string | undefined): Promise<PortalSession> {
    return this.portal.session(await this.principal(token, null, ip));
  }

  // --- candidate --------------------------------------------------------------

  @Get('candidate')
  async candidate(@Headers(TOKEN_HEADER) token: string | undefined, @Ip() ip: string | undefined): Promise<PortalCandidateOverview> {
    return this.portal.candidateOverview(await this.principal(token, 'CANDIDATE', ip));
  }

  @Patch('candidate/profile')
  async updateProfile(
    @Headers(TOKEN_HEADER) token: string | undefined,
    @Ip() ip: string | undefined,
    @ZodBody(updatePortalProfileSchema) body: UpdatePortalProfileRequest,
  ): Promise<PortalCandidateOverview> {
    return this.portal.updateProfile(await this.principal(token, 'CANDIDATE', ip), body);
  }

  @Post('candidate/resume')
  @HttpCode(200)
  async startUpload(
    @Headers(TOKEN_HEADER) token: string | undefined,
    @Ip() ip: string | undefined,
    @ZodBody(portalResumeUploadSchema) body: PortalResumeUploadRequest,
  ): Promise<PortalResumeUpload> {
    return this.portal.startResumeUpload(await this.principal(token, 'CANDIDATE', ip), body);
  }

  @Post('candidate/resume/complete')
  @HttpCode(202)
  async completeUpload(
    @Headers(TOKEN_HEADER) token: string | undefined,
    @Ip() ip: string | undefined,
    @ZodBody(publicUploadCompleteSchema) body: PublicUploadCompleteRequest,
  ): Promise<{ received: true }> {
    return this.portal.completeResumeUpload(await this.principal(token, 'CANDIDATE', ip), body.token);
  }

  @Post('candidate/applications/:id/withdraw')
  @HttpCode(200)
  async withdraw(
    @Headers(TOKEN_HEADER) token: string | undefined,
    @Ip() ip: string | undefined,
    @ZodParam(idParamSchema) params: { id: string },
    @ZodBody(portalWithdrawSchema) body: PortalWithdrawRequest,
  ): Promise<PortalCandidateOverview> {
    return this.portal.withdraw(await this.principal(token, 'CANDIDATE', ip), params.id, body.reason);
  }

  // --- client -----------------------------------------------------------------

  @Get('client')
  async client(@Headers(TOKEN_HEADER) token: string | undefined, @Ip() ip: string | undefined): Promise<PortalClientOverview> {
    return this.portal.clientOverview(await this.principal(token, 'CLIENT', ip));
  }

  @Get('client/submissions/:id/document')
  async document(
    @Headers(TOKEN_HEADER) token: string | undefined,
    @Ip() ip: string | undefined,
    @ZodParam(idParamSchema) params: { id: string },
  ): Promise<{ url: string; fileName: string }> {
    return this.portal.submissionDocument(await this.principal(token, 'CLIENT', ip), params.id);
  }

  @Post('client/submissions/:id/feedback')
  async feedback(
    @Headers(TOKEN_HEADER) token: string | undefined,
    @Ip() ip: string | undefined,
    @ZodParam(idParamSchema) params: { id: string },
    @ZodBody(clientFeedbackSchema) body: ClientFeedbackRequest,
  ): Promise<ClientFeedbackView> {
    return this.portal.leaveFeedback(await this.principal(token, 'CLIENT', ip), params.id, body);
  }
}

/** Recruiters giving, listing and revoking portal access, and reading client feedback. */
@ApiTags('portal')
@Controller()
export class PortalAccessController {
  constructor(
    private readonly access: PortalAccessService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('candidates/:id/portal-access')
  @RequirePermissions('candidate:update')
  listCandidate(@ZodParam(idParamSchema) params: { id: string }): Promise<PortalAccessView[]> {
    return this.access.listForCandidate(params.id);
  }

  @Post('candidates/:id/portal-access')
  @RequirePermissions('candidate:update')
  @ApiOperation({ summary: 'Give a candidate a portal link (emailed unless send is false)' })
  createCandidate(
    @CurrentUser() user: AuthenticatedUser,
    @ZodParam(idParamSchema) params: { id: string },
    @ZodBody(createPortalAccessSchema) body: CreatePortalAccessRequest,
  ): Promise<CreatedPortalAccess> {
    return this.access.createForCandidate(user, params.id, body);
  }

  @Delete('candidates/:id/portal-access/:accessId')
  @RequirePermissions('candidate:update')
  revokeCandidate(@ZodParam(accessParamSchema) params: { id: string; accessId: string }): Promise<PortalAccessView> {
    return this.access.revoke({ candidateId: params.id }, params.accessId);
  }

  @Get('clients/:id/portal-access')
  @RequirePermissions('client:update')
  listClient(@ZodParam(idParamSchema) params: { id: string }): Promise<PortalAccessView[]> {
    return this.access.listForClient(params.id);
  }

  @Post('clients/:id/contacts/:contactId/portal-access')
  @RequirePermissions('client:update')
  @ApiOperation({ summary: 'Invite a client contact to the client portal (clientPortal plans)' })
  createContact(
    @CurrentUser() user: AuthenticatedUser,
    @ZodParam(contactParamSchema) params: { id: string; contactId: string },
    @ZodBody(createPortalAccessSchema) body: CreatePortalAccessRequest,
  ): Promise<CreatedPortalAccess> {
    return this.access.createForContact(user, params.id, params.contactId, body);
  }

  @Delete('clients/:id/portal-access/:accessId')
  @RequirePermissions('client:update')
  revokeClient(@ZodParam(accessParamSchema) params: { id: string; accessId: string }): Promise<PortalAccessView> {
    return this.access.revoke({ clientId: params.id }, params.accessId);
  }

  @Get('clients/:id/client-feedback')
  @RequireAnyPermission('client:read_all', 'client:read_own')
  @ApiOperation({ summary: 'Feedback left in the client portal on this client’s submissions' })
  async clientFeedback(@ZodParam(idParamSchema) params: { id: string }): Promise<ClientFeedbackView[]> {
    const rows = await this.prisma.client.clientFeedback.findMany({
      where: { application: { job: { clientId: params.id } } },
      include: { clientContact: { select: { firstName: true, lastName: true } } },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return rows.map(toFeedbackView);
  }

  @Get('applications/:id/client-feedback')
  @RequireAnyPermission('application:read_all', 'application:read_own')
  async applicationFeedback(@ZodParam(idParamSchema) params: { id: string }): Promise<ClientFeedbackView[]> {
    const rows = await this.prisma.client.clientFeedback.findMany({
      where: { applicationId: params.id },
      include: { clientContact: { select: { firstName: true, lastName: true } } },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return rows.map(toFeedbackView);
  }
}
