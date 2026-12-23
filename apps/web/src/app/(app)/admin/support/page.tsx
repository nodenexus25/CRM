import type { Metadata } from 'next';

import { SupportConsole } from '@/components/admin/support-console';

export const metadata: Metadata = { title: 'Support' };

export default function AdminSupportPage() {
  return <SupportConsole />;
}
