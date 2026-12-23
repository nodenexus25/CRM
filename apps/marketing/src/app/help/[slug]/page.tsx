import { articlesInCategory, helpCategory, HELP_ARTICLES } from '@talentflow/help';
import { loadHelpArticle } from '@talentflow/help/server';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { JsonLd } from '@/components/json-ld';
import { Mdx } from '@/components/mdx';
import { formatDate } from '@/lib/content';
import { absolute, OG_IMAGE, site } from '@/lib/site';

export const dynamicParams = false;

export function generateStaticParams() {
  return HELP_ARTICLES.map((article) => ({ slug: article.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const article = loadHelpArticle((await params).slug);
  if (!article) return {};
  return {
    title: `${article.title} · Help`,
    description: article.summary,
    alternates: { canonical: `/help/${article.slug}/` },
    openGraph: { type: 'article', title: article.title, description: article.summary, images: [OG_IMAGE] },
  };
}

export default async function HelpArticlePage({ params }: { params: Promise<{ slug: string }> }) {
  const article = loadHelpArticle((await params).slug);
  if (!article) notFound();
  const category = helpCategory(article.category);
  const related = articlesInCategory(article.category).filter((entry) => entry.slug !== article.slug);

  return (
    <div className="container grid max-w-5xl gap-12 py-16 lg:grid-cols-[1fr_16rem]">
      <JsonLd
        data={{
          '@context': 'https://schema.org',
          '@graph': [
            {
              '@type': 'TechArticle',
              headline: article.title,
              description: article.summary,
              dateModified: article.updated,
              publisher: { '@type': 'Organization', name: site.name, logo: absolute('/icon.svg') },
              mainEntityOfPage: absolute(`/help/${article.slug}/`),
            },
            {
              '@type': 'BreadcrumbList',
              itemListElement: [
                { '@type': 'ListItem', position: 1, name: 'Help centre', item: absolute('/help/') },
                { '@type': 'ListItem', position: 2, name: article.title, item: absolute(`/help/${article.slug}/`) },
              ],
            },
          ],
        }}
      />
      <article>
        <nav aria-label="Breadcrumb" className="text-sm text-muted-foreground">
          <Link href="/help/" className="hover:text-foreground">
            Help centre
          </Link>{' '}
          / <span>{category.title}</span>
        </nav>
        <h1 className="mt-4 text-balance text-3xl font-semibold tracking-tight sm:text-4xl">{article.title}</h1>
        <p className="mt-3 text-lg text-muted-foreground">{article.summary}</p>
        <p className="mt-2 text-xs text-muted-foreground">
          Updated <time dateTime={article.updated}>{formatDate(article.updated)}</time>
        </p>
        <div className="mt-10">
          <Mdx source={article.body} variant="help" />
        </div>
        <div className="mt-16 rounded-2xl border border-border bg-muted/40 p-6">
          <p className="font-semibold">Did this answer your question?</p>
          <p className="mt-1 text-sm text-muted-foreground">
            If not, use <strong>Help → Contact support</strong> in the app, or email{' '}
            <a className="text-primary hover:underline" href={`mailto:${site.supportEmail}`}>
              {site.supportEmail}
            </a>
            .
          </p>
        </div>
      </article>
      <aside aria-label={`More in ${category.title}`} className="lg:pt-10">
        <p className="text-sm font-semibold">More in {category.title}</p>
        <ul className="mt-3 space-y-2">
          {related.map((entry) => (
            <li key={entry.slug}>
              <Link href={`/help/${entry.slug}/`} className="text-sm text-muted-foreground hover:text-foreground">
                {entry.title}
              </Link>
            </li>
          ))}
        </ul>
      </aside>
    </div>
  );
}
