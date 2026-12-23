import { HelpIndex } from '@/components/help/help-index';
import { PageHeader } from '@/components/shell/page-header';

export const metadata = { title: 'Help centre' };

export default function HelpPage() {
  return (
    <div className="space-y-6">
      <PageHeader title="Help centre" description="Short guides to everything in TalentFlow. Can’t find it? Help → Contact support." />
      <HelpIndex />
    </div>
  );
}
