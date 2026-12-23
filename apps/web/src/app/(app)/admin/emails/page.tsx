import type { Metadata } from 'next';

import { EmailsConsole } from '@/components/admin/emails-console';

export const metadata: Metadata = { title: 'Emails' };

export default function AdminEmailsPage() {
  return <EmailsConsole />;
}
