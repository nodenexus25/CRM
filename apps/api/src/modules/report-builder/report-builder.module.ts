import { Logger, Module, type OnModuleInit } from '@nestjs/common';

import { ReportsModule } from '@/modules/reports/reports.module';

import { ReportBuilderController, SavedReportsController } from './report-builder.controller';
import { ReportBuilderService } from './report-builder.service';
import { registryProblems } from './registry';
import { SavedReportsService } from './saved-reports.service';

@Module({
  imports: [ReportsModule],
  controllers: [ReportBuilderController, SavedReportsController],
  providers: [ReportBuilderService, SavedReportsService],
  exports: [ReportBuilderService, SavedReportsService],
})
export class ReportBuilderModule implements OnModuleInit {
  private readonly logger = new Logger(ReportBuilderModule.name);

  onModuleInit(): void {
    const problems = registryProblems();
    if (problems.length) this.logger.error(`Report builder registry mismatch: ${problems.join('; ')}`);
  }
}
