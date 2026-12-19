import { Injectable } from '@nestjs/common';
import {
  ACTIVITY_TYPE_LABELS,
  CANDIDATE_SOURCE_LABELS,
  INTERVIEW_TYPE_LABELS,
  JOB_TYPE_LABELS,
  type MetricDimension,
  type MetricEntity,
} from '@talentflow/types';

import { composeName } from '@/common/auth/context-helpers';
import { PrismaService } from '@/infra/prisma/prisma.service';

export interface EntityLabel {
  label: string;
  sublabel: string | null;
  href: string | null;
}

/**
 * Human labels for breakdown keys and drill-down rows. Everything runs on the
 * tenant-scoped client, so an id from another workspace simply has no label.
 */
@Injectable()
export class MetricsLabelsService {
  constructor(private readonly prisma: PrismaService) {}

  async dimensionLabels(dimension: MetricDimension, keys: string[]): Promise<Map<string, string>> {
    const ids = [...new Set(keys.filter(Boolean))];
    if (ids.length === 0) return new Map();
    const db = this.prisma.client;
    switch (dimension) {
      case 'user':
        return this.userNames(ids);
      case 'team': {
        const rows = await db.team.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
        return new Map(rows.map((row) => [row.id, row.name]));
      }
      case 'client': {
        const rows = await db.client.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
        return new Map(rows.map((row) => [row.id, row.name]));
      }
      case 'job': {
        const rows = await db.job.findMany({
          where: { id: { in: ids } },
          select: { id: true, title: true, referenceCode: true },
        });
        return new Map(rows.map((row) => [row.id, `${row.title} (${row.referenceCode})`]));
      }
      case 'source':
        return new Map(ids.map((id) => [id, CANDIDATE_SOURCE_LABELS[id as keyof typeof CANDIDATE_SOURCE_LABELS] ?? id]));
      case 'job_type':
        return new Map(ids.map((id) => [id, JOB_TYPE_LABELS[id as keyof typeof JOB_TYPE_LABELS] ?? id]));
    }
  }

