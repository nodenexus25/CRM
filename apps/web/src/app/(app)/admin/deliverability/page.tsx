import type { Metadata } from 'next';

import { DeliverabilityReportView } from '@/components/admin/deliverability-report';

export const metadata: Metadata = { title: 'Deliverability' };

export default function AdminDeliverabilityPage() {
  return <DeliverabilityReportView />;
}
