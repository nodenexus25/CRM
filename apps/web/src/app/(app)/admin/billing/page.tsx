import type { Metadata } from 'next';

import { BillingConsole } from '@/components/admin/billing-console';

export const metadata: Metadata = { title: 'Webhooks & drift' };

export default function AdminBillingPage() {
  return <BillingConsole />;
}
