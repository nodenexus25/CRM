import type { Metadata } from 'next';

import { LinkButton } from '@/components/button';

export const metadata: Metadata = { title: 'Page not found', robots: { index: false } };

/** Written to `out/404.html`; Caddy and S3/CloudFront serve it for unknown paths. */
export default function NotFound() {
  return (
    <div className="container flex max-w-xl flex-col items-center py-28 text-center">
      <p className="text-sm font-medium text-primary">404</p>
      <h1 className="mt-2 text-3xl font-semibold tracking-tight">We could not find that page</h1>
      <p className="mt-3 text-muted-foreground">It may have moved. Try the home page, or tell us what you were looking for.</p>
      <div className="mt-8 flex gap-3">
        <LinkButton href="/">Home</LinkButton>
        <LinkButton href="/contact/" variant="outline">
          Contact us
        </LinkButton>
      </div>
    </div>
  );
}
