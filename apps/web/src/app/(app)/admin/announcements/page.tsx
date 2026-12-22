import type { Metadata } from 'next';

import { AnnouncementsConsole } from '@/components/admin/announcements-console';

export const metadata: Metadata = { title: 'Announcements' };

export default function AdminAnnouncementsPage() {
  return <AnnouncementsConsole />;
}
