import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { DraftBanner } from '@/components/draft-banner';
import { Mdx } from '@/components/mdx';
import { formatDate, legalDoc, legalDocs } from '@/lib/content';

export const dynamicParams = false;

export function generateStaticParams() {
  return legalDocs().map((doc) => ({ slug: doc.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const doc = legalDoc((await params).slug);
  if (!doc) return {};
  return {
    title: doc.meta.title,
    description: doc.meta.description,
    alternates: { canonical: `/legal/${doc.slug}/` },
    // Templates are not indexed until a lawyer has reviewed them.
    robots: doc.meta.status === 'reviewed' ? undefined : { index: false, follow: true },
  };
}

export default async function LegalPage({ params }: { params: Promise<{ slug: string }> }) {
  const doc = legalDoc((await params).slug);
  if (!doc) notFound();
  return (
    <article className="container max-w-3xl py-16">
      <p className="text-sm">
        <Link href="/legal/" className="text-muted-foreground hover:text-foreground">
          ← Legal
        </Link>
      </p>
      <h1 className="mt-4 text-3xl font-semibold tracking-tight">{doc.meta.title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">Last updated {formatDate(doc.meta.updated)}</p>
      {doc.meta.status === 'draft' ? (
        <div className="mt-6">
          <DraftBanner>
            <strong>Template pending legal review.</strong> This document is a starting draft and is not yet in force. Bracketed items such as
            [Company legal name] must be completed and the whole text reviewed by a qualified lawyer before launch.
          </DraftBanner>
        </div>
      ) : null}
      <div className="mt-8">
        <Mdx source={doc.body} />
      </div>
    </article>
  );
}
