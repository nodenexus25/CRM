import { articlesInCategory, helpCategory, HELP_ARTICLES } from '@talentflow/help';
import { loadHelpArticle } from '@talentflow/help/server';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { HelpArticleFooter } from '@/components/help/help-article-footer';
import { HelpMdx } from '@/components/help/help-mdx';
import { PageHeader } from '@/components/shell/page-header';

/** Every article is rendered at build time; an unknown slug is a 404. */
export const dynamicParams = false;

export function generateStaticParams() {
  return HELP_ARTICLES.map((article) => ({ slug: article.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const article = loadHelpArticle((await params).slug);
  return { title: article ? `${article.title} · Help` : 'Help' };
}

export default async function HelpArticlePage({ params }: { params: Promise<{ slug: string }> }) {
  const article = loadHelpArticle((await params).slug);
  if (!article) notFound();
  const category = helpCategory(article.category);
  const related = articlesInCategory(article.category).filter((entry) => entry.slug !== article.slug);

  return (
    <div className="grid gap-10 lg:grid-cols-[minmax(0,48rem)_14rem]">
      <article className="min-w-0 space-y-6">
        <PageHeader
          title={article.title}
          description={article.summary}
          breadcrumbs={[{ label: 'Help centre', href: '/help' }, { label: category.title }]}
        />
        <HelpMdx source={article.body} />
        <HelpArticleFooter slug={article.slug} />
      </article>
      <aside aria-label={`More in ${category.title}`} className="space-y-2 lg:pt-16">
        <p className="text-sm font-semibold">More in {category.title}</p>
        <ul className="space-y-1.5">
          {related.map((entry) => (
            <li key={entry.slug}>
              <Link href={`/help/${entry.slug}`} className="text-sm text-muted-foreground hover:text-foreground">
                {entry.title}
              </Link>
            </li>
          ))}
        </ul>
      </aside>
    </div>
  );
}
