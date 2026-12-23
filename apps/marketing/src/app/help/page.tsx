import { articlesInCategory, HELP_ARTICLES, HELP_CATEGORIES } from '@talentflow/help';
import type { Metadata } from 'next';
import Link from 'next/link';

import { HelpSearch } from '@/components/help-search';
import { PageHeader } from '@/components/page-header';
import { site } from '@/lib/site';

export const metadata: Metadata = {
  title: 'Help centre',
  description: `Guides to every part of ${site.name}: setting up, recruiting, clients, reports, billing and security.`,
  alternates: { canonical: '/help/' },
};

export default function HelpIndexPage() {
  return (
    <>
      <PageHeader eyebrow="Help centre" title="How can we help?" intro={`${HELP_ARTICLES.length} short guides to everything in ${site.name}.`}>
        <HelpSearch />
      </PageHeader>
      <div className="container grid gap-10 py-16 md:grid-cols-2 lg:grid-cols-3">
        {HELP_CATEGORIES.map((category) => (
          <section key={category.id} aria-labelledby={`cat-${category.id}`}>
            <h2 id={`cat-${category.id}`} className="text-lg font-semibold">
              {category.title}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">{category.description}</p>
            <ul className="mt-4 space-y-2">
              {articlesInCategory(category.id).map((article) => (
                <li key={article.slug}>
                  <Link href={`/help/${article.slug}/`} className="text-sm font-medium text-primary hover:underline">
                    {article.title}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <section className="container pb-20">
        <div className="rounded-2xl border border-border bg-muted/40 p-6 text-center">
          <p className="font-semibold">Still stuck?</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Signed in? Use <strong>Help → Contact support</strong> in the app. Otherwise email{' '}
            <a className="text-primary hover:underline" href={`mailto:${site.supportEmail}`}>
              {site.supportEmail}
            </a>
            . We reply within one business day.
          </p>
        </div>
      </section>
    </>
  );
}
