import { Injectable } from '@nestjs/common';

import { PrismaService } from '@/infra/prisma/prisma.service';

import { DEFAULT_BRAND_COLOR, type EmailBrand } from './email-renderer';
import type { MailTemplate } from './mailer.service';

/**
 * Emails about work inside a workspace carry that workspace's logo and colour;
 * account, billing, security and support mail stays TalentFlow-branded, so a
 * workspace's look can never be used to dress up a password-reset email.
 */
export const WORKSPACE_BRANDED_TEMPLATES: ReadonlySet<MailTemplate> = new Set<MailTemplate>([
  'invite',
  'task-assigned',
  'task-reminder',
  'goal-update',
  'report-delivery',
  'export-ready',
  'portal-link',
]);

const TTL_MS = 60_000;

/**
 * Reads a workspace's name, logo and brand colour for the email header.
 * `tenants` is a platform table and the worker has no tenant context, so the
 * read goes through `asSystem()` (SECURITY.md §3); results are cached for a
 * minute per worker.
 */
@Injectable()
export class EmailBrandingService {
  private readonly cache = new Map<string, { brand: EmailBrand | null; at: number }>();

  constructor(private readonly prisma: PrismaService) {}

  async brandFor(template: MailTemplate, tenantId: string | undefined): Promise<EmailBrand | null> {
    if (!tenantId || !WORKSPACE_BRANDED_TEMPLATES.has(template)) return null;
    const hit = this.cache.get(tenantId);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.brand;
    const tenant = await this.prisma
      .asSystem(() =>
        this.prisma.client.tenant.findUnique({
          where: { id: tenantId },
          select: { name: true, logoUrl: true, brandColor: true, isPlatform: true },
        }),
      )
      .catch(() => null);
    const brand: EmailBrand | null =
      tenant && !tenant.isPlatform
        ? { name: tenant.name, logoUrl: tenant.logoUrl, color: tenant.brandColor || DEFAULT_BRAND_COLOR, isWorkspace: true }
        : null;
    this.cache.set(tenantId, { brand, at: Date.now() });
    return brand;
  }
}
