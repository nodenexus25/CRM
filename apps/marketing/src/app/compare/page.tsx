import { ArrowRight } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';

import { PageHeader } from '@/components/page-header';
import { COMPETITORS } from '@/lib/competitors';
import { site } from '@/lib/site';

export const metadata: Metadata = {
  title: 'Compare',
  description: `How ${site.name} compares with other ATS and recruitment CRMs agencies use.`,
  alternates: { canonical: '/compare/' },
};

export default function CompareIndexPage() {
  const vendors = COMPETITORS.filter((entry) => entry.compare);
  return (
    <>
      <PageHeader eyebrow="Compare" title={`${site.name} and the alternatives`} intro="An honest side-by-side on the things agencies ask us about most: price, GST invoicing, isolation and the move itself." />
      <div className="container py-16">
        <ul className="grid gap-5 sm:grid-cols-2">
          {vendors.map((entry) => (
            <li key={entry.slug}>
              <Link href={`/compare/${entry.slug}/`} className="group flex items-center justify-between rounded-xl border border-border bg-card p-6 shadow-card hover:border-primary/40">
                <span className="font-semibold">
                  {site.name} vs {entry.name}
                </span>
                <ArrowRight className="size-4 text-primary transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}
