import type { Metadata } from 'next';

import { JsonLd } from '@/components/json-ld';
import { PageHeader } from '@/components/page-header';
import { PricingTable } from '@/components/pricing-table';
import { loadCatalog } from '@/lib/plans';
import { site } from '@/lib/site';

export const metadata: Metadata = {
  title: 'Pricing',
  description: 'TalentFlow plans in INR and USD: seats included, a simple per-seat price, two months free yearly, and GST invoices. 14-day free trial.',
  alternates: { canonical: '/pricing/' },
};

const FAQ = [
  {
    q: 'How does the trial work?',
    a: 'Every self-serve plan starts with a 14-day trial with all of that plan’s features. No card is needed to start. When it ends, pick a plan from Billing; until you do, the workspace is read-only, so you can still see and export everything.',
  },
  {
    q: 'What counts as a seat?',
    a: 'Any active user who can sign in to your workspace. Deactivated users and the people you send shortlists to do not count. Each plan includes some seats in its base price; more are charged per seat.',
  },
  {
    q: 'Can I pay in rupees, with a GST invoice?',
    a: 'Yes. Choose INR and pay by card, UPI or netbanking. Add your GSTIN in Billing and every invoice is a GST tax invoice (CGST + SGST in our state, IGST elsewhere) you can claim input credit on.',
  },
  {
    q: 'What happens if we go over a limit?',
    a: 'You see a warning at 80% and again at 100%. Depending on the limit we either pause that one action until next month or you add a top-up pack. Your existing data is never touched.',
  },
  {
    q: 'Can we change plan or cancel later?',
    a: 'Upgrades apply straight away, prorated. Downgrades and cancellations take effect at the end of the period you have paid for, and you can export all your data at any time.',
  },
  {
    q: 'Will you move our data for us?',
    a: 'The importer reads exports from spreadsheets, Zoho Recruit, Ceipal, Manatal, JobDiva and Bullhorn. If you would rather we ran the move with you, book a demo and tell us where you are moving from.',
  },
];

export default async function PricingPage() {
  const { catalog } = await loadCatalog();
  return (
    <>
      <JsonLd
        data={{
          '@context': 'https://schema.org',
          '@type': 'FAQPage',
          mainEntity: FAQ.map((item) => ({ '@type': 'Question', name: item.q, acceptedAnswer: { '@type': 'Answer', text: item.a } })),
        }}
      />
      <PageHeader
        eyebrow="Pricing"
        title="Simple plans that grow with the desk"
        intro={`Seats included in every plan. Pay monthly or save with yearly billing. ${site.name} is priced in rupees and dollars.`}
      />
      <div className="container py-16">
        <PricingTable initial={catalog} />

        <section aria-labelledby="faq" className="mx-auto mt-20 max-w-3xl">
          <h2 id="faq" className="text-2xl font-semibold tracking-tight">
            Questions
          </h2>
          <div className="mt-6 divide-y divide-border rounded-xl border border-border">
            {FAQ.map((item) => (
              <details key={item.q} className="group p-5">
                <summary className="cursor-pointer list-none font-medium marker:hidden">
                  <span className="flex items-center justify-between gap-4">
                    {item.q}
                    <span aria-hidden="true" className="text-muted-foreground transition-transform group-open:rotate-45">
                      +
                    </span>
                  </span>
                </summary>
                <p className="mt-3 text-sm text-muted-foreground">{item.a}</p>
              </details>
            ))}
          </div>
        </section>
      </div>
    </>
  );
}
