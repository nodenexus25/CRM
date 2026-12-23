import Link from 'next/link';

import type { PublicCareersTenant } from '@talentflow/types';

/** The workspace's name and logo at the top of every careers page. */
export function CareersHeader({ tenant }: { tenant: PublicCareersTenant }) {
  return (
    <header className="border-b" style={{ borderTopColor: tenant.brandColor, borderTopWidth: 4 }}>
      <div className="container flex h-16 max-w-4xl items-center justify-between gap-4">
        <Link href={`/careers/${tenant.slug}`} className="flex items-center gap-3 font-semibold">
          {tenant.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={tenant.logoUrl} alt="" className="h-8 w-auto" />
          ) : null}
          <span>{tenant.name}</span>
        </Link>
        {tenant.website ? (
          <a href={tenant.website} className="text-sm text-muted-foreground hover:underline" rel="noreferrer">
            Website
          </a>
        ) : null}
      </div>
    </header>
  );
}
