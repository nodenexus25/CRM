import { ArrowRight } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';

import { CtaBand, PageHeader } from '@/components/page-header';
import { LinkButton } from '@/components/button';
import { COMPETITORS } from '@/lib/competitors';

export const metadata: Metadata = {
  title: 'Switch to TalentFlow',
  description: 'Move your agency to TalentFlow from spreadsheets, Zoho Recruit, Ceipal, Manatal, JobDiva or Bullhorn. Import presets map your old columns.',
  alternates: { canonical: '/switch/' },
};

export default function SwitchIndexPage() {
  return (
    <>
      <PageHeader
        eyebrow="Switch to TalentFlow"
        title="Bring your candidates, clients and jobs with you"
        intro="Export from your current system, upload the file, check the column mapping and import. Most agencies are working in TalentFlow the same afternoon."
      />
      <div className="container py-16">
        <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {COMPETITORS.map((entry) => (
            <li key={entry.slug}>
              <Link href={`/switch/${entry.slug}/`} className="group block h-full rounded-xl border border-border bg-card p-6 shadow-card hover:border-primary/40">
                <h2 className="font-semibold">From {entry.slug === 'spreadsheets' ? 'Excel or Google Sheets' : entry.name}</h2>
                <p className="mt-2 text-sm text-muted-foreground">{entry.whoMoves}</p>
                <span className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-primary">
                  How it works <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
      <CtaBand title="Rather we did it with you?" body="Book a call and tell us where your data lives today. We will plan the move with you.">
        <LinkButton href="/demo/?kind=MIGRATION" size="lg">
          Plan my move
        </LinkButton>
      </CtaBand>
    </>
  );
}
