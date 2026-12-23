import Anthropic from '@anthropic-ai/sdk';

/**
 * The `LlmProvider` seam (Phase 6 / Module 0).
 *
 * One request shape for every AI feature: a system prompt, a user prompt and,
 * optionally, a JSON schema the answer must follow. Callers validate the
 * answer themselves (zod) before storing anything; a provider only promises
 * text back, or an error.
 *
 * - `anthropic` uses the official SDK. Structured output goes through
 *   `output_config.format`, and refusals are re-run on a fallback model by the
 *   API (`fallbacks: 'default'`), so a declined request does not end the
 *   feature.
 * - `openai` keeps the chat-completions call the résumé parser has used since
 *   Phase 2.
 */
export interface LlmRequest {
  system: string;
  prompt: string;
  /** JSON schema for the answer (objects need `additionalProperties: false`). */
  jsonSchema?: Record<string, unknown>;
  /** Ask for a JSON answer without a schema (OpenAI `json_object`). */
  json?: boolean;
  maxTokens?: number;
}

export interface LlmCompletion {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export interface LlmProvider {
  readonly name: 'anthropic' | 'openai';
  readonly model: string;
  complete(request: LlmRequest): Promise<LlmCompletion>;
}

export interface LlmConfig {
  provider: 'openai' | 'anthropic' | 'regex' | 'none';
  apiKey?: string;
  model: string;
  baseUrl: string;
  timeoutMs?: number;
}

/** The model answered, but not with something usable (refusal, truncation, empty). */
export class LlmUnusableAnswerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LlmUnusableAnswerError';
  }
}

// ---------------------------------------------------------------------------
// Anthropic
// ---------------------------------------------------------------------------

/** The subset of the SDK the provider calls, so tests can pass a stub. */
export interface AnthropicMessagesClient {
  beta: { messages: { create: Anthropic['beta']['messages']['create'] } };
}

export class AnthropicLlmProvider implements LlmProvider {
  readonly name = 'anthropic' as const;
  private readonly client: AnthropicMessagesClient;

  constructor(
    readonly model: string,
    options: { apiKey?: string; baseUrl?: string; timeoutMs?: number; client?: AnthropicMessagesClient } = {},
  ) {
    this.client =
      options.client ??
      new Anthropic({
        apiKey: options.apiKey,
        // The SDK adds `/v1` itself; accept a base URL written either way.
        baseURL: options.baseUrl?.replace(/\/v1\/?$/, '').replace(/\/$/, '') || undefined,
        timeout: options.timeoutMs ?? 60_000,
        maxRetries: 2,
      });
  }

  async complete(request: LlmRequest): Promise<LlmCompletion> {
    const response = await this.client.beta.messages.create({
      model: this.model,
      max_tokens: request.maxTokens ?? 16_000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: request.system,
      messages: [{ role: 'user', content: request.prompt }],
      ...(request.jsonSchema
        ? { output_config: { format: { type: 'json_schema' as const, schema: request.jsonSchema } } }
        : {}),
    });

    if (response.stop_reason === 'refusal') {
      throw new LlmUnusableAnswerError('The model declined this request.');
    }
    if (response.stop_reason === 'max_tokens') {
      throw new LlmUnusableAnswerError('The model ran out of room before finishing.');
    }
    const text = response.content
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('')
      .trim();
    if (!text) throw new LlmUnusableAnswerError('The model returned no text.');

    return {
      text,
      model: response.model,
      inputTokens: response.usage.input_tokens + (response.usage.cache_read_input_tokens ?? 0),
      outputTokens: response.usage.output_tokens,
    };
  }
}

// ---------------------------------------------------------------------------
// OpenAI
// ---------------------------------------------------------------------------

export class OpenAiLlmProvider implements LlmProvider {
  readonly name = 'openai' as const;

  constructor(
    readonly model: string,
    private readonly options: { apiKey?: string; baseUrl: string; timeoutMs?: number; fetchImpl?: typeof fetch },
  ) {}

  async complete(request: LlmRequest): Promise<LlmCompletion> {
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const response = await fetchImpl(`${this.options.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.options.apiKey ?? ''}` },
      signal: AbortSignal.timeout(this.options.timeoutMs ?? 60_000),
      body: JSON.stringify({
        model: this.model,
        temperature: 0,
        max_tokens: request.maxTokens ?? 4096,
        ...(request.jsonSchema || request.json ? { response_format: { type: 'json_object' } } : {}),
        messages: [
          { role: 'system', content: request.system },
          { role: 'user', content: request.prompt },
        ],
      }),
    });

    if (!response.ok) throw new Error(`LLM request failed with status ${response.status}`);
    const payload = (await response.json()) as {
      model?: string;
      choices?: { message?: { content?: string }; finish_reason?: string }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const choice = payload.choices?.[0];
    if (choice?.finish_reason === 'length') throw new LlmUnusableAnswerError('The model ran out of room before finishing.');
    const text = choice?.message?.content?.trim();
    if (!text) throw new LlmUnusableAnswerError('The model returned no text.');
    return {
      text,
      model: payload.model ?? this.model,
      inputTokens: payload.usage?.prompt_tokens ?? 0,
      outputTokens: payload.usage?.completion_tokens ?? 0,
    };
  }
}

// ---------------------------------------------------------------------------

/** `null` when no model is configured: callers use their heuristic instead. */
export function createLlmProvider(config: LlmConfig): LlmProvider | null {
  if (!config.apiKey) return null;
  if (config.provider === 'anthropic') {
    return new AnthropicLlmProvider(config.model, { apiKey: config.apiKey, baseUrl: config.baseUrl, timeoutMs: config.timeoutMs });
  }
  if (config.provider === 'openai') {
    return new OpenAiLlmProvider(config.model, { apiKey: config.apiKey, baseUrl: config.baseUrl, timeoutMs: config.timeoutMs });
  }
  return null;
}

/**
 * Parses a JSON answer. Structured output already returns bare JSON; the
 * fence-stripping covers providers that wrap it anyway.
 */
export function parseJsonAnswer(text: string): unknown {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const body = fenced?.[1] ?? trimmed;
  try {
    return JSON.parse(body);
  } catch {
    const start = body.indexOf('{');
    const end = body.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(body.slice(start, end + 1));
    throw new LlmUnusableAnswerError('The model did not return JSON.');
  }
}
