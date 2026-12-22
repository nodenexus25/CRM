import type { Metadata } from 'next';

import { MaintenanceConsole } from '@/components/admin/maintenance-console';

export const metadata: Metadata = { title: 'Maintenance' };

export default function AdminMaintenancePage() {
  return <MaintenanceConsole />;
}
