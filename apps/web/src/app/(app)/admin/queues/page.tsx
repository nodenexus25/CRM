import type { Metadata } from 'next';

import { QueueConsole } from '@/components/admin/queue-console';

export const metadata: Metadata = { title: 'Queues' };

export default function AdminQueuesPage() {
  return <QueueConsole />;
}
