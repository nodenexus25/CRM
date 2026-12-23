import { ArrowRight, CheckCircle2 } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';

import { LinkButton } from '@/components/button';
import { JsonLd } from '@/components/json-ld';
import { CtaBand } from '@/components/page-header';
import { COMPETITORS } from '@/lib/competitors';
import { HOME_FEATURES } from '@/lib/features';
import { loadCatalog, money, monthly, priceFor } from '@/lib/plans';
import { site } from '@/lib/site';

export const metadata: Metadata = {
  title: { absolute: `${site.name}: ${site.tagline}` },
  alternates: { canonical: '/' },
};

const STEPS = [
  { title: 'Sign up', body: 'Your workspace, role templates and a pipeline for your kind of desk, in about a minute.' },
  { title: 'Bring your data', body: 'Upload the export from your spreadsheet or old ATS. Presets map the columns for you.' },
  { title: 'Work the desk', body: 'Invite recruiters, open jobs and send your first shortlist the same day.' },
];

export default async function HomePage() {
  const { catalog } = await loadCatalog();
  const starter = catalog.plans[0];
  const from = starter ? priceFor(starter, 'INR', 'month') : undefined;

  return (
    <>
      <JsonLd
        data={{
          '@context': 'https://schema.org',
          '@type': 'SoftwareApplication',
          name: site.name,
          applicationCategory: 'BusinessApplication',
          operatingSystem: 'Web',
          description: site.description,
          url: site.url,
          offers: catalog.plans.flatMap((plan) =>
            plan.prices
              .filter((price) => price.interval === 'month')
              .map((price) => ({ '@type': 'Offer', name: plan.name, price: (price.baseMinor / 100).toFixed(2), priceCurrency: price.currency })),
          ),
        }}
      />

      <section className="relative overflow-hidden border-b border-border">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(60rem_30rem_at_50%_-10%,hsl(var(--primary)/0.14),transparent)]"
        />
        <div className="container relative flex flex-col items-center gap-6 py-24 text-center md:py-32">
          <p className="rounded-full border border-primary/20 bg-primary/5 px-3 py-1 text-xs font-medium text-primary">Built for staffing and recruitment agencies</p>
          <h1 className="max-w-4xl text-balance text-4xl font-semibold tracking-tight sm:text-5xl md:text-6xl">
            Your whole recruiting desk, <span className="text-primary">from requirement to invoice</span>
          </h1>
          <p className="max-w-2xl text-pretty text-lg text-muted-foreground">
            {site.name} is the ATS and recruitment CRM that keeps jobs, candidates, client submissions, placements and GST invoices in one
            workspace, so your recruiters stop copying between tools and start closing roles.
          </p>
          <div className="flex flex-col items-center gap-3 sm:flex-row">
            <LinkButton href={`${site.appUrl}/signup`} size="lg">
              Start your 14-day trial
              <ArrowRight aria-hidden="true" />
            </LinkButton>
            <LinkButton href="/demo/" size="lg" variant="outline">
              Book a demo
            </LinkButton>
          </div>
          <p className="text-xs text-muted-foreground">
            No card needed.{from ? ` Plans from ${money(monthly(from).base, 'INR')} a month, ${from.includedSeats} seats included.` : ''}
          </p>
        </div>
      </section>

      <section className="container py-20" aria-labelledby="home-features">
        <div className="mb-12 max-w-2xl">
          <h2 id="home-features" className="text-3xl font-semibold tracking-tight">
            Everything the desk touches
          </h2>
          <p className="mt-3 text-muted-foreground">Not a contact database with a pipeline bolted on: each part of an agency’s day has its own place.</p>
        </div>
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {HOME_FEATURES.map((feature) => (
            <div key={feature.title} className="rounded-xl border border-border bg-card p-6 shadow-card">
              <span className="flex size-10 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <feature.icon className="size-5" aria-hidden="true" />
              </span>
              <h3 className="mt-4 font-semibold">{feature.title}</h3>
              <p className="mt-2 text-sm text-muted-foreground">{feature.body}</p>
            </div>
          ))}
        </div>
        <div className="mt-8">
          <Link href="/features/" className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline">
            See every feature <ArrowRight className="size-4" aria-hidden="true" />
          </Link>
        </div>
      </section>

      <section className="border-y border-border bg-muted/40">
        <div className="container grid gap-12 py-20 lg:grid-cols-2 lg:items-center">
          <div>
            <h2 className="text-3xl font-semibold tracking-tight">Priced for agencies in India, and everywhere else</h2>
            <p className="mt-4 text-muted-foreground">
              Pay in rupees or dollars, by card, UPI or netbanking. Every INR invoice is a proper GST tax invoice with your GSTIN on it.
            </p>
            <ul className="mt-6 space-y-3">
              {[
                'Seats included in every plan, then a simple per-seat price',
                'Two months free when you pay yearly',
                'Change or cancel any time from Billing; no annual lock-in on monthly plans',
                'Your data stays exportable, on every plan',
              ].map((item) => (
                <li key={item} className="flex items-start gap-2.5 text-sm">
                  <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
            <LinkButton href="/pricing/" variant="outline" className="mt-8">
              See pricing
            </LinkButton>
          </div>
          <ol className="space-y-4">
            {STEPS.map((step, index) => (
              <li key={step.title} className="flex gap-4 rounded-xl border border-border bg-card p-5 shadow-card">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-foreground">
                  {index + 1}
                </span>
                <div>
                  <h3 className="font-semibold">{step.title}</h3>
                  <p className="mt-1 text-sm text-muted-foreground">{step.body}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="container py-20" aria-labelledby="home-switch">
        <h2 id="home-switch" className="text-2xl font-semibold tracking-tight">
          Moving from another system?
        </h2>
        <p className="mt-2 max-w-2xl text-muted-foreground">The import knows the export format of the tools agencies leave most often. Pick yours:</p>
        <ul className="mt-6 flex flex-wrap gap-2">
          {COMPETITORS.map((entry) => (
            <li key={entry.slug}>
              <Link href={`/switch/${entry.slug}/`} className="inline-flex rounded-full border border-border bg-card px-4 py-2 text-sm hover:border-primary/40 hover:text-primary">
                {entry.slug === 'spreadsheets' ? 'Excel / Google Sheets' : entry.name}
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <CtaBand title="See it with a real job of yours" body="Book 30 minutes. Bring a requirement you are working on and we will set it up live, end to end.">
        <LinkButton href="/demo/" size="lg">
          Book a demo
        </LinkButton>
        <LinkButton href={`${site.appUrl}/signup`} size="lg" variant="outline">
          Start free trial
        </LinkButton>
      </CtaBand>
    </>
  );
}
