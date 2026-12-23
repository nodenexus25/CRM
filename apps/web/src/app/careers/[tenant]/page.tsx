import { Briefcase, MapPin } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { JOB_TYPE_LABELS, type PublicCareersSite } from '@talentflow/types';

import { CareersHeader } from '@/components/careers/careers-header';
import { publicGet } from '@/lib/public-api';

type Params = Promise<{ tenant: string }>;

async function load(tenant: string): Promise<PublicCareersSite | null> {
  return /^[a-z0-9-]{2,48}$/i.test(tenant) ? publicGet<PublicCareersSite>(`/public/careers/${tenant.toLowerCase()}`) : null;
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const site = await load((await params).tenant);
  if (!site) return { title: 'Careers' };
  return {
    title: site.headline,
    description: site.intro.slice(0, 160) || `Open roles at ${site.tenant.name}.`,
    openGraph: { title: site.headline, description: site.intro.slice(0, 160) || undefined, siteName: site.tenant.name },
  };
}

/** A workspace's public careers page: every open, published job. */
export default async function CareersPage({ params }: { params: Params }) {
  const { tenant } = await params;
  const site = await load(tenant);
  if (!site) notFound();

  return (
    <>
      <CareersHeader tenant={site.tenant} />
      <main className="container max-w-4xl py-10">
        <h1 className="text-3xl font-semibold tracking-tight">{site.headline}</h1>
        {site.intro ? <p className="mt-3 whitespace-pre-line text-muted-foreground">{site.intro}</p> : null}

        <h2 className="mt-10 text-lg font-semibold">
          {site.jobs.length} open {site.jobs.length === 1 ? 'role' : 'roles'}
        </h2>
        {site.jobs.length ? (
          <ul className="mt-4 divide-y rounded-lg border" aria-label="Open roles">
            {site.jobs.map((job) => (
              <li key={job.slug}>
                <Link href={`/careers/${site.tenant.slug}/${job.slug}`} className="flex flex-col gap-1 p-4 hover:bg-muted/40 sm:flex-row sm:items-center sm:justify-between">
                  <span className="font-medium" style={{ color: site.tenant.brandColor }}>
                    {job.title}
                  </span>
                  <span className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
                    {job.location ? (
                      <span className="flex items-center gap-1">
                        <MapPin className="h-3.5 w-3.5" aria-hidden /> {job.location}
                      </span>
                    ) : null}
                    <span className="flex items-center gap-1">
                      <Briefcase className="h-3.5 w-3.5" aria-hidden /> {JOB_TYPE_LABELS[job.jobType]}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-4 text-muted-foreground">There are no open roles right now. Please check back soon.</p>
        )}

        <p className="mt-10 text-sm text-muted-foreground">
          Already applied?{' '}
          <Link href={`/careers/${site.tenant.slug}/portal`} className="font-medium hover:underline" style={{ color: site.tenant.brandColor }}>
            Track your application
          </Link>
        </p>
      </main>
    </>
  );
}
