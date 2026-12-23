import { createHmac } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { PublicApplyRequest, PublicApplyResponse } from '@talentflow/types';

import { ValidationError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { ApplicationsService } from '@/modules/applications/applications.service';
import { normalizeEmail, normalizeLinkedin, normalizePhone } from '@/modules/candidates/candidate-search';
import { EntitlementService } from '@/modules/entitlements/entitlement.service';
import { ResumesService } from '@/modules/resumes/resumes.service';
import { constantTimeEqual } from '@/modules/security/crypto.util';

import { CareersService } from './careers.service';

const UPLOAD_TOKEN_TTL_MS = 30 * 60 * 1000;
export const CAREERS_CONSENT_SOURCE = 'careers_page';

/**
 * Applications from the careers page (Phase 6 / Module 3).
 *
 * 1. The form posts the applicant's details (rate-limited, Turnstile when on,
 *    honeypot). A bot that fills the honeypot gets the same answer as a
 *    person and nothing is stored.
 * 2. The applicant becomes a candidate, or is matched to an existing one by
 *    email. An existing profile is never overwritten from a public form; the
 *    application and the résumé are added to it for a recruiter to review.
 * 3. They join the job's pipeline at the first stage (source `WEBSITE`), with
 *    their consent recorded.
 * 4. With a résumé, the answer carries a presigned upload URL and a signed,
 *    short-lived token; `complete` verifies the file and queues the parse.
 */
@Injectable()
export class CareersApplyService {
  private readonly logger = new Logger(CareersApplyService.name);
  private readonly key: Buffer;

  constructor(
    private readonly prisma: PrismaService,
    private readonly careers: CareersService,
    private readonly applications: ApplicationsService,
    private readonly resumes: ResumesService,
    private readonly entitlements: EntitlementService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.key = config.get('security', { infer: true }).encryptionKey;
  }

  async apply(tenantSlug: string, jobSlug: string, input: PublicApplyRequest): Promise<PublicApplyResponse> {
    const site = await this.careers.resolveSite(tenantSlug);
    const job = await this.careers.findPublicJob(site.tenantId, jobSlug);

    if (input.website) {
      this.logger.warn(`Careers application for ${site.tenant.slug}/${job.slug} dropped by the honeypot`);
      return { received: true, upload: null };
    }

    return requestContext.runInTenant(site.tenantId, async () => {
      const now = new Date();
      const emailNormalized = normalizeEmail(input.email);
      const existing = emailNormalized
        ? await this.prisma.client.candidate.findFirst({
            where: { emailNormalized, deletedAt: null, status: { not: 'ERASED' } },
            orderBy: { createdAt: 'asc' },
            select: { id: true, processingConsentAt: true },
          })
        : null;

      let candidateId: string;
      if (existing) {
        candidateId = existing.id;
        await this.prisma.client.candidate.update({
          where: { id: existing.id },
          data: { processingConsentAt: now, processingConsentSource: CAREERS_CONSENT_SOURCE },
        });
      } else {
        await this.entitlements.assertWithinLimit(site.tenantId, 'candidates', 1);
        const phone = input.phone || null;
        const linkedinUrl = input.linkedinUrl || null;
        const created = await this.prisma.client.candidate.create({
          data: {
            tenantId: site.tenantId,
            firstName: input.firstName,
            lastName: input.lastName,
            email: input.email,
            emailNormalized,
            phone,
            phoneNormalized: normalizePhone(phone),
            linkedinUrl,
            linkedinNormalized: normalizeLinkedin(linkedinUrl),
            source: 'WEBSITE',
            sourceDetail: 'Careers page',
            processingConsentAt: now,
            processingConsentSource: CAREERS_CONSENT_SOURCE,
          },
          select: { id: true },
        });
        candidateId = created.id;
      }

      await this.applications.addToPipeline({
        jobId: job.id,
        candidateIds: [candidateId],
        source: 'WEBSITE',
        note: input.coverNote ? `Cover note from the careers page:\n\n${input.coverNote}` : 'Applied on the careers page.',
      });

      if (!input.resume) return { received: true, upload: null };
      const upload = await this.resumes.reserveCareersUpload({ candidateId, ...input.resume });
      return {
        received: true,
        upload: { url: upload.uploadUrl, method: 'PUT', headers: upload.headers, token: this.signUpload(site.tenantId, upload.resumeId, now) },
      };
    });
  }

  async completeUpload(tenantSlug: string, token: string): Promise<{ received: true }> {
    const site = await this.careers.resolveSite(tenantSlug);
    const claim = this.verifyUpload(token);
    if (!claim || claim.tenantId !== site.tenantId) throw new ValidationError('This upload link has expired. Please apply again.');
    await requestContext.runInTenant(site.tenantId, () => this.resumes.completeCareersUpload(claim.resumeId));
    return { received: true };
  }

  // ---------------------------------------------------------------------------

  signUpload(tenantId: string, resumeId: string, now = new Date()): string {
    const payload = Buffer.from(JSON.stringify({ t: tenantId, r: resumeId, e: now.getTime() + UPLOAD_TOKEN_TTL_MS })).toString('base64url');
    return `${payload}.${this.mac(payload)}`;
  }

  verifyUpload(token: string, now = new Date()): { tenantId: string; resumeId: string } | null {
    const [payload, mac] = token.split('.');
    if (!payload || !mac || !constantTimeEqual(mac, this.mac(payload))) return null;
    try {
      const claim = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { t?: unknown; r?: unknown; e?: unknown };
      if (typeof claim.t !== 'string' || typeof claim.r !== 'string' || typeof claim.e !== 'number' || claim.e < now.getTime()) return null;
      return { tenantId: claim.t, resumeId: claim.r };
    } catch {
      return null;
    }
  }

  private mac(payload: string): string {
    return createHmac('sha256', this.key).update(`careers-upload:${payload}`).digest('base64url');
  }
}
