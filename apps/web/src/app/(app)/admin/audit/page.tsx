import type { Metadata } from 'next';

import { PlatformAuditLog } from '@/components/admin/platform-audit-log';

export const metadata: Metadata = { title: 'Platform audit log' };

export default function AdminAuditPage() {
  return <PlatformAuditLog />;
}
