import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AI_CREDIT_COSTS,
  buildPaginationMeta,
  type AiFeature,
  type AiMode,
  type AiProvenance,
  type AiProviderName,
  type AiRequestItem,
  type AiRequestQuery,
  type AiStatusView,
  type Paginated,
} from '@talentflow/types';

import { requestContext } from '@/common/request-context';
import { ForbiddenError, PlanLimitReachedError } from '@/common/errors/domain-errors';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { EntitlementService } from '@/modules/entitlements/entitlement.service';
import { UsageService } from '@/modules/entitlements/usage.service';

import type { EmbeddingProvider } from './embedding-provider';
import type { LlmProvider } from './llm-provider';

export const LLM_PROVIDER = Symbol('LLM_PROVIDER');
export const EMBEDDING_PROVIDER = Symbol('EMBEDDING_PROVIDER');

export interface AiModelOutcome<T> {
  data: T;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
}

export interface AiRunOptions<T> {
  tenantId: string;
  feature: AiFeature;
  entityType?: string;
  entityId?: string;
  /** What the model step needs. `embeddings` counts as a model only when it is external. */
  uses?: 'llm' | 'embeddings';
  /** The model step; omit for features that only have a heuristic today. */
  model?: (providers: { llm: LlmProvider; embeddings: EmbeddingProvider }) => Promise<AiModelOutcome<T>>;
  /** Offline answer: no model configured, credits used up, or the model failed. */
  heuristic: () => Promise<T>;
  /** Overrides `AI_CREDIT_COSTS[feature]`. */
  credits?: number;
}

export interface AiResult<T> {
  data: T;
  provenance: AiProvenance;
}

const userSelect = { id: true, firstName: true, lastName: true } as const;

/**
 * Runs every AI feature (Phase 6 / Module 0).
 *
 * 1. The workspace must have AI on (Settings → AI) and the platform must not
 *    have it off (`LLM_PROVIDER=none`); otherwise 403.
 * 2. With a model available and credits left, the model answers and the
 *    credits are recorded (idempotently, keyed by the request row).
 * 3. Otherwise, or when the model fails, the heuristic answers for free and
 *    the provenance says why. A feature never fails because a model did.
 * 4. Every call writes one `ai_requests` row.
 */
