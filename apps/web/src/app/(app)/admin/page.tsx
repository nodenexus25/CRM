import type { Metadata } from 'next';

import { PlatformOverview } from '@/components/admin/platform-overview';

export const metadata: Metadata = { title: 'Platform overview' };

export default function AdminOverviewPage() {
  return <PlatformOverview />;
}
