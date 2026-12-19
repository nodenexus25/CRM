import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  buildPaginationMeta,
  DEAL_STAGE_PROBABILITY,
  dealStageSchema,
  OPEN_DEAL_STAGES,
  toSkipTake,
  type CreateDealInput,
  type DealListItem,
  type DealPipelineSummary,
  type DealQuery,
  type DealStage,
  type Paginated,
  type UpdateDealRequest,
} from '@talentflow/types';

import { composeName, requireTenantId, requireUserId } from '@/common/auth/context-helpers';
import { NotFoundError, ValidationError } from '@/common/errors/domain-errors';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { MetricsInvalidationService } from '@/modules/metrics/metrics-invalidation.service';

const DEAL_INCLUDE = {
  client: { select: { id: true, name: true } },
  contact: { select: { id: true, firstName: true, lastName: true } },
  owner: { select: { id: true, firstName: true, lastName: true } },
} satisfies Prisma.DealInclude;

type DealRow = Prisma.DealGetPayload<{ include: typeof DEAL_INCLUDE }>;

const CLOSED_STAGES: readonly DealStage[] = ['WON', 'LOST'];

/**
 * Business-development deals. Moving a deal into WON or LOST stamps `closedAt`
 * (the date win-rate and BD metrics bucket on); moving it back to an open stage
 * clears it, so a reopened deal is never double-counted.
 */
@Injectable()
export class DealsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly invalidation: MetricsInvalidationService,
  ) {}

  async list(query: DealQuery): Promise<Paginated<DealListItem>> {
    const where = buildWhere(query);
    const [rows, total] = await Promise.all([
      this.prisma.client.deal.findMany({
        where,
        include: DEAL_INCLUDE,
        orderBy: [{ [query.sortBy]: query.sortDir }, { id: 'asc' }],
        ...toSkipTake(query),
      }),
      this.prisma.client.deal.count({ where }),
    ]);
    return {
      items: rows.map(toDealListItem),
      meta: buildPaginationMeta(total, query.page, query.pageSize),
    };
  }

  async summary(query: DealQuery): Promise<DealPipelineSummary> {
    const where = buildWhere({ ...query, stage: undefined, state: 'all' });
    const rows = await this.prisma.client.deal.findMany({
      where,
      select: { stage: true, valueCents: true, probability: true },
    });
    const tenant = await this.prisma.client.tenant.findUnique({
      where: { id: requireTenantId() },
      select: { settings: true },
    });
    const currency = readCurrency(tenant?.settings);

    const stages = dealStageSchema.options.map((stage) => ({
      stage,
      count: 0,
      valueCents: 0,
      weightedValueCents: 0,
    }));
    const byStage = new Map(stages.map((entry) => [entry.stage, entry]));
    for (const row of rows) {
      const entry = byStage.get(row.stage);
      if (!entry) continue;
      entry.count += 1;
      entry.valueCents += row.valueCents;
      entry.weightedValueCents += weighted(row.valueCents, row.probability, row.stage);
    }

    const open = stages.filter((entry) => OPEN_DEAL_STAGES.includes(entry.stage));
    const won = byStage.get('WON')?.count ?? 0;
    const lost = byStage.get('LOST')?.count ?? 0;

    return {
      currency,
      stages,
      openCount: open.reduce((sum, entry) => sum + entry.count, 0),
      openValueCents: open.reduce((sum, entry) => sum + entry.valueCents, 0),
      weightedOpenValueCents: open.reduce((sum, entry) => sum + entry.weightedValueCents, 0),
      winRate: won + lost > 0 ? won / (won + lost) : null,
    };
  }

  async get(id: string): Promise<DealListItem> {
    return toDealListItem(await this.load(id));
  }

  async create(input: CreateDealInput): Promise<DealListItem> {
    const tenantId = requireTenantId();
    const userId = requireUserId();
    await this.assertLinks(input);

    const tenant = await this.prisma.client.tenant.findUnique({
      where: { id: tenantId },
      select: { settings: true },
    });

    const row = await this.prisma.client.deal.create({
      data: {
        tenantId,
        name: input.name,
        clientId: input.clientId ?? null,
        contactId: input.contactId ?? null,
        ownerId: input.ownerId === undefined ? userId : input.ownerId,
        stage: input.stage,
        valueCents: input.valueCents,
        currency: input.currency ?? readCurrency(tenant?.settings),
        probability: input.probability ?? null,
        expectedCloseDate: input.expectedCloseDate ?? null,
        closedAt: CLOSED_STAGES.includes(input.stage) ? new Date() : null,
        lostReason: input.stage === 'LOST' ? input.lostReason ?? null : null,
        source: input.source ?? null,
        notes: input.notes ?? null,
        createdById: userId,
        updatedById: userId,
      },
      include: DEAL_INCLUDE,
    });
    await this.invalidation.touch(tenantId, [row.createdAt, row.closedAt]);
    return toDealListItem(row);
  }

  async update(id: string, input: UpdateDealRequest): Promise<DealListItem> {
    const tenantId = requireTenantId();
    const userId = requireUserId();
    const current = await this.load(id);
    await this.assertLinks({ ...input, clientId: input.clientId ?? current.clientId });

    const data: Prisma.DealUncheckedUpdateInput = { updatedById: userId };
    for (const field of [
      'name',
      'clientId',
      'contactId',
      'ownerId',
      'valueCents',
      'currency',
      'probability',
      'expectedCloseDate',
      'source',
      'notes',
      'lostReason',
    ] as const) {
      if (input[field] !== undefined) Object.assign(data, { [field]: input[field] });
    }

    if (input.stage && input.stage !== current.stage) {
      data.stage = input.stage;
      const wasClosed = CLOSED_STAGES.includes(current.stage);
      const isClosed = CLOSED_STAGES.includes(input.stage);
      if (isClosed) data.closedAt = new Date();
      else if (wasClosed) data.closedAt = null;
      if (input.stage !== 'LOST') data.lostReason = null;
    }

    const row = await this.prisma.client.deal.update({
      where: { id },
      data,
      include: DEAL_INCLUDE,
    });
    await this.invalidation.touch(tenantId, [current.closedAt, row.closedAt, row.createdAt]);
    return toDealListItem(row);
  }

  async remove(id: string): Promise<{ deleted: true }> {
    const tenantId = requireTenantId();
    const userId = requireUserId();
    const current = await this.load(id);
    await this.prisma.client.deal.update({
      where: { id },
      data: { deletedAt: new Date(), updatedById: userId },
    });
    await this.invalidation.touch(tenantId, [current.createdAt, current.closedAt]);
    return { deleted: true };
  }

  private async load(id: string): Promise<DealRow> {
    const row = await this.prisma.client.deal.findFirst({
      where: { id, deletedAt: null },
      include: DEAL_INCLUDE,
    });
    if (!row) throw new NotFoundError('Deal', id);
    return row;
  }

  /** Linked records must exist in this workspace; a contact must belong to the client. */
  private async assertLinks(input: {
    clientId?: string | null;
    contactId?: string | null;
    ownerId?: string | null;
  }): Promise<void> {
    if (input.clientId) {
      const client = await this.prisma.client.client.findFirst({
        where: { id: input.clientId, deletedAt: null },
        select: { id: true },
      });
      if (!client) throw new NotFoundError('Client', input.clientId);
    }
    if (input.contactId) {
      const contact = await this.prisma.client.clientContact.findFirst({
        where: { id: input.contactId, deletedAt: null },
        select: { id: true, clientId: true },
      });
      if (!contact) throw new NotFoundError('ClientContact', input.contactId);
      if (input.clientId && contact.clientId !== input.clientId) {
        throw new ValidationError('The contact does not belong to the selected client.', {
          fieldErrors: { contactId: ['Pick a contact at the selected client'] },
        });
      }
    }
    if (input.ownerId) {
      const owner = await this.prisma.client.user.findFirst({
        where: { id: input.ownerId, deletedAt: null },
        select: { id: true },
      });
      if (!owner) throw new NotFoundError('User', input.ownerId);
    }
  }
}

