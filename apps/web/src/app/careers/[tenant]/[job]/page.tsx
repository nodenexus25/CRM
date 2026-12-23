import { Briefcase, Clock, MapPin, Wallet } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { JOB_TYPE_LABELS, type PublicJobDetail } from '@talentflow/types';

import { ApplyForm } from '@/components/careers/apply-form';
import { CareersHeader } from '@/components/careers/careers-header';
import { publicGet } from '@/lib/public-api';

type Params = Promise<{ tenant: string; job: string }>;

async function load(tenant: string, job: string): Promise<PublicJobDetail | null> {
  if (!/^[a-z0-9-]{2,48}$/i.test(tenant) || !/^[a-z0-9-]{3,80}$/i.test(job)) return null;
  return publicGet<PublicJobDetail>(`/public/careers/${tenant.toLowerCase()}/jobs/${job.toLowerCase()}`);
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { tenant, job } = await params;
  const detail = await load(tenant, job);
  if (!detail) return { title: 'Job not found' };
  const description = (detail.description ?? '').replace(/\s+/g, ' ').slice(0, 160) || `${detail.title} at ${detail.tenant.name}`;
  return {
    title: `${detail.title} — ${detail.tenant.name}`,
    description,
    alternates: { canonical: `/careers/${detail.tenant.slug}/${detail.slug}` },
    openGraph: { title: `${detail.title} — ${detail.tenant.name}`, description, siteName: detail.tenant.name, type: 'website' },
  };
}

/** One public job: description, structured data for search engines, and the application form. */
export default async function PublicJobPage({ params }: { params: Params }) {
  const { tenant, job } = await params;
  const detail = await load(tenant, job);
  if (!detail) notFound();
  // `<` is escaped so the JSON cannot close the script tag.
  const jsonLd = JSON.stringify(detail.jsonLd).replace(/</g, '\\u003c');

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} />
      <CareersHeader tenant={detail.tenant} />
      <main className="container grid max-w-5xl gap-10 py-10 lg:grid-cols-[1fr_22rem]">
        <article className="min-w-0">
          <Link href={`/careers/${detail.tenant.slug}`} className="text-sm text-muted-foreground hover:underline">
            ← All roles
          </Link>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight">{detail.title}</h1>
          <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground" aria-label="Job details">
            {detail.location ? (
              <li className="flex items-center gap-1">
                <MapPin className="h-4 w-4" aria-hidden /> {detail.location}
              </li>
            ) : null}
            <li className="flex items-center gap-1">
              <Briefcase className="h-4 w-4" aria-hidden /> {JOB_TYPE_LABELS[detail.jobType]}
            </li>
            {detail.experience ? (
              <li className="flex items-center gap-1">
                <Clock className="h-4 w-4" aria-hidden /> {detail.experience}
              </li>
            ) : null}
            {detail.pay ? (
              <li className="flex items-center gap-1">
                <Wallet className="h-4 w-4" aria-hidden /> {detail.pay}
              </li>
            ) : null}
          </ul>

          <Section text={detail.description} />
          <Section title="Responsibilities" text={detail.responsibilities} />
          <Section title="Requirements" text={detail.requirements} />
          <p className="mt-8 text-xs text-muted-foreground">Reference {detail.referenceCode}</p>
        </article>

        <aside className="lg:sticky lg:top-6 lg:self-start">
          <div className="rounded-lg border p-5">
            <h2 className="text-lg font-semibold">Apply for this role</h2>
            <ApplyForm
              tenantSlug={detail.tenant.slug}
              jobSlug={detail.slug}
              brandColor={detail.tenant.brandColor}
              privacyNotice={detail.privacyNotice}
              privacyPolicyUrl={detail.privacyPolicyUrl}
            />
          </div>
        </aside>
      </main>
    </>
  );
}

function Section({ title, text }: { title?: string; text: string | null }) {
  if (!text?.trim()) return null;
  return (
    <section className="mt-8">
      {title ? <h2 className="mb-2 text-lg font-semibold">{title}</h2> : null}
      <div className="whitespace-pre-line leading-relaxed text-foreground/90">{text}</div>
    </section>
  );
}
