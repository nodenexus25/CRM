import { CheckCircle2 } from 'lucide-react';
import type { Metadata } from 'next';

import { DemoForm } from '@/components/demo-form';

export const metadata: Metadata = {
  title: 'Book a demo',
  description: 'See TalentFlow with one of your own jobs: 30 minutes with our team, set up live, with your questions answered.',
  alternates: { canonical: '/demo/' },
};

export default function DemoPage() {
  return (
    <div className="container grid gap-12 py-16 lg:grid-cols-[1fr_1.2fr] lg:py-24">
      <div>
        <p className="text-sm font-medium text-primary">Book a demo</p>
        <h1 className="mt-2 text-balance text-3xl font-semibold tracking-tight sm:text-4xl">See it with a job you are working on</h1>
        <p className="mt-4 text-lg text-muted-foreground">
          Thirty minutes with someone who has run a desk. We set up your pipeline, import a few candidates and send a shortlist, live.
        </p>
        <ul className="mt-8 space-y-3 text-sm">
          {[
            'A walkthrough shaped around your agency, not a script',
            'How moving from your current system would work',
            'Pricing for your team size, in INR or USD',
          ].map((item) => (
            <li key={item} className="flex items-start gap-2.5">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
              {item}
            </li>
          ))}
        </ul>
      </div>
      <DemoForm defaultKind="DEMO" />
    </div>
  );
}
