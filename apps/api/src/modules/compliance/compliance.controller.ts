import { Controller, Delete, Get, HttpCode, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  auditExportQuerySchema,
  candidateEraseSchema,
  candidateIdParamSchema,
  workspaceDeletionSchema,
  type CandidateEraseRequest,
  type DataExportItem,
  type DeletionCertificateView,
  type ErasureRecordItem,
  type ErasureResult,
  type WorkspaceDeletionRequest,
  type WorkspaceDeletionStatus,
} from '@talentflow/types';
import { z } from 'zod';

import { AllowNoTenant } from '@/common/decorators/allow-no-tenant.decorator';
import { AllowWhenReadOnly, AllowWhenSuspended } from '@/common/decorators/entitlements.decorator';
import { Public } from '@/common/decorators/public.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { ZodBody, ZodParam, ZodQuery } from '@/common/decorators/zod.decorator';

import { AuditExportService } from './audit-export.service';
import { DataExportService } from './data-export.service';
import { ErasureService } from './erasure.service';
import { WorkspaceDeletionService } from './workspace-deletion.service';

const exportIdParamSchema = z.object({ id: z.string().trim().min(1).max(64) });
const certificateParamSchema = z.object({ number: z.string().trim().regex(/^DC-\d{4}-\d{6}$/) });

/**
 * Data rights (Phase 5 / Module 4): portability (workspace and candidate
 * exports), erasure, the audit trail as CSV, and workspace deletion.
 * Exports and deletion stay reachable when the workspace is read-only or
 * suspended — leaving with your data must always be possible.
 */
@ApiTags('compliance')
@Controller('compliance')
@AllowWhenReadOnly()
@AllowWhenSuspended()
export class ComplianceController {
  constructor(
    private readonly exports: DataExportService,
    private readonly erasure: ErasureService,
    private readonly auditExport: AuditExportService,
    private readonly deletion: WorkspaceDeletionService,
  ) {}

  @Get('exports')
  @RequirePermissions('tenant:manage_settings')
  @ApiOperation({ summary: 'Workspace and candidate exports from the last weeks' })
  listExports(): Promise<DataExportItem[]> {
    return this.exports.list();
  }

  @Post('exports')
  @HttpCode(202)
  @RequirePermissions('tenant:manage_settings')
  @ApiOperation({ summary: 'Start a full workspace export (zip); emailed when ready' })
  requestExport(): Promise<DataExportItem> {
    return this.exports.requestWorkspaceExport();
  }

  @Get('exports/:id/download')
  @RequirePermissions('tenant:manage_settings')
  @ApiOperation({ summary: 'A 15-minute download link for a finished export' })
  download(@ZodParam(exportIdParamSchema) params: { id: string }): Promise<{ url: string }> {
    return this.exports.downloadUrl(params.id);
  }

  @Post('candidates/:id/export')
  @HttpCode(200)
  @RequirePermissions('candidate:export', 'candidate:view_pii')
  @ApiOperation({ summary: 'Everything held about one candidate, as a zip (access request)' })
  exportCandidate(@ZodParam(candidateIdParamSchema) params: { id: string }): Promise<DataExportItem & { url: string }> {
    return this.exports.exportCandidate(params.id);
  }

  @Post('candidates/:id/erase')
  @HttpCode(200)
  @RequirePermissions('candidate:delete', 'candidate:view_pii')
  @ApiOperation({ summary: 'Erase a candidate’s personal data (right to erasure); irreversible' })
  erase(
    @ZodParam(candidateIdParamSchema) params: { id: string },
    @ZodBody(candidateEraseSchema) body: CandidateEraseRequest,
  ): Promise<ErasureResult> {
    return this.erasure.eraseCandidate(params.id, body, 'request');
  }

  @Get('erasures')
  @RequirePermissions('audit:read')
  @ApiOperation({ summary: 'Erasure records: who was erased, when, why and by whom (no personal data)' })
  erasures(): Promise<ErasureRecordItem[]> {
    return this.erasure.list();
  }

  @Post('audit-log/export')
  @HttpCode(200)
  @RequirePermissions('audit:read')
  @ApiOperation({ summary: 'The audit trail as CSV (signed download link)' })
  exportAudit(@ZodQuery(auditExportQuerySchema) query: { from?: Date; to?: Date }) {
    return this.auditExport.export(query);
  }

  @Get('deletion')
  @RequirePermissions('tenant:delete')
  @ApiOperation({ summary: 'Whether the workspace is scheduled for deletion' })
  deletionStatus(): Promise<WorkspaceDeletionStatus> {
    return this.deletion.status();
  }

  @Post('deletion')
  @HttpCode(200)
  @RequirePermissions('tenant:delete')
  @ApiOperation({ summary: 'Schedule the workspace for permanent deletion after the cooling-off period' })
  requestDeletion(@ZodBody(workspaceDeletionSchema) body: WorkspaceDeletionRequest): Promise<WorkspaceDeletionStatus> {
    return this.deletion.request(body);
  }

  @Delete('deletion')
  @RequirePermissions('tenant:delete')
  @ApiOperation({ summary: 'Cancel a scheduled workspace deletion' })
  cancelDeletion(): Promise<WorkspaceDeletionStatus> {
    return this.deletion.cancel();
  }
}

/** Anyone holding a certificate number can check it against the platform's record. */
@ApiTags('compliance')
@Controller('deletion-certificates')
@Public()
@AllowNoTenant()
export class DeletionCertificateController {
  constructor(private readonly deletion: WorkspaceDeletionService) {}

  @Get(':number')
  @ApiOperation({ summary: 'Verify a workspace deletion certificate' })
  verify(@ZodParam(certificateParamSchema) params: { number: string }): Promise<DeletionCertificateView> {
    return this.deletion.certificate(params.number);
  }
}
