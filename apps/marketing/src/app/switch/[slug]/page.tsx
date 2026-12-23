import { CheckCircle2 } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { LinkButton } from '@/components/button';
import { JsonLd } from '@/components/json-ld';
import { CtaBand, PageHeader } from '@/components/page-header';
import { COMPETITORS, competitor, exportSteps, fromLabel } from '@/lib/competitors';
import { absolute, site } from '@/lib/site';

export const dynamicParams = false;

export function generateStaticParams() {
  return COMPETITORS.map((entry) => ({ slug: entry.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const entry = competitor((await params).slug);
  if (!entry) return {};
  const from = fromLabel(entry);
  return {
    title: `Switch from ${from}`,
    description: `Move your recruitment agency from ${from} to ${site.name}: export, import with a preset that knows ${from}'s columns, and keep working the same day.`,
    alternates: { canonical: `/switch/${entry.slug}/` },
  };
}

const WHAT_MOVES = ['Candidates, with skills, tags and source', 'Clients, and contacts linked to them', 'Jobs with openings and status'];

export default async function SwitchPage({ params }: { params: Promise<{ slug: string }> }) {
  const entry = competitor((await params).slug);
  if (!entry) notFound();
  const from = fromLabel(entry);
  const steps = exportSteps(entry);

  return (
    <>
      <JsonLd
        data={{
          '@context': 'https://schema.org',
          '@type': 'HowTo',
          name: `Move from ${from} to ${site.name}`,
          url: absolute(`/switch/${entry.slug}/`),
          step: [
            ...steps.map((text, index) => ({ '@type': 'HowToStep', position: index + 1, text })),
            { '@type': 'HowToStep', position: steps.length + 1, text: `In ${site.name}, open Settings → Import, choose the ${from} preset and upload the file.` },
          ],
        }}
      />
      <PageHeader
        eyebrow={`Switch from ${from}`}
        title={entry.slug === 'spreadsheets' ? 'Off the spreadsheet, without retyping a thing' : `Moving from ${entry.name} to ${site.name}`}
        intro={entry.whoMoves}
      >
        <LinkButton href={`${site.appUrl}/signup`} size="lg">
          Start free trial
        </LinkButton>
        <LinkButton href={`/demo/?kind=MIGRATION&from=${entry.slug}`} size="lg" variant="outline">
          Plan the move with us
        </LinkButton>
      </PageHeader>

      <div className="container grid gap-12 py-16 lg:grid-cols-[1.3fr_1fr]">
        <section aria-labelledby="steps">
          <h2 id="steps" className="text-2xl font-semibold tracking-tight">
            How the move works
          </h2>
          <ol className="mt-6 space-y-4">
            {[...steps, `In ${site.name}, open Settings → Import and choose the “${entry.slug === 'spreadsheets' ? 'Excel / Google Sheets' : entry.name}” preset.`, 'Check the column mapping (the preset fills it in), preview the rows and import. Rows that match an existing record on email, phone or LinkedIn URL are skipped or update it, as you choose.'].map(
              (step, index) => (
                <li key={step} className="flex gap-4">
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-sm font-semibold text-primary">{index + 1}</span>
                  <p className="pt-0.5 text-sm">{step}</p>
                </li>
              ),
            )}
          </ol>
          {entry.compare ? (
            <p className="mt-8 text-sm">
              Weighing it up first?{' '}
              <Link href={`/compare/${entry.slug}/`} className="font-medium text-primary hover:underline">
                {site.name} vs {entry.name}
              </Link>
            </p>
          ) : null}
        </section>
        <aside className="rounded-2xl border border-border bg-muted/40 p-6">
          <h2 className="font-semibold">What comes across</h2>
          <ul className="mt-4 space-y-3 text-sm">
            {WHAT_MOVES.map((item) => (
              <li key={item} className="flex items-start gap-2.5">
                <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
                {item}
              </li>
            ))}
          </ul>
          <p className="mt-6 text-xs text-muted-foreground">
            Every import shows a validated preview first, and a report of what was created, updated and skipped afterwards.
          </p>
        </aside>
      </div>

      <CtaBand title="Try it with your own export" body="Start a trial, upload your file and see your data in the pipeline before you decide.">
        <LinkButton href={`${site.appUrl}/signup`} size="lg">
          Start free trial
        </LinkButton>
      </CtaBand>
    </>
  );
}
