import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { AppConfig } from '@/config/configuration';

import { AiController } from './ai.controller';
import { AiService, EMBEDDING_PROVIDER, LLM_PROVIDER } from './ai.service';
import { createEmbeddingProvider } from './embedding-provider';
import { createLlmProvider } from './llm-provider';

/**
 * AI foundation (Phase 6 / Module 0). Global: matching, generation, search and
 * the résumé parser all run through `AiService`.
 */
@Global()
@Module({
  controllers: [AiController],
  providers: [
    {
      provide: LLM_PROVIDER,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppConfig, true>) => createLlmProvider(config.get('ai', { infer: true })),
    },
    {
      provide: EMBEDDING_PROVIDER,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppConfig, true>) => createEmbeddingProvider(config.get('ai', { infer: true }).embeddings),
    },
    AiService,
  ],
  exports: [AiService, LLM_PROVIDER, EMBEDDING_PROVIDER],
})
export class AiModule {}
