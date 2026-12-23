import type { Metadata } from 'next';
import Link from 'next/link';

import { LinkButton } from '@/components/button';
import { CtaBand, PageHeader } from '@/components/page-header';
import { FEATURE_GROUPS } from '@/lib/features';
import { site } from '@/lib/site';

export const metadata: Metadata = {
  title: 'Features',
  description: 'Jobs, candidates, pipelines, client submissions, interviews, placements, GST invoices, reports and security: what the TalentFlow ATS does for a staffing agency.',
  alternates: { canonical: '/features/' },
};

export default function FeaturesPage() {
  return (
    <>
      <PageHeader
        eyebrow="Features"
        title="One workspace for the whole agency"
        intro="Recruiters, account managers and the owner work from the same records, each with the view and the permissions their role needs."
      >
        <LinkButton href={`${site.appUrl}/signup`} size="lg">
          Start free trial
        </LinkButton>
        <LinkButton href="/demo/" size="lg" variant="outline">
          Book a demo
        </LinkButton>
      </PageHeader>

      <nav aria-label="Feature sections" className="border-b border-border">
        <ul className="container flex gap-1 overflow-x-auto py-3">
          {FEATURE_GROUPS.map((group) => (
            <li key={group.id}>
              <Link href={`#${group.id}`} className="block whitespace-nowrap rounded-md px-3 py-1.5 text-sm text-muted-foreground hover:bg-accent hover:text-foreground">
                {group.title}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      {FEATURE_GROUPS.map((group, index) => (
        <section key={group.id} id={group.id} aria-labelledby={`${group.id}-title`} className={index % 2 ? 'scroll-mt-20 bg-muted/40' : 'scroll-mt-20'}>
          <div className="container py-16">
            <h2 id={`${group.id}-title`} className="text-2xl font-semibold tracking-tight">
              {group.title}
            </h2>
            <p className="mt-2 text-muted-foreground">{group.intro}</p>
            <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {group.items.map((feature) => (
                <div key={feature.title} className="rounded-xl border border-border bg-card p-6 shadow-card">
                  <feature.icon className="size-5 text-primary" aria-hidden="true" />
                  <h3 className="mt-3 font-semibold">{feature.title}</h3>
                  <p className="mt-2 text-sm text-muted-foreground">{feature.body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>
      ))}

      <CtaBand title="Plans include the features your desk needs" body="Starter covers the recruiting essentials; Growth and Pro add BD, reports, dashboards and commissions.">
        <LinkButton href="/pricing/" size="lg">
          Compare plans
        </LinkButton>
      </CtaBand>
    </>
  );
}
