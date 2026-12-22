import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  builderDefinitionSchema,
  type BuilderDefinition,
  type BuilderEntity,
  type CreateSavedReportRequest,
  type SavedReportItem,
  type SavedReportVisibility,
  type UpdateSavedReportRequest,
} from '@talentflow/types';

import { composeName, requireTenantId, requireUserId } from '@/common/auth/context-helpers';
import { ForbiddenError, NotFoundError, ValidationError } from '@/common/errors/domain-errors';
import { PrismaService } from '@/infra/prisma/prisma.service';

const INCLUDE = { owner: { select: { id: true, firstName: true, lastName: true } } } satisfies Prisma.SavedReportInclude;
type Row = Prisma.SavedReportGetPayload<{ include: typeof INCLUDE }>;

/**
 * Saved custom reports. A report is private to its owner until shared with
 * the workspace; only the owner edits or deletes it, anyone who can see it
 * may run, duplicate or pin it. Whoever runs it gets **their own** scope.
 */
@Injectable()
export class SavedReportsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(): Promise<SavedReportItem[]> {
    const userId = requireUserId();
    const rows = await this.prisma.client.savedReport.findMany({
      where: { deletedAt: null, OR: [{ ownerId: userId }, { visibility: 'workspace' }] },
      include: INCLUDE,
      orderBy: [{ updatedAt: 'desc' }],
      take: 500,
    });
    const items = rows.map((row) => toItem(row, userId));
    return items.sort((a, b) => Number(b.pinned) - Number(a.pinned));
  }

  async get(id: string): Promise<SavedReportItem> {
    return toItem(await this.findVisible(id), requireUserId());
  }

  /** The stored definition, re-validated against today’s catalogue. */
  async definition(id: string): Promise<{ name: string; definition: BuilderDefinition }> {
    const row = await this.findVisible(id);
    return { name: row.name, definition: parseDefinition(row.definition) };
  }

  async create(input: CreateSavedReportRequest): Promise<SavedReportItem> {
    const tenantId = requireTenantId();
    const userId = requireUserId();
    const row = await this.prisma.client.savedReport.create({
      data: {
        tenantId,
        name: input.name,
        description: input.description ?? null,
        entity: input.definition.entity,
        definition: input.definition as unknown as Prisma.InputJsonValue,
        visibility: input.visibility,
        ownerId: userId,
        createdById: userId,
        updatedById: userId,
      },
      include: INCLUDE,
    });
    return toItem(row, userId);
  }

  async update(id: string, input: UpdateSavedReportRequest): Promise<SavedReportItem> {
    const userId = requireUserId();
    const row = await this.requireOwned(id);
    const updated = await this.prisma.client.savedReport.update({
      where: { id: row.id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description ?? null } : {}),
        ...(input.definition
          ? { definition: input.definition as unknown as Prisma.InputJsonValue, entity: input.definition.entity }
          : {}),
        ...(input.visibility ? { visibility: input.visibility } : {}),
        updatedById: userId,
      },
      include: INCLUDE,
    });
    return toItem(updated, userId);
  }

  async remove(id: string): Promise<{ deleted: true }> {
    const row = await this.requireOwned(id);
    await this.prisma.client.savedReport.update({ where: { id: row.id }, data: { deletedAt: new Date() } });
    return { deleted: true };
  }

  async duplicate(id: string): Promise<SavedReportItem> {
    const tenantId = requireTenantId();
    const userId = requireUserId();
    const source = await this.findVisible(id);
    const row = await this.prisma.client.savedReport.create({
      data: {
        tenantId,
        name: `Copy of ${source.name}`.slice(0, 120),
        description: source.description,
        entity: source.entity,
        definition: source.definition as Prisma.InputJsonValue,
        visibility: 'private',
        ownerId: userId,
        createdById: userId,
        updatedById: userId,
      },
      include: INCLUDE,
    });
    return toItem(row, userId);
  }

  async pin(id: string, pinned: boolean): Promise<SavedReportItem> {
    const userId = requireUserId();
    const row = await this.findVisible(id);
    const pinnedBy = pinned ? [...new Set([...row.pinnedBy, userId])] : row.pinnedBy.filter((value) => value !== userId);
    const updated = await this.prisma.client.savedReport.update({ where: { id: row.id }, data: { pinnedBy }, include: INCLUDE });
    return toItem(updated, userId);
  }

  private async findVisible(id: string): Promise<Row> {
    const userId = requireUserId();
    const row = await this.prisma.client.savedReport.findFirst({
      where: { id, deletedAt: null, OR: [{ ownerId: userId }, { visibility: 'workspace' }] },
      include: INCLUDE,
    });
    if (!row) throw new NotFoundError('Report', id);
    return row;
  }

  private async requireOwned(id: string): Promise<Row> {
    const row = await this.findVisible(id);
    if (row.ownerId !== requireUserId()) throw new ForbiddenError('Only the person who saved this report can change it. Duplicate it instead.');
    return row;
  }
}

function parseDefinition(value: Prisma.JsonValue): BuilderDefinition {
  const parsed = builderDefinitionSchema.safeParse(value);
  if (!parsed.success) {
    throw new ValidationError('This saved report no longer matches the report fields. Open it in the builder and save it again.', {
      fieldErrors: { definition: parsed.error.issues.map((issue) => issue.message) },
    });
  }
  return parsed.data;
}

function toItem(row: Row, userId: string): SavedReportItem {
  const parsed = builderDefinitionSchema.safeParse(row.definition);
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    entity: row.entity as BuilderEntity,
    definition: (parsed.success ? parsed.data : row.definition) as BuilderDefinition,
    visibility: row.visibility as SavedReportVisibility,
    owner: row.owner ? { id: row.owner.id, name: composeName(row.owner.firstName, row.owner.lastName) } : null,
    isOwner: row.ownerId === userId,
    pinned: row.pinnedBy.includes(userId),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