@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);
  private readonly platformOff: boolean;

  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementService,
    private readonly usage: UsageService,
    @Inject(LLM_PROVIDER) private readonly llmProvider: LlmProvider | null,
    @Inject(EMBEDDING_PROVIDER) private readonly embeddingProvider: EmbeddingProvider,
    @Optional() config?: ConfigService<AppConfig, true>,
  ) {
    this.platformOff = config?.get('ai', { infer: true })?.provider === 'none';
  }

  get llm(): LlmProvider | null {
    return this.platformOff ? null : this.llmProvider;
  }

  get embeddings(): EmbeddingProvider {
    return this.embeddingProvider;
  }

  get providerName(): AiProviderName {
    return this.llm?.name ?? 'heuristic';
  }

  async isEnabled(tenantId: string): Promise<boolean> {
    if (this.platformOff) return false;
    return this.workspaceSwitch(tenantId);
  }

  async assertEnabled(tenantId: string): Promise<void> {
    if (await this.isEnabled(tenantId)) return;
    throw new ForbiddenError(
      this.platformOff
        ? 'AI features are not available on this installation.'
        : 'AI features are turned off for this workspace. An admin can turn them on in Settings → AI.',
    );
  }

  async run<T>(options: AiRunOptions<T>): Promise<AiResult<T>> {
    await this.assertEnabled(options.tenantId);
    const startedAt = Date.now();
    const uses = options.uses ?? 'llm';
    const modelAvailable = Boolean(options.model) && (uses === 'llm' ? Boolean(this.llm) : this.embeddings.external);
    const cost = options.credits ?? AI_CREDIT_COSTS[options.feature];

    let notice: AiProvenance['notice'] = null;
    if (modelAvailable && cost > 0) {
      try {
        await this.entitlements.assertWithinLimit(options.tenantId, 'aiCreditsPerMonth', cost);
      } catch (error) {
        if (!(error instanceof PlanLimitReachedError)) throw error;
        notice = 'credits_exhausted';
      }
    }

    const provider = uses === 'llm' ? this.providerName : this.embeddings.external ? this.embeddings.name : 'heuristic';
    if (modelAvailable && !notice && options.model) {
      try {
        const outcome = await options.model({ llm: this.llm as LlmProvider, embeddings: this.embeddings });
        const row = await this.log(options, {
          mode: 'ai',
          provider,
          model: outcome.model ?? (uses === 'llm' ? this.llm?.model : this.embeddings.model) ?? null,
          status: 'ok',
          credits: cost,
          inputTokens: outcome.inputTokens ?? 0,
          outputTokens: outcome.outputTokens ?? 0,
          latencyMs: Date.now() - startedAt,
        });
        if (cost > 0) {
          await this.usage.record({
            tenantId: options.tenantId,
            key: 'aiCreditsPerMonth',
            quantity: cost,
            idempotencyKey: `ai:${row.id}`,
            metadata: { feature: options.feature },
          });
        }
        return {
          data: outcome.data,
          provenance: { mode: 'ai', provider: provider as AiProviderName, model: row.model, credits: cost, requestId: row.id, notice: null },
        };
      } catch (error) {
        notice = 'model_failed';
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(`AI ${options.feature} failed for ${options.tenantId}; using the heuristic: ${message}`);
        const data = await options.heuristic();
        const row = await this.log(options, {
          mode: 'heuristic',
          provider,
          model: null,
          status: 'error',
          error: message.slice(0, 500),
          credits: 0,
          latencyMs: Date.now() - startedAt,
        });
        return { data, provenance: { mode: 'heuristic', provider: 'heuristic', model: null, credits: 0, requestId: row.id, notice } };
      }
    }

    const data = await options.heuristic();
    const row = await this.log(options, {
      mode: 'heuristic',
      provider: 'heuristic',
      model: null,
      status: 'ok',
      credits: 0,
      latencyMs: Date.now() - startedAt,
    });
    return { data, provenance: { mode: 'heuristic', provider: 'heuristic', model: null, credits: 0, requestId: row.id, notice } };
  }

  async status(tenantId: string): Promise<AiStatusView> {
    const [workspaceEnabled, used, limit] = await Promise.all([
      this.workspaceSwitch(tenantId),
      this.entitlements.usage(tenantId, 'aiCreditsPerMonth'),
      this.entitlements.limit(tenantId, 'aiCreditsPerMonth'),
    ]);
    return {
      enabled: workspaceEnabled && !this.platformOff,
      workspaceEnabled,
      provider: this.providerName,
      model: this.llm?.model ?? null,
      embeddings: { provider: this.embeddings.name, model: this.embeddings.model },
      credits: { used, limit },
      costs: AI_CREDIT_COSTS,
    };
  }

  async listRequests(query: AiRequestQuery): Promise<Paginated<AiRequestItem>> {
    const where = query.feature ? { feature: query.feature } : {};
    const [total, rows] = await Promise.all([
      this.prisma.client.aiRequest.count({ where }),
      this.prisma.client.aiRequest.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: { user: { select: userSelect } },
      }),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        feature: row.feature as AiFeature,
        mode: row.mode as AiMode,
        provider: row.provider,
        model: row.model,
        status: row.status === 'error' ? 'error' : 'ok',
        credits: row.credits,
        inputTokens: row.inputTokens,
        outputTokens: row.outputTokens,
        latencyMs: row.latencyMs,
        error: row.error,
        entityType: row.entityType,
        entityId: row.entityId,
        user: row.user ? { id: row.user.id, name: `${row.user.firstName} ${row.user.lastName}`.trim() } : null,
        createdAt: row.createdAt.toISOString(),
      })),
      meta: buildPaginationMeta(total, query.page, query.pageSize),
    };
  }

  // ---------------------------------------------------------------------------

  private async workspaceSwitch(tenantId: string): Promise<boolean> {
    const tenant = await requestContext.runInTenant(tenantId, () =>
      this.prisma.client.tenant.findFirst({ where: { id: tenantId }, select: { settings: true } }),
    );
    return ((tenant?.settings ?? {}) as { aiEnabled?: unknown }).aiEnabled !== false;
  }

  private log(
    options: AiRunOptions<unknown>,
    row: {
      mode: AiMode;
      provider: string;
      model: string | null;
      status: 'ok' | 'error';
      error?: string;
      credits: number;
      inputTokens?: number;
      outputTokens?: number;
      latencyMs: number;
    },
  ): Promise<{ id: string; model: string | null }> {
    const userId = requestContext.get()?.userId ?? null;
    return requestContext.runInTenant(options.tenantId, () =>
      this.prisma.client.aiRequest.create({
        data: {
          tenantId: options.tenantId,
          userId,
          feature: options.feature,
          entityType: options.entityType ?? null,
          entityId: options.entityId ?? null,
          ...row,
          error: row.error ?? null,
        },
        select: { id: true, model: true },
      }),
    );
  }
}
