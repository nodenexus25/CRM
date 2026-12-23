import type { Metadata } from 'next';

import { Mdx } from '@/components/mdx';
import { PageHeader } from '@/components/page-header';
import { changelog, formatDate } from '@/lib/content';
import { site } from '@/lib/site';

export const metadata: Metadata = {
  title: 'Changelog',
  description: `What is new in ${site.name}.`,
  alternates: { canonical: '/changelog/' },
};

export default function ChangelogPage() {
  const entries = changelog();
  return (
    <>
      <PageHeader eyebrow="Changelog" title="What’s new" intro={`Every release of ${site.name}, newest first.`} />
      <div className="container max-w-3xl py-16">
        <ol className="space-y-14">
          {entries.map((entry) => (
            <li key={entry.slug} id={entry.slug} className="scroll-mt-24 grid gap-4 md:grid-cols-[9rem_1fr]">
              <div className="text-sm text-muted-foreground">
                <time dateTime={entry.meta.date}>{formatDate(entry.meta.date)}</time>
                {entry.meta.version ? <p className="mt-1 font-mono text-xs">{entry.meta.version}</p> : null}
              </div>
              <article>
                <h2 className="text-xl font-semibold tracking-tight">{entry.meta.title}</h2>
                <Mdx source={entry.body} />
              </article>
            </li>
          ))}
        </ol>
      </div>
    </>
  );
}
