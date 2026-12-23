import type { OpenApplication, OpenCandidateDetail, OpenDuplicateMatch, OpenJob, OpenUser } from '@talentflow/types';

import type { CapturedProfile } from './profile';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface Settings {
  /** The API base, e.g. `https://api.talentflow.app/api/v1`. */
  apiUrl: string;
  apiKey: string;
}

export class TalentFlowError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null = null,
  ) {
    super(message);
  }
}

const KEY_PATTERN = /^tf_live_[A-Za-z0-9_-]{20,}$/;

/**
 * Accepts `https://api.example.com`, `https://api.example.com/api/v1` or the
 * same with `/open`, and returns the `/api/v1` base. Plain http only for
 * localhost, so a key never crosses the network unencrypted.
 */
export function normalizeApiUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new TalentFlowError('Enter the API address, for example https://api.talentflow.app', 0);
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new TalentFlowError('The API address must start with https://', 0);
  if (url.username || url.password) throw new TalentFlowError('The API address must not contain a user name or password', 0);
  let path = url.pathname.replace(/\/+$/, '').replace(/\/open$/, '');
  if (!/\/api\/v\d+$/.test(path)) path = `${path}/api/v1`;
  return `${url.origin}${path}`;
}

export function validateKey(key: string): string {
  const trimmed = key.trim();
  if (!KEY_PATTERN.test(trimmed)) throw new TalentFlowError('That does not look like a TalentFlow API key (it starts with tf_live_).', 0);
  return trimmed;
}

/** The origin pattern the extension asks the browser for permission to reach. */
export function originPattern(apiUrl: string): string {
  return `${new URL(apiUrl).origin}/*`;
}

/** The candidate fields sent to `POST /open/candidates`; empty values are left out. */
export function candidatePayload(profile: CapturedProfile, allowDuplicate: boolean): Record<string, unknown> {
  const fields: Record<string, unknown> = {
    firstName: profile.firstName,
    lastName: profile.lastName || '-',
    email: profile.email,
    phone: profile.phone,
    headline: profile.headline,
    currentTitle: profile.currentTitle,
    currentCompany: profile.currentCompany,
    locationCity: profile.locationCity,
    locationCountry: profile.locationCountry,
    linkedinUrl: profile.linkedinUrl,
    githubUrl: profile.githubUrl,
    websiteUrl: profile.websiteUrl,
    source: profile.linkedinUrl && profile.via === 'linkedin' ? 'LINKEDIN' : 'OTHER',
    sourceDetail: `Browser extension: ${new URL(profile.sourceUrl).hostname}`.slice(0, 120),
  };
  const body = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null && value !== undefined && value !== ''));
  if (allowDuplicate) body.allowDuplicate = true;
  return body;
}

/** A small client for the public API (`/api/v1/open`), authenticated with a personal API key. */
export class TalentFlowClient {
  private readonly base: string;

  constructor(
    private readonly settings: Settings,
    private readonly fetcher: FetchLike = (input, init) => fetch(input, init),
  ) {
    this.base = `${normalizeApiUrl(settings.apiUrl)}/open`;
  }

  me(): Promise<OpenUser> {
    return this.request<OpenUser>('GET', '/me');
  }

  duplicates(profile: CapturedProfile): Promise<OpenDuplicateMatch[]> {
    return this.request<OpenDuplicateMatch[]>('POST', '/candidates/duplicates', {
      email: profile.email,
      phone: profile.phone,
      linkedinUrl: profile.linkedinUrl,
      firstName: profile.firstName || undefined,
      lastName: profile.lastName || undefined,
      currentCompany: profile.currentCompany ?? undefined,
    });
  }

  createCandidate(profile: CapturedProfile, allowDuplicate = false): Promise<OpenCandidateDetail> {
    return this.request<OpenCandidateDetail>('POST', '/candidates', candidatePayload(profile, allowDuplicate));
  }

  async openJobs(search: string): Promise<OpenJob[]> {
    const query = new URLSearchParams({ status: 'OPEN', pageSize: '20' });
    if (search.trim()) query.set('q', search.trim().slice(0, 100));
    return this.request<OpenJob[]>('GET', `/jobs?${query.toString()}`);
  }

  addToJob(jobId: string, candidateId: string): Promise<OpenApplication> {
    return this.request<OpenApplication>('POST', '/applications', { jobId, candidateId, note: 'Added from the browser extension.' });
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await this.fetcher(`${this.base}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.settings.apiKey}`,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'omit',
        redirect: 'error',
      });
    } catch {
      throw new TalentFlowError('Could not reach TalentFlow. Check the API address and your connection.', 0);
    }
    const payload = (await response.json().catch(() => null)) as { data?: unknown; message?: unknown; code?: unknown } | null;
    if (!response.ok) {
      const message = typeof payload?.message === 'string' ? payload.message : `TalentFlow answered ${response.status}.`;
      throw new TalentFlowError(response.status === 401 ? 'The API key was not accepted. It may have expired or been revoked.' : message, response.status, typeof payload?.code === 'string' ? payload.code : null);
    }
    return (payload && 'data' in payload ? payload.data : payload) as T;
  }
}
