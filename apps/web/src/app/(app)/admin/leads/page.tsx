import type { Metadata } from 'next';

import { LeadsConsole } from '@/components/admin/leads-console';

export const metadata: Metadata = { title: 'Leads' };

export default function AdminLeadsPage() {
  return <LeadsConsole />;
}
