import { Module } from '@nestjs/common';

import { ApplicationsModule } from '@/modules/applications/applications.module';
import { AuthModule } from '@/modules/auth/auth.module';
import { CandidatesModule } from '@/modules/candidates/candidates.module';
import { ClientsModule } from '@/modules/clients/clients.module';
import { JobsModule } from '@/modules/jobs/jobs.module';

import { ApiKeysController, OpenApiDocsController } from './api-keys.controller';
import { ApiKeysService } from './api-keys.service';
import { ApiQuotaGuard } from './api-quota.guard';
import { OpenApiController } from './open-api.controller';

/**
 * Public REST API (Phase 6 / Module 4): personal API keys, the `/open`
 * resources and their OpenAPI document. Exports `ApiKeysService` for the
 * global `JwtAuthGuard`.
 */
@Module({
  imports: [AuthModule, CandidatesModule, JobsModule, ApplicationsModule, ClientsModule],
  controllers: [ApiKeysController, OpenApiDocsController, OpenApiController],
  providers: [ApiKeysService, ApiQuotaGuard],
  exports: [ApiKeysService],
})
export class OpenApiModule {}
