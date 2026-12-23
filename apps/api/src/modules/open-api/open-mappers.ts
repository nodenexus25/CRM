import type {
  ApplicationListItem,
  CandidateDetail,
  CandidateListItem,
  ClientListItem,
  JobDetail,
  JobListItem,
  OpenApplication,
  OpenCandidate,
  OpenCandidateDetail,
  OpenClient,
  OpenJob,
  OpenJobDetail,
} from '@talentflow/types';

/**
 * Explicit public shapes (Phase 6 / Module 4). The internal DTOs carry fields
 * the web app needs — margins, bill rates, list memberships, SLA flags — that
 * an integration should not see or come to depend on, so every public field is
 * picked by hand here and nothing passes through by spread.
 */

function person(owner: { id: string; fullName: string } | null): { id: string; name: string } | null {
  return owner ? { id: owner.id, name: owner.fullName } : null;
}

export function openCandidate(item: CandidateListItem): OpenCandidate {
  return {
    id: item.id,
    firstName: item.firstName,
    lastName: item.lastName,
    email: item.email,
    phone: item.phone,
    currentTitle: item.currentTitle,
    currentCompany: item.currentCompany,
    location: item.location,
    totalExperienceMonths: item.totalExperienceMonths,
    status: item.status,
    source: item.source,
    tags: item.tags,
    skills: item.skills.map((skill) => skill.name),
    owner: person(item.owner),
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

export function openCandidateDetail(detail: CandidateDetail): OpenCandidateDetail {
  return {
    ...openCandidate(detail),
    headline: detail.headline,
    summary: detail.summary,
    locationCity: detail.locationCity,
    locationState: detail.locationState,
    locationCountry: detail.locationCountry,
    sourceDetail: detail.sourceDetail,
    links: {
      linkedin: detail.linkedinUrl,
      github: detail.githubUrl,
      portfolio: detail.portfolioUrl,
      website: detail.websiteUrl,
    },
  };
}

export function openJob(item: JobListItem): OpenJob {
  return {
    id: item.id,
    referenceCode: item.referenceCode,
    title: item.title,
    status: item.status,
    priority: item.priority,
    jobType: item.jobType,
    remoteType: item.remoteType,
    client: item.client ? { id: item.client.id, name: item.client.name } : null,
    location: item.location,
    openings: item.openings,
    filled: item.filledCount,
    skills: item.skills.map((skill) => ({ name: skill.name, required: skill.required })),
    owner: person(item.owner),
    openedAt: item.openedAt,
    closedAt: item.closedAt,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

export function openJobDetail(detail: JobDetail): OpenJobDetail {
  return {
    ...openJob(detail),
    description: detail.description,
    requirements: detail.requirements,
    responsibilities: detail.responsibilities,
    locationCity: detail.locationCity,
    locationState: detail.locationState,
    locationCountry: detail.locationCountry,
    stages: detail.pipeline.map((stage) => ({ id: stage.id, name: stage.name, category: stage.category, order: stage.order })),
  };
}

export function openApplication(item: ApplicationListItem): OpenApplication {
  return {
    id: item.id,
    job: { id: item.job.id, title: item.job.title },
    candidate: { id: item.candidate.id, name: item.candidate.fullName },
    stage: { id: item.stage.id, name: item.stage.name, category: item.stage.category },
    status: item.status,
    appliedAt: item.appliedAt,
    stageEnteredAt: item.stageEnteredAt,
  };
}

export function openClient(item: ClientListItem): OpenClient {
  return {
    id: item.id,
    name: item.name,
    status: item.status,
    industry: item.industry,
    website: item.website,
    city: item.city,
    country: item.country,
    openJobs: item.openJobs,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}