function buildWhere(query: Partial<DealQuery>): Prisma.DealWhereInput {
  const and: Prisma.DealWhereInput[] = [];
  const stages = query.stage === undefined ? [] : Array.isArray(query.stage) ? query.stage : [query.stage];
  if (stages.length > 0) and.push({ stage: { in: stages } });
  if (query.state === 'open') and.push({ stage: { in: [...OPEN_DEAL_STAGES] } });
  if (query.state === 'won') and.push({ stage: 'WON' });
  if (query.state === 'lost') and.push({ stage: 'LOST' });
  if (query.ownerId) and.push({ ownerId: query.ownerId });
  if (query.clientId) and.push({ clientId: query.clientId });
  if (query.q) {
    and.push({
      OR: [
        { name: { contains: query.q, mode: 'insensitive' } },
        { client: { name: { contains: query.q, mode: 'insensitive' } } },
      ],
    });
  }
  return { deletedAt: null, AND: and };
}

export function effectiveProbability(probability: number | null, stage: DealStage): number {
  return probability ?? DEAL_STAGE_PROBABILITY[stage];
}

function weighted(valueCents: number, probability: number | null, stage: DealStage): number {
  return Math.round((valueCents * effectiveProbability(probability, stage)) / 100);
}

function readCurrency(settings: unknown): string {
  const value = (settings as { currency?: unknown } | null)?.currency;
  return typeof value === 'string' && value.length === 3 ? value : 'USD';
}

function toDealListItem(row: DealRow): DealListItem {
  const probability = effectiveProbability(row.probability, row.stage);
  return {
    id: row.id,
    name: row.name,
    stage: row.stage,
    valueCents: row.valueCents,
    currency: row.currency,
    probability: row.probability,
    effectiveProbability: probability,
    weightedValueCents: weighted(row.valueCents, row.probability, row.stage),
    expectedCloseDate: row.expectedCloseDate?.toISOString() ?? null,
    closedAt: row.closedAt?.toISOString() ?? null,
    lostReason: row.lostReason,
    source: row.source,
    notes: row.notes,
    client: row.client ? { id: row.client.id, name: row.client.name } : null,
    contact: row.contact
      ? { id: row.contact.id, fullName: composeName(row.contact.firstName, row.contact.lastName) }
      : null,
    owner: row.owner
      ? { id: row.owner.id, fullName: composeName(row.owner.firstName, row.owner.lastName) }
      : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
