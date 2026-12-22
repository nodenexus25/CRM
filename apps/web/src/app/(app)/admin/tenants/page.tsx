import type { Metadata } from 'next';

import { TenantDirectory } from '@/components/admin/tenant-directory';

export const metadata: Metadata = { title: 'Workspaces' };

export default function AdminTenantsPage() {
  return <TenantDirectory />;
}
