import type { Metadata } from 'next';

import { TenantDetailView } from '@/components/admin/tenant-detail';

export const metadata: Metadata = { title: 'Workspace' };

export default async function AdminTenantPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <TenantDetailView tenantId={id} />;
}
