import type { Metadata } from 'next';

import { FailedJobsList } from '@/components/admin/failed-jobs-list';

export const metadata: Metadata = { title: 'Failed jobs' };

export default function FailedJobsPage() {
  return <FailedJobsList />;
}
