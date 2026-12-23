import { randomUUID } from 'node:crypto';

import { JOB_BOARD_KINDS, JOB_BOARDS, type JobBoard, type JobBoardMode, type JobBoardOption } from '@talentflow/types';

/**
 * Job-board publishers (Phase 6 / Module 3).
 *
 * Feed boards (Indeed, LinkedIn, RSS) pull our XML, so "posting" there only
 * puts the job in the feed. API boards (Naukri, Dice) are pushed to. Their
 * adapters are `[ext]`: partner APIs are contract-specific, so
 * `HttpJobBoardPublisher` sends one neutral JSON shape to the configured
 * endpoint, and the mapping must be confirmed with the partner when the
 * credentials are issued. Without credentials a board is `off`, or `fake`
 * outside production so the whole flow can be exercised.
 */

export interface BoardJob {
  id: string;
  referenceCode: string;
  title: string;
  descriptionHtml: string;
  location: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  jobType: string;
  remoteType: string;
  experience: string | null;
  applyUrl: string;
  company: string;
}

export interface PublishResult {
  externalId: string | null;
  externalUrl: string | null;
}

export interface JobBoardPublisher {
  readonly board: JobBoard;
  readonly mode: Exclude<JobBoardMode, 'off'>;
  publish(job: BoardJob, existingId: string | null): Promise<PublishResult>;
  unpublish(externalId: string): Promise<void>;
}

export class JobBoardError extends Error {
  constructor(
    message: string,
    /** False when retrying cannot help (rejected payload, bad credentials). */
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'JobBoardError';
  }
}

export type BoardFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

const TIMEOUT_MS = 15_000;

export class HttpJobBoardPublisher implements JobBoardPublisher {
  readonly mode = 'live' as const;

  constructor(
    readonly board: JobBoard,
    private readonly config: { apiUrl: string; apiKey: string },
    private readonly fetcher: BoardFetch = (url, init) => fetch(url, init),
  ) {}

  async publish(job: BoardJob, existingId: string | null): Promise<PublishResult> {
    const base = this.config.apiUrl.replace(/\/+$/, '');
    const response = await this.call(existingId ? `${base}/jobs/${encodeURIComponent(existingId)}` : `${base}/jobs`, existingId ? 'PUT' : 'POST', {
      reference: job.referenceCode,
      title: job.title,
      description: job.descriptionHtml,
      company: job.company,
      location: { text: job.location, city: job.city, state: job.state, country: job.country },
      employmentType: job.jobType,
      workplace: job.remoteType,
      experience: job.experience,
      applyUrl: job.applyUrl,
    });
    const body = (await response.json().catch(() => ({}))) as { id?: unknown; url?: unknown };
    const externalId = typeof body.id === 'string' || typeof body.id === 'number' ? String(body.id) : existingId;
    if (!externalId) throw new JobBoardError(`${this.board} accepted the job but returned no id.`, false);
    return { externalId, externalUrl: typeof body.url === 'string' && /^https?:\/\//.test(body.url) ? body.url : null };
  }

  async unpublish(externalId: string): Promise<void> {
    const base = this.config.apiUrl.replace(/\/+$/, '');
    try {
      await this.call(`${base}/jobs/${encodeURIComponent(externalId)}`, 'DELETE');
    } catch (error) {
      // Already gone on the board's side is what we wanted.
      if (error instanceof JobBoardError && /\b404\b/.test(error.message)) return;
      throw error;
    }
  }

  private async call(url: string, method: string, payload?: unknown) {
    let response;
    try {
      response = await this.fetcher(url, {
        method,
        headers: { authorization: `Bearer ${this.config.apiKey}`, 'content-type': 'application/json', accept: 'application/json' },
        body: payload === undefined ? undefined : JSON.stringify(payload),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new JobBoardError(`${this.board} could not be reached: ${error instanceof Error ? error.message : String(error)}`, true);
    }
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 300);
      const retryable = response.status === 429 || response.status >= 500;
      throw new JobBoardError(`${this.board} answered ${response.status}${detail ? `: ${detail}` : ''}`, retryable);
    }
    return response;
  }
}

/** Test double: records calls and answers like a board. Never used in production. */
export class FakeJobBoardPublisher implements JobBoardPublisher {
  readonly mode = 'fake' as const;
  readonly published: BoardJob[] = [];
  readonly removed: string[] = [];
  /** Set to make the next publish fail. */
  failNext: JobBoardError | null = null;

  constructor(readonly board: JobBoard) {}

  async publish(job: BoardJob, existingId: string | null): Promise<PublishResult> {
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = null;
      throw error;
    }
    this.published.push(job);
    const externalId = existingId ?? `fake-${this.board.toLowerCase()}-${randomUUID().slice(0, 8)}`;
    return { externalId, externalUrl: null };
  }

  async unpublish(externalId: string): Promise<void> {
    this.removed.push(externalId);
  }
}

export interface JobBoardsConfig {
  fakeEnabled: boolean;
  jobBoards: Partial<Record<JobBoard, { apiUrl: string; apiKey: string } | null>>;
}

/** The API publishers available on this installation, by board. */
export function createJobBoardPublishers(config: JobBoardsConfig, fetcher?: BoardFetch): Map<JobBoard, JobBoardPublisher> {
  const publishers = new Map<JobBoard, JobBoardPublisher>();
  for (const board of JOB_BOARDS) {
    if (JOB_BOARD_KINDS[board] !== 'api') continue;
    const credentials = config.jobBoards[board];
    if (credentials) publishers.set(board, new HttpJobBoardPublisher(board, credentials, fetcher));
    else if (config.fakeEnabled) publishers.set(board, new FakeJobBoardPublisher(board));
  }
  return publishers;
}

export function boardOptions(publishers: Map<JobBoard, JobBoardPublisher>): JobBoardOption[] {
  return JOB_BOARDS.map((board) => {
    const kind = JOB_BOARD_KINDS[board];
    return { board, kind, mode: kind === 'feed' ? 'live' : (publishers.get(board)?.mode ?? 'off') };
  });
}
