import type { Metadata } from 'next';
import { Suspense } from 'react';

import { ReportBuilder } from '@/components/reports/report-builder';

export const metadata: Metadata = { title: 'Report builder' };

export default function ReportBuilderPage() {
  return (
    <Suspense>
      <ReportBuilder />
    </Suspense>
  );
}
