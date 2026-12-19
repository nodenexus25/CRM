import type { Metadata } from 'next';

import { ReportLibrary } from '@/components/reports/report-library';

export const metadata: Metadata = { title: 'Reports' };

export default function ReportsPage() {
  return <ReportLibrary />;
}
