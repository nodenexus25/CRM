import { SKILL_DICTIONARY } from '@/modules/resumes/skill-dictionary';

/**
 * The `EmbeddingProvider` seam (Phase 6 / Module 0).
 *
 * `candidate_embeddings.embedding` is `vector(1536)`, so every provider returns
 * 1536-dimensional, L2-normalised vectors and cosine similarity is a dot
 * product.
 *
 * - `openai`: `text-embedding-3-small` (1536 dimensions natively).
 * - `local`: feature hashing over normalised words, skill names and word
 *   pairs. Offline, deterministic and free. It understands vocabulary, not
 *   meaning: "React" and "ReactJS" match (aliases are folded), "frontend" and
 *   "UI engineer" do not. Good enough for development, tests and workspaces
 *   that keep AI off-site; a real model is better.
 */
export const EMBEDDING_DIMENSIONS = 1536;

export interface EmbeddingProvider {
  readonly name: 'openai' | 'local';
  readonly model: string;
  /** `true` when the vectors come from an external model (and cost credits). */
  readonly external: boolean;
  embed(texts: string[]): Promise<number[][]>;
}

// ---------------------------------------------------------------------------
// OpenAI
// ---------------------------------------------------------------------------

export class OpenAiEmbeddingProvider implements EmbeddingProvider {
  readonly name = 'openai' as const;
  readonly external = true;

  constructor(
    readonly model: string,
    private readonly options: { apiKey: string; baseUrl: string; timeoutMs?: number; fetchImpl?: typeof fetch },
  ) {}

  async embed(texts: string[]): Promise<number[][]> {
    if (!texts.length) return [];
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const response = await fetchImpl(`${this.options.baseUrl.replace(/\/$/, '')}/embeddings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.options.apiKey}` },
      signal: AbortSignal.timeout(this.options.timeoutMs ?? 30_000),
      body: JSON.stringify({
        model: this.model,
        input: texts.map((text) => text.slice(0, 24_000) || ' '),
        dimensions: EMBEDDING_DIMENSIONS,
      }),
    });
    if (!response.ok) throw new Error(`Embedding request failed with status ${response.status}`);
    const payload = (await response.json()) as { data?: { index: number; embedding: number[] }[] };
    const rows = [...(payload.data ?? [])].sort((a, b) => a.index - b.index);
    if (rows.length !== texts.length) throw new Error('Embedding response did not match the input');
    return rows.map((row) => {
      if (row.embedding.length !== EMBEDDING_DIMENSIONS) throw new Error(`Expected ${EMBEDDING_DIMENSIONS} dimensions`);
      return normalise(row.embedding);
    });
  }
}

// ---------------------------------------------------------------------------
// Local feature hashing
// ---------------------------------------------------------------------------

const STOPWORDS = new Set(
  (
    'a an and are as at be by for from has have in is it its of on or our that the their this to was we were will with you your ' +
    'years year yrs experience work worked working team strong good excellent knowledge skills skill using use used ability ' +
    'including etc role job candidate looking responsible responsibilities requirements required must nice plus'
  ).split(' '),
);

/** alias (normalised) → canonical skill token. */
const SKILL_ALIASES = new Map<string, string>();
for (const entry of SKILL_DICTIONARY) {
  const canonical = `skill:${squash(entry.name)}`;
  SKILL_ALIASES.set(squash(entry.name), canonical);
  for (const alias of entry.aliases) SKILL_ALIASES.set(squash(alias), canonical);
}
/** canonical token → display name ("skill:nodejs" → "Node.js"). */
const SKILL_NAMES = new Map<string, string>();
for (const entry of SKILL_DICTIONARY) SKILL_NAMES.set(`skill:${squash(entry.name)}`, entry.name);

/** Human form of a token from `embeddingTokens`. */
export function tokenLabel(token: string): string {
  return SKILL_NAMES.get(token) ?? token.replace(/^skill:/, '');
}

/** Multi-word skill names and aliases, longest first, matched before splitting into words. */
const PHRASES = [...SKILL_ALIASES.keys()].filter((key) => key.includes(' ')).sort((a, b) => b.length - a.length);

function squash(value: string): string {
  return value
    .toLowerCase()
    .replace(/\.js\b/g, 'js')
    .replace(/[^a-z0-9+#]+/g, ' ')
    .trim();
}

/** Words, folded skill names and adjacent word pairs. Exported for the unit test. */
export function embeddingTokens(text: string): string[] {
  let normal = ` ${squash(text)} `;
  const tokens: string[] = [];
  for (const phrase of PHRASES) {
    if (normal.includes(` ${phrase} `)) {
      tokens.push(SKILL_ALIASES.get(phrase) ?? phrase);
      normal = normal.split(` ${phrase} `).join(' ');
    }
  }
  const words = normal.split(' ').filter((word) => word.length > 1 || /[+#]/.test(word));
  let previous: string | null = null;
  for (const word of words) {
    const skill = SKILL_ALIASES.get(word);
    if (skill) {
      tokens.push(skill);
      previous = null;
      continue;
    }
    if (STOPWORDS.has(word) || /^\d+$/.test(word)) {
      previous = null;
      continue;
    }
    const stem = word.length > 4 ? word.replace(/(ing|ers|er|es|s)$/, '') : word;
    tokens.push(stem);
    if (previous) tokens.push(`${previous}_${stem}`);
    previous = stem;
  }
  return tokens;
}

function fnv1a(value: string, seed = 0x811c9dc5): number {
  let hash = seed >>> 0;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export class LocalEmbeddingProvider implements EmbeddingProvider {
  readonly name = 'local' as const;
  readonly external = false;
  readonly model = 'local-hash-v1';

  embed(texts: string[]): Promise<number[][]> {
    return Promise.resolve(texts.map((text) => this.vector(text)));
  }

  private vector(text: string): number[] {
    const counts = new Map<string, number>();
    for (const token of embeddingTokens(text)) counts.set(token, (counts.get(token) ?? 0) + 1);
    const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
    for (const [token, count] of counts) {
      // Skills carry the most signal, pairs the least.
      const weight = (1 + Math.log(count)) * (token.startsWith('skill:') ? 2 : token.includes('_') ? 0.5 : 1);
      const index = fnv1a(token) % EMBEDDING_DIMENSIONS;
      const sign = fnv1a(token, 0x9747b28c) & 1 ? 1 : -1;
      vector[index] = (vector[index] ?? 0) + sign * weight;
    }
    return normalise(vector);
  }
}

// ---------------------------------------------------------------------------

export function normalise(vector: number[]): number[] {
  const length = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  return length > 0 ? vector.map((value) => value / length) : vector;
}

export function cosine(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) dot += (a[index] ?? 0) * (b[index] ?? 0);
  return dot;
}

/** pgvector literal: `[0.1,0.2,…]`. */
export function toVectorLiteral(vector: readonly number[]): string {
  return `[${vector.map((value) => (Number.isFinite(value) ? Number(value.toFixed(6)) : 0)).join(',')}]`;
}

export function createEmbeddingProvider(config: {
  provider: 'openai' | 'local';
  apiKey?: string;
  model: string;
  baseUrl: string;
}): EmbeddingProvider {
  if (config.provider === 'openai' && config.apiKey) {
    return new OpenAiEmbeddingProvider(config.model, { apiKey: config.apiKey, baseUrl: config.baseUrl });
  }
  return new LocalEmbeddingProvider();
}
