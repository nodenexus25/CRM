import type { Metadata } from 'next';
import Link from 'next/link';

import { PageHeader } from '@/components/page-header';
import { formatDate, posts } from '@/lib/content';
import { site } from '@/lib/site';

export const metadata: Metadata = {
  title: 'Blog',
  description: `Notes on running a recruitment agency, from the ${site.name} team.`,
  alternates: { canonical: '/blog/' },
};

export default function BlogIndexPage() {
  const entries = posts();
  return (
    <>
      <PageHeader eyebrow="Blog" title="Notes from the desk" intro="Practical writing on running a recruitment agency: process, numbers, tools and the occasional product update." />
      <div className="container max-w-3xl py-16">
        {entries.length ? (
          <ul className="divide-y divide-border">
            {entries.map((entry) => (
              <li key={entry.slug} className="py-8 first:pt-0">
                <article>
                  <p className="text-xs text-muted-foreground">
                    <time dateTime={entry.meta.date}>{formatDate(entry.meta.date)}</time> · {entry.meta.author}
                  </p>
                  <h2 className="mt-2 text-xl font-semibold tracking-tight">
                    <Link href={`/blog/${entry.slug}/`} className="hover:text-primary">
                      {entry.meta.title}
                    </Link>
                  </h2>
                  <p className="mt-2 text-muted-foreground">{entry.meta.description}</p>
                </article>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">No posts yet.</p>
        )}
        <p className="mt-10 text-sm">
          <a href="/blog/feed.xml" className="text-primary hover:underline">
            RSS feed
          </a>
        </p>
      </div>
    </>
  );
}
