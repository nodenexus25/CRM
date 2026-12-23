import type { Metadata } from 'next';

import { DemoForm } from '@/components/demo-form';
import { site } from '@/lib/site';

export const metadata: Metadata = {
  title: 'Contact sales',
  description: 'Questions about plans, Enterprise, a migration or GST invoicing? Talk to the TalentFlow team.',
  alternates: { canonical: '/contact/' },
};

export default function ContactPage() {
  return (
    <div className="container grid gap-12 py-16 lg:grid-cols-[1fr_1.2fr] lg:py-24">
      <div>
        <p className="text-sm font-medium text-primary">Contact sales</p>
        <h1 className="mt-2 text-balance text-3xl font-semibold tracking-tight sm:text-4xl">Talk to us</h1>
        <p className="mt-4 text-lg text-muted-foreground">
          Plans for a larger team, Enterprise and single sign-on, moving your data, or a question about invoices: tell us and we reply within
          one business day.
        </p>
        <dl className="mt-8 space-y-4 text-sm">
          <div>
            <dt className="font-medium">Sales</dt>
            <dd>
              <a href={`mailto:${site.salesEmail}`} className="text-primary hover:underline">
                {site.salesEmail}
              </a>
            </dd>
          </div>
          <div>
            <dt className="font-medium">Already a customer?</dt>
            <dd className="text-muted-foreground">
              Use Help → Contact support in the app, or email{' '}
              <a href={`mailto:${site.supportEmail}`} className="text-primary hover:underline">
                {site.supportEmail}
              </a>
              .
            </dd>
          </div>
        </dl>
      </div>
      <DemoForm defaultKind="SALES" />
    </div>
  );
}
