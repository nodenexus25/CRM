import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { LinkButton } from '@/components/button';
import { DraftBanner } from '@/components/draft-banner';
import { CtaBand, PageHeader } from '@/components/page-header';
import { COMPETITORS, competitor } from '@/lib/competitors';
import { formatDate } from '@/lib/content';
import { site } from '@/lib/site';

export const dynamicParams = false;

export function generateStaticParams() {
  return COMPETITORS.filter((entry) => entry.compare).map((entry) => ({ slug: entry.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const entry = competitor((await params).slug);
  if (!entry) return {};
  return {
    title: `${site.name} vs ${entry.name}`,
    description: `${site.name} or ${entry.name} for your recruitment agency? Pricing, GST invoicing, data isolation and how the move works.`,
    alternates: { canonical: `/compare/${entry.slug}/` },
    // Unverified competitor rows are not published to search engines.
    robots: entry.reviewed ? undefined : { index: false, follow: true },
  };
}

export default async function ComparePage({ params }: { params: Promise<{ slug: string }> }) {
  const entry = competitor((await params).slug);
  if (!entry || !entry.compare) notFound();

  return (
    <>
      <PageHeader eyebrow="Compare" title={`${site.name} vs ${entry.name}`} intro={entry.whoMoves} />
      <div className="container max-w-5xl py-16">
        {entry.reviewed ? null : (
          <DraftBanner>
            <strong>Draft.</strong> The {entry.name} column summarises their public material and has not been checked against their current
            site yet. Verify each row before this page is published.
          </DraftBanner>
        )}
        <div className="mt-6 overflow-x-auto rounded-xl border border-border">
          <table className="w-full min-w-[36rem] text-sm">
            <caption className="sr-only">
              {site.name} compared with {entry.name}
            </caption>
            <thead className="bg-muted/60">
              <tr>
                <th scope="col" className="w-1/5 px-4 py-3 text-left font-medium">
                  &nbsp;
                </th>
                <th scope="col" className="px-4 py-3 text-left font-semibold text-primary">
                  {site.name}
                </th>
                <th scope="col" className="px-4 py-3 text-left font-semibold">
                  {entry.name}
                </th>
              </tr>
            </thead>
            <tbody>
              {entry.rows.map((row) => (
                <tr key={row.topic} className="border-t border-border align-top">
                  <th scope="row" className="px-4 py-3 text-left font-medium">
                    {row.topic}
                  </th>
                  <td className="px-4 py-3">{row.us}</td>
                  <td className="px-4 py-3 text-muted-foreground">{row.them}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-4 text-xs text-muted-foreground">
          {entry.name} is a trademark of its owner. Their details as we understood them on {formatDate(entry.checked)}; check their website for
          current plans and features. Spotted something out of date?{' '}
          <a href={`mailto:${site.salesEmail}`} className="underline underline-offset-4">
            Tell us
          </a>{' '}
          and we will correct it.
        </p>
      </div>
      <CtaBand title={`Moving from ${entry.name}?`} body={`The importer reads ${entry.name}'s export column names, so the mapping is done for you.`}>
        <LinkButton href={`/switch/${entry.slug}/`} size="lg">
          How the move works
        </LinkButton>
        <LinkButton href={`/demo/?kind=MIGRATION&from=${entry.slug}`} size="lg" variant="outline">
          Book a demo
        </LinkButton>
      </CtaBand>
    </>
  );
}
