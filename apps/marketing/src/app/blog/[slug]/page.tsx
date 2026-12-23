import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { LinkButton } from '@/components/button';
import { JsonLd } from '@/components/json-ld';
import { Mdx } from '@/components/mdx';
import { formatDate, post, posts } from '@/lib/content';
import { absolute, OG_IMAGE, site } from '@/lib/site';

export const dynamicParams = false;

export function generateStaticParams() {
  return posts().map((entry) => ({ slug: entry.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const entry = post((await params).slug);
  if (!entry) return {};
  return {
    title: entry.meta.title,
    description: entry.meta.description,
    alternates: { canonical: `/blog/${entry.slug}/` },
    openGraph: { type: 'article', title: entry.meta.title, description: entry.meta.description, publishedTime: entry.meta.date, authors: [entry.meta.author], images: [OG_IMAGE] },
  };
}

export default async function BlogPostPage({ params }: { params: Promise<{ slug: string }> }) {
  const entry = post((await params).slug);
  if (!entry) notFound();
  return (
    <article className="container max-w-3xl py-16">
      <JsonLd
        data={{
          '@context': 'https://schema.org',
          '@type': 'BlogPosting',
          headline: entry.meta.title,
          description: entry.meta.description,
          datePublished: entry.meta.date,
          author: { '@type': 'Person', name: entry.meta.author },
          publisher: { '@type': 'Organization', name: site.name, logo: absolute('/icon.svg') },
          mainEntityOfPage: absolute(`/blog/${entry.slug}/`),
        }}
      />
      <p className="text-sm">
        <Link href="/blog/" className="text-muted-foreground hover:text-foreground">
          ← Blog
        </Link>
      </p>
      <h1 className="mt-4 text-balance text-3xl font-semibold tracking-tight sm:text-4xl">{entry.meta.title}</h1>
      <p className="mt-3 text-sm text-muted-foreground">
        <time dateTime={entry.meta.date}>{formatDate(entry.meta.date)}</time> · {entry.meta.author}
      </p>
      <div className="mt-10">
        <Mdx source={entry.body} />
      </div>
      <div className="mt-16 rounded-2xl border border-border bg-muted/40 p-6">
        <p className="font-semibold">Run your desk on {site.name}</p>
        <p className="mt-1 text-sm text-muted-foreground">Jobs, candidates, submissions, placements and GST invoices in one workspace.</p>
        <LinkButton href={`${site.appUrl}/signup`} className="mt-4">
          Start free trial
        </LinkButton>
      </div>
    </article>
  );
}
