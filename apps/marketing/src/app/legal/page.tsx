import type { Metadata } from 'next';
import Link from 'next/link';

import { PageHeader } from '@/components/page-header';
import { formatDate, legalDocs } from '@/lib/content';

export const metadata: Metadata = {
  title: 'Legal',
  description: 'Terms, privacy, data processing, cookies and acceptable use.',
  alternates: { canonical: '/legal/' },
};

export default function LegalIndexPage() {
  return (
    <>
      <PageHeader eyebrow="Legal" title="Policies and agreements" />
      <div className="container max-w-3xl py-16">
        <ul className="divide-y divide-border rounded-xl border border-border">
          {legalDocs().map((doc) => (
            <li key={doc.slug} className="p-5">
              <Link href={`/legal/${doc.slug}/`} className="font-medium hover:text-primary">
                {doc.meta.title}
              </Link>
              <p className="mt-1 text-sm text-muted-foreground">{doc.meta.description}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Updated {formatDate(doc.meta.updated)}
                {doc.meta.status === 'draft' ? ' · draft, pending legal review' : ''}
              </p>
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}
