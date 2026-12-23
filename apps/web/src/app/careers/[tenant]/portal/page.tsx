import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import type { PublicCareersSite } from '@talentflow/types';

import { CareersHeader } from '@/components/careers/careers-header';
import { PortalLinkForm } from '@/components/portal/portal-link-form';
import { publicGet } from '@/lib/public-api';

type Params = Promise<{ tenant: string }>;

export const metadata: Metadata = { title: 'Track your application', robots: { index: false, follow: true } };

/** Candidates ask for a link to their portal (Phase 6 / Module 6). */
export default async function CareersPortalPage({ params }: { params: Params }) {
  const { tenant } = await params;
  const site = /^[a-z0-9-]{2,48}$/i.test(tenant) ? await publicGet<PublicCareersSite>(`/public/careers/${tenant.toLowerCase()}`).catch(() => null) : null;
  if (!site) notFound();

  return (
    <>
      <CareersHeader tenant={site.tenant} />
      <main className="container max-w-lg py-10">
        <h1 className="text-2xl font-semibold tracking-tight">Track your application</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Enter the email address you applied with. If we have an application from it, we will email you a personal link to see where it stands, check your interviews and update your details.
        </p>
        <PortalLinkForm tenantSlug={site.tenant.slug} brandColor={site.tenant.brandColor} />
      </main>
    </>
  );
}
