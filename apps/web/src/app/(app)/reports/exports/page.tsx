import type { Metadata } from 'next';

import { ExportsList } from '@/components/reports/exports-list';

export const metadata: Metadata = { title: 'Exports' };

export default function ExportsPage() {
  return <ExportsList />;
}
