import type { ApplicationDetail, CandidateDetail, JobDetail } from '@talentflow/types';

/**
 * Thin webhook payloads (Phase 6 / Module 4): ids, names and states only — no
 * contact details, pay or notes. A receiver that needs more fetches the record
 * through the API, where the key's scopes and its owner's role apply.
 */

export function candidateEventData(candidate: CandidateDetail): Record<string, unknown> {
  return {
    candidate: {
      id: candidate.id,
      firstName: candidate.firstName,
      lastName: candidate.lastName,
      currentTitle: candidate.currentTitle,
      currentCompany: candidate.currentCompany,
      status: candidate.status,
      source: candidate.source,
      updatedAt: candidate.updatedAt,
    },
  };
}

export function jobEventData(job: JobDetail, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    job: {
      id: job.id,
      referenceCode: job.referenceCode,
      title: job.title,
      status: job.status,
      client: job.client ? { id: job.client.id, name: job.client.name } : null,
      updatedAt: job.updatedAt,
    },
    ...extra,
  };
}

export function applicationEventData(application: ApplicationDetail, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    application: {
      id: application.id,
      status: application.status,
      job: { id: application.job.id, title: application.job.title },
      candidate: { id: application.candidate.id, name: application.candidate.fullName },
      stage: { id: application.stage.id, name: application.stage.name, category: application.stage.category },
      appliedAt: application.appliedAt,
    },
    ...extra,
  };
}