  async userNames(ids: string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.client.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, firstName: true, lastName: true },
    });
    return new Map(rows.map((row) => [row.id, composeName(row.firstName, row.lastName)]));
  }

  async entityLabels(entity: MetricEntity, ids: string[]): Promise<Map<string, EntityLabel>> {
    if (ids.length === 0) return new Map();
    const db = this.prisma.client;
    const candidateName = (c: { firstName: string; lastName: string }) => composeName(c.firstName, c.lastName);

    switch (entity) {
      case 'application': {
        const rows = await db.application.findMany({
          where: { id: { in: ids } },
          select: {
            id: true,
            candidate: { select: { id: true, firstName: true, lastName: true } },
            job: { select: { id: true, title: true } },
          },
        });
        return new Map(
          rows.map((row) => [
            row.id,
            { label: candidateName(row.candidate), sublabel: row.job.title, href: `/candidates/${row.candidate.id}` },
          ]),
        );
      }
      case 'candidate': {
        const rows = await db.candidate.findMany({
          where: { id: { in: ids } },
          select: { id: true, firstName: true, lastName: true, currentTitle: true },
        });
        return new Map(
          rows.map((row) => [row.id, { label: candidateName(row), sublabel: row.currentTitle, href: `/candidates/${row.id}` }]),
        );
      }
      case 'interview': {
        const rows = await db.interview.findMany({
          where: { id: { in: ids } },
          select: {
            id: true,
            type: true,
            round: true,
            application: {
              select: { candidate: { select: { id: true, firstName: true, lastName: true } }, job: { select: { title: true } } },
            },
          },
        });
        return new Map(
          rows.map((row) => [
            row.id,
            {
              label: candidateName(row.application.candidate),
              sublabel: `${INTERVIEW_TYPE_LABELS[row.type]} · round ${row.round} · ${row.application.job.title}`,
              href: `/candidates/${row.application.candidate.id}`,
            },
          ]),
        );
      }
      case 'offer': {
        const rows = await db.offer.findMany({
          where: { id: { in: ids } },
          select: {
            id: true,
            application: {
              select: { candidate: { select: { id: true, firstName: true, lastName: true } }, job: { select: { title: true } } },
            },
          },
        });
        return new Map(
          rows.map((row) => [
            row.id,
            {
              label: candidateName(row.application.candidate),
              sublabel: row.application.job.title,
              href: `/candidates/${row.application.candidate.id}`,
            },
          ]),
        );
      }
      case 'placement': {
        const rows = await db.placement.findMany({
          where: { id: { in: ids } },
          select: {
            id: true,
            application: {
              select: { candidate: { select: { id: true, firstName: true, lastName: true } }, job: { select: { title: true } } },
            },
          },
        });
        return new Map(
          rows.map((row) => [
            row.id,
            {
              label: candidateName(row.application.candidate),
              sublabel: row.application.job.title,
              href: `/placements?q=${encodeURIComponent(row.application.candidate.lastName)}`,
            },
          ]),
        );
      }
      case 'job': {
        const rows = await db.job.findMany({
          where: { id: { in: ids } },
          select: { id: true, title: true, referenceCode: true },
        });
        return new Map(rows.map((row) => [row.id, { label: row.title, sublabel: row.referenceCode, href: `/jobs/${row.id}` }]));
      }
      case 'deal': {
        const rows = await db.deal.findMany({
          where: { id: { in: ids } },
          select: { id: true, name: true, client: { select: { name: true } } },
        });
        return new Map(
          rows.map((row) => [row.id, { label: row.name, sublabel: row.client?.name ?? null, href: `/deals?deal=${row.id}` }]),
        );
      }
      case 'email': {
        const rows = await db.emailMessage.findMany({
          where: { id: { in: ids } },
          select: { id: true, subject: true, toAddresses: true, candidateId: true },
        });
        return new Map(
          rows.map((row) => [
            row.id,
            {
              label: row.subject,
              sublabel: row.toAddresses.join(', '),
              href: row.candidateId ? `/candidates/${row.candidateId}` : null,
            },
          ]),
        );
      }
      case 'task': {
        const rows = await db.task.findMany({ where: { id: { in: ids } }, select: { id: true, title: true, status: true } });
        return new Map(rows.map((row) => [row.id, { label: row.title, sublabel: row.status, href: '/tasks' }]));
      }
      case 'activity': {
        const rows = await db.activity.findMany({
          where: { id: { in: ids } },
          select: { id: true, subject: true, type: true, candidateId: true, clientId: true },
        });
        return new Map(
          rows.map((row) => [
            row.id,
            {
              label: row.subject,
              sublabel: ACTIVITY_TYPE_LABELS[row.type],
              href: row.candidateId
                ? `/candidates/${row.candidateId}`
                : row.clientId
                  ? `/clients/${row.clientId}`
                  : null,
            },
          ]),
        );
      }
      case 'stage_change': {
        const rows = await db.stageHistory.findMany({
          where: { id: { in: ids } },
          select: {
            id: true,
            toStage: { select: { name: true } },
            application: { select: { candidate: { select: { id: true, firstName: true, lastName: true } } } },
          },
        });
        return new Map(
          rows.map((row) => [
            row.id,
            {
              label: candidateName(row.application.candidate),
              sublabel: `→ ${row.toStage.name}`,
              href: `/candidates/${row.application.candidate.id}`,
            },
          ]),
        );
      }
      case 'opt_out': {
        const rows = await db.emailOptOut.findMany({
          where: { id: { in: ids } },
          select: { id: true, email: true, source: true },
        });
        return new Map(rows.map((row) => [row.id, { label: row.email, sublabel: row.source, href: null }]));
      }
    }
  }

  async clientNames(ids: string[]): Promise<Map<string, string>> {
    return this.dimensionLabels('client', ids);
  }

  async jobTitles(ids: string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.client.job.findMany({ where: { id: { in: ids } }, select: { id: true, title: true } });
    return new Map(rows.map((row) => [row.id, row.title]));
  }
}
