import type { Metadata } from 'next';
import { Suspense } from 'react';

import { getStandardReport } from '@talentflow/types';

import { ReportView } from '@/components/reports/report-view';
import { Skeleton } from '@/components/ui/skeleton';

interface ReportPageProps {
  params: Promise<{ key: string }>;
}

export async function generateMetadata({ params }: ReportPageProps): Promise<Metadata> {
  const { key } = await params;
  return { title: getStandardReport(key)?.name ?? 'Report' };
}

export default async function ReportPage({ params }: ReportPageProps) {
  const { key } = await params;
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full" />}>
      <ReportView reportKey={key} />
    </Suspense>
  );
}
