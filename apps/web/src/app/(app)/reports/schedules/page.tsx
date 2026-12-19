import type { Metadata } from 'next';

import { SchedulesList } from '@/components/reports/schedules-list';

export const metadata: Metadata = { title: 'Scheduled reports' };

export default function SchedulesPage() {
  return <SchedulesList />;
}
